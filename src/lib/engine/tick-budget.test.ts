import test from "node:test";
import assert from "node:assert/strict";
import {
  canStartChartScan,
  computePreScanDeadline,
  shouldReuseDbUniverse,
  splitQueueKlineKeys,
} from "./tick-budget.ts";

test("computePreScanDeadline reserves scan window on tight 8s Vercel budget", () => {
  const t0 = 1_000_000;
  const preDeadline = computePreScanDeadline({ t0, totalBudgetMs: 8_000, hasDueTfs: true });
  assert.equal(preDeadline, t0 + 4_500);
  // Leaves 3.5s for chart scanning before the 8s deadline
  assert.equal(t0 + 8_000 - preDeadline, 3_500);
});

test("computePreScanDeadline grants almost full budget when no TFs are due", () => {
  const t0 = 1_000_000;
  const preDeadline = computePreScanDeadline({ t0, totalBudgetMs: 8_000, hasDueTfs: false });
  assert.equal(preDeadline, t0 + 7_200);
});

test("canStartChartScan enters scan even with 700ms left but blocks when exhausted", () => {
  assert.equal(canStartChartScan({ now: 7_300, deadline: 8_000, hasDueTfs: true }), true);
  assert.equal(canStartChartScan({ now: 7_500, deadline: 8_000, hasDueTfs: true }), false);
  assert.equal(canStartChartScan({ now: 1_000, deadline: 8_000, hasDueTfs: false }), false);
});

test("splitQueueKlineKeys prioritizes pending orders and deduplicates watch orders", () => {
  const res = splitQueueKlineKeys({
    pendingOrders: [{ symbol: "BTCUSDT", timeframe: "15m" }],
    watchOrders: [
      { symbol: "BTCUSDT", timeframe: "15m" },
      { symbol: "ETHUSDT", timeframe: "1h" },
    ],
  });
  assert.deepEqual(res.pendingKeys, [
    "BTCUSDT|15m",
    "BTCUSDT|5m",
    "BTCUSDT|1h",
    "BTCUSDT|4h",
  ]);
  assert.deepEqual(res.watchKeys, [
    "ETHUSDT|1h",
    "ETHUSDT|5m",
    "ETHUSDT|4h",
    "ETHUSDT|1d",
  ]);
});

test("shouldReuseDbUniverse reuses fresh DB universe on serverless cold starts", () => {
  const now = 1_700_000_000_000;
  assert.equal(
    shouldReuseDbUniverse({
      force: false,
      storedVenue: "aster",
      bookVenue: "aster",
      rowCount: 542,
      isFallback: false,
      latestUpdatedAtMs: now - 5 * 60_000,
      nowMs: now,
      ttlMs: 30 * 60_000,
    }),
    true,
  );
  assert.equal(
    shouldReuseDbUniverse({
      force: true,
      storedVenue: "aster",
      bookVenue: "aster",
      rowCount: 542,
      isFallback: false,
      latestUpdatedAtMs: now - 5 * 60_000,
      nowMs: now,
      ttlMs: 30 * 60_000,
    }),
    false,
  );
  assert.equal(
    shouldReuseDbUniverse({
      force: false,
      storedVenue: "aster",
      bookVenue: "aster",
      rowCount: 542,
      isFallback: false,
      latestUpdatedAtMs: now - 45 * 60_000,
      nowMs: now,
      ttlMs: 30 * 60_000,
    }),
    false,
  );
  assert.equal(
    shouldReuseDbUniverse({
      force: false,
      storedVenue: "hyperliquid",
      bookVenue: "aster",
      rowCount: 542,
      isFallback: false,
      latestUpdatedAtMs: now - 60_000,
      nowMs: now,
      ttlMs: 30 * 60_000,
    }),
    false,
  );
});
