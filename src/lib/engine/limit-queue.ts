import { isHtfTf, clampHtfMaxPositions, clampMaxPositions } from "./fill-gates.ts";
import { barsAfterFill } from "./paper.ts";
import { resolveEffectiveQueueCap } from "./smart-queue.ts";
import { TF_MS, type ArmedSetup, type Bar, type IndicatorName, type Side, type Timeframe } from "./types.ts";

export type EntryMode = "limit";

export type LimitCancelReason =
  | "max positions reached"
  | "htf cap reached"
  | "sl engulfed"
  | "target reached without RTP"
  | "pattern failed"
  | "queue expired"
  | "gate muted"
  | "duplicate symbol"
  | "venue cancelled"
  | "operator cancelled"
  | "replaced by faster setup";

export function parseEntryMode(_raw?: unknown): EntryMode {
  return "limit";
}

export function clampLimitTtlBars(_raw?: unknown): number {
  return 0;
}

export function resolveLimitTtlBars(_limitTtlBars: unknown, indicatorFtcWait: unknown): number {
  const wait = Math.round(Number(indicatorFtcWait));
  if (!Number.isFinite(wait) || wait <= 0) return 8;
  return Math.min(5000, Math.max(1, wait));
}

export function isValidLimitGeometry(side: Side, entry: number, sl: number, tp: number): boolean {
  if (!Number.isFinite(entry) || !Number.isFinite(sl) || !Number.isFinite(tp)) return false;
  if (!(entry > 0) || !(sl > 0) || !(tp > 0)) return false;
  return side === "long" ? sl < entry && tp > entry : sl > entry && tp < entry;
}

export function canQueueLimitOrder(opts: {
  safeLimitMode: boolean;
  maxPositions: unknown;
  htfMaxPositions: unknown;
  maxLimitQueue?: unknown;
  timeframe: Timeframe;
  coin: string;
  heldCoins: Set<string>;
  /** Keys may be `${coin}:${side}` or `${coin}`. */
  pendingCoins: Set<string>;
  openCount: number;
  pendingCount: number;
  htfOpenCount: number;
  htfPendingCount: number;
  sideOn: boolean;
  side: Side;
  entry: number;
  sl: number;
  tp: number;
}): { ok: true } | { ok: false; reason: string } {
  if (!opts.sideOn) return { ok: false, reason: "side muted" };
  if (!isValidLimitGeometry(opts.side, opts.entry, opts.sl, opts.tp)) {
    return { ok: false, reason: "invalid limit geometry" };
  }
  if (opts.heldCoins.has(opts.coin)) return { ok: false, reason: "already in symbol" };
  if (opts.pendingCoins.has(`${opts.coin}:${opts.side}`) || opts.pendingCoins.has(opts.coin)) {
    return { ok: false, reason: "already queued" };
  }

  const maxPos = clampMaxPositions(opts.maxPositions);
  if (opts.openCount >= maxPos) return { ok: false, reason: "max positions reached" };

  if (opts.safeLimitMode && opts.openCount + opts.pendingCount >= maxPos) {
    return { ok: false, reason: "safe limit cap reached" };
  }

  if (!opts.safeLimitMode && opts.maxLimitQueue !== undefined) {
    const queueCap = resolveEffectiveQueueCap({
      safeLimitMode: false,
      maxPositions: opts.maxPositions,
      openCount: opts.openCount,
      maxLimitQueue: opts.maxLimitQueue,
    });
    if (opts.pendingCount >= queueCap) {
      return { ok: false, reason: "queue cap reached" };
    }
  }

  const htfMax = clampHtfMaxPositions(opts.htfMaxPositions);
  if (isHtfTf(opts.timeframe) && htfMax > 0) {
    if (opts.htfOpenCount >= htfMax) return { ok: false, reason: "htf cap reached" };
    if (opts.safeLimitMode && opts.htfOpenCount + opts.htfPendingCount >= htfMax) {
      return { ok: false, reason: "safe htf cap reached" };
    }
  }

  return { ok: true };
}

export type PendingLimitSpec = {
  symbol: string;
  timeframe: Timeframe;
  indicator: IndicatorName;
  side: Side;
  entry: number;
  sl: number;
  tp: number;
  rr: number;
  beAtR?: number | null;
  beOffsetR?: number | null;
  tp1?: number | null;
  tp1Frac?: number | null;
  maxHoldBars?: number | null;
  cancelOnTp?: boolean;
  frontRunR?: number | null;
  openGapGuard?: boolean;
  replaceEveryBar?: boolean;
  armedBarTime: number;
  ftcWait: number;
  reason?: string | null;
};

