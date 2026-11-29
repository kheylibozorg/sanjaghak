import { HTF2_OF, HTF_OF, TF_MS, type Timeframe } from "./types.ts";

export const MIN_SCAN_BUDGET_MS = 3_500;
export const SCAN_MIN_REMAINING_MS = 600;

export function computePreScanDeadline(opts: {
  t0: number;
  totalBudgetMs: number;
  hasDueTfs: boolean;
}): number {
  const budget = Math.max(1_500, opts.totalBudgetMs);
  if (!opts.hasDueTfs) {
    return opts.t0 + Math.max(1_500, budget - 800);
  }
  const reserve = Math.min(MIN_SCAN_BUDGET_MS, Math.floor(budget * 0.5));
  return opts.t0 + Math.max(1_500, budget - reserve);
}

export function canStartChartScan(opts: {
  now: number;
  deadline: number;
  hasDueTfs: boolean;
}): boolean {
  if (!opts.hasDueTfs) return false;
  return opts.now + SCAN_MIN_REMAINING_MS < opts.deadline;
}

export function splitQueueKlineKeys(opts: {
  pendingOrders: Array<{ symbol: string; timeframe: string; indicator?: string }>;
  watchOrders: Array<{ symbol: string; timeframe: string; indicator?: string }>;
}): { pendingKeys: string[]; watchKeys: string[] } {
  const seen = new Set<string>();
  const pendingKeys: string[] = [];
  const watchKeys: string[] = [];

  function addOrderKeys(symbol: string, rawTf: string, target: string[], indicator?: string) {
    const tf: Timeframe = rawTf in TF_MS ? (rawTf as Timeframe) : "5m";
    const extras =
      tf === "5m" || tf === "15m"
        ? indicator === "KETEX"
          ? ["4h", "1d"]
          : ["4h"]
        : tf === "4h"
          ? ["1w"]
          : [];
    for (const k of [
      `${symbol}|${tf}`,
      `${symbol}|5m`,
      `${symbol}|${HTF_OF[tf]}`,
      `${symbol}|${HTF2_OF[tf]}`,
      ...extras.map((etf) => `${symbol}|${etf}`),
    ]) {
      if (seen.has(k)) continue;
      seen.add(k);
      target.push(k);
    }
  }

  for (const o of opts.pendingOrders) {
    addOrderKeys(o.symbol, o.timeframe, pendingKeys, o.indicator);
  }
  for (const w of opts.watchOrders) {
    addOrderKeys(w.symbol, w.timeframe, watchKeys, w.indicator);
  }

  return { pendingKeys, watchKeys };
}

export function shouldReuseDbUniverse(opts: {
  force: boolean;
  storedVenue: string | null | undefined;
  bookVenue: string;
  rowCount: number;
  isFallback: boolean;
  latestUpdatedAtMs: number;
  nowMs: number;
  ttlMs: number;
}): boolean {
  if (opts.force) return false;
  if (!opts.storedVenue || opts.storedVenue !== opts.bookVenue) return false;
  if (opts.rowCount < 8 || opts.isFallback) return false;
  if (!Number.isFinite(opts.latestUpdatedAtMs) || opts.latestUpdatedAtMs <= 0) return false;
  const age = opts.nowMs - opts.latestUpdatedAtMs;
  return age >= -60_000 && age < opts.ttlMs;
}
