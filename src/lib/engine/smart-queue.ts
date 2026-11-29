import { clampHtfMaxPositions, clampMaxPositions, isHtfTf } from "./fill-gates.ts";
import type { IndicatorName, Side, Timeframe } from "./types.ts";

export const HTF_HOT_ZONE_ATR = 1.25;
export const MAX_WATCH_QUEUE_SIZE = 40;
export const SWAP_IMPROVEMENT_ATR = 0.5;

export function clampMaxLimitQueue(raw: unknown): number {
  const n = Math.round(Number(raw));
  if (!Number.isFinite(n) || n <= 0) return 0; // 0 = auto
  return Math.min(40, Math.max(1, n));
}

export function resolveEffectiveQueueCap(opts: {
  safeLimitMode: boolean;
  maxPositions: unknown;
  openCount: number;
  maxLimitQueue: unknown;
}): number {
  const maxPos = clampMaxPositions(opts.maxPositions);
  if (opts.safeLimitMode) {
    return Math.max(0, maxPos - Math.max(0, Math.round(opts.openCount)));
  }
  const custom = clampMaxLimitQueue(opts.maxLimitQueue);
  if (custom > 0) return custom;
  return Math.max(8, maxPos * 2);
}

/**
 * Resolves exact native wait/TTL bars defined by the engine itself.
 * The robot never caps or overrides an engine's native TTL on any timeframe.
 */
export function resolveSmartLimitTtlBars(
  _tf: Timeframe,
  _limitTtlBars: unknown,
  indicatorFtcWait: unknown,
): number {
  const wait = Math.round(Number(indicatorFtcWait));
  if (!Number.isFinite(wait) || wait <= 0) return 8;
  return Math.min(5000, Math.max(1, wait));
}

export function approachDistanceAtr(opts: {
  entry: number;
  currentPrice: number;
  atr: number;
}): number {
  if (!Number.isFinite(opts.entry) || !(opts.entry > 0) || !Number.isFinite(opts.currentPrice) || !(opts.currentPrice > 0)) {
    return 999;
  }
  const dist = Math.abs(opts.entry - opts.currentPrice);
  const atr = Number.isFinite(opts.atr) && opts.atr > 0 ? opts.atr : opts.entry * 0.01;
  if (!(atr > 0)) return 999;
  return Number((dist / atr).toFixed(4));
}

/**
 * All 11 engines emit confirmed limit orders directly — never demote them to bot-watch unless venue slots are full.
 */
export function shouldStageInWatchQueue(_opts: {
  timeframe: Timeframe;
  distanceAtr: number;
}): boolean {
  return false;
}

export type ScoredQueueCandidate = {
  symbol: string;
  coin: string;
  timeframe: Timeframe;
  indicator: IndicatorName;
  side: Side;
  distanceAtr: number;
  rr: number;
};

const TF_SPEED_RANK: Record<Timeframe, number> = {
  "5m": 0,
  "15m": 1,
  "1h": 2,
  "4h": 3,
};

/**
 * Compares two limit candidates for queue priority (negative = a fills sooner / higher priority).
 * 1. Smaller approach distance in ATR (closer to fill).
 * 2. Faster timeframe (5m < 15m < 1h < 4h).
 * 3. Higher planned R:R.
 */
export function compareQueuePriority(a: ScoredQueueCandidate, b: ScoredQueueCandidate): number {
  const distDiff = a.distanceAtr - b.distanceAtr;
  if (Math.abs(distDiff) > 0.05) return distDiff;
  const tfDiff = TF_SPEED_RANK[a.timeframe] - TF_SPEED_RANK[b.timeframe];
  if (tfDiff !== 0) return tfDiff;
  return b.rr - a.rr;
}

/**
 * Deduplicates per coin+side (preserving HAEG Dual Long+Short setups) and sorts fastest-first.
 */
export function rankQueueCandidates<T extends ScoredQueueCandidate>(items: T[]): T[] {
  const bestByKey = new Map<string, T>();
  for (const item of items) {
    const key = `${item.coin}:${item.side}`;
    const prev = bestByKey.get(key);
    if (!prev || compareQueuePriority(item, prev) < 0) {
      bestByKey.set(key, item);
    }
  }
  return [...bestByKey.values()].sort(compareQueuePriority);
}

export type ActivePendingOrderView = {
  id: number;
  symbol: string;
  coin: string;
  timeframe: Timeframe;
  distanceAtr: number;
};

/**
 * When the active venue queue is full, swaps a far resting order back into bot watch
 * only when the incoming order is significantly closer to fill (>= SWAP_IMPROVEMENT_ATR).
 */
export function pickSwapVictim(opts: {
  incoming: ScoredQueueCandidate;
  activePending: ActivePendingOrderView[];
  htfMaxPositions: unknown;
  htfOpenCount: number;
  htfPendingCount: number;
}): ActivePendingOrderView | null {
  if (!opts.activePending.length) return null;

  const htfMax = clampHtfMaxPositions(opts.htfMaxPositions);
  const incomingIsHtf = isHtfTf(opts.incoming.timeframe);
  const htfAtCap = incomingIsHtf && htfMax > 0 && opts.htfOpenCount + opts.htfPendingCount >= htfMax;

  const evictable = opts.activePending.filter((p) => {
    if (htfAtCap && !isHtfTf(p.timeframe)) return false;
    return p.distanceAtr - opts.incoming.distanceAtr >= 1.25;
  });
  if (!evictable.length) return null;

  evictable.sort((a, b) => b.distanceAtr - a.distanceAtr);
  const worst = evictable[0]!;
  return worst.distanceAtr - opts.incoming.distanceAtr >= SWAP_IMPROVEMENT_ATR ? worst : null;
}