export type LimitEvaluation =
  | { action: "keep"; barsElapsed: number }
  | { action: "fill"; fillBarTime: number; fillPrice: number; barsWaited: number }
  | { action: "cancel"; cancelReason: LimitCancelReason; barsElapsed: number; atBarTime?: number };

/**
 * Evaluates a queued limit order strictly according to each engine's native rules:
 * - SL breach before fill -> "sl engulfed"
 * - HALC openGapGuard: if bar opens beyond entry, skip fill (expires at TTL=1 so fresh bar setup replaces)
 * - Fill when low <= entry (long) or high >= entry (short)
 * - Front-run check (APEX2 5m frontRunR=1.2) or cancelOnTp check (APEX15/APEX2/HVES/TREX12)
 * - TTL expiry at ftcWait bars
 * - Indicator disarm / unlock check (`currentArmed` is null when disarmed)
 */
export function evaluatePendingLimit(opts: {
  order: PendingLimitSpec;
  closedBars: Bar[];
  ttlBars: number;
  gateMuted: boolean;
  capReached: boolean;
  htfCapReached?: boolean;
  duplicateHeld: boolean;
  /** undefined = indicator not evaluated; null = disarmed; ArmedSetup = active matching same-side setup */
  currentArmed: ArmedSetup | null | undefined;
}): LimitEvaluation {
  const { order } = opts;

  if (opts.capReached) {
    return { action: "cancel", cancelReason: "max positions reached", barsElapsed: 0 };
  }
  if (opts.htfCapReached && isHtfTf(order.timeframe)) {
    return { action: "cancel", cancelReason: "htf cap reached", barsElapsed: 0 };
  }
  if (opts.duplicateHeld) {
    return { action: "cancel", cancelReason: "duplicate symbol", barsElapsed: 0 };
  }
  if (opts.gateMuted) {
    return { action: "cancel", cancelReason: "gate muted", barsElapsed: 0 };
  }
  if (!isValidLimitGeometry(order.side, order.entry, order.sl, order.tp)) {
    return { action: "cancel", cancelReason: "pattern failed", barsElapsed: 0 };
  }

  const tfMs = TF_MS[order.timeframe];
  const barsAfter = barsAfterFill(opts.closedBars, order.armedBarTime, tfMs);
  const ttl = Math.max(1, Math.round(opts.ttlBars));
  let barsElapsed = 0;

  for (const bar of barsAfter) {
    barsElapsed += 1;
    const slBreached = order.side === "long" ? bar.low <= order.sl : bar.high >= order.sl;
    if (slBreached) {
      return { action: "cancel", cancelReason: "sl engulfed", barsElapsed, atBarTime: bar.time };
    }

    const gapOk = order.openGapGuard
      ? order.side === "long"
        ? bar.open > order.entry
        : bar.open < order.entry
      : true;

    const tagged = gapOk && (order.side === "long" ? bar.low <= order.entry : bar.high >= order.entry);
    if (tagged) {
      return { action: "fill", fillBarTime: bar.time, fillPrice: order.entry, barsWaited: barsElapsed };
    }

    if (order.frontRunR && order.frontRunR > 0) {
      const slDist = Math.abs(order.entry - order.sl);
      const frLevel =
        order.side === "long"
          ? order.entry + order.frontRunR * slDist
          : order.entry - order.frontRunR * slDist;
      const frontRan = order.side === "long" ? bar.high >= frLevel : bar.low <= frLevel;
      if (frontRan) {
        return {
          action: "cancel",
          cancelReason: "target reached without RTP",
          barsElapsed,
          atBarTime: bar.time,
        };
      }
    }

    if (order.cancelOnTp) {
      const targetWithoutRtp = order.side === "long" ? bar.high >= order.tp : bar.low <= order.tp;
      if (targetWithoutRtp) {
        return {
          action: "cancel",
          cancelReason: "target reached without RTP",
          barsElapsed,
          atBarTime: bar.time,
        };
      }
    }

    if (barsElapsed >= ttl) {
      return { action: "cancel", cancelReason: "queue expired", barsElapsed, atBarTime: bar.time };
    }
  }

  if (opts.currentArmed !== undefined) {
    const armedMatches = Boolean(opts.currentArmed && opts.currentArmed.side === order.side);
    if (!armedMatches) {
      const reason: LimitCancelReason =
        barsElapsed >= Math.max(1, order.ftcWait) ? "queue expired" : "pattern failed";
      return { action: "cancel", cancelReason: reason, barsElapsed };
    }
  }

  return { action: "keep", barsElapsed };
}
