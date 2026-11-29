import { atr, customAtr, dmi, ema, htfAtIndex, resample } from "./math.ts";
import {
  HTF2_OF,
  HTF_OF,
  TF_MS,
  WARMUP,
  type ApexName,
  type ArmedSetup,
  type Bar,
  type EngineResult,
  type HtfMap,
  type KlineTf,
  type Side,
  type SidesFilter,
  type Signal,
  type Timeframe,
} from "./types.ts";

function getHtfBars(bars: Bar[], tf: Timeframe, targetTf: KlineTf, htfMap?: HtfMap, directBars?: Bar[]): Bar[] {
  if (directBars && directBars.length > 10) return directBars;
  const fromMap = htfMap?.[targetTf];
  if (fromMap && fromMap.length > 10) return fromMap;
  if (targetTf === tf) return bars;
  return resample(bars, TF_MS[targetTf]);
}

function runApex1(
  bars: Bar[],
  tf: Timeframe,
  htf1Bars?: Bar[],
  htf2Bars?: Bar[],
  htfMap?: HtfMap,
): EngineResult {
  const n = bars.length;
  const high = bars.map((b) => b.high);
  const low = bars.map((b) => b.low);
  const open = bars.map((b) => b.open);
  const close = bars.map((b) => b.close);

  const catr = customAtr(high, low, close);
  const atr14 = atr(high, low, close, 14);
  const atr132 = atr(high, low, close, 132);
  const ema21 = ema(close, 21);
  const ema55 = ema(close, 55);

  const htf1Tf = HTF_OF[tf];
  const htf2Tf = HTF2_OF[tf];
  const htf1 = getHtfBars(bars, tf, htf1Tf, htfMap, htf1Bars);
  const htf2 = getHtfBars(bars, tf, htf2Tf, htfMap, htf2Bars);
  const htf1Times = htf1.map((b) => b.time);
  const htf1Close = htf1.map((b) => b.close);
  const htf1Ema21 = ema(htf1Close, 21);
  const htf2Times = htf2.map((b) => b.time);
  const htf2Close = htf2.map((b) => b.close);
  const htf2Ema21 = ema(htf2Close, 21);

  const barMs = TF_MS[tf];
  const htf1Ms = TF_MS[htf1Tf];
  const htf2Ms = TF_MS[htf2Tf];

  // Auto TF profile (APEX_Limit_1R_Pro.txt)
  const is5m = tf === "5m";
  const is15m = tf === "15m";
  const is1h = tf === "1h";
  const is4h = tf === "4h";

  const sides: SidesFilter = is4h ? "Short" : "Both";
  const rrTarget = is4h ? 1.0 : 1.1;
  const ftcFrac = is4h ? 0.15 : is1h ? 0.25 : is15m ? 0.15 : 0.25;
  const slMult = is4h ? 0.85 : 1.35;
  const dispMin = is4h ? 1.25 : is1h ? 1.3 : is15m ? 1.45 : 1.05;
  const expBars = is4h ? 4 : is1h ? 6 : 4;
  const minStop = is4h ? 0.4 : is1h ? 0.3 : is15m ? 0.18 : 0.35;
  const htfReq = is4h ? 0 : is1h ? 2 : is15m ? 0 : 1;
  const sweepReq = is15m || is5m;
  const stkReq = is15m;
  const maxVr = is5m ? 1.35 : 0.0;
  const awayAtr = is4h ? 1.2 : 1.4;
  const closeTol = is4h ? 0.3 : 0.25;
  const maxLk = is4h ? 250 : 200;
  const legLookback = 40;
  const bandAtr = 0.9;
  const minAgeBars = 4;

  const resPx: number[] = [];
  const resAtr: number[] = [];
  const resBar: number[] = [];
  const supPx: number[] = [];
  const supAtr: number[] = [];
  const supBar: number[] = [];

  let state = 0; // 0=Flat, 1=Pending Limit, 2=Active Trade
  let ordDir = 0;
  let ordLimit = NaN;
  let ordSl = NaN;
  let ordTp = NaN;
  let ordArmBar = -1;
  let ordAtr = NaN;
  let ordReason = "";

  const signals: Signal[] = [];
  let lastBias: "LONG" | "SHORT" | "FLAT" = "FLAT";

  for (let i = 0; i < n; i++) {
    const c = close[i]!;
    const h = high[i]!;
    const l = low[i]!;
    const a = catr[i]!;
    const e21 = ema21[i]!;
    const e55 = ema55[i]!;
    if (Number.isFinite(e21) && Number.isFinite(e55)) {
      lastBias = e21 > e55 && c > e21 ? "LONG" : e21 < e55 && c < e21 ? "SHORT" : "FLAT";
    }

    // Step 1: Active position exit
    if (state === 2) {
      const hitSl = ordDir === 1 ? l <= ordSl : h >= ordSl;
      const hitTp = ordDir === 1 ? h >= ordTp : l <= ordTp;
      if (hitSl || hitTp) {
        state = 0;
        ordDir = 0;
      }
    }
    // Step 2: Check pending resting limit on bars strictly > ordArmBar
    else if (state === 1 && i > ordArmBar) {
      const hitSl = ordDir === 1 ? l <= ordSl : h >= ordSl;
      const hitLim = ordDir === 1 ? l <= ordLimit : h >= ordLimit;
      if (hitLim) {
        if (hitSl) {
          state = 0;
          ordDir = 0;
        } else {
          state = 2;
          signals.push({
            barIndex: i,
            barTime: bars[i]!.time,
            indicator: "APEX1",
            side: ordDir === 1 ? "long" : "short",
            entry: ordLimit,
            sl: ordSl,
            tp: ordTp,
            rr: rrTarget,
            atr: ordAtr,
            reason: ordReason,
            cancelOnTp: false,
          });
        }
      } else if (hitSl || i - ordArmBar >= expBars) {
        state = 0;
        ordDir = 0;
      }
    }

    if (i < WARMUP || i < legLookback + 2 || !Number.isFinite(a) || a <= 0) continue;
    const a1 = catr[i - 1]!;
    if (!Number.isFinite(a1) || a1 <= 0) continue;

    // Step 3: Trigger Candle Classification & FTC Pivot Recognition
    const rng = Math.max(h - l, 1e-10);
    const rng1 = Math.max(high[i - 1]! - low[i - 1]!, 1e-10);
    const r1 = rng1 / Math.max(a1, 1e-10);
    const br1 = Math.abs(close[i - 1]! - open[i - 1]!) / rng1;

    let lo40Prev = Infinity;
    let hi40Prev = -Infinity;
    const start40 = Math.max(0, i - 1 - (legLookback - 1));
    for (let k = start40; k <= i - 1; k++) {
      if (low[k]! < lo40Prev) lo40Prev = low[k]!;
      if (high[k]! > hi40Prev) hi40Prev = high[k]!;
    }

    let isBearRev = false;
    let isBearSwp = false;
    let bearExt = NaN;
    let bearInn = NaN;

    const masterHigh = r1 >= 0.8 && r1 <= 1.2 && close[i - 1]! > open[i - 1]! && br1 >= 0.65;
    const lineHigh = masterHigh ? low[i - 1]! : r1 >= 1.2 ? high[i - 1]! - a1 : NaN;
    if (
      r1 >= 0.8 &&
      Number.isFinite(lineHigh) &&
      high[i - 1]! - lo40Prev >= 1.8 * a1 &&
      c < lineHigh &&
      c <= l + rng * 0.38
    ) {
      const ext = high[i - 1]!;
      const inn = Math.min(open[i - 1]!, close[i - 1]!);
      for (let idx = resPx.length - 1; idx >= 0; idx--) {
        const px = resPx[idx]!;
        const pAtr = resAtr[idx]!;
        const b = resBar[idx]!;
        const age = i - b;
        if (age >= minAgeBars && Math.abs(ext - px) <= bandAtr * Math.max(a, pAtr)) {
          const lk = Math.min(maxLk, age);
          let mnLow = l;
          let mxCls = c;
          for (let m = 0; m <= lk && i - m >= 0; m++) {
            mnLow = Math.min(mnLow, low[i - m]!);
            mxCls = Math.max(mxCls, close[i - m]!);
          }
          if (px - mnLow >= awayAtr * pAtr && mxCls <= px + closeTol * pAtr) {
            isBearRev = true;
            isBearSwp = ext > px && c < px;
            bearExt = ext;
            bearInn = inn;
          }
          break;
        }
      }
      resPx.push(ext);
      resAtr.push(a);
      resBar.push(i);
      if (resPx.length > 60) {
        resPx.shift();
        resAtr.shift();
        resBar.shift();
      }
    }

    let isBullRev = false;
    let isBullSwp = false;
    let bullExt = NaN;
    let bullInn = NaN;

    const masterLow = r1 >= 0.8 && r1 <= 1.2 && close[i - 1]! < open[i - 1]! && br1 >= 0.65;
    const lineLow = masterLow ? high[i - 1]! : r1 >= 1.2 ? low[i - 1]! + a1 : NaN;
    if (
      r1 >= 0.8 &&
      Number.isFinite(lineLow) &&
      hi40Prev - low[i - 1]! >= 1.8 * a1 &&
      c > lineLow &&
      c >= h - rng * 0.38
    ) {
      const ext = low[i - 1]!;
      const inn = Math.max(open[i - 1]!, close[i - 1]!);
      for (let idx = supPx.length - 1; idx >= 0; idx--) {
        const px = supPx[idx]!;
        const pAtr = supAtr[idx]!;
        const b = supBar[idx]!;
        const age = i - b;
        if (age >= minAgeBars && Math.abs(ext - px) <= bandAtr * Math.max(a, pAtr)) {
          const lk = Math.min(maxLk, age);
          let mxHigh = h;
          let mnCls = c;
          for (let m = 0; m <= lk && i - m >= 0; m++) {
            mxHigh = Math.max(mxHigh, high[i - m]!);
            mnCls = Math.min(mnCls, close[i - m]!);
          }
          if (mxHigh - px >= awayAtr * pAtr && mnCls >= px - closeTol * pAtr) {
            isBullRev = true;
            isBullSwp = ext < px && c > px;
            bullExt = ext;
            bullInn = inn;
          }
          break;
        }
      }
      supPx.push(ext);
      supAtr.push(a);
      supBar.push(i);
      if (supPx.length > 60) {
        supPx.shift();
        supAtr.shift();
        supBar.shift();
      }
    }

    const volRatio = atr14[i]! / Math.max(atr132[i]!, 1e-10);
    const vrOk = maxVr <= 0 || (Number.isFinite(volRatio) && volRatio <= maxVr);

    if (state === 0 && vrOk) {
      const barCloseTime = bars[i]!.time + barMs;
      const h1Idx = htfAtIndex(htf1Times, barCloseTime, htf1Ms);
      const h2Idx = htfAtIndex(htf2Times, barCloseTime, htf2Ms);
      const h1C = h1Idx >= 0 ? htf1Close[h1Idx]! : NaN;
      const h1E = h1Idx >= 0 ? htf1Ema21[h1Idx]! : NaN;
      const h2C = h2Idx >= 0 ? htf2Close[h2Idx]! : NaN;
      const h2E = h2Idx >= 0 ? htf2Ema21[h2Idx]! : NaN;

      const h1LongOk = Number.isFinite(h1C) && Number.isFinite(h1E) ? h1C >= h1E : true;
      const h1ShortOk = Number.isFinite(h1C) && Number.isFinite(h1E) ? h1C <= h1E : true;
      const h2LongOk = Number.isFinite(h2C) && Number.isFinite(h2E) ? h2C >= h2E : true;
      const h2ShortOk = Number.isFinite(h2C) && Number.isFinite(h2E) ? h2C <= h2E : true;

      let armShortNow = false;
      const htfS = htfReq === 0 ? true : htfReq === 1 ? h1ShortOk : h1ShortOk && h2ShortOk;
      const stkS = !stkReq || (Number.isFinite(e21) && Number.isFinite(e55) && e21 < e55);
      if (isBearRev && sides !== "Long" && (!sweepReq || isBearSwp) && htfS && stkS) {
        const lim = bearExt - ftcFrac * (bearExt - bearInn);
        const sl = bearExt + slMult * a;
        const sd = sl - lim;
        const disp = lim - c;
        if (sd >= lim * minStop * 0.01 && disp > 0 && disp >= dispMin * sd) {
          armShortNow = true;
          state = 1;
          ordDir = -1;
          ordLimit = lim;
          ordSl = sl;
          ordTp = lim - rrTarget * sd;
          ordArmBar = i;
          ordAtr = a;
          ordReason = isBearSwp ? "APEX1 sweep cover short limit" : "APEX1 2nd-test short limit";
        }
      }

      const htfL = htfReq === 0 ? true : htfReq === 1 ? h1LongOk : h1LongOk && h2LongOk;
      const stkL = !stkReq || (Number.isFinite(e21) && Number.isFinite(e55) && e21 > e55);
      if (!armShortNow && isBullRev && sides !== "Short" && (!sweepReq || isBullSwp) && htfL && stkL) {
        const lim = bullExt + ftcFrac * (bullInn - bullExt);
        const sl = bullExt - slMult * a;
        const sd = lim - sl;
        const disp = c - lim;
        if (sd >= lim * minStop * 0.01 && disp > 0 && disp >= dispMin * sd) {
          state = 1;
          ordDir = 1;
          ordLimit = lim;
          ordSl = sl;
          ordTp = lim + rrTarget * sd;
          ordArmBar = i;
          ordAtr = a;
          ordReason = isBullSwp ? "APEX1 sweep cover long limit" : "APEX1 2nd-test long limit";
        }
      }
    }
  }

  let armedSetup: ArmedSetup | null = null;
  if (state === 1 && ordArmBar >= 0 && Number.isFinite(ordLimit)) {
    const side: Side = ordDir === 1 ? "long" : "short";
    armedSetup = {
      indicator: "APEX1",
      side,
      entry: ordLimit,
      sl: ordSl,
      tp: ordTp,
      rr: rrTarget,
      atr: ordAtr,
      armAge: n - 1 - ordArmBar,
      ftcWait: expBars,
      armedBarIndex: ordArmBar,
      armedBarTime: bars[ordArmBar]!.time,
      reason: ordReason,
      cancelOnTp: false,
    };
  }

  return {
    signals,
    lastAtr: catr[n - 1] ?? 0,
    lastClose: close[n - 1] ?? 0,
    lastBias,
    armed: armedSetup ? (armedSetup.side === "long" ? "LONG" : "SHORT") : null,
    armedSetup,
    armedSetups: armedSetup ? [armedSetup] : [],
  };
}

