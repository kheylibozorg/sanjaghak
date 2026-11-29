import { atr, customAtr, dmi, ema, highest, htfAt, lowest, resample, rsi, sma, stdev } from "./math.ts";
import {
  HTF2_OF,
  HTF_OF,
  TF_MS,
  WARMUP,
  type ArmedSetup,
  type Bar,
  type EngineResult,
  type HtfMap,
  type KlineTf,
  type Side,
  type Signal,
  type Timeframe,
  type TrexName,
} from "./types.ts";

const EPS = 1e-10;

function getHtfBars(bars: Bar[], tf: Timeframe, targetTf: KlineTf, htfMap?: HtfMap, directBars?: Bar[]): Bar[] {
  if (directBars && directBars.length > 10) return directBars;
  const fromMap = htfMap?.[targetTf];
  if (fromMap && fromMap.length > 10) return fromMap;
  if (targetTf === tf) return bars;
  return resample(bars, TF_MS[targetTf]);
}

function emptyResult(lastClose = NaN, lastAtr = NaN): EngineResult {
  return {
    signals: [],
    lastAtr,
    lastClose,
    lastBias: "FLAT",
    armed: null,
    armedSetup: null,
    armedSetups: [],
  };
}

// ---------------------------------------------------------------------------
// 1. TREX1 — TREX Pro Limit v3 (TREX1.0R.txt)
// ---------------------------------------------------------------------------

