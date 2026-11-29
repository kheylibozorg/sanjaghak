import { resample } from "./math.ts";
import { runReversalEngine } from "./reversal.ts";
import { runCoilEngine } from "./coil.ts";
import { runTrexEngine } from "./trex.ts";
import { runKetexEngine } from "./ketex.ts";
import { runShetexEngine } from "./shetex.ts";
import {
  SCAN_RULE,
  TF_MS,
  isApexName,
  isKetexName,
  isShetexName,
  isTrexName,
  type ArmedSetup,
  type Bar,
  type EngineResult,
  type HtfMap,
  type IndicatorName,
  type KlineTf,
  type Signal,
  type Timeframe,
} from "./types.ts";

export function runIndicator(
  bars: Bar[],
  tf: Timeframe,
  name: IndicatorName,
  htfBars?: Bar[],
  htf2Bars?: Bar[],
  htfMap?: HtfMap,
): EngineResult {
  if (isApexName(name)) {
    return runReversalEngine(bars, tf, name, htfBars, htf2Bars, htfMap);
  }
  if (isTrexName(name)) {
    return runTrexEngine(bars, tf, name, htfBars, htf2Bars, htfMap);
  }
  if (isKetexName(name)) {
    return runKetexEngine(bars, tf, htfBars, htf2Bars, htfMap);
  }
  if (isShetexName(name)) {
    return runShetexEngine(bars, tf, htfBars, htf2Bars, htfMap);
  }
  return runCoilEngine(bars, tf, name, htfBars, htf2Bars, htfMap);
}

/** Drop the still-forming candle. Never slice blindly — at exact close the last row is already closed. */
export function onlyClosedBars(bars: Bar[], tf: KlineTf, now = Date.now()): Bar[] {
  const ms = TF_MS[tf];
  return bars.filter((b) => Number.isFinite(b.time) && b.time + ms <= now + 2000);
}

export function scanBarClosed(
  bars: Bar[],
  tf: Timeframe,
  htfBars?: Bar[],
  lastN = 1,
  htf2Bars?: Bar[],
  names?: readonly IndicatorName[],
  htfMap?: HtfMap,
): Signal[] {
  const list = names === undefined ? SCAN_RULE[tf] : names;
  if (!bars.length || !list.length) return [];
  const n = Math.max(1, Math.min(8, lastN));
  const want = new Set(bars.slice(-n).map((b) => b.time));
  const found: Signal[] = [];
  for (const name of list) {
    try {
      const res = runIndicator(bars, tf, name, htfBars, htf2Bars, htfMap);
      for (const sig of res.signals) {
        if (!want.has(sig.barTime)) continue;
        found.push(sig);
      }
    } catch {
      /* isolate single engine failure so remaining engines continue scanning */
    }
  }
  return found;
}

export function scanArmedClosed(
  bars: Bar[],
  tf: Timeframe,
  htfBars?: Bar[],
  htf2Bars?: Bar[],
  names?: readonly IndicatorName[],
  htfMap?: HtfMap,
): ArmedSetup[] {
  const list = names === undefined ? SCAN_RULE[tf] : names;
  if (!bars.length || !list.length) return [];
  const found: ArmedSetup[] = [];
  for (const name of list) {
    try {
      const res = runIndicator(bars, tf, name, htfBars, htf2Bars, htfMap);
      if (res.armedSetups && res.armedSetups.length) {
        found.push(...res.armedSetups);
      } else if (res.armedSetup) {
        found.push(res.armedSetup);
      }
    } catch {
      /* isolate single engine failure so remaining engines continue scanning */
    }
  }
  return found;
}

export function allSignals(
  bars: Bar[],
  tf: Timeframe,
  name: IndicatorName,
  htfBars?: Bar[],
  htf2Bars?: Bar[],
  htfMap?: HtfMap,
) {
  return runIndicator(bars, tf, name, htfBars, htf2Bars, htfMap).signals;
}

export { resample };
export { TF_MS, HTF_MS, type ArmedSetup } from "./types.ts";