function runApex15(
  bars: Bar[],
  tf: Timeframe,
  htf1Bars?: Bar[],
  htf2Bars?: Bar[],
  htfMap?: HtfMap,
): EngineResult {
  const n = bars.length;
  const high = bars.map((b) => b.high);
  const low = bars.map((b) => b.low);
  const open = bars.map((b) => b.open);
  const close = bars.map((b) => b.close);

  const catr = customAtr(high, low, close);
  const a3 = atr(high, low, close, 3);
  const a7 = atr(high, low, close, 7);
  const a21 = atr(high, low, close, 21);
  const ema21 = ema(close, 21);
  const ema84 = ema(close, 84);
  const ema200 = ema(close, 200);
  const { pdi, mdi } = dmi(high, low, close, 14, 14);

  const htf1Tf = HTF_OF[tf];
  const htf2Tf = HTF2_OF[tf];
  const htf1 = getHtfBars(bars, tf, htf1Tf, htfMap, htf1Bars);
  const htf2 = getHtfBars(bars, tf, htf2Tf, htfMap, htf2Bars);
  const htf1Times = htf1.map((b) => b.time);
  const htf1Close = htf1.map((b) => b.close);
  const htf1Ema = ema(htf1Close, 21);
  const htf2Times = htf2.map((b) => b.time);
  const htf2Close = htf2.map((b) => b.close);
  const htf2Ema = ema(htf2Close, 21);

  const barMs = TF_MS[tf];
  const htf1Ms = TF_MS[htf1Tf];
  const htf2Ms = TF_MS[htf2Tf];

  // Auto-calibrated profiles (TRex_APEX_Limit_R1.5_v2.txt)
  const rr = 1.5;
  const ftcMinAtr = 0.05;
  const minLegAtr = 1.8;
  const bandAtr = 0.85;
  const minAwayAtr = 1.5;
  const minTests = 1;
  const legLookback = 40;
  const coverMax = 2;
  const needThird = true;
  const useLongbar = true;
  const allowLongShdw = true;
  const longShdwMin = 0.5;
  const cooldownBars = 2;

  const is5m = tf === "5m";
  const is15m = tf === "15m";
  const is1h = tf === "1h";

  const sides: SidesFilter = "Both";
  const useHtf = true;
  const useHtf2 = is15m || !is5m && !is1h; // 15m and 4h
  const useEma84 = !is5m;
  const emaStack = is15m || (!is5m && !is1h);
  const requireDI = is15m;
  const a21Cap = !is5m && !is15m && !is1h ? 1.15 : 0.0;
  const sweepMode = is5m || is1h ? "swept_wick" : "tested";
  const ftcFrac = is5m || is15m ? 0.0 : is1h ? 0.5 : 0.25;
  const slAtrMult = is5m ? 0.5 : is15m ? 1.2 : is1h ? 0.8 : 0.6;
  const minStopPct = is5m ? 0.7 : is15m ? 0.45 : is1h ? 1.0 : 0.5;
  const widenStop = is5m;
  const ftcWait = is1h ? 12 : 6;
  const minRoomR = is5m || is15m || is1h ? 1.8 : 1.5;

  function cTypeAt(idx: number): number {
    if (idx < 0 || idx >= n) return 0;
    const a = catr[idx]!;
    if (!Number.isFinite(a) || a <= 0) return 0;
    const r = Math.max(high[idx]! - low[idx]!, 1e-10) / a;
    return r < 0.8 ? 0 : r <= 1.2 ? 1 : r <= 2.5 ? 2 : 3;
  }

  function lastThird(i: number, bearish: boolean): boolean {
    const rng = Math.max(high[i]! - low[i]!, 1e-10);
    const third = rng / 3.0;
    return bearish ? close[i]! <= low[i]! + third : close[i]! >= high[i]! - third;
  }

  function originLowIdx(eIdx: number): number {
    let mn = low[eIdx]!;
    let idx = eIdx;
    const lim = Math.max(0, eIdx - legLookback);
    for (let k = eIdx; k >= lim; k--) {
      if (low[k]! < mn) {
        mn = low[k]!;
        idx = k;
      }
    }
    return idx;
  }

  function originHighIdx(eIdx: number): number {
    let mx = high[eIdx]!;
    let idx = eIdx;
    const lim = Math.max(0, eIdx - legLookback);
    for (let k = eIdx; k >= lim; k--) {
      if (high[k]! > mx) {
        mx = high[k]!;
        idx = k;
      }
    }
    return idx;
  }

  function moveOkUp(eIdx: number): boolean {
    const orig = originLowIdx(eIdx);
    const a = catr[eIdx]!;
    return Number.isFinite(a) && high[eIdx]! - low[orig]! >= minLegAtr * a;
  }

  function moveOkDn(eIdx: number): boolean {
    const orig = originHighIdx(eIdx);
    const a = catr[eIdx]!;
    return Number.isFinite(a) && high[orig]! - low[eIdx]! >= minLegAtr * a;
  }

  function coverHighAt(i: number, off: number): [boolean, number, number] {
    const eIdx = i - off;
    if (eIdx < 0) return [false, 0, 0];
    const extreme = high[eIdx]!;
    const inner = Math.min(open[eIdx]!, close[eIdx]!);
    const ct = cTypeAt(eIdx);
    const isBullC1 = ct === 1 && close[eIdx]! > open[eIdx]!;
    const longish = useLongbar && ct >= 2;
    const a = catr[eIdx]!;
    const line = isBullC1 ? low[eIdx]! : longish && Number.isFinite(a) ? high[eIdx]! - a : NaN;
    const ok = Number.isFinite(line) && (isBullC1 || longish) && close[i]! < line && moveOkUp(eIdx);
    return [ok, extreme, inner];
  }

  function coverLowAt(i: number, off: number): [boolean, number, number] {
    const eIdx = i - off;
    if (eIdx < 0) return [false, 0, 0];
    const extreme = low[eIdx]!;
    const inner = Math.max(open[eIdx]!, close[eIdx]!);
    const ct = cTypeAt(eIdx);
    const isBearC1 = ct === 1 && close[eIdx]! < open[eIdx]!;
    const longish = useLongbar && ct >= 2;
    const a = catr[eIdx]!;
    const line = isBearC1 ? high[eIdx]! : longish && Number.isFinite(a) ? low[eIdx]! + a : NaN;
    const ok = Number.isFinite(line) && (isBearC1 || longish) && close[i]! > line && moveOkDn(eIdx);
    return [ok, extreme, inner];
  }

  const resPx: number[] = [];
  const resAtr: number[] = [];
  const resBar: number[] = [];
  const supPx: number[] = [];
  const supAtr: number[] = [];
  const supBar: number[] = [];

  function lowestSince(i: number, len: number): number {
    let mn = low[i]!;
    const lim = Math.max(0, i - len);
    for (let k = i; k >= lim; k--) mn = Math.min(mn, low[k]!);
    return mn;
  }
  function highestSince(i: number, len: number): number {
    let mx = high[i]!;
    const lim = Math.max(0, i - len);
    for (let k = i; k >= lim; k--) mx = Math.max(mx, high[k]!);
    return mx;
  }
  function highestCloseSince(i: number, len: number): number {
    let mx = close[i]!;
    const lim = Math.max(0, i - len);
    for (let k = i; k >= lim; k--) mx = Math.max(mx, close[k]!);
    return mx;
  }
  function lowestCloseSince(i: number, len: number): number {
    let mn = close[i]!;
    const lim = Math.max(0, i - len);
    for (let k = i; k >= lim; k--) mn = Math.min(mn, close[k]!);
    return mn;
  }

  function roomR(dir: number, extreme: number, slDist: number): number {
    if (slDist <= 0) return 0;
    if (dir === 1) {
      let best = Infinity;
      for (const px of resPx) {
        if (px > extreme && px < best) best = px;
      }
      return best < Infinity ? (best - extreme) / slDist : 99;
    }
    let best = -Infinity;
    for (const px of supPx) {
      if (px < extreme && px > best) best = px;
    }
    return best > -Infinity ? (extreme - best) / slDist : 99;
  }

  let posDir = 0;
  let posSl = NaN;
  let posTp = NaN;
  let armFtc = NaN;
  let armSl = NaN;
  let armTp = NaN;
  let armDir = 0;
  let armAge = 0;
  let armBar = -1;
  let armAtr = NaN;
  let armReason = "";
  let lastFill = -9999;

  const signals: Signal[] = [];
  let lastBias: "LONG" | "SHORT" | "FLAT" = "FLAT";

  for (let i = 0; i < n; i++) {
    const c = close[i]!;
    const h = high[i]!;
    const l = low[i]!;
    const o = open[i]!;
    const a = catr[i]!;

    if (Number.isFinite(ema21[i]) && Number.isFinite(ema84[i])) {
      lastBias = ema21[i]! > ema84[i]! && c > ema84[i]! ? "LONG" : ema21[i]! < ema84[i]! && c < ema84[i]! ? "SHORT" : "FLAT";
    }

    // Step 1: Manage Active Simulated Position
    if (posDir !== 0) {
      const hitSl = posDir === 1 ? l <= posSl : h >= posSl;
      const hitTp = posDir === 1 ? h >= posTp : l <= posTp;
      if (hitSl || hitTp) {
        posDir = 0;
        posSl = NaN;
        posTp = NaN;
        lastFill = i;
      }
    }

    // Step 2: Check Existing Resting Limit Order BEFORE Arming New Signals
    if (Number.isFinite(armFtc) && posDir === 0) {
      armAge += 1;
      const inv = armDir === 1 ? l <= armSl : h >= armSl;
      const ranTp = armDir === 1 ? h >= armTp && l > armFtc : l <= armTp && h < armFtc;
      const tag = armDir === 1 ? l <= armFtc : h >= armFtc;
      if (inv && !tag) {
        armFtc = NaN;
        armDir = 0;
      } else if (ranTp && !tag) {
        armFtc = NaN;
        armDir = 0;
      } else if (tag) {
        if (inv) {
          lastFill = i;
        } else {
          posDir = armDir;
          posSl = armSl;
          posTp = armTp;
          lastFill = i;
          signals.push({
            barIndex: i,
            barTime: bars[i]!.time,
            indicator: "APEX15",
            side: armDir === 1 ? "long" : "short",
            entry: armFtc,
            sl: armSl,
            tp: armTp,
            rr,
            atr: armAtr,
            reason: armReason,
            cancelOnTp: true,
          });
        }
        armFtc = NaN;
        armDir = 0;
      } else if (armAge >= ftcWait) {
        armFtc = NaN;
        armDir = 0;
      }
    }

    if (i < WARMUP || i < legLookback + 2 || !Number.isFinite(a) || a <= 0) continue;

    // Step 3: Detect New Reversal Pivot
    const [cH1, xH1, iH1] = coverHighAt(i, 1);
    const [cH2, xH2, iH2] = coverHighAt(i, 2);
    const [cL1, xL1, iL1] = coverLowAt(i, 1);
    const [cL2, xL2, iL2] = coverLowAt(i, 2);

    const rng = Math.max(h - l, 1e-10);
    const upW = h - Math.max(o, c);
    const dnW = Math.min(o, c) - l;
    const lsH = allowLongShdw && rng >= 0.8 * a && upW / rng >= longShdwMin && lastThird(i, true) && moveOkUp(i);
    const lsL = allowLongShdw && rng >= 0.8 * a && dnW / rng >= longShdwMin && lastThird(i, false) && moveOkDn(i);

    const newHighPivot = cH1 || (coverMax >= 2 && cH2 && !cH1) || lsH;
    const newLowPivot = cL1 || (coverMax >= 2 && cL2 && !cL1) || lsL;
    const highExt = cH1 ? xH1 : cH2 ? xH2 : h;
    const highIn = cH1 ? iH1 : cH2 ? iH2 : Math.max(o, c);
    const lowExt = cL1 ? xL1 : cL2 ? xL2 : l;
    const lowIn = cL1 ? iL1 : cL2 ? iL2 : Math.min(o, c);

    let isRevHigh = false;
    let isRevLow = false;

    if (newHighPivot) {
      let firstAway = 0;
      let firstBroken = true;
      let sweptWick = false;
      let firstA = 0;
      let matches = 0;
      let got = false;
      for (let j = resPx.length - 1; j >= 0; j--) {
        const px = resPx[j]!;
        const pa = resAtr[j]!;
        const pb = resBar[j]!;
        const age = i - pb;
        if (Math.abs(highExt - px) <= bandAtr * Math.max(a, pa) && age >= 4) {
          matches += 1;
          if (!got) {
            const look = Math.min(300, age);
            firstAway = px - lowestSince(i, look);
            firstBroken = highestCloseSince(i, look) > px + 0.2 * pa;
            sweptWick = !firstBroken && highExt > px && c <= px;
            firstA = pa;
            got = true;
          }
        }
      }
      if (got && firstAway >= minAwayAtr * firstA && !firstBroken && matches >= minTests) {
        if (sweepMode === "tested") isRevHigh = true;
        else if (sweepMode === "swept_wick" && sweptWick) isRevHigh = true;
      }
      resPx.push(highExt);
      resAtr.push(a);
      resBar.push(i);
      if (resPx.length > 40) {
        resPx.shift();
        resAtr.shift();
        resBar.shift();
      }
    }

    if (newLowPivot) {
      let firstAway = 0;
      let firstBroken = true;
      let sweptWick = false;
      let firstA = 0;
      let matches = 0;
      let got = false;
      for (let j = supPx.length - 1; j >= 0; j--) {
        const px = supPx[j]!;
        const pa = supAtr[j]!;
        const pb = supBar[j]!;
        const age = i - pb;
        if (Math.abs(lowExt - px) <= bandAtr * Math.max(a, pa) && age >= 4) {
          matches += 1;
          if (!got) {
            const look = Math.min(300, age);
            firstAway = highestSince(i, look) - px;
            firstBroken = lowestCloseSince(i, look) < px - 0.2 * pa;
            sweptWick = !firstBroken && lowExt < px && c >= px;
            firstA = pa;
            got = true;
          }
        }
      }
      if (got && firstAway >= minAwayAtr * firstA && !firstBroken && matches >= minTests) {
        if (sweepMode === "tested") isRevLow = true;
        else if (sweepMode === "swept_wick" && sweptWick) isRevLow = true;
      }
      supPx.push(lowExt);
      supAtr.push(a);
      supBar.push(i);
      if (supPx.length > 40) {
        supPx.shift();
        supAtr.shift();
        supBar.shift();
      }
    }

    const barCloseTime = bars[i]!.time + barMs;
    const h1Idx = htfAtIndex(htf1Times, barCloseTime, htf1Ms);
    const h2Idx = htfAtIndex(htf2Times, barCloseTime, htf2Ms);
    const hClose = h1Idx >= 0 ? htf1Close[h1Idx]! : NaN;
    const hEma = h1Idx >= 0 ? htf1Ema[h1Idx]! : NaN;
    const h2Close = h2Idx >= 0 ? htf2Close[h2Idx]! : NaN;
    const h2Ema = h2Idx >= 0 ? htf2Ema[h2Idx]! : NaN;

    const htfLongOk = !useHtf || !Number.isFinite(hEma) || hClose >= hEma * 0.997;
    const htfShortOk = !useHtf || !Number.isFinite(hEma) || hClose <= hEma * 1.003;
    const htf2LongOk = !useHtf2 || !Number.isFinite(h2Ema) || h2Close >= h2Ema;
    const htf2ShortOk = !useHtf2 || !Number.isFinite(h2Ema) || h2Close <= h2Ema;
    const regimeLong = !useEma84 || !Number.isFinite(ema84[i]) || c >= ema84[i]!;
    const regimeShort = !useEma84 || !Number.isFinite(ema84[i]) || c <= ema84[i]!;
    const stackUp =
      !emaStack ||
      (Number.isFinite(ema21[i]) &&
        Number.isFinite(ema84[i]) &&
        Number.isFinite(ema200[i]) &&
        ema21[i]! > ema84[i]! &&
        c > ema84[i]! &&
        c > ema200[i]!);
    const stackDown =
      !emaStack ||
      (Number.isFinite(ema21[i]) &&
        Number.isFinite(ema84[i]) &&
        Number.isFinite(ema200[i]) &&
        ema21[i]! < ema84[i]! &&
        c < ema84[i]! &&
        c < ema200[i]!);
    const diLong = !requireDI || pdi[i]! > mdi[i]!;
    const diShort = !requireDI || mdi[i]! > pdi[i]!;
    const a21atr = (a3[i]! * 21 + a7[i]! * 7 + a21[i]! * 3) / 31;
    const a21Ok = a21Cap <= 0 || (Number.isFinite(a21atr) && a21atr <= a21Cap * a);

    const tryArm = (dir: number, extreme: number, inner: number): { ok: boolean; ftc: number; sl: number; tp: number } => {
      const thirdOk = !needThird || lastThird(i, dir === -1);
      if (!thirdOk || Number.isFinite(armFtc) || posDir !== 0 || !a21Ok || i - lastFill < cooldownBars) {
        return { ok: false, ftc: NaN, sl: NaN, tp: NaN };
      }
      const slBuf = slAtrMult * a;
      let sl = dir === 1 ? extreme - slBuf : extreme + slBuf;
      let ftc = dir === 1 ? extreme + ftcFrac * (inner - extreme) : extreme - ftcFrac * (extreme - inner);
      ftc = dir === 1 ? Math.max(ftc, extreme + ftcMinAtr * a) : Math.min(ftc, extreme - ftcMinAtr * a);
      if (dir === 1 && ftc >= c) ftc = c - 0.1 * a;
      if (dir === -1 && ftc <= c) ftc = c + 0.1 * a;
      const geomOk = dir === 1 ? ftc > sl : ftc < sl;
      if (!geomOk) return { ok: false, ftc: NaN, sl: NaN, tp: NaN };
      let slDist = Math.abs(ftc - sl);
      const minDist = ftc * minStopPct * 0.01;
      if (slDist < minDist) {
        if (widenStop) {
          slDist = minDist;
          sl = dir === 1 ? ftc - slDist : ftc + slDist;
        } else {
          return { ok: false, ftc: NaN, sl: NaN, tp: NaN };
        }
      }
      const rm = roomR(dir, extreme, slDist);
      if (rm >= minRoomR) {
        const tp = dir === 1 ? ftc + rr * slDist : ftc - rr * slDist;
        return { ok: true, ftc, sl, tp };
      }
      return { ok: false, ftc: NaN, sl: NaN, tp: NaN };
    };

    if (isRevHigh && htfShortOk && htf2ShortOk && regimeShort && stackDown && diShort && sides !== "Long") {
      const res = tryArm(-1, highExt, highIn);
      if (res.ok) {
        armFtc = res.ftc;
        armSl = res.sl;
        armTp = res.tp;
        armDir = -1;
        armAge = 0;
        armBar = i;
        armAtr = a;
        armReason = `APEX15 ${sweepMode} short limit`;
      }
    }

    if (isRevLow && htfLongOk && htf2LongOk && regimeLong && stackUp && diLong && sides !== "Short") {
      const res = tryArm(1, lowExt, lowIn);
      if (res.ok) {
        armFtc = res.ftc;
        armSl = res.sl;
        armTp = res.tp;
        armDir = 1;
        armAge = 0;
        armBar = i;
        armAtr = a;
        armReason = `APEX15 ${sweepMode} long limit`;
      }
    }
  }

  let armedSetup: ArmedSetup | null = null;
  if (Number.isFinite(armFtc) && armBar >= 0 && armDir !== 0) {
    armedSetup = {
      indicator: "APEX15",
      side: armDir === 1 ? "long" : "short",
      entry: armFtc,
      sl: armSl,
      tp: armTp,
      rr,
      atr: armAtr,
      armAge,
      ftcWait,
      armedBarIndex: armBar,
      armedBarTime: bars[armBar]!.time,
      reason: armReason,
      cancelOnTp: true,
    };
  }

  return {
    signals,
    lastAtr: catr[n - 1] ?? 0,
    lastClose: close[n - 1] ?? 0,
    lastBias,
    armed: armedSetup ? (armedSetup.side === "long" ? "LONG" : "SHORT") : null,
    armedSetup,
    armedSetups: armedSetup ? [armedSetup] : [],
  };
}