function runTrex1(
  bars: Bar[],
  tf: Timeframe,
  htfBars?: Bar[],
  htf2Bars?: Bar[],
  htfMap?: HtfMap,
): EngineResult {
  const n = bars.length;
  if (!n) return emptyResult();

  const tpR = 1.0;
  const slMult = 1.8;
  const entryFrac = 0.3;
  const bbMult = 1.8;
  const rsiThresh = 38;
  const emaDistMult = 1.5;
  const wickMin = 0.5;
  const waitBars = 8;
  const cooldownBars = 2;

  const high = bars.map((b) => b.high);
  const low = bars.map((b) => b.low);
  const close = bars.map((b) => b.close);

  const catrArr = customAtr(high, low, close);
  const ema200 = ema(close, 200);
  const sma20 = sma(close, 20);
  const std20 = stdev(close, 20);
  const rsi14 = rsi(close, 14);
  const { adx: adx14 } = dmi(high, low, close, 14, 14);

  const tfPattern = HTF_OF[tf];
  const tfStructure = HTF2_OF[tf];
  const htf1 = getHtfBars(bars, tf, tfPattern, htfMap, htfBars);
  const htf2 = getHtfBars(bars, tf, tfStructure, htfMap, htf2Bars);
  const htf1Times = htf1.map((b) => b.time);
  const htf1Close = htf1.map((b) => b.close);
  const htf1Ema50 = ema(htf1Close, 50);
  const htf2Times = htf2.map((b) => b.time);
  const htf2Close = htf2.map((b) => b.close);
  const htf2Ema50 = ema(htf2Close, 50);

  const htf1Ms = TF_MS[tfPattern];
  const htf2Ms = TF_MS[tfStructure];

  let armDir = 0;
  let armEntry = NaN;
  let armSl = NaN;
  let armTp = NaN;
  let armAge = 0;
  let armBar = -1;
  let armAtr = NaN;

  let posDir = 0;
  let posSl = NaN;
  let posTp = NaN;
  let lastFillBar = -9999;

  const signals: Signal[] = [];
  let lastBias: "LONG" | "SHORT" | "FLAT" = "FLAT";

  for (let i = 0; i < n; i++) {
    const bar = bars[i]!;
    const c = bar.close;
    const catr = catrArr[i]!;
    const e200 = ema200[i]!;
    const s20 = sma20[i]!;
    const sd20 = std20[i]!;
    const r14 = rsi14[i]!;
    const a14 = adx14[i]!;

    const bbUp = s20 + bbMult * sd20;
    const bbLo = s20 - bbMult * sd20;

    // [close[1], ta.ema(close, 50)[1]] with lookahead_on == last HTF closed at or before bar.time
    const h1C = htfAt(htf1Times, htf1Close, bar.time, htf1Ms);
    const h1E = htfAt(htf1Times, htf1Ema50, bar.time, htf1Ms);
    const h2C = htfAt(htf2Times, htf2Close, bar.time, htf2Ms);
    const h2E = htfAt(htf2Times, htf2Ema50, bar.time, htf2Ms);

    const htf1Bull = Number.isFinite(h1E) && Number.isFinite(h1C) && h1C > h1E;
    const htf1Bear = Number.isFinite(h1E) && Number.isFinite(h1C) && h1C < h1E;
    const htf2Bull = !Number.isFinite(h2E) || !Number.isFinite(h2C) || h2C > h2E;
    const htf2Bear = !Number.isFinite(h2E) || !Number.isFinite(h2C) || h2C < h2E;

    lastBias = htf1Bull && htf2Bull ? "LONG" : htf1Bear && htf2Bear ? "SHORT" : "FLAT";

    // 1. Check Active Trade
    if (posDir !== 0) {
      const hitSl = posDir === 1 ? bar.low <= posSl : bar.high >= posSl;
      const hitTp = posDir === 1 ? bar.high >= posTp : bar.low <= posTp;
      if (hitSl || hitTp) {
        posDir = 0;
      }
    }

    // 2. Check Armed Pre-Entry Limit Order
    if (armDir !== 0) {
      armAge += 1;
      const inv = armDir === 1 ? bar.low <= armSl : bar.high >= armSl;
      const tag = armDir === 1 ? bar.low <= armEntry : bar.high >= armEntry;
      if (inv && !tag) {
        armDir = 0;
      } else if (tag) {
        lastFillBar = i;
        if (!inv && posDir === 0) {
          posDir = armDir;
          posSl = armSl;
          posTp = armTp;
          if (i >= WARMUP) {
            const side: Side = armDir === 1 ? "long" : "short";
            signals.push({
              barIndex: i,
              barTime: bar.time,
              indicator: "TREX1",
              side,
              entry: armEntry,
              sl: armSl,
              tp: armTp,
              rr: tpR,
              atr: Number.isFinite(armAtr) ? armAtr : catr,
              reason: `TREX 1.0R BB-exhaustion ${side} limit`,
              cancelOnTp: false,
            });
          }
        }
        armDir = 0;
      } else if (armAge >= waitBars) {
        armDir = 0;
      }
    }

    // 3. Evaluate New Trigger Price Action Signal
    const ready =
      Number.isFinite(catr) &&
      catr > 0 &&
      Number.isFinite(e200) &&
      Number.isFinite(sd20) &&
      sd20 > 0 &&
      Number.isFinite(r14);
    if (!ready) continue;

    const rng = Math.max(bar.high - bar.low, EPS);
    const tBull = c - e200 >= emaDistMult * catr && htf1Bull && htf2Bull;
    const tBear = e200 - c >= emaDistMult * catr && htf1Bear && htf2Bear;
    const mBull = Number.isFinite(a14) && a14 < 20 && r14 < 26;
    const mBear = Number.isFinite(a14) && a14 < 20 && r14 > 74;

    const rawLong =
      (tBull || mBull) &&
      bar.low <= bbLo &&
      r14 <= rsiThresh &&
      c > bar.open &&
      (c - bar.low) / rng >= wickMin;
    const rawShort =
      (tBear || mBear) &&
      bar.high >= bbUp &&
      r14 >= 100 - rsiThresh &&
      c < bar.open &&
      (bar.high - c) / rng >= wickMin;

    const canArm = posDir === 0 && armDir === 0 && i - lastFillBar >= cooldownBars;
    if (canArm && rawLong) {
      const candE = bar.low + entryFrac * (c - bar.low);
      const candS = bar.low - slMult * catr;
      const slD = candE - candS;
      if (slD > 0.2 * catr && candE < c && candE > candS) {
        armDir = 1;
        armEntry = candE;
        armSl = candS;
        armTp = candE + tpR * slD;
        armAge = 0;
        armBar = i;
        armAtr = catr;
      }
    } else if (canArm && rawShort) {
      const candE = bar.high - entryFrac * (bar.high - c);
      const candS = bar.high + slMult * catr;
      const slD = candS - candE;
      if (slD > 0.2 * catr && candE > c && candE < candS) {
        armDir = -1;
        armEntry = candE;
        armSl = candS;
        armTp = candE - tpR * slD;
        armAge = 0;
        armBar = i;
        armAtr = catr;
      }
    }
  }

  const last = bars[n - 1]!;
  let armedSetup: ArmedSetup | null = null;
  if (n - 1 >= WARMUP && armDir !== 0 && armBar >= 0 && posDir === 0 && Number.isFinite(armEntry)) {
    const side: Side = armDir === 1 ? "long" : "short";
    armedSetup = {
      indicator: "TREX1",
      side,
      entry: armEntry,
      sl: armSl,
      tp: armTp,
      rr: tpR,
      atr: Number.isFinite(armAtr) ? armAtr : catrArr[n - 1]!,
      armAge,
      ftcWait: waitBars,
      armedBarIndex: armBar,
      armedBarTime: bars[armBar]!.time,
      reason: `TREX 1.0R BB-exhaustion ${side} limit`,
      cancelOnTp: false,
    };
  }

  return {
    signals,
    lastAtr: catrArr[n - 1] ?? NaN,
    lastClose: last.close,
    lastBias,
    armed: armedSetup ? (armedSetup.side === "long" ? "LONG" : "SHORT") : null,
    armedSetup,
    armedSetups: armedSetup ? [armedSetup] : [],
  };
}

