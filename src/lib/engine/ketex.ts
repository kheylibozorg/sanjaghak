import { customAtr, ema, highest, htfAt, htfAtIndex, lowest, resample } from "./math.ts";
import {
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

type KetexBarOut = {
  dir: number;
  entry: number;
  sl: number;
  type: number; // 1=REV2, 2=2B_REV, 3=FRESH
  emaL: boolean;
  emaS: boolean;
};

function biasTfFor(tf: KlineTf): KlineTf {
  if (tf === "5m" || tf === "15m" || tf === "1h") return "4h";
  if (tf === "4h") return "1d";
  return "1w";
}

function runKetexCore(
  tfBars: Bar[],
  tfName: KlineTf,
  useFreshMode: boolean,
  allTfBars: Bar[],
  htfMap?: HtfMap,
): KetexBarOut[] {
  const n = tfBars.length;
  const out: KetexBarOut[] = new Array(n);
  if (!n) return out;

  const legLookback = 40;
  const minLegAtr = 2.6;
  const maxRevCoverBr = 0.55;
  const revSlAtr = 0.5;
  const revFtcFrac = 0.45;
  const minRoomR = 1.8;
  const needBos = true;
  const bosLookback = 5;
  const minLaunchAtr = 2.3;
  const freshEntryPos = 0.45;
  const freshSlAtr = 1.0;
  const freshMaxAge = 90;

  const high = tfBars.map((b) => b.high);
  const low = tfBars.map((b) => b.low);
  const open = tfBars.map((b) => b.open);
  const close = tfBars.map((b) => b.close);

  const catr = customAtr(high, low, close);
  const ema84 = ema(close, 84);
  const ema200 = ema(close, 200);
  const swingHiRaw = highest(high, bosLookback);
  const swingLoRaw = lowest(low, bosLookback);

  const bTf = biasTfFor(tfName);
  const biasBars =
    bTf === tfName
      ? tfBars
      : htfMap?.[bTf] && htfMap[bTf]!.length > 10
        ? htfMap[bTf]!
        : resample(allTfBars, TF_MS[bTf]);
  const biasTimes = biasBars.map((b) => b.time);
  const biasClose = biasBars.map((b) => b.close);
  const biasEma21 = ema(biasClose, 21);
  const biasMs = TF_MS[bTf];

  const resPx: number[] = [];
  const resAtr: number[] = [];
  const resBar: number[] = [];
  const supPx: number[] = [];
  const supAtr: number[] = [];
  const supBar: number[] = [];

  type FreshZone = {
    ext: number;
    entry: number;
    sl: number;
    atr: number;
    bosRef: number;
    dir: number;
    bar: number;
    away: number;
    armed: boolean;
  };
  const freshZones: FreshZone[] = [];

  for (let i = 0; i < n; i++) {
    const bar = tfBars[i]!;
    const c = bar.close;
    const h = bar.high;
    const l = bar.low;
    const o = bar.open;
    const a = catr[i]!;
    const e84 = ema84[i]!;
    const e200 = ema200[i]!;
    const swingHi = i > 0 ? swingHiRaw[i - 1]! : NaN;
    const swingLo = i > 0 ? swingLoRaw[i - 1]! : NaN;

    const hClose = htfAt(biasTimes, biasClose, bar.time, biasMs);
    const hEma21 = htfAt(biasTimes, biasEma21, bar.time, biasMs);

    const rng = Math.max(h - l, EPS);
    const br = Math.abs(c - o) / rng;
    const lastThirdBear = c <= l + rng / 3.0;
    const lastThirdBull = c >= h - rng / 3.0;

    const covHigh = (off: number): [boolean, number, number] => {
      const idx = i - off;
      if (idx - legLookback < 0) return [false, 0, 0];
      const eRng = Math.max(high[idx]! - low[idx]!, EPS);
      const eBr = Math.abs(close[idx]! - open[idx]!) / eRng;
      const eUp = (high[idx]! - Math.max(close[idx]!, open[idx]!)) / eRng;
      const eDn = (Math.min(close[idx]!, open[idx]!) - low[idx]!) / eRng;
      const eAtr = catr[idx]!;
      const eR = Number.isFinite(eAtr) && eAtr > 0 ? eRng / eAtr : 0;
      const eMaster = eR >= 0.8 && eR <= 1.2 && close[idx]! > open[idx]! && (eBr >= 0.8 || eUp >= 0.8 || eDn >= 0.8);
      const eLong = eR > 1.2;
      const line = eMaster ? low[idx]! : eLong ? high[idx]! - eAtr : NaN;
      let mnL = low[idx]!;
      for (let k = 0; k <= legLookback; k++) {
        if (low[idx - k]! < mnL) mnL = low[idx - k]!;
      }
      const legOk = Number.isFinite(eAtr) && high[idx]! - mnL >= minLegAtr * eAtr;
      const ok = Number.isFinite(line) && legOk && c < line && lastThirdBear;
      return [ok, high[idx]!, Math.min(open[idx]!, close[idx]!)];
    };

    const covLow = (off: number): [boolean, number, number] => {
      const idx = i - off;
      if (idx - legLookback < 0) return [false, 0, 0];
      const eRng = Math.max(high[idx]! - low[idx]!, EPS);
      const eBr = Math.abs(close[idx]! - open[idx]!) / eRng;
      const eUp = (high[idx]! - Math.max(close[idx]!, open[idx]!)) / eRng;
      const eDn = (Math.min(close[idx]!, open[idx]!) - low[idx]!) / eRng;
      const eAtr = catr[idx]!;
      const eR = Number.isFinite(eAtr) && eAtr > 0 ? eRng / eAtr : 0;
      const eMaster = eR >= 0.8 && eR <= 1.2 && close[idx]! < open[idx]! && (eBr >= 0.8 || eUp >= 0.8 || eDn >= 0.8);
      const eLong = eR > 1.2;
      const line = eMaster ? high[idx]! : eLong ? low[idx]! + eAtr : NaN;
      let mxH = high[idx]!;
      for (let k = 0; k <= legLookback; k++) {
        if (high[idx - k]! > mxH) mxH = high[idx - k]!;
      }
      const legOk = Number.isFinite(eAtr) && mxH - low[idx]! >= minLegAtr * eAtr;
      const ok = Number.isFinite(line) && legOk && c > line && lastThirdBull;
      return [ok, low[idx]!, Math.max(open[idx]!, close[idx]!)];
    };

    const [cH1, xH1, iH1] = covHigh(1);
    const [cH2, xH2, iH2] = covHigh(2);
    const [cL1, xL1, iL1] = covLow(1);
    const [cL2, xL2, iL2] = covLow(2);

    let newH = cH1 || (cH2 && !cH1);
    let newL = cL1 || (cL2 && !cL1);
    const hE = cH1 ? xH1 : xH2;
    const hI = cH1 ? iH1 : iH2;
    const lE = cL1 ? xL1 : xL2;
    const lI = cL1 ? iL1 : iL2;
    if (newH && newL) {
      if (hE - hI >= lI - lE) newL = false;
      else newH = false;
    }

    let outEntry = NaN;
    let outSl = NaN;
    let outDir = 0;
    let outType = 0;

    if (useFreshMode && freshZones.length > 0) {
      for (let j = freshZones.length - 1; j >= 0; j--) {
        const z = freshZones[j]!;
        if (i - z.bar > freshMaxAge) {
          freshZones.splice(j, 1);
          continue;
        }
        z.away = z.dir === 1 ? Math.max(z.away, h - z.ext) : Math.max(z.away, z.ext - l);
        if (!z.armed && i - z.bar >= 6 && z.away >= minLaunchAtr * z.atr) {
          z.armed = true;
          const bosOk =
            !needBos ||
            !Number.isFinite(z.bosRef) ||
            (z.dir === 1 ? h > z.bosRef || c > z.bosRef : l < z.bosRef || c < z.bosRef);
          if (bosOk) {
            outEntry = z.entry;
            outSl = z.sl;
            outDir = z.dir;
            outType = 3;
          }
        }
        if (!z.armed && ((z.dir === 1 && c < z.ext - 0.15 * z.atr) || (z.dir === -1 && c > z.ext + 0.15 * z.atr))) {
          freshZones.splice(j, 1);
        } else if (z.armed && ((z.dir === 1 && l <= z.entry) || (z.dir === -1 && h >= z.entry))) {
          freshZones.splice(j, 1);
        }
      }
    }

    let revH = false;
    let shH = false;
    if (newH && Number.isFinite(a) && a > 0) {
      for (let j = resPx.length - 1; j >= 0; j--) {
        const px = resPx[j]!;
        const pa = resAtr[j]!;
        const pb = resBar[j]!;
        const band = 0.7 * Math.max(a, pa);
        const sh = hE > px && hE - px <= 0.55 * pa && c <= px;
        if ((Math.abs(hE - px) <= band || sh) && i - pb >= 4) {
          const look = Math.min(300, i - pb);
          let mnL = l;
          let mxC = c;
          for (let k = 1; k <= look; k++) {
            if (low[i - k]! < mnL) mnL = low[i - k]!;
            if (close[i - k]! > mxC) mxC = close[i - k]!;
          }
          if (px - mnL >= pa && !(mxC > px + 0.2 * pa) && c <= px + 0.15 * pa) {
            revH = true;
            shH = sh;
          }
          break;
        }
      }
      resPx.push(hE);
      resAtr.push(a);
      resBar.push(i);
      if (resPx.length > 40) {
        resPx.shift();
        resAtr.shift();
        resBar.shift();
      }
      if (useFreshMode) {
        const box = Math.min(Math.max(hE - hI, 0.25 * a), 0.9 * a);
        freshZones.push({
          ext: hE,
          entry: hE - freshEntryPos * box,
          sl: hE + freshSlAtr * a,
          atr: a,
          bosRef: swingLo,
          dir: -1,
          bar: i,
          away: hE - l,
          armed: false,
        });
        if (freshZones.length > 18) freshZones.shift();
      }
    }

    let revL = false;
    let shL = false;
    if (newL && Number.isFinite(a) && a > 0) {
      for (let j = supPx.length - 1; j >= 0; j--) {
        const px = supPx[j]!;
        const pa = supAtr[j]!;
        const pb = supBar[j]!;
        const band = 0.7 * Math.max(a, pa);
        const sh = lE < px && px - lE <= 0.55 * pa && c >= px;
        if ((Math.abs(lE - px) <= band || sh) && i - pb >= 4) {
          const look = Math.min(300, i - pb);
          let mxH = h;
          let mnC = c;
          for (let k = 1; k <= look; k++) {
            if (high[i - k]! > mxH) mxH = high[i - k]!;
            if (close[i - k]! < mnC) mnC = close[i - k]!;
          }
          if (mxH - px >= pa && !(mnC < px - 0.2 * pa) && c >= px - 0.15 * pa) {
            revL = true;
            shL = sh;
          }
          break;
        }
      }
      supPx.push(lE);
      supAtr.push(a);
      supBar.push(i);
      if (supPx.length > 40) {
        supPx.shift();
        supAtr.shift();
        supBar.shift();
      }
      if (useFreshMode) {
        const box = Math.min(Math.max(lI - lE, 0.25 * a), 0.9 * a);
        freshZones.push({
          ext: lE,
          entry: lE + freshEntryPos * box,
          sl: lE - freshSlAtr * a,
          atr: a,
          bosRef: swingHi,
          dir: 1,
          bar: i,
          away: h - lE,
          armed: false,
        });
        if (freshZones.length > 18) freshZones.shift();
      }
    }

    if (br <= maxRevCoverBr && Number.isFinite(e84) && Number.isFinite(e200) && Number.isFinite(a) && a > 0) {
      const h1L = !Number.isFinite(hEma21) || hClose >= hEma21 * 0.997;
      const h1S = !Number.isFinite(hEma21) || hClose <= hEma21 * 1.003;
      if (revH && h1S && c <= e84 && c <= e200) {
        const sl = hE + revSlAtr * a;
        const ftc = Math.max(Math.min(hE - revFtcFrac * Math.max(0, hE - hI), hE - 0.2 * a), hE - 0.65 * a);
        const slDist = sl - ftc;
        let best = -Infinity;
        for (const px of supPx) {
          if (px < hE && px > best) best = px;
        }
        const rm = best > -Infinity ? (hE - best) / Math.max(slDist, EPS) : 99.0;
        if (ftc > c && slDist > 0 && rm >= minRoomR) {
          outEntry = ftc;
          outSl = sl;
          outDir = -1;
          outType = shH ? 2 : 1;
        }
      }
      if (revL && h1L && c >= e84 && c >= e200) {
        const sl = lE - revSlAtr * a;
        const ftc = Math.min(Math.max(lE + revFtcFrac * Math.max(0, lI - lE), lE + 0.2 * a), lE + 0.65 * a);
        const slDist = ftc - sl;
        let best = Infinity;
        for (const px of resPx) {
          if (px > lE && px < best) best = px;
        }
        const rm = best < Infinity ? (best - lE) / Math.max(slDist, EPS) : 99.0;
        if (ftc < c && slDist > 0 && rm >= minRoomR) {
          outEntry = ftc;
          outSl = sl;
          outDir = 1;
          outType = shL ? 2 : 1;
        }
      }
    }

    out[i] = {
      dir: outDir,
      entry: outEntry,
      sl: outSl,
      type: outType,
      emaL: Number.isFinite(e84) && Number.isFinite(e200) && c >= e84 && c >= e200,
      emaS: Number.isFinite(e84) && Number.isFinite(e200) && c <= e84 && c <= e200,
    };
  }

  return out;
}

export function runKetexEngine(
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

  const tp1R = 0.64;
  const tp1Frac = 0.4;
  const beOffsetR = 0.0;
  const rr = 2.2;
  const minSlPct = 0.2; // %
  const revWaitBars = 14;
  const freshMaxAge = 90;
  const cooldownBars = 4;

  const structTf: KlineTf = tf === "4h" ? "4h" : "4h";
  const revTf: KlineTf = tf === "4h" ? "4h" : "1h";
  const biasTf: KlineTf = tf === "4h" ? "1d" : "4h";

  const high = bars.map((b) => b.high);
  const low = bars.map((b) => b.low);
  const close = bars.map((b) => b.close);
  const catr = customAtr(high, low, close);

  const structBars = getHtfBars(bars, tf, structTf, htfMap, tf === "1h" ? htfBars : htf2Bars);
  const revBars = revTf === structTf ? structBars : getHtfBars(bars, tf, revTf, htfMap, tf === "15m" ? htfBars : undefined);
  const biasBars = biasTf === structTf ? structBars : getHtfBars(bars, tf, biasTf, htfMap, tf === "4h" ? htfBars : undefined);

  const structOut = runKetexCore(structBars, structTf, true, bars, htfMap);
  const revOut = revTf === structTf ? structOut : runKetexCore(revBars, revTf, false, bars, htfMap);

  const structTimes = structBars.map((b) => b.time);
  const revTimes = revBars.map((b) => b.time);
  const biasTimes = biasBars.map((b) => b.time);
  const biasClose = biasBars.map((b) => b.close);
  const biasEma21 = ema(biasClose, 21);

  const barMs = TF_MS[tf];
  const structMs = TF_MS[structTf];
  const revMs = TF_MS[revTf];
  const biasMs = TF_MS[biasTf];
  const multStruct = Math.max(1, Math.round(structMs / barMs));
  const multRev = Math.max(1, Math.round(revMs / barMs));

  let armEntry = NaN;
  let armSl = NaN;
  let armDir = 0;
  let armType = 0;
  let armBar = -1;
  let armExp = 0;
  let armAtr = NaN;
  let lastFill = -9999;

  let posDir = 0;
  let posEntry = NaN;
  let posSl = NaN;
  let posCurSl = NaN;
  let posTp1 = NaN;
  let posTp2 = NaN;
  let posTp1Ok = false;

  let prevArmEntry = NaN;
  let prevStructLongOk = false;
  let prevStructShortOk = false;
  let lastBias: "LONG" | "SHORT" | "FLAT" = "FLAT";

  const signals: Signal[] = [];

  for (let i = 0; i < n; i++) {
    const bar = bars[i]!;
    const sIdx = htfAtIndex(structTimes, bar.time + barMs, structMs);
    const s = sIdx >= 0 ? structOut[sIdx]! : { dir: 0, entry: NaN, sl: NaN, type: 0, emaL: false, emaS: false };
    const rIdx = htfAtIndex(revTimes, bar.time + barMs, revMs);
    const r = rIdx >= 0 ? revOut[rIdx]! : { dir: 0, entry: NaN, sl: NaN, type: 0, emaL: false, emaS: false };

    const bClose = htfAt(biasTimes, biasClose, bar.time, biasMs);
    const bEma21 = htfAt(biasTimes, biasEma21, bar.time, biasMs);
    const structLongOk = (!Number.isFinite(bEma21) || bClose >= bEma21 * 0.997) && s.emaL;
    const structShortOk = (!Number.isFinite(bEma21) || bClose <= bEma21 * 1.003) && s.emaS;
    lastBias = structLongOk ? "LONG" : structShortOk ? "SHORT" : "FLAT";

    const newSignalStruct = s.dir !== 0 && (!Number.isFinite(armEntry) || s.entry !== prevArmEntry);
    const newSignalRev = r.dir !== 0 && revTf !== structTf && (!Number.isFinite(armEntry) || r.entry !== prevArmEntry);

    if (newSignalStruct) {
      armEntry = s.entry;
      armSl = s.sl;
      armDir = s.dir;
      armType = s.type;
      armBar = i;
      armAtr = catr[i] ?? NaN;
      armExp = i + (s.type === 3 ? freshMaxAge : revWaitBars) * multStruct;
    } else if (newSignalRev) {
      armEntry = r.entry;
      armSl = r.sl;
      armDir = r.dir;
      armType = r.type;
      armBar = i;
      armAtr = catr[i] ?? NaN;
      armExp = i + revWaitBars * multRev;
    }

    // Active position management
    if (posDir !== 0) {
      if (posDir === 1) {
        if (bar.low <= posCurSl) posDir = 0;
        else if (bar.high >= posTp2) posDir = 0;
        else if (!posTp1Ok && bar.high >= posEntry + tp1R * Math.abs(posEntry - posSl)) {
          posTp1Ok = true;
          posCurSl = posEntry;
        }
      } else {
        if (bar.high >= posCurSl) posDir = 0;
        else if (bar.low <= posTp2) posDir = 0;
        else if (!posTp1Ok && bar.low <= posEntry - tp1R * Math.abs(posEntry - posSl)) {
          posTp1Ok = true;
          posCurSl = posEntry;
        }
      }
    }

    // Resting Limit Fill Check (strictly checked before SL invalidation)
    if (Number.isFinite(armEntry) && armDir !== 0) {
      const freshGate = armType !== 3 || (armDir === 1 ? prevStructLongOk : prevStructShortOk);
      const tagged = armDir === 1 ? bar.low <= armEntry : bar.high >= armEntry;
      const slPctOk = Math.abs(armEntry - armSl) / armEntry >= minSlPct / 100.0;
      if (tagged) {
        if (posDir === 0 && freshGate && i - lastFill >= cooldownBars && slPctOk) {
          const fillP = armDir === 1 ? Math.min(bar.open, armEntry) : Math.max(bar.open, armEntry);
          const slDist = Math.abs(fillP - armSl);
          const sameBarSl = armDir === 1 ? bar.low <= armSl : bar.high >= armSl;
          lastFill = i;
          if (!sameBarSl) {
            posDir = armDir;
            posEntry = fillP;
            posSl = armSl;
            posCurSl = armSl;
            posTp1 = armDir === 1 ? fillP + tp1R * slDist : fillP - tp1R * slDist;
            posTp2 = armDir === 1 ? fillP + rr * slDist : fillP - rr * slDist;
            posTp1Ok = false;
            if (i >= WARMUP) {
              const side: Side = armDir === 1 ? "long" : "short";
              const tagLbl = armType === 3 ? "FRESH-BOS" : armType === 2 ? "2B-REV" : "REV2";
              signals.push({
                barIndex: i,
                barTime: bar.time,
                indicator: "KETEX",
                side,
                entry: fillP,
                sl: armSl,
                tp: posTp2,
                rr,
                atr: Number.isFinite(armAtr) ? armAtr : catr[i] ?? 0,
                reason: `KETEX ${tagLbl} ${side} limit · TP1 +0.64R (40%) -> BE`,
                tp1: posTp1,
                tp1Frac,
                beOffsetR,
                cancelOnTp: false,
              });
            }
          }
        }
        armEntry = NaN;
        armDir = 0;
      } else if (i >= armExp) {
        armEntry = NaN;
        armDir = 0;
      }
    }

    prevArmEntry = armEntry;
    prevStructLongOk = structLongOk;
    prevStructShortOk = structShortOk;
  }

  const last = bars[n - 1]!;
  let armedSetup: ArmedSetup | null = null;
  if (n - 1 >= WARMUP && posDir === 0 && Number.isFinite(armEntry) && armDir !== 0 && armBar >= 0) {
    const slPctOk = Math.abs(armEntry - armSl) / armEntry >= minSlPct / 100.0;
    const freshGate = armType !== 3 || (armDir === 1 ? lastBias === "LONG" : lastBias === "SHORT");
    if (slPctOk && freshGate && n - 1 - lastFill >= cooldownBars) {
      const slDist = Math.abs(armEntry - armSl);
      const side: Side = armDir === 1 ? "long" : "short";
      const tp1 = side === "long" ? armEntry + tp1R * slDist : armEntry - tp1R * slDist;
      const tp2 = side === "long" ? armEntry + rr * slDist : armEntry - rr * slDist;
      const tagLbl = armType === 3 ? "FRESH-BOS" : armType === 2 ? "2B-REV" : "REV2";
      armedSetup = {
        indicator: "KETEX",
        side,
        entry: armEntry,
        sl: armSl,
        tp: tp2,
        rr,
        atr: Number.isFinite(armAtr) ? armAtr : catr[n - 1] ?? 0,
        armAge: Math.max(0, n - 1 - armBar),
        ftcWait: Math.max(1, armExp - armBar),
        armedBarIndex: armBar,
        armedBarTime: bars[armBar]!.time,
        reason: `KETEX ${tagLbl} ${side} limit · TP1 +0.64R (40%) -> BE`,
        tp1,
        tp1Frac,
        beOffsetR,
        cancelOnTp: false,
      };
    }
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
