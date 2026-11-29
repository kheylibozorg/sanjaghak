import { customAtr, ema, htfAtIndex, resample } from "./math.ts";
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
} from "./types.ts";

const EPS = 1e-10;

function getHtfBars(bars: Bar[], tf: Timeframe, targetTf: KlineTf, htfMap?: HtfMap, directBars?: Bar[]): Bar[] {
  if (directBars && directBars.length > 10) return directBars;
  const fromMap = htfMap?.[targetTf];
  if (fromMap && fromMap.length > 10) return fromMap;
  if (targetTf === tf) return bars;
  return resample(bars, TF_MS[targetTf]);
}

export function runShetexEngine(
  bars: Bar[],
  tf: Timeframe,
  htfBars?: Bar[],
  htf2Bars?: Bar[],
  htfMap?: HtfMap,
): EngineResult {
  const n = bars.length;
  if (!n) {
    return { signals: [], lastAtr: NaN, lastClose: NaN, lastBias: "FLAT", armed: null, armedSetup: null, armedSetups: [] };
  }

  const is5m = tf === "5m";
  const is15m = tf === "15m";
  const is1h = tf === "1h";

  const legLookback = is5m ? 32 : is15m ? 34 : 36;
  const minLegAtr = 2.4;
  const coverMax = 2;
  const needThird = true;
  const useLongbar = true;
  const useExceptions = true;
  const useFlipFtr = true;
  const maxTouches = 3;
  const maxFlipTouch = is5m ? 1 : 2;
  const allow2B = !is5m;
  const slAtrMult = is5m ? 0.48 : is15m ? 0.42 : is1h ? 0.42 : 0.45;
  const maxSlAtr = is5m ? 0.85 : is15m ? 0.8 : is1h ? 0.85 : 1.5;
  const ftcDepth = is5m || is15m || is1h ? 0.16 : 0.2;
  const ftcMinOff = is5m || is15m || is1h ? 0.12 : 0.15;
  const tp1R = is5m ? 0.85 : 1.0; // BE trigger R
  const beOffsetR = 0.05; // SL moves to entry ± 0.05R
  const tp2R = is5m ? 1.6 : is15m ? 1.8 : 2.0;
  const minRoomR = is5m || is15m ? 3.5 : is1h ? 2.6 : 2.0;
  const maxPatDist21 = is5m || is15m ? 1.5 : is1h ? 1.7 : 99.0;
  const minVolPct = is5m ? 0.15 : is15m ? 0.22 : 0.0;
  const cooldownBars = is5m ? 5 : 4;
  const ftcWait = 8;
  const maxHoldBars = 150;

  const high = bars.map((b) => b.high);
  const low = bars.map((b) => b.low);
  const open = bars.map((b) => b.open);
  const close = bars.map((b) => b.close);
  const catr = customAtr(high, low, close);

  // 4x Fractal MTF Hierarchy (Pattern TF + Structure TF)
  const patTf = HTF_OF[tf];
  const strTf = HTF2_OF[tf];
  const patBars = getHtfBars(bars, tf, patTf, htfMap, htfBars);
  const strBars = getHtfBars(bars, tf, strTf, htfMap, htf2Bars);

  const patTimes = patBars.map((b) => b.time);
  const patClose = patBars.map((b) => b.close);
  const patEma21 = ema(patClose, 21);
  const patEma50 = ema(patClose, 50);
  const patCatr = customAtr(
    patBars.map((b) => b.high),
    patBars.map((b) => b.low),
    patClose,
  );

  const strTimes = strBars.map((b) => b.time);
  const strClose = strBars.map((b) => b.close);
  const strEma50 = ema(strClose, 50);

  const barMs = TF_MS[tf];
  const patMs = TF_MS[patTf];
  const strMs = TF_MS[strTf];

  const cTypeAt = (idx: number): number => {
    const a = Math.max(catr[idx]!, EPS);
    const r = Math.max(high[idx]! - low[idx]!, EPS) / a;
    return r < 0.8 ? 0 : r <= 1.2 ? 1 : r <= 2.5 ? 2 : 3;
  };

  const threeMasters = (fromOff: number, toOff: number, wantHigh: boolean, curI: number): boolean => {
    let run = 0;
    let lastExt = wantHigh ? -Infinity : Infinity;
    let ok = false;
    // Pine: for i = fromOff to toOff (oldest = fromOff -> newest = toOff; smaller bar offset = newer)
    for (let off = fromOff; off >= toOff; off--) {
      const idx = curI - off;
      if (idx < 0) continue;
      const rI = Math.max(high[idx]! - low[idx]!, EPS);
      const bI = Math.abs(close[idx]! - open[idx]!) / rI;
      const mSh = Math.max(high[idx]! - Math.max(close[idx]!, open[idx]!), Math.min(close[idx]!, open[idx]!) - low[idx]!) / rI;
      const m = cTypeAt(idx) === 1 && (bI >= 0.8 || mSh >= 0.8);
      const dirOk = wantHigh ? close[idx]! > open[idx]! : close[idx]! < open[idx]!;
      if (m && dirOk) {
        const ext = wantHigh ? high[idx]! : low[idx]!;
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
        if (run >= 3) ok = true;
      } else {
        run = 0;
      }
    }
    return ok;
  };

  const originLowOff = (eOff: number, curI: number): number => {
    let mn = low[curI - eOff]!;
    let best = eOff;
    for (let off = eOff; off <= eOff + legLookback; off++) {
      const idx = curI - off;
      if (idx < 0) break;
      if (low[idx]! < mn) {
        mn = low[idx]!;
        best = off;
      }
    }
    return best;
  };

  const originHighOff = (eOff: number, curI: number): number => {
    let mx = high[curI - eOff]!;
    let best = eOff;
    for (let off = eOff; off <= eOff + legLookback; off++) {
      const idx = curI - off;
      if (idx < 0) break;
      if (high[idx]! > mx) {
        mx = high[idx]!;
        best = off;
      }
    }
    return best;
  };

  const moveOkUp = (eOff: number, curI: number): boolean => {
    const orig = originLowOff(eOff, curI);
    const eIdx = curI - eOff;
    const oIdx = curI - orig;
    if (eIdx < 0 || oIdx < 0 || !Number.isFinite(catr[eIdx])) return false;
    return threeMasters(orig, eOff, true, curI) || high[eIdx]! - low[oIdx]! >= minLegAtr * catr[eIdx]!;
  };

  const moveOkDn = (eOff: number, curI: number): boolean => {
    const orig = originHighOff(eOff, curI);
    const eIdx = curI - eOff;
    const oIdx = curI - orig;
    if (eIdx < 0 || oIdx < 0 || !Number.isFinite(catr[eIdx])) return false;
    return threeMasters(orig, eOff, false, curI) || high[oIdx]! - low[eIdx]! >= minLegAtr * catr[eIdx]!;
  };

  type Zone = { px: number; atr: number; bar: number; touch: number; broken: boolean; flip: boolean };
  const resZones: Zone[] = [];
  const supZones: Zone[] = [];

  const roomR = (dir: number, extreme: number, slDist: number): number => {
    if (slDist <= 0) return 0;
    if (dir === 1) {
      let best = Infinity;
      for (const z of resZones) {
        if (!z.broken && z.px > extreme && z.px < best) best = z.px;
      }
      return best < Infinity ? (best - extreme) / slDist : 99.0;
    }
    let best = -Infinity;
    for (const z of supZones) {
      if (!z.broken && z.px < extreme && z.px > best) best = z.px;
    }
    return best > -Infinity ? (extreme - best) / slDist : 99.0;
  };

  let armFtc = NaN;
  let armSl = NaN;
  let armDir = 0;
  let armAge = 0;
  let armTag = "";
  let armBar = -1;
  let armAtr = NaN;
  let lastFill = -9999;

  let trDir = 0;
  let trEntry = NaN;
  let trSl = NaN;
  let trInitSl = NaN;
  let trTp1 = NaN;
  let trTp2 = NaN;
  let trBeMoved = false;
  let trStart = -1;

  const signals: Signal[] = [];
  let lastBias: "LONG" | "SHORT" | "FLAT" = "FLAT";

  for (let i = 0; i < n; i++) {
    const bar = bars[i]!;
    const h = bar.high;
    const l = bar.low;
    const o = bar.open;
    const c = bar.close;
    const rng = Math.max(h - l, EPS);
    const a = catr[i]!;
    const third = rng / 3.0;

    // 1. Active Trade Tracker
    if (trDir !== 0) {
      const slHit = trDir === 1 ? l <= trSl : h >= trSl;
      const tp2Hit = trDir === 1 ? h >= trTp2 : l <= trTp2;
      const tp1Hit = !trBeMoved && tp1R > 0 && (trDir === 1 ? h >= trTp1 : l <= trTp1);
      const timeHit = i - trStart >= maxHoldBars;
      if (slHit || tp2Hit || timeHit) {
        trDir = 0;
      } else if (tp1Hit) {
        trBeMoved = true;
        trSl = trDir === 1 ? trEntry + beOffsetR * Math.abs(trEntry - trInitSl) : trEntry - beOffsetR * Math.abs(trEntry - trInitSl);
      }
    }

    // Check armed limit on bar i BEFORE arming new pivots (matching Pine bar-by-bar flow wait —
    // NOTE: in shetex.txt, arming happens at lines 489-505 and fill/age check happens at lines 511-544 on SAME bar ONLY if armed earlier or just armed, wait:
    // on arming bar, c < line/c > line, so `armFtc` is strictly inside pivot away from close unless tagged immediately? No! In shetex.txt, lines 489-505 arm `armFtc`, then lines 511-544 IMMEDIATELY check `if not na(armFtc)`! We follow lines 244..544 exact order!)
    if (!Number.isFinite(a) || a <= 0 || i < legLookback + 5) continue;

    // Cover high/low
    const coverHighAt = (eOff: number): [boolean, number, number] => {
      const idx = i - eOff;
      if (idx < 0 || !Number.isFinite(catr[idx])) return [false, 0, 0];
      const extreme = Math.max(high[idx]!, h);
      const inner = Math.min(open[idx]!, close[idx]!);
      const bar1Clear = eOff === 1 || high[i - 1]! <= high[idx]!;
      const rngE = Math.max(high[idx]! - low[idx]!, EPS);
      const upE = high[idx]! - Math.max(close[idx]!, open[idx]!);
      const dnE = Math.min(close[idx]!, open[idx]!) - low[idx]!;
      const master =
        cTypeAt(idx) === 1 &&
        close[idx]! > open[idx]! &&
        (Math.abs(close[idx]! - open[idx]!) / rngE >= 0.8 || Math.max(upE, dnE) / rngE >= 0.8);
      const longish = useLongbar && cTypeAt(idx) >= 2;
      const line = master ? low[idx]! : longish ? high[idx]! - catr[idx]! : NaN;
      const ok =
        bar1Clear &&
        Number.isFinite(line) &&
        (master || longish) &&
        moveOkUp(eOff, i) &&
        c < line &&
        (!needThird || c <= l + third);
      return [ok, extreme, inner];
    };

    const coverLowAt = (eOff: number): [boolean, number, number] => {
      const idx = i - eOff;
      if (idx < 0 || !Number.isFinite(catr[idx])) return [false, 0, 0];
      const extreme = Math.min(low[idx]!, l);
      const inner = Math.max(open[idx]!, close[idx]!);
      const bar1Clear = eOff === 1 || low[i - 1]! >= low[idx]!;
      const rngE = Math.max(high[idx]! - low[idx]!, EPS);
      const upE = high[idx]! - Math.max(close[idx]!, open[idx]!);
      const dnE = Math.min(close[idx]!, open[idx]!) - low[idx]!;
      const master =
        cTypeAt(idx) === 1 &&
        close[idx]! < open[idx]! &&
        (Math.abs(close[idx]! - open[idx]!) / rngE >= 0.8 || Math.max(upE, dnE) / rngE >= 0.8);
      const longish = useLongbar && cTypeAt(idx) >= 2;
      const line = master ? high[idx]! : longish ? low[idx]! + catr[idx]! : NaN;
      const ok =
        bar1Clear &&
        Number.isFinite(line) &&
        (master || longish) &&
        moveOkDn(eOff, i) &&
        c > line &&
        (!needThird || c >= h - third);
      return [ok, extreme, inner];
    };

    const [cH1, xH1, iH1] = coverHighAt(1);
    const [cH2, xH2, iH2] = coverHighAt(2);
    const [cL1, xL1, iL1] = coverLowAt(1);
    const [cL2, xL2, iL2] = coverLowAt(2);

    let newHighPivot = cH1 || (coverMax >= 2 && cH2 && !cH1);
    let newLowPivot = cL1 || (coverMax >= 2 && cL2 && !cL1);
    let highExt = cH1 ? xH1 : xH2;
    let highIn = cH1 ? iH1 : iH2;
    let lowExt = cL1 ? xL1 : xL2;
    let lowIn = cL1 ? iL1 : iL2;
    let highIsExc = false;
    let lowIsExc = false;

    if (useExceptions && !newHighPivot && i > legLookback + 5 && Number.isFinite(catr[i - 1])) {
      const pA = catr[i - 1]!;
      const pRng = Math.max(high[i - 1]! - low[i - 1]!, EPS);
      const pUp = high[i - 1]! - Math.max(open[i - 1]!, close[i - 1]!);
      const pDn = Math.min(open[i - 1]!, close[i - 1]!) - low[i - 1]!;
      const isPin = pRng >= 1.1 * pA && pUp >= 0.6 * pRng && pDn <= 0.14 * pRng && close[i - 1]! <= low[i - 1]! + pRng * 0.35;
      const isSC = pRng >= 0.9 * pA && high[i - 1]! - open[i - 1]! >= 0.45 * pA && close[i - 1]! < open[i - 1]! && close[i - 1]! <= low[i - 1]! + pRng * 0.34;
      if ((isPin || isSC) && moveOkUp(1, i) && h <= high[i - 1]! && c < close[i - 1]! && c < o) {
        newHighPivot = true;
        highExt = high[i - 1]!;
        highIn = Math.max(open[i - 1]!, close[i - 1]!);
        highIsExc = true;
      }
    }

    if (useExceptions && !newLowPivot && i > legLookback + 5 && Number.isFinite(catr[i - 1])) {
      const pA = catr[i - 1]!;
      const pRng = Math.max(high[i - 1]! - low[i - 1]!, EPS);
      const pUp = high[i - 1]! - Math.max(open[i - 1]!, close[i - 1]!);
      const pDn = Math.min(open[i - 1]!, close[i - 1]!) - low[i - 1]!;
      const isPin = pRng >= 1.1 * pA && pDn >= 0.6 * pRng && pUp <= 0.14 * pRng && close[i - 1]! >= high[i - 1]! - pRng * 0.35;
      const isSC = pRng >= 0.9 * pA && open[i - 1]! - low[i - 1]! >= 0.45 * pA && close[i - 1]! > open[i - 1]! && close[i - 1]! >= high[i - 1]! - pRng * 0.34;
      if ((isPin || isSC) && moveOkDn(1, i) && l >= low[i - 1]! && c > close[i - 1]! && c > o) {
        newLowPivot = true;
        lowExt = low[i - 1]!;
        lowIn = Math.min(open[i - 1]!, close[i - 1]!);
        lowIsExc = true;
      }
    }

    if (newHighPivot && newLowPivot) {
      if (highExt - highIn >= lowIn - lowExt) newLowPivot = false;
      else newHighPivot = false;
    }

    // Clean Breakout (CO) -> Flip Levels
    if (useFlipFtr) {
      for (const z of resZones) {
        if (!z.broken && c > z.px + 0.35 * Math.max(a, z.atr) && c > o) {
          z.broken = true;
          supZones.push({ px: z.px, atr: Math.max(a, z.atr), bar: i, touch: 0, broken: false, flip: true });
        }
      }
      for (const z of supZones) {
        if (!z.broken && c < z.px - 0.35 * Math.max(a, z.atr) && c < o) {
          z.broken = true;
          resZones.push({ px: z.px, atr: Math.max(a, z.atr), bar: i, touch: 0, broken: false, flip: true });
        }
      }
    }

    let shortSetup = "";
    let longSetup = "";

    if (newHighPivot) {
      let matchIdx = -1;
      for (let idx = resZones.length - 1; idx >= 0; idx--) {
        const z = resZones[idx]!;
        if (!z.broken && Math.abs(highExt - z.px) <= 0.75 * Math.max(a, z.atr) && i - z.bar >= 4) {
          matchIdx = idx;
          break;
        }
      }
      if (matchIdx >= 0) {
        const z = resZones[matchIdx]!;
        const look = Math.min(300, i - z.bar);
        let mnL = Infinity;
        let mxC = -Infinity;
        for (let k = Math.max(0, i - look); k <= i; k++) {
          if (low[k]! < mnL) mnL = low[k]!;
          if (close[k]! > mxC) mxC = close[k]!;
        }
        const away = z.px - mnL;
        const broken = mxC > z.px + 0.3 * z.atr;
        const swept2B = allow2B && highExt > z.px && highExt <= z.px + 0.45 * z.atr && c <= z.px + 0.1 * z.atr;
        const limT = z.flip ? maxFlipTouch : maxTouches;
        if (away >= 1.0 * z.atr && z.touch < limT && (!broken || swept2B)) {
          shortSetup = z.flip ? "FLIP" : swept2B ? "2B" : highIsExc ? "EXC" : "REV";
        }
        z.touch += 1;
        z.bar = i;
        if (swept2B && highExt > z.px) z.px = highExt;
      } else {
        resZones.push({ px: highExt, atr: a, bar: i, touch: 1, broken: false, flip: false });
      }
      while (resZones.length > 55) resZones.shift();
    }

    if (newLowPivot) {
      let matchIdx = -1;
      for (let idx = supZones.length - 1; idx >= 0; idx--) {
        const z = supZones[idx]!;
        if (!z.broken && Math.abs(lowExt - z.px) <= 0.75 * Math.max(a, z.atr) && i - z.bar >= 4) {
          matchIdx = idx;
          break;
        }
      }
      if (matchIdx >= 0) {
        const z = supZones[matchIdx]!;
        const look = Math.min(300, i - z.bar);
        let mxH = -Infinity;
        let mnC = Infinity;
        for (let k = Math.max(0, i - look); k <= i; k++) {
          if (high[k]! > mxH) mxH = high[k]!;
          if (close[k]! < mnC) mnC = close[k]!;
        }
        const away = mxH - z.px;
        const broken = mnC < z.px - 0.3 * z.atr;
        const swept2B = allow2B && lowExt < z.px && lowExt >= z.px - 0.45 * z.atr && c >= z.px - 0.1 * z.atr;
        const limT = z.flip ? maxFlipTouch : maxTouches;
        if (away >= 1.0 * z.atr && z.touch < limT && (!broken || swept2B)) {
          longSetup = z.flip ? "FLIP" : swept2B ? "2B" : lowIsExc ? "EXC" : "REV";
        }
        z.touch += 1;
        z.bar = i;
        if (swept2B && lowExt < z.px) z.px = lowExt;
      } else {
        supZones.push({ px: lowExt, atr: a, bar: i, touch: 1, broken: false, flip: false });
      }
      while (supZones.length > 55) supZones.shift();
    }

    // MTF Filter (4x & 16x lookahead_off)
    const closeTime = bar.time + barMs;
    const pIdx = htfAtIndex(patTimes, closeTime, patMs);
    const sIdx = htfAtIndex(strTimes, closeTime, strMs);
    const patC = pIdx >= 0 ? patClose[pIdx]! : NaN;
    const patE21 = pIdx >= 0 ? patEma21[pIdx]! : NaN;
    const patE50 = pIdx >= 0 ? patEma50[pIdx]! : NaN;
    const patA = pIdx >= 0 ? patCatr[pIdx]! : NaN;
    const strC = sIdx >= 0 ? strClose[sIdx]! : NaN;
    const strE50 = sIdx >= 0 ? strEma50[sIdx]! : NaN;

    const patBull = !Number.isFinite(patE50) || (patC >= patE50 && (!Number.isFinite(patE21) || patE21 >= patE50));
    const patBear = !Number.isFinite(patE50) || (patC <= patE50 && (!Number.isFinite(patE21) || patE21 <= patE50));
    const strBull = !Number.isFinite(strE50) || strC >= strE50;
    const strBear = !Number.isFinite(strE50) || strC <= strE50;

    const mtfLongOk = patBull && strBull;
    const mtfShortOk = patBear && strBear;
    lastBias = mtfLongOk && mtfShortOk ? "FLAT" : mtfLongOk ? "LONG" : mtfShortOk ? "SHORT" : "FLAT";

    const patExtLongOk =
      maxPatDist21 >= 50 || !Number.isFinite(patEma21) || !Number.isFinite(patA) || patA <= 0 || (patC - patE21) / patA <= maxPatDist21;
    const patExtShortOk =
      maxPatDist21 >= 50 || !Number.isFinite(patEma21) || !Number.isFinite(patA) || patA <= 0 || (patE21 - patC) / patA <= maxPatDist21;
    const volOk = minVolPct <= 0 || (a / c) * 100.0 >= minVolPct;

    const tryArm = (dir: number, extreme: number, inner: number): { ok: boolean; ftc: number; sl: number } => {
      const slBuf = slAtrMult * a;
      const sl = dir === 1 ? extreme - slBuf : extreme + slBuf;
      let ftc = extreme + ftcDepth * (inner - extreme);
      ftc = dir === 1 ? Math.max(ftc, extreme + ftcMinOff * a) : Math.min(ftc, extreme - ftcMinOff * a);
      const slDist = Math.abs(ftc - sl);
      const rm = roomR(dir, extreme, slDist);
      const slCapOk = slDist > 0.15 * a && (maxSlAtr <= 0 || slDist <= maxSlAtr * a);
      const ok = volOk && slCapOk && rm >= minRoomR && i - lastFill >= cooldownBars;
      return { ok, ftc, sl };
    };

    if (shortSetup !== "" && mtfShortOk && patExtShortOk) {
      const r = tryArm(-1, highExt, highIn);
      if (r.ok) {
        armFtc = r.ftc;
        armSl = r.sl;
        armDir = -1;
        armAge = 0;
        armTag = shortSetup;
        armBar = i;
        armAtr = a;
      }
    }

    if (longSetup !== "" && mtfLongOk && patExtLongOk) {
      const r = tryArm(1, lowExt, lowIn);
      if (r.ok) {
        armFtc = r.ftc;
        armSl = r.sl;
        armDir = 1;
        armAge = 0;
        armTag = longSetup;
        armBar = i;
        armAtr = a;
      }
    }

    if (Number.isFinite(armFtc) && armDir !== 0 && i > armBar) {
      armAge += 1;
      const invalidated = armDir === 1 ? l <= armSl : h >= armSl;
      const tagged = armDir === 1 ? l <= armFtc : h >= armFtc;
      if (invalidated) {
        armFtc = NaN;
        armDir = 0;
      } else if (tagged) {
        const slD = Math.abs(armFtc - armSl);
        const rmAfter = roomR(armDir, armFtc, slD);
        const minRmAfter = Math.max(1.5, minRoomR * 0.7);
        if (trDir === 0 && slD > 0.15 * a && rmAfter >= minRmAfter) {
          lastFill = i;
          trDir = armDir;
          trEntry = armFtc;
          trSl = armSl;
          trInitSl = armSl;
          trTp1 = armDir === 1 ? armFtc + tp1R * slD : armFtc - tp1R * slD;
          trTp2 = armDir === 1 ? armFtc + tp2R * slD : armFtc - tp2R * slD;
          trBeMoved = false;
          trStart = i;
          if (i >= WARMUP) {
            const side: Side = armDir === 1 ? "long" : "short";
            signals.push({
              barIndex: i,
              barTime: bar.time,
              indicator: "SHETEX",
              side,
              entry: armFtc,
              sl: armSl,
              tp: trTp2,
              rr: tp2R,
              atr: Number.isFinite(armAtr) ? armAtr : a,
              reason: `SHETEX ${armTag} ${side} limit · BE +0.05R @ +${tp1R}R`,
              beAtR: tp1R,
              beOffsetR,
              maxHoldBars,
              cancelOnTp: false,
            });
          }
        }
        armFtc = NaN;
        armDir = 0;
      } else if (armAge >= ftcWait) {
        armFtc = NaN;
        armDir = 0;
      }
    }
  }

  const last = bars[n - 1]!;
  let armedSetup: ArmedSetup | null = null;
  if (n - 1 >= WARMUP && trDir === 0 && Number.isFinite(armFtc) && armDir !== 0 && armBar >= 0) {
    const slD = Math.abs(armFtc - armSl);
    const side: Side = armDir === 1 ? "long" : "short";
    const tp = side === "long" ? armFtc + tp2R * slD : armFtc - tp2R * slD;
    armedSetup = {
      indicator: "SHETEX",
      side,
      entry: armFtc,
      sl: armSl,
      tp,
      rr: tp2R,
      atr: Number.isFinite(armAtr) ? armAtr : catr[n - 1] ?? 0,
      armAge,
      ftcWait,
      armedBarIndex: armBar,
      armedBarTime: bars[armBar]!.time,
      reason: `SHETEX ${armTag || "REV"} ${side} limit · BE +0.05R @ +${tp1R}R`,
      beAtR: tp1R,
      beOffsetR,
      maxHoldBars,
      cancelOnTp: false,
    };
  }

  return {
    signals,
    lastAtr: catr[n - 1] ?? NaN,
    lastClose: last.close,
    lastBias,
    armed: armedSetup ? (armedSetup.side === "long" ? "LONG" : "SHORT") : null,
    armedSetup,
    armedSetups: armedSetup ? [armedSetup] : [],
  };
}