// ---------------------------------------------------------------------------
// 2. TREX12 — TREX Sniper High-WR Limit (TREX_Pro_T1.2_Limit_Engine_v5.txt)
// ---------------------------------------------------------------------------

function runTrex12(
  bars: Bar[],
  tf: Timeframe,
  htfBars?: Bar[],
  _htf2Bars?: Bar[],
  htfMap?: HtfMap,
): EngineResult {
  const n = bars.length;
  if (!n) return emptyResult();

  const tpR = 1.2;
  const ftcWait = 12;
  const cooldownBars = 3;
  const minLegAtr = 2.8;
  const ftcSlAtr = 0.5;
  const minRoomR = 2.0;
  const emaSepAtr = 0.8;
  const pbRsiThresh = 36;
  const pbDipAtr = 0.75;
  const pbSlAtr = 2.2;

  const high = bars.map((b) => b.high);
  const low = bars.map((b) => b.low);
  const open = bars.map((b) => b.open);
  const close = bars.map((b) => b.close);

  const catrArr = customAtr(high, low, close);
  const atr10 = atr(high, low, close, 10);
  const rsi14 = rsi(close, 14);
  const ema50 = ema(close, 50);
  const ema200 = ema(close, 200);
  const ema400 = ema(close, 400);
  const lo41 = lowest(low, 41);
  const hi41 = highest(high, 41);

  const tfPattern = HTF_OF[tf];
  const htf = getHtfBars(bars, tf, tfPattern, htfMap, htfBars);
  const htfTimes = htf.map((b) => b.time);
  const htfClose = htf.map((b) => b.close);
  const htfEma50 = ema(htfClose, 50);
  const barMs = TF_MS[tf];
  const htfMs = TF_MS[tfPattern];

  const cTypeAt = (idx: number): number => {
    const a = catrArr[idx]!;
    const r = Math.max(high[idx]! - low[idx]!, EPS) / Math.max(a, EPS);
    return r < 0.8 ? 0 : r <= 1.2 ? 1 : r <= 2.5 ? 2 : 3;
  };

  const isMasterAt = (idx: number, bullish: boolean): boolean => {
    const r = Math.max(high[idx]! - low[idx]!, EPS);
    const b = Math.abs(close[idx]! - open[idx]!);
    const u = high[idx]! - Math.max(close[idx]!, open[idx]!);
    const d = Math.min(close[idx]!, open[idx]!) - low[idx]!;
    const dirOk = bullish ? close[idx]! > open[idx]! : close[idx]! < open[idx]!;
    return cTypeAt(idx) === 1 && dirOk && (b / r >= 0.8 || u / r >= 0.8 || d / r >= 0.8);
  };

  const resPx: number[] = [];
  const resAtr: number[] = [];
  const resBar: number[] = [];
  const supPx: number[] = [];
  const supAtr: number[] = [];
  const supBar: number[] = [];

  const roomR = (dir: number, ext: number, slDist: number): number => {
    if (slDist <= 0) return 0;
    if (dir === 1) {
      let best = Infinity;
      for (const px of resPx) {
        if (px > ext && px < best) best = px;
      }
      return best < Infinity ? (best - ext) / slDist : 99;
    }
    let best = -Infinity;
    for (const px of supPx) {
      if (px < ext && px > best) best = px;
    }
    return best > -Infinity ? (ext - best) / slDist : 99;
  };

  let armEntry = NaN;
  let armSl = NaN;
  let armTp = NaN;
  let armDir = 0;
  let armAge = 0;
  let armTag = "";
  let armBar = -1;
  let armAtr = NaN;
  let lastFill = -9999;

  let actSl = NaN;
  let actTp = NaN;
  let actDir = 0;

  const signals: Signal[] = [];
  let lastBias: "LONG" | "SHORT" | "FLAT" = "FLAT";

  for (let i = 0; i < n; i++) {
    const bar = bars[i]!;
    const c = bar.close;
    const h = bar.high;
    const l = bar.low;
    const o = bar.open;
    const rng = Math.max(h - l, EPS);
    const catr = catrArr[i]!;
    const a10 = atr10[i]!;
    const r14 = rsi14[i]!;
    const e50 = ema50[i]!;
    const e200 = ema200[i]!;
    const e400 = ema400[i]!;

    const ptfEma50 = htfAt(htfTimes, htfEma50, bar.time + barMs, htfMs);

    const ema50SlopeUp = i >= 5 && Number.isFinite(e50) && Number.isFinite(ema50[i - 5]) && e50 > ema50[i - 5]!;
    const ema50SlopeDn = i >= 5 && Number.isFinite(e50) && Number.isFinite(ema50[i - 5]) && e50 < ema50[i - 5]!;
    const e200Up = i >= 15 && Number.isFinite(e200) && Number.isFinite(ema200[i - 15]) && e200 > ema200[i - 15]!;
    const e200Dn = i >= 15 && Number.isFinite(e200) && Number.isFinite(ema200[i - 15]) && e200 < ema200[i - 15]!;

    const upStrong =
      Number.isFinite(catr) &&
      catr > 0 &&
      Number.isFinite(e50) &&
      Number.isFinite(e200) &&
      Number.isFinite(e400) &&
      e50 > e200 + emaSepAtr * catr &&
      e200Up &&
      c > e200 &&
      e200 > e400 &&
      ema50SlopeUp &&
      (!Number.isFinite(ptfEma50) || c >= ptfEma50 - 0.5 * catr);

    const dnStrong =
      Number.isFinite(catr) &&
      catr > 0 &&
      Number.isFinite(e50) &&
      Number.isFinite(e200) &&
      Number.isFinite(e400) &&
      e50 < e200 - emaSepAtr * catr &&
      e200Dn &&
      c < e200 &&
      e200 < e400 &&
      ema50SlopeDn &&
      (!Number.isFinite(ptfEma50) || c <= ptfEma50 + 0.5 * catr);

    lastBias = upStrong ? "LONG" : dnStrong ? "SHORT" : "FLAT";

    const volOk = Number.isFinite(catr) && catr > 0 && Number.isFinite(a10) && a10 >= 0.72 * catr;

    // Cover & Pivot detection
    const third = rng / 3.0;
    const coverHighAt = (eOff: number): [boolean, number, number] => {
      const eIdx = i - eOff;
      if (eIdx < 0 || !Number.isFinite(catrArr[eIdx]) || !Number.isFinite(lo41[eIdx])) return [false, 0, 0];
      const ext = high[eIdx]!;
      const inn = Math.min(open[eIdx]!, close[eIdx]!);
      const legOk = high[eIdx]! - lo41[eIdx]! >= minLegAtr * catrArr[eIdx]!;
      const m = isMasterAt(eIdx, true);
      const longish = cTypeAt(eIdx) >= 2;
      const line = m ? low[eIdx]! : longish ? high[eIdx]! - catrArr[eIdx]! : NaN;
      const ok = Number.isFinite(line) && legOk && c < line && c <= l + third;
      return [ok, ext, inn];
    };

    const coverLowAt = (eOff: number): [boolean, number, number] => {
      const eIdx = i - eOff;
      if (eIdx < 0 || !Number.isFinite(catrArr[eIdx]) || !Number.isFinite(hi41[eIdx])) return [false, 0, 0];
      const ext = low[eIdx]!;
      const inn = Math.max(open[eIdx]!, close[eIdx]!);
      const legOk = hi41[eIdx]! - low[eIdx]! >= minLegAtr * catrArr[eIdx]!;
      const m = isMasterAt(eIdx, false);
      const longish = cTypeAt(eIdx) >= 2;
      const line = m ? high[eIdx]! : longish ? low[eIdx]! + catrArr[eIdx]! : NaN;
      const ok = Number.isFinite(line) && legOk && c > line && c >= h - third;
      return [ok, ext, inn];
    };

    const [cH1, xH1, iH1] = coverHighAt(1);
    const [cH2, xH2, iH2] = coverHighAt(2);
    const [cL1, xL1, iL1] = coverLowAt(1);
    const [cL2, xL2, iL2] = coverLowAt(2);

    let newHighPivot = cH1 || (cH2 && !cH1);
    let newLowPivot = cL1 || (cL2 && !cL1);
    const highExt = cH1 ? xH1 : xH2;
    const highIn = cH1 ? iH1 : iH2;
    const lowExt = cL1 ? xL1 : xL2;
    const lowIn = cL1 ? iL1 : iL2;

    if (newHighPivot && newLowPivot) {
      if (highExt - highIn >= lowIn - lowExt) newLowPivot = false;
      else newHighPivot = false;
    }

    let isRevHigh = false;
    let isRevLow = false;

    if (newHighPivot && Number.isFinite(catr) && catr > 0) {
      for (let idx = resPx.length - 1; idx >= 0; idx--) {
        const px = resPx[idx]!;
        const a = resAtr[idx]!;
        const bk = resBar[idx]!;
        if (Math.abs(highExt - px) <= 0.7 * Math.max(catr, a) && i - bk >= 4) {
          const look = Math.min(300, i - bk);
          let mnL = Infinity;
          let mxC = -Infinity;
          for (let k = Math.max(0, i - look); k <= i; k++) {
            if (low[k]! < mnL) mnL = low[k]!;
            if (close[k]! > mxC) mxC = close[k]!;
          }
          if (px - mnL >= 1.2 * a && !(mxC > px + 0.2 * a)) isRevHigh = true;
          break;
        }
      }
      resPx.push(highExt);
      resAtr.push(catr);
      resBar.push(i);
      if (resPx.length > 40) {
        resPx.shift();
        resAtr.shift();
        resBar.shift();
      }
    }

    if (newLowPivot && Number.isFinite(catr) && catr > 0) {
      for (let idx = supPx.length - 1; idx >= 0; idx--) {
        const px = supPx[idx]!;
        const a = supAtr[idx]!;
        const bk = supBar[idx]!;
        if (Math.abs(lowExt - px) <= 0.7 * Math.max(catr, a) && i - bk >= 4) {
          const look = Math.min(300, i - bk);
          let mxH = -Infinity;
          let mnC = Infinity;
          for (let k = Math.max(0, i - look); k <= i; k++) {
            if (high[k]! > mxH) mxH = high[k]!;
            if (close[k]! < mnC) mnC = close[k]!;
          }
          if (mxH - px >= 1.2 * a && !(mnC < px - 0.2 * a)) isRevLow = true;
          break;
        }
      }
      supPx.push(lowExt);
      supAtr.push(catr);
      supBar.push(i);
      if (supPx.length > 40) {
        supPx.shift();
        supAtr.shift();
        supBar.shift();
      }
    }

    // 1. Active Trade Check
    if (actDir !== 0) {
      const hitSl = actDir === 1 ? l <= actSl : h >= actSl;
      const hitTp = actDir === 1 ? h >= actTp : l <= actTp;
      if (hitSl || hitTp) {
        actDir = 0;
      }
    }

    // 2. Armed Order Evaluation
    if (Number.isFinite(armEntry) && actDir === 0) {
      armAge += 1;
      const inv = armDir === 1 ? l <= armSl : h >= armSl;
      const tag = armDir === 1 ? l <= armEntry : h >= armEntry;
      const missed = armDir === 1 ? h >= armTp : l <= armTp;
      if (inv) {
        armEntry = NaN;
        armDir = 0;
      } else if (tag) {
        lastFill = i;
        actDir = armDir;
        actSl = armSl;
        actTp = armTp;
        if (i >= WARMUP) {
          const side: Side = armDir === 1 ? "long" : "short";
          signals.push({
            barIndex: i,
            barTime: bar.time,
            indicator: "TREX12",
            side,
            entry: armEntry,
            sl: armSl,
            tp: armTp,
            rr: tpR,
            atr: Number.isFinite(armAtr) ? armAtr : catr,
            reason: `TREX 1.2R ${armTag} ${side} limit`,
            cancelOnTp: true,
          });
        }
        armEntry = NaN;
        armDir = 0;
      } else if (missed || armAge >= ftcWait) {
        armEntry = NaN;
        armDir = 0;
      }
    }

    // 3. Arming New Limits
    if (actDir === 0 && volOk && i - lastFill >= cooldownBars) {
      let armedLongNow = false;
      let armedShortNow = false;

      const ftcBullOk = upStrong && Number.isFinite(r14) && r14 < 58;
      const ftcBearOk = dnStrong && Number.isFinite(r14) && r14 > 42;
      const ftcOff = 0.15 * catr;

      // Priority 1: 2nd-Test FTC Limit
      if (isRevLow && ftcBullOk) {
        const sl = lowExt - ftcSlAtr * catr;
        const ftc = Math.max((lowExt + lowIn) * 0.5, lowExt + ftcOff);
        const sd = ftc - sl;
        if (sd >= 0.25 * catr && roomR(1, lowExt, sd) >= minRoomR) {
          armEntry = ftc;
          armSl = sl;
          armTp = ftc + tpR * sd;
          armDir = 1;
          armAge = 0;
          armTag = "FTC";
          armBar = i;
          armAtr = catr;
          armedLongNow = true;
        }
      } else if (isRevHigh && ftcBearOk) {
        const sl = highExt + ftcSlAtr * catr;
        const ftc = Math.min((highExt + highIn) * 0.5, highExt - ftcOff);
        const sd = sl - ftc;
        if (sd >= 0.25 * catr && roomR(-1, highExt, sd) >= minRoomR) {
          armEntry = ftc;
          armSl = sl;
          armTp = ftc - tpR * sd;
          armDir = -1;
          armAge = 0;
          armTag = "FTC";
          armBar = i;
          armAtr = catr;
          armedShortNow = true;
        }
      }

      // Priority 3: MTF Trend Deep Value Pullback Limit + Anti-Panic Spike Guard
      if (!armedLongNow && !armedShortNow && rng <= 2.0 * catr && i >= 1 && Number.isFinite(r14) && Number.isFinite(rsi14[i - 1])) {
        const panicBear = c < o && cTypeAt(i) === 3;
        const panicBull = c > o && cTypeAt(i) === 3;
        if (upStrong && !panicBear && r14 <= pbRsiThresh && rsi14[i - 1]! > pbRsiThresh) {
          const entry = l - pbDipAtr * catr;
          const sl = entry - pbSlAtr * catr;
          const sd = entry - sl;
          armEntry = entry;
          armSl = sl;
          armTp = entry + tpR * sd;
          armDir = 1;
          armAge = 0;
          armTag = "PB";
          armBar = i;
          armAtr = catr;
        } else if (dnStrong && !panicBull && r14 >= 64 && rsi14[i - 1]! < 64) {
          const entry = h + pbDipAtr * catr;
          const sl = entry + pbSlAtr * catr;
          const sd = sl - entry;
          armEntry = entry;
          armSl = sl;
          armTp = entry - tpR * sd;
          armDir = -1;
          armAge = 0;
          armTag = "PB";
          armBar = i;
          armAtr = catr;
        }
      }
    }
  }

  const last = bars[n - 1]!;
  let armedSetup: ArmedSetup | null = null;
  if (n - 1 >= WARMUP && actDir === 0 && armDir !== 0 && armBar >= 0 && Number.isFinite(armEntry)) {
    const side: Side = armDir === 1 ? "long" : "short";
    armedSetup = {
      indicator: "TREX12",
      side,
      entry: armEntry,
      sl: armSl,
      tp: armTp,
      rr: tpR,
      atr: Number.isFinite(armAtr) ? armAtr : catrArr[n - 1]!,
      armAge,
      ftcWait,
      armedBarIndex: armBar,
      armedBarTime: bars[armBar]!.time,
      reason: `TREX 1.2R ${armTag || "PB"} ${side} limit`,
      cancelOnTp: true,
    };
  }

  return {
    signals,
    lastAtr: catrArr[n - 1] ?? NaN,
    lastClose: last.close,
    lastBias,
    armed: armedSetup ? (armedSetup.side === "long" ? "LONG" : "SHORT") : null,
    armedSetup,
    armedSetups: armedSetup ? [armedSetup] : [],
  };
}

export function runTrexEngine(
  bars: Bar[],
  tf: Timeframe,
  name: TrexName,
  htfBars?: Bar[],
  htf2Bars?: Bar[],
  htfMap?: HtfMap,
): EngineResult {
  if (name === "TREX1") return runTrex1(bars, tf, htfBars, htf2Bars, htfMap);
  return runTrex12(bars, tf, htfBars, htf2Bars, htfMap);
}