function runApex2(
  bars: Bar[],
  tf: Timeframe,
  htf1Bars?: Bar[],
  htf2Bars?: Bar[],
  htfMap?: HtfMap,
): EngineResult {
  const n = bars.length;
  const high = bars.map((b) => b.high);
  const low = bars.map((b) => b.low);
  const open = bars.map((b) => b.open);
  const close = bars.map((b) => b.close);

  const catr = customAtr(high, low, close);
  const ema21 = ema(close, 21);
  const ema84 = ema(close, 84);
  const ema200 = ema(close, 200);
  const { pdi, mdi, adx } = dmi(high, low, close, 14, 14);

  const htf1Tf = HTF_OF[tf];
  const htf2Tf = HTF2_OF[tf];
  const htf1 = getHtfBars(bars, tf, htf1Tf, htfMap, htf1Bars);
  const htf2 = getHtfBars(bars, tf, htf2Tf, htfMap, htf2Bars);
  const h1Times = htf1.map((b) => b.time);
  const h1Close = htf1.map((b) => b.close);
  const h1Ema21 = ema(h1Close, 21);
  const h1Ema84 = ema(h1Close, 84);
  const h2Times = htf2.map((b) => b.time);
  const h2Close = htf2.map((b) => b.close);
  const h2Ema21 = ema(h2Close, 21);
  const h2Ema84 = ema(h2Close, 84);

  const barMs = TF_MS[tf];
  const h1Ms = TF_MS[htf1Tf];
  const h2Ms = TF_MS[htf2Tf];

  // Auto-profile parameters (APEX_Limit_Pro_v5.txt)
  const is5m = tf === "5m";
  const is15m = tf === "15m";
  const is1h = tf === "1h";

  const sides: SidesFilter = is5m ? "Short" : is15m ? "Long" : is1h ? "Long" : "Both";
  const rr = is5m ? 2.2 : 2.0;
  const ftcFrac = is5m || is15m || is1h ? 0.15 : 0.35;
  const slAtrMult = is15m ? 0.35 : 0.2;
  const minStopPct = is5m ? 0.15 : is15m ? 0.35 : is1h ? 0.35 : 0.5;
  const minLegAtr = is5m || is15m || is1h ? 2.6 : 2.2;
  const bandAtr = is5m ? 0.75 : 0.85;
  const minAwayAtr = is5m ? 1.5 : 1.0;
  const minTests = is5m || is1h ? 2 : 1;
  const minRoomR = 1.8;
  const adxMin = is5m ? 0.0 : 18.0;
  const htfStack = is5m || is15m;
  const emaStack = is1h || !(is5m || is15m);
  const requireDI = true;
  const cancelFR = is5m;
  const allowSC = !is15m;
  const allowC2 = !is15m;
  const legLookback = 40;
  const cooldownBars = 3;
  const ftcWaitBars = 12;

  function cTypeAt(idx: number): number {
    if (idx < 0 || idx >= n) return 0;
    const a = Math.max(catr[idx]!, 1e-10);
    const r = Math.max(high[idx]! - low[idx]!, 1e-10) / a;
    return r < 0.8 ? 0 : r <= 1.2 ? 1 : r <= 2.5 ? 2 : 3;
  }

  function lastThird(i: number, bearish: boolean): boolean {
    const rng = Math.max(high[i]! - low[i]!, 1e-10);
    const third = rng / 3.0;
    return bearish ? close[i]! <= low[i]! + third : close[i]! >= high[i]! - third;
  }

  function threeMasters(fromIdx: number, toIdx: number, wantHigh: boolean): boolean {
    let run = 0;
    let lastExt = wantHigh ? -Infinity : Infinity;
    for (let k = fromIdx; k <= toIdx; k++) {
      if (k < 0) continue;
      const rngI = Math.max(high[k]! - low[k]!, 1e-10);
      const brI = Math.abs(close[k]! - open[k]!) / rngI;
      const shI = Math.max(high[k]! - Math.max(close[k]!, open[k]!), Math.min(close[k]!, open[k]!) - low[k]!) / rngI;
      const m = cTypeAt(k) === 1 && (brI >= 0.8 || shI >= 0.8);
      const dirOk = wantHigh ? close[k]! > open[k]! : close[k]! < open[k]!;
      if (m && dirOk) {
        const ext = wantHigh ? high[k]! : low[k]!;
        if (wantHigh) {
          if (ext > lastExt) {
            run += 1;
            lastExt = ext;
          } else {
            run = 1;
            lastExt = Math.max(lastExt, ext);
          }
        } else {
          if (ext < lastExt) {
            run += 1;
            lastExt = ext;
          } else {
            run = 1;
            lastExt = Math.min(lastExt, ext);
          }
        }
        if (run >= 3) return true;
      } else {
        run = 0;
      }
    }
    return false;
  }

  function originLowIdx(eIdx: number): number {
    let mn = low[eIdx]!;
    let idx = eIdx;
    const lim = Math.max(0, eIdx - legLookback);
    for (let k = eIdx; k >= lim; k--) {
      if (low[k]! < mn) {
        mn = low[k]!;
        idx = k;
      }
    }
    return idx;
  }

  function originHighIdx(eIdx: number): number {
    let mx = high[eIdx]!;
    let idx = eIdx;
    const lim = Math.max(0, eIdx - legLookback);
    for (let k = eIdx; k >= lim; k--) {
      if (high[k]! > mx) {
        mx = high[k]!;
        idx = k;
      }
    }
    return idx;
  }

  function moveOkUp(eIdx: number): boolean {
    const orig = originLowIdx(eIdx);
    const a = catr[eIdx]!;
    return (Number.isFinite(a) && high[eIdx]! - low[orig]! >= minLegAtr * a) || threeMasters(orig, eIdx, true);
  }

  function moveOkDn(eIdx: number): boolean {
    const orig = originHighIdx(eIdx);
    const a = catr[eIdx]!;
    return (Number.isFinite(a) && high[orig]! - low[eIdx]! >= minLegAtr * a) || threeMasters(orig, eIdx, false);
  }

  function coverHighAt(i: number, off: number): [boolean, number, number] {
    const eIdx = i - off;
    if (eIdx < 0) return [false, 0, 0];
    const extreme = high[eIdx]!;
    const inner = Math.min(open[eIdx]!, close[eIdx]!);
    const rngE = Math.max(high[eIdx]! - low[eIdx]!, 1e-10);
    const shE =
      Math.max(high[eIdx]! - Math.max(close[eIdx]!, open[eIdx]!), Math.min(close[eIdx]!, open[eIdx]!) - low[eIdx]!) /
      rngE;
    const master =
      cTypeAt(eIdx) === 1 &&
      close[eIdx]! > open[eIdx]! &&
      (Math.abs(close[eIdx]! - open[eIdx]!) / rngE >= 0.8 || shE >= 0.8);
    const longish = cTypeAt(eIdx) >= 2;
    const ln = master ? low[eIdx]! : longish ? high[eIdx]! - catr[eIdx]! : NaN;
    const ok = Number.isFinite(ln) && moveOkUp(eIdx) && close[i]! < ln && lastThird(i, true);
    return [ok, extreme, inner];
  }

  function coverLowAt(i: number, off: number): [boolean, number, number] {
    const eIdx = i - off;
    if (eIdx < 0) return [false, 0, 0];
    const extreme = low[eIdx]!;
    const inner = Math.max(open[eIdx]!, close[eIdx]!);
    const rngE = Math.max(high[eIdx]! - low[eIdx]!, 1e-10);
    const shE =
      Math.max(high[eIdx]! - Math.max(close[eIdx]!, open[eIdx]!), Math.min(close[eIdx]!, open[eIdx]!) - low[eIdx]!) /
      rngE;
    const master =
      cTypeAt(eIdx) === 1 &&
      close[eIdx]! < open[eIdx]! &&
      (Math.abs(close[eIdx]! - open[eIdx]!) / rngE >= 0.8 || shE >= 0.8);
    const longish = cTypeAt(eIdx) >= 2;
    const ln = master ? high[eIdx]! : longish ? low[eIdx]! + catr[eIdx]! : NaN;
    const ok = Number.isFinite(ln) && moveOkDn(eIdx) && close[i]! > ln && lastThird(i, false);
    return [ok, extreme, inner];
  }

  const resPx: number[] = [];
  const resAtr: number[] = [];
  const resBar: number[] = [];
  const supPx: number[] = [];
  const supAtr: number[] = [];
  const supBar: number[] = [];

  function lowestSince(i: number, len: number): number {
    let mn = low[i]!;
    const lim = Math.max(0, i - len);
    for (let k = i; k >= lim; k--) mn = Math.min(mn, low[k]!);
    return mn;
  }
  function highestSince(i: number, len: number): number {
    let mx = high[i]!;
    const lim = Math.max(0, i - len);
    for (let k = i; k >= lim; k--) mx = Math.max(mx, high[k]!);
    return mx;
  }
  function highestCloseSince(i: number, len: number): number {
    let mx = close[i]!;
    const lim = Math.max(0, i - len);
    for (let k = i; k >= lim; k--) mx = Math.max(mx, close[k]!);
    return mx;
  }
  function lowestCloseSince(i: number, len: number): number {
    let mn = close[i]!;
    const lim = Math.max(0, i - len);
    for (let k = i; k >= lim; k--) mn = Math.min(mn, close[k]!);
    return mn;
  }

  function roomR(dir: number, extreme: number, slDist: number): number {
    if (slDist <= 0) return 0;
    if (dir === 1) {
      let best = Infinity;
      for (const px of resPx) {
        if (px > extreme && px < best) best = px;
      }
      return best < Infinity ? (best - extreme) / slDist : 99;
    }
    let best = -Infinity;
    for (const px of supPx) {
      if (px < extreme && px > best) best = px;
    }
    return best > -Infinity ? (extreme - best) / slDist : 99;
  }

  let inTrade = false;
  let trDir = 0;
  let trSl = NaN;
  let trTp = NaN;
  let lastFill = -9999;

  let armFtc = NaN;
  let armSl = NaN;
  let armTp = NaN;
  let armDir = 0;
  let armAge = 0;
  let armBar = -1;
  let armAtr = NaN;
  let armReason = "";

  const signals: Signal[] = [];
  let lastBias: "LONG" | "SHORT" | "FLAT" = "FLAT";

  for (let i = 0; i < n; i++) {
    const c = close[i]!;
    const h = high[i]!;
    const l = low[i]!;
    const o = open[i]!;
    const a = catr[i]!;

    if (Number.isFinite(ema21[i]) && Number.isFinite(ema84[i])) {
      lastBias = ema21[i]! > ema84[i]! && c > ema84[i]! ? "LONG" : ema21[i]! < ema84[i]! && c < ema84[i]! ? "SHORT" : "FLAT";
    }

    let tradeClosedThisBar = false;
    if (inTrade) {
      const hitSl = trDir === 1 ? l <= trSl : h >= trSl;
      const hitTp = trDir === 1 ? h >= trTp : l <= trTp;
      if (hitSl || hitTp) {
        inTrade = false;
        trDir = 0;
        tradeClosedThisBar = true;
      }
    }

    let armedLongNow = false;
    let armedShortNow = false;

    if (i >= WARMUP && i >= legLookback + 2 && Number.isFinite(a) && a > 0) {
      const rng = Math.max(h - l, 1e-10);
      const upSh = h - Math.max(c, o);
      const dnSh = Math.min(c, o) - l;

      const [cH1, xH1, iH1] = coverHighAt(i, 1);
      const [cH2r, xH2, iH2] = coverHighAt(i, 2);
      const [cL1, xL1, iL1] = coverLowAt(i, 1);
      const [cL2r, xL2, iL2] = coverLowAt(i, 2);

      const cH2 = allowC2 && !cH1 && cH2r;
      const cL2 = allowC2 && !cL1 && cL2r;
      const scH = allowSC && !cH1 && !cH2 && cTypeAt(i) >= 1 && upSh / rng >= 0.55 && c <= o && lastThird(i, true) && moveOkUp(i);
      const scL = allowSC && !cL1 && !cL2 && cTypeAt(i) >= 1 && dnSh / rng >= 0.55 && c >= o && lastThird(i, false) && moveOkDn(i);

      let newHighPivot = cH1 || cH2 || scH;
      let newLowPivot = cL1 || cL2 || scL;
      const highExt = cH1 ? xH1 : cH2 ? xH2 : h;
      const highIn = cH1 ? iH1 : cH2 ? iH2 : o;
      const lowExt = cL1 ? xL1 : cL2 ? xL2 : l;
      const lowIn = cL1 ? iL1 : cL2 ? iL2 : o;

      if (newHighPivot && newLowPivot) {
        if (highExt - highIn >= lowIn - lowExt) newLowPivot = false;
        else newHighPivot = false;
      }

      let isReversalHigh = false;
      let isReversalLow = false;

      if (newHighPivot) {
        let firstAway = 0;
        let firstBroken = true;
        let firstA = 0;
        let got = false;
        let matches = 0;
        for (let k = resPx.length - 1; k >= 0; k--) {
          const px = resPx[k]!;
          const pa = resAtr[k]!;
          const pb = resBar[k]!;
          const age = i - pb;
          if (Math.abs(highExt - px) <= bandAtr * Math.max(a, pa) && age >= 4) {
            matches += 1;
            if (!got) {
              const look = Math.min(300, age);
              firstAway = px - lowestSince(i, look);
              firstBroken = highestCloseSince(i, look) > px + 0.2 * pa;
              firstA = pa;
              got = true;
            }
          }
        }
        if (got && !firstBroken && firstAway >= minAwayAtr * firstA && matches >= minTests) {
          isReversalHigh = true;
        }
        resPx.push(highExt);
        resAtr.push(a);
        resBar.push(i);
        if (resPx.length > 60) {
          resPx.shift();
          resAtr.shift();
          resBar.shift();
        }
      }

      if (newLowPivot) {
        let firstAway = 0;
        let firstBroken = true;
        let firstA = 0;
        let got = false;
        let matches = 0;
        for (let k = supPx.length - 1; k >= 0; k--) {
          const px = supPx[k]!;
          const pa = supAtr[k]!;
          const pb = supBar[k]!;
          const age = i - pb;
          if (Math.abs(lowExt - px) <= bandAtr * Math.max(a, pa) && age >= 4) {
            matches += 1;
            if (!got) {
              const look = Math.min(300, age);
              firstAway = highestSince(i, look) - px;
              firstBroken = lowestCloseSince(i, look) < px - 0.2 * pa;
              firstA = pa;
              got = true;
            }
          }
        }
        if (got && !firstBroken && firstAway >= minAwayAtr * firstA && matches >= minTests) {
          isReversalLow = true;
        }
        supPx.push(lowExt);
        supAtr.push(a);
        supBar.push(i);
        if (supPx.length > 60) {
          supPx.shift();
          supAtr.shift();
          supBar.shift();
        }
      }

      const barCloseTime = bars[i]!.time + barMs;
      const h1Idx = htfAtIndex(h1Times, barCloseTime, h1Ms);
      const h2Idx = htfAtIndex(h2Times, barCloseTime, h2Ms);
      const hClose = h1Idx >= 0 ? h1Close[h1Idx]! : NaN;
      const hEma21Val = h1Idx >= 0 ? h1Ema21[h1Idx]! : NaN;
      const hEma84Val = h1Idx >= 0 ? h1Ema84[h1Idx]! : NaN;
      const h2CloseVal = h2Idx >= 0 ? h2Close[h2Idx]! : NaN;
      const h2Ema21Val = h2Idx >= 0 ? h2Ema21[h2Idx]! : NaN;
      const h2Ema84Val = h2Idx >= 0 ? h2Ema84[h2Idx]! : NaN;

      const htfLongOk =
        (!Number.isFinite(hEma21Val) || hClose >= hEma21Val) && (!Number.isFinite(h2Ema21Val) || h2CloseVal >= h2Ema21Val);
      const htfShortOk =
        (!Number.isFinite(hEma21Val) || hClose <= hEma21Val) && (!Number.isFinite(h2Ema21Val) || h2CloseVal <= h2Ema21Val);
      const htfStLong =
        !htfStack ||
        ((!Number.isFinite(hEma84Val) || hEma21Val > hEma84Val) &&
          (!Number.isFinite(h2Ema84Val) || h2Ema21Val > h2Ema84Val));
      const htfStShort =
        !htfStack ||
        ((!Number.isFinite(hEma84Val) || hEma21Val < hEma84Val) &&
          (!Number.isFinite(h2Ema84Val) || h2Ema21Val < h2Ema84Val));
      const emaStLong =
        (!Number.isFinite(ema84[i]) || c >= ema84[i]!) &&
        (!emaStack ||
          (Number.isFinite(ema200[i]) && ema21[i]! > ema84[i]! && c > ema84[i]! && c > ema200[i]!));
      const emaStShort =
        (!Number.isFinite(ema84[i]) || c <= ema84[i]!) &&
        (!emaStack ||
          (Number.isFinite(ema200[i]) && ema21[i]! < ema84[i]! && c < ema84[i]! && c < ema200[i]!));
      const diLongOk = !requireDI || pdi[i]! > mdi[i]!;
      const diShortOk = !requireDI || mdi[i]! > pdi[i]!;
      const adxOk = adxMin <= 0 || adx[i]! >= adxMin;

      const calcLimitSetup = (dir: number, extreme: number, inner: number) => {
        let sl = dir === 1 ? extreme - slAtrMult * a : extreme + slAtrMult * a;
        let ftc = extreme + (inner - extreme) * ftcFrac;
        ftc = dir === 1 ? Math.max(ftc, extreme + 0.15 * a) : Math.min(ftc, extreme - 0.15 * a);
        let sd = Math.abs(ftc - sl);
        const minD = ftc * minStopPct * 0.01;
        if (sd < minD) {
          sd = minD;
          sl = dir === 1 ? ftc - sd : ftc + sd;
        }
        const tp = dir === 1 ? ftc + rr * sd : ftc - rr * sd;
        const rmOk = roomR(dir, extreme, sd) >= minRoomR;
        const cdOk = i - lastFill >= cooldownBars;
        return { ok: rmOk && cdOk, ftc, sl, tp };
      };

      // Note: Pine arms BEFORE evaluating pending limit from prior bars
      if (!inTrade && !tradeClosedThisBar && !Number.isFinite(armFtc)) {
        if (isReversalLow && sides !== "Short" && htfLongOk && htfStLong && emaStLong && diLongOk && adxOk) {
          const setup = calcLimitSetup(1, lowExt, lowIn);
          if (setup.ok) {
            armFtc = setup.ftc;
            armSl = setup.sl;
            armTp = setup.tp;
            armDir = 1;
            armAge = 0;
            armBar = i;
            armAtr = a;
            armReason = "APEX2 long FTC limit";
            armedLongNow = true;
          }
        } else if (
          isReversalHigh &&
          sides !== "Long" &&
          htfShortOk &&
          htfStShort &&
          emaStShort &&
          diShortOk &&
          adxOk
        ) {
          const setup = calcLimitSetup(-1, highExt, highIn);
          if (setup.ok) {
            armFtc = setup.ftc;
            armSl = setup.sl;
            armTp = setup.tp;
            armDir = -1;
            armAge = 0;
            armBar = i;
            armAtr = a;
            armReason = "APEX2 short FTC limit";
            armedShortNow = true;
          }
        }
      }
    }

    // Evaluate Pending Limit Order on Subsequent Bars
    if (Number.isFinite(armFtc) && !(armedLongNow || armedShortNow)) {
      armAge += 1;
      const inv = armDir === 1 ? l <= armSl : h >= armSl;
      const tag = armDir === 1 ? l <= armFtc : h >= armFtc;
      const sdArm = Math.abs(armFtc - armSl);
      const frCancel =
        cancelFR && (armDir === 1 ? h >= armFtc + 1.2 * sdArm : l <= armFtc - 1.2 * sdArm);
      if (inv) {
        armFtc = NaN;
        armDir = 0;
      } else if (tag) {
        inTrade = true;
        trDir = armDir;
        trSl = armSl;
        trTp = armTp;
        lastFill = i;
        signals.push({
          barIndex: i,
          barTime: bars[i]!.time,
          indicator: "APEX2",
          side: armDir === 1 ? "long" : "short",
          entry: armFtc,
          sl: armSl,
          tp: armTp,
          rr,
          atr: armAtr,
          reason: armReason,
          cancelOnTp: false,
          frontRunR: cancelFR ? 1.2 : undefined,
        });
        armFtc = NaN;
        armDir = 0;
      } else if (frCancel || armAge >= ftcWaitBars) {
        armFtc = NaN;
        armDir = 0;
      }
    }
  }

  let armedSetup: ArmedSetup | null = null;
  if (Number.isFinite(armFtc) && armBar >= 0 && armDir !== 0) {
    armedSetup = {
      indicator: "APEX2",
      side: armDir === 1 ? "long" : "short",
      entry: armFtc,
      sl: armSl,
      tp: armTp,
      rr,
      atr: armAtr,
      armAge,
      ftcWait: ftcWaitBars,
      armedBarIndex: armBar,
      armedBarTime: bars[armBar]!.time,
      reason: armReason,
      cancelOnTp: false,
      frontRunR: cancelFR ? 1.2 : undefined,
    };
  }

  return {
    signals,
    lastAtr: catr[n - 1] ?? 0,
    lastClose: close[n - 1] ?? 0,
    lastBias,
    armed: armedSetup ? (armedSetup.side === "long" ? "LONG" : "SHORT") : null,
    armedSetup,
    armedSetups: armedSetup ? [armedSetup] : [],
  };
}

export function runReversalEngine(
  bars: Bar[],
  tf: Timeframe,
  name: ApexName,
  htfBars?: Bar[],
  htf2Bars?: Bar[],
  htfMap?: HtfMap,
): EngineResult {
  if (name === "APEX1") return runApex1(bars, tf, htfBars, htf2Bars, htfMap);
  if (name === "APEX15") return runApex15(bars, tf, htfBars, htf2Bars, htfMap);
  return runApex2(bars, tf, htfBars, htf2Bars, htfMap);
}
