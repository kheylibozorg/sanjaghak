import {
  atr,
  chop as calcChop,
  customAtr,
  dmi,
  ema,
  highest,
  highestbars,
  htfAtIndex,
  kaufmanEr,
  lowest,
  lowestbars,
  resample,
  rsi,
  trueRange,
} from "./math.ts";
import {
  HTF_OF,
  TF_MS,
  WARMUP,
  type ArmedSetup,
  type Bar,
  type EngineResult,
  type HalcyonName,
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
// 1. HAEG — HALCYON Aegis — TRex Limit (halcyon-aegis-trex-limit-v5.txt)
// ---------------------------------------------------------------------------

type AegisLock = {
  locked: boolean[];
  lockHi: number[];
  lockLo: number[];
  catr: number[];
};

function computeAegisLock(
  bars: Bar[],
  len: number,
  minC: number,
  unl: number,
  aMax: number,
  sq: number,
  cMin: number,
  eSep: number,
  minHa: number,
  maxHa: number,
  brkAtr: number,
): AegisLock {
  const n = bars.length;
  const high = bars.map((b) => b.high);
  const low = bars.map((b) => b.low);
  const close = bars.map((b) => b.close);

  const catrArr = customAtr(high, low, close);
  const a14 = atr(high, low, close, 14);
  const a100 = atr(high, low, close, 100);
  const e21 = ema(close, 21);
  const e84 = ema(close, 84);
  const { adx } = dmi(high, low, close, 14, 14);
  const chopArr = calcChop(high, low, close, 14);

  const boxHiRaw = highest(high, len);
  const boxLoRaw = lowest(low, len);
  const hiAgeRaw = highestbars(high, len);
  const loAgeRaw = lowestbars(low, len);

  const locked = new Array<boolean>(n).fill(false);
  const lockHi = new Array<number>(n).fill(NaN);
  const lockLo = new Array<number>(n).fill(NaN);

  let cr = 0;
  let ur = 0;
  let isLk = false;
  let lHi = NaN;
  let lLo = NaN;
  const adxKill = Math.max(32.0, aMax + 4.0);

  for (let i = 0; i < n; i++) {
    const _boxHi = i > 0 ? boxHiRaw[i - 1]! : NaN;
    const _boxLo = i > 0 ? boxLoRaw[i - 1]! : NaN;
    const _hiAge = i > 0 && Number.isFinite(hiAgeRaw[i - 1]) ? Math.abs(hiAgeRaw[i - 1]!) : NaN;
    const _loAge = i > 0 && Number.isFinite(loAgeRaw[i - 1]) ? Math.abs(loAgeRaw[i - 1]!) : NaN;
    const _catr = catrArr[i]!;
    const _sq = Number.isFinite(a14[i]) && Number.isFinite(a100[i]) ? a14[i]! / Math.max(a100[i]!, 1e-12) : NaN;
    const _e21 = e21[i]!;
    const _e84 = e84[i]!;
    const _adx = adx[i]!;
    const _chop = chopArr[i]!;
    const _ht = _boxHi - _boxLo;

    let comp = false;
    if (Number.isFinite(_catr) && _catr > 0 && Number.isFinite(_ht) && _ht > 0) {
      const ha = _ht / _catr;
      const adxOk = !Number.isFinite(_adx) || _adx <= aMax;
      const sqOk = !Number.isFinite(_sq) || _sq <= sq;
      const chopOk = !Number.isFinite(_chop) || _chop >= cMin;
      const emaOk = !Number.isFinite(_e21) || !Number.isFinite(_e84) || Math.abs(_e21 - _e84) <= eSep * _catr;
      const ageOk = Number.isFinite(_hiAge) && Number.isFinite(_loAge) && _hiAge >= 1 && _loAge >= 1;
      const widthOk = ha >= minHa && ha <= maxHa;
      comp = adxOk && sqOk && chopOk && emaOk && ageOk && widthOk;
    }

    cr = comp ? cr + 1 : 0;
    ur = comp ? 0 : ur + 1;

    if (!isLk && cr >= minC && Number.isFinite(_catr) && _catr > 0 && Number.isFinite(_boxHi)) {
      isLk = true;
      lHi = _boxHi;
      lLo = _boxLo;
    }

    const _h = lHi - lLo;
    const broke = isLk && Number.isFinite(_catr) && (close[i]! > lHi + brkAtr * _catr || close[i]! < lLo - brkAtr * _catr);
    if (isLk && (broke || (Number.isFinite(_adx) && _adx >= adxKill) || ur >= unl || !Number.isFinite(_h) || _h <= 0)) {
      isLk = false;
      lHi = NaN;
      lLo = NaN;
    }

    locked[i] = isLk;
    lockHi[i] = lHi;
    lockLo[i] = lLo;
  }

  return { locked, lockHi, lockLo, catr: catrArr };
}

function runHaeg(bars: Bar[], tf: Timeframe, htfBars?: Bar[], htfMap?: HtfMap): EngineResult {
  const n = bars.length;
  if (!n) return emptyResult();

  const is5 = tf === "5m";
  const is15 = tf === "15m";
  const is1h = tf === "1h";
  const is4h = tf === "4h";

  const boxLen = is5 ? 18 : is15 ? 20 : is1h ? 16 : 12;
  const minCompress = 3;
  const unlockBars = 12;
  const adxMax = is5 || is4h ? 28.0 : 30.0;
  const squeezeMax = is5 || is4h ? 1.05 : 1.08;
  const chopMin = is5 || is4h ? 40.0 : 38.0;
  const emaSepMax = is5 || is4h ? 1.8 : 2.0;
  const minRangeAtr = is5 ? 0.9 : 1.0;
  const maxRangeAtr = 5.5;
  const breakAtr = is5 ? 0.12 : 0.15;

  const isDualMode = is15 || is4h;
  const limFrac = is5 ? -0.2 : is15 ? -0.22 : is1h ? -0.28 : -0.38;
  const slBoxFrac = is5 ? 0.38 : is15 ? 0.52 : is1h ? 0.52 : 0.68;
  const slAtrMult = is5 ? 0.45 : is4h ? 0.4 : 0.35;
  const rr = is5 || is4h ? 0.65 : 0.7;
  const maxTpBox = is5 ? 0.7 : 0.72;
  const ttlBars = is5 ? 36 : 16;
  const maxHold = is5 ? 72 : is15 ? 48 : is1h ? 36 : 24;
  const htfAdxMax = is5 || is15 ? 24.0 : 99.0;
  const cancelAdx = is5 ? 32.0 : is4h ? 28.0 : 30.0;
  const armCloseLoc = is5 ? 0.6 : 0.55;
  const minStopPct = is5 ? 0.004 : is15 || is1h ? 0.0035 : 0.005;
  const antiSpike = is5 ? 1.5 : is4h ? 1.4 : 0.0;
  const edgePct = 0.22;
  const awayPct = 0.3;
  const maxTouches = 3;

  const high = bars.map((b) => b.high);
  const low = bars.map((b) => b.low);
  const close = bars.map((b) => b.close);
  const tr = trueRange(high, low, close);
  const { pdi, mdi, adx } = dmi(high, low, close, 14, 14);
  const nat = computeAegisLock(
    bars,
    boxLen,
    minCompress,
    unlockBars,
    adxMax,
    squeezeMax,
    chopMin,
    emaSepMax,
    minRangeAtr,
    maxRangeAtr,
    breakAtr,
  );

  // 5m uses locked 15m coil (f_lock_15m_closed)
  let lock15: AegisLock | null = null;
  let times15: number[] = [];
  if (is5) {
    const bars15 = getHtfBars(bars, tf, "15m", htfMap, htfBars);
    times15 = bars15.map((b) => b.time);
    lock15 = computeAegisLock(bars15, 18, 3, 12, 28.0, 1.05, 40.0, 1.8, 0.9, 5.5, 0.12);
  }

  // 1H regime guard for 5m / 15m
  let times1h: number[] = [];
  let pdi1hArr: number[] = [];
  let mdi1hArr: number[] = [];
  let adx1hArr: number[] = [];
  if (is5 || is15) {
    const bars1h = getHtfBars(bars, tf, "1h", htfMap, is15 ? htfBars : undefined);
    times1h = bars1h.map((b) => b.time);
    const d1h = dmi(
      bars1h.map((b) => b.high),
      bars1h.map((b) => b.low),
      bars1h.map((b) => b.close),
      14,
      14,
    );
    pdi1hArr = d1h.pdi;
    mdi1hArr = d1h.mdi;
    adx1hArr = d1h.adx;
  }

  const barMs = TF_MS[tf];
  const ms15 = TF_MS["15m"];
  const ms1h = TF_MS["1h"];

  let prevLocked = false;
  let loTouches = 0;
  let hiTouches = 0;
  let leftLo = false;
  let leftHi = false;
  let lastFill = -9999;

  let armLOn = false;
  let armLLim = NaN;
  let armLSl = NaN;
  let armLTp = NaN;
  let armLAge = 0;
  let armLBar = -1;
  let armLAtr = NaN;

  let armSOn = false;
  let armSLim = NaN;
  let armSSl = NaN;
  let armSTp = NaN;
  let armSAge = 0;
  let armSBar = -1;
  let armSAtr = NaN;

  let posDir = 0;
  let posSl = NaN;
  let posTp = NaN;
  let posStart = -1;

  const signals: Signal[] = [];
  let lastArmedBias: "LONG" | "SHORT" | "FLAT" = "FLAT";

  for (let i = 0; i < n; i++) {
    const bar = bars[i]!;
    const closeTime = bar.time + barMs;

    let locked = nat.locked[i]!;
    let lockHi = nat.lockHi[i]!;
    let lockLo = nat.lockLo[i]!;
    let structCatr = nat.catr[i]!;
    if (is5 && lock15) {
      const idx15 = htfAtIndex(times15, closeTime, ms15);
      if (idx15 >= 0) {
        locked = lock15.locked[idx15]!;
        lockHi = lock15.lockHi[idx15]!;
        lockLo = lock15.lockLo[idx15]!;
        structCatr = lock15.catr[idx15]!;
      } else {
        locked = false;
        lockHi = NaN;
        lockLo = NaN;
      }
    }

    const justLocked = locked && !prevLocked;
    prevLocked = locked;

    // 1. Active position exit check
    if (posDir !== 0) {
      const slHit = posDir === 1 ? bar.low <= posSl : bar.high >= posSl;
      const tpHit = posDir === 1 ? bar.high >= posTp : bar.low <= posTp;
      const tmHit = i - posStart >= maxHold;
      if (slHit || tpHit || tmHit) {
        posDir = 0;
        posSl = NaN;
        posTp = NaN;
      }
    }

    // 2. Causal fill of pre-placed limit order
    if (posDir === 0 && i - lastFill >= 2) {
      const hitL = armLOn && bar.low <= armLLim;
      const hitS = armSOn && bar.high >= armSLim;
      let takeDir = 0;
      if (hitL && hitS) {
        takeDir = Math.abs(bar.open - armLLim) <= Math.abs(bar.open - armSLim) ? 1 : -1;
      } else if (hitL) {
        takeDir = 1;
      } else if (hitS) {
        takeDir = -1;
      }

      if (takeDir !== 0) {
        const oLim = takeDir === 1 ? armLLim : armSLim;
        const oSl = takeDir === 1 ? armLSl : armSSl;
        const oTp = takeDir === 1 ? armLTp : armSTp;
        const fPx = takeDir === 1 ? Math.min(oLim, bar.open) : Math.max(oLim, bar.open);
        const oAtr = takeDir === 1 ? armLAtr : armSAtr;
        lastFill = i;
        if (takeDir === 1) leftLo = false;
        else leftHi = false;

        const immSl = takeDir === 1 ? bar.low <= oSl : bar.high >= oSl;
        const immTp = takeDir === 1 ? bar.high >= oTp : bar.low <= oTp;
        if (!immSl && !immTp) {
          posDir = takeDir;
          posSl = oSl;
          posTp = oTp;
          posStart = i;
          if (i >= WARMUP) {
            signals.push({
              barIndex: i,
              barTime: bar.time,
              indicator: "HAEG",
              side: takeDir === 1 ? "long" : "short",
              entry: fPx,
              sl: oSl,
              tp: oTp,
              rr,
              atr: Number.isFinite(oAtr) ? oAtr : structCatr,
              reason: `HALCYON Aegis ${rr}R ${isDualMode ? "dual" : "bounce"} ${takeDir === 1 ? "long" : "short"} limit`,
              maxHoldBars: maxHold,
              cancelOnTp: false,
            });
          }
        }
        armLOn = false;
        armSOn = false;
      }
    }

    // 3. Coil lock reset & causal end-of-bar cancellations
    const height = lockHi - lockLo;
    if (justLocked) {
      loTouches = 1;
      hiTouches = 1;
      leftLo = bar.close >= lockLo + awayPct * height;
      leftHi = bar.close <= lockHi - awayPct * height;
      armLOn = false;
      armSOn = false;
    }

    if (!locked) {
      armLOn = false;
      armSOn = false;
      loTouches = 0;
      hiTouches = 0;
      leftLo = false;
      leftHi = false;
      continue;
    }

    const catrI = nat.catr[i]!;
    const adxI = adx[i]!;
    const trI = tr[i]!;

    if (!justLocked) {
      const spikeL =
        antiSpike > 0 &&
        Number.isFinite(catrI) &&
        trI > antiSpike * catrI &&
        bar.close < bar.open &&
        bar.close < lockLo + 0.15 * height;
      const spikeS =
        antiSpike > 0 &&
        Number.isFinite(catrI) &&
        trI > antiSpike * catrI &&
        bar.close > bar.open &&
        bar.close > lockHi - 0.15 * height;
      if (armLOn) {
        armLAge += 1;
        if (armLAge > ttlBars || bar.close < armLSl || spikeL || (Number.isFinite(adxI) && adxI > cancelAdx)) {
          armLOn = false;
        }
      }
      if (armSOn) {
        armSAge += 1;
        if (armSAge > ttlBars || bar.close > armSSl || spikeS || (Number.isFinite(adxI) && adxI > cancelAdx)) {
          armSOn = false;
        }
      }
    }

    // 4. Arm pre-placed limit orders
    if (!justLocked && posDir === 0 && i - lastFill >= 2 && Number.isFinite(structCatr) && structCatr > 0 && height > 0) {
      const rng = Math.max(bar.high - bar.low, EPS);
      const cL = (bar.close - bar.low) / rng;
      const cS = (bar.high - bar.close) / rng;
      const nearLo = bar.low <= lockLo + edgePct * height;
      const nearHi = bar.high >= lockHi - edgePct * height;
      const prevLeftL = leftLo;
      const prevLeftS = leftHi;
      if (nearLo) loTouches += 1;
      else if (bar.close >= lockLo + awayPct * height) leftLo = true;
      if (nearHi) hiTouches += 1;
      else if (bar.close <= lockHi - awayPct * height) leftHi = true;

      let htfOkL = true;
      let htfOkS = true;
      if (htfAdxMax < 90.0) {
        const idx1h = is5 || is15 ? htfAtIndex(times1h, closeTime, ms1h) : i;
        const p1 = is5 || is15 ? (idx1h >= 0 ? pdi1hArr[idx1h]! : NaN) : pdi[i]!;
        const m1 = is5 || is15 ? (idx1h >= 0 ? mdi1hArr[idx1h]! : NaN) : mdi[i]!;
        const a1 = is5 || is15 ? (idx1h >= 0 ? adx1hArr[idx1h]! : NaN) : adx[i]!;
        if (Number.isFinite(a1) && a1 > htfAdxMax) {
          if (m1 > p1) htfOkL = false;
          if (p1 > m1) htfOkS = false;
        }
      }

      if (isDualMode) {
        if (!armLOn && htfOkL && leftLo && loTouches <= maxTouches) {
          const limL = lockLo + limFrac * height;
          if (bar.close > limL + 0.08 * height) {
            const slD = Math.max(slAtrMult * structCatr, slBoxFrac * height, minStopPct * limL);
            const tpD = rr * slD;
            const tpL = limL + tpD;
            if (tpL <= lockHi - 0.02 * height && tpD / height <= maxTpBox) {
              armLOn = true;
              armLLim = limL;
              armLSl = limL - slD;
              armLTp = tpL;
              armLAge = 0;
              armLBar = i;
              armLAtr = structCatr;
              lastArmedBias = "LONG";
            }
          }
        }
        if (!armSOn && htfOkS && leftHi && hiTouches <= maxTouches) {
          const limS = lockHi - limFrac * height;
          if (bar.close < limS - 0.08 * height) {
            const slD = Math.max(slAtrMult * structCatr, slBoxFrac * height, minStopPct * limS);
            const tpD = rr * slD;
            const tpS = limS - tpD;
            if (tpS >= lockLo + 0.02 * height && tpD / height <= maxTpBox) {
              armSOn = true;
              armSLim = limS;
              armSSl = limS + slD;
              armSTp = tpS;
              armSAge = 0;
              armSBar = i;
              armSAtr = structCatr;
              lastArmedBias = "SHORT";
            }
          }
        }
      } else {
        if (!armLOn && !armSOn) {
          let goL =
            htfOkL &&
            prevLeftL &&
            nearLo &&
            loTouches >= 2 &&
            loTouches <= maxTouches &&
            bar.close >= lockLo &&
            cL >= armCloseLoc;
          let goS =
            htfOkS &&
            prevLeftS &&
            nearHi &&
            hiTouches >= 2 &&
            hiTouches <= maxTouches &&
            bar.close <= lockHi &&
            cS >= armCloseLoc;
          if (goL && goS) {
            if (bar.close - lockLo <= lockHi - bar.close) goS = false;
            else goL = false;
          }
          if (goL) {
            const limL = lockLo + limFrac * height;
            if (bar.close > limL + 0.08 * height) {
              const slD = Math.max(slAtrMult * structCatr, slBoxFrac * height, minStopPct * limL);
              const tpD = rr * slD;
              const tpL = limL + tpD;
              if (tpL <= lockHi - 0.02 * height && tpD / height <= maxTpBox) {
                armLOn = true;
                armLLim = limL;
                armLSl = limL - slD;
                armLTp = tpL;
                armLAge = 0;
                armLBar = i;
                armLAtr = structCatr;
                lastArmedBias = "LONG";
              }
            }
          } else if (goS) {
            const limS = lockHi - limFrac * height;
            if (bar.close < limS - 0.08 * height) {
              const slD = Math.max(slAtrMult * structCatr, slBoxFrac * height, minStopPct * limS);
              const tpD = rr * slD;
              const tpS = limS - tpD;
              if (tpS >= lockLo + 0.02 * height && tpD / height <= maxTpBox) {
                armSOn = true;
                armSLim = limS;
                armSSl = limS + slD;
                armSTp = tpS;
                armSAge = 0;
                armSBar = i;
                armSAtr = structCatr;
                lastArmedBias = "SHORT";
              }
            }
          }
        }
      }
    }
  }

  const last = bars[n - 1]!;
  const armedSetups: ArmedSetup[] = [];
  if (n - 1 >= WARMUP && posDir === 0 && n - 1 - lastFill >= 2) {
    if (armLOn && armLBar >= 0 && Number.isFinite(armLLim)) {
      armedSetups.push({
        indicator: "HAEG",
        side: "long",
        entry: armLLim,
        sl: armLSl,
        tp: armLTp,
        rr,
        atr: Number.isFinite(armLAtr) ? armLAtr : nat.catr[n - 1]!,
        armAge: armLAge,
        ftcWait: ttlBars,
        armedBarIndex: armLBar,
        armedBarTime: bars[armLBar]!.time,
        reason: `HALCYON Aegis ${rr}R ${isDualMode ? "dual" : "bounce"} long limit`,
        maxHoldBars: maxHold,
        cancelOnTp: false,
      });
    }
    if (armSOn && armSBar >= 0 && Number.isFinite(armSLim)) {
      armedSetups.push({
        indicator: "HAEG",
        side: "short",
        entry: armSLim,
        sl: armSSl,
        tp: armSTp,
        rr,
        atr: Number.isFinite(armSAtr) ? armSAtr : nat.catr[n - 1]!,
        armAge: armSAge,
        ftcWait: ttlBars,
        armedBarIndex: armSBar,
        armedBarTime: bars[armSBar]!.time,
        reason: `HALCYON Aegis ${rr}R ${isDualMode ? "dual" : "bounce"} short limit`,
        maxHoldBars: maxHold,
        cancelOnTp: false,
      });
    }
  }

  // Sort closest to current price first if both armed
  armedSetups.sort((a, b) => Math.abs(a.entry - last.close) - Math.abs(b.entry - last.close));
  const primary = armedSetups[0] ?? null;

  return {
    signals,
    lastAtr: nat.catr[n - 1] ?? NaN,
    lastClose: last.close,
    lastBias: prevLocked ? lastArmedBias : "FLAT",
    armed: primary ? (primary.side === "long" ? "LONG" : "SHORT") : null,
    armedSetup: primary,
    armedSetups,
  };
}

// ---------------------------------------------------------------------------
// 2. HALC — HALCYON Limit v2 (HALCYON_Limit_v2.txt)
// ---------------------------------------------------------------------------

function runHalc(bars: Bar[], tf: Timeframe): EngineResult {
  const n = bars.length;
  if (!n) return emptyResult();

  const is5 = tf === "5m";
  const is15 = tf === "15m";
  const is1h = tf === "1h";

  const boxLen = is5 ? 32 : is15 ? 20 : is1h ? 20 : 14;
  const sweepAtr = is5 ? 0.25 : is15 ? 0.15 : is1h ? 0.25 : 0.35;
  const slAtr = is5 ? 2.0 : is15 ? 1.6 : is1h ? 1.6 : 2.0;
  const rsiExt = is5 ? 39.0 : is15 ? 35.0 : is1h ? 35.0 : 39.0;
  const hoverMax = is5 ? 1 : is15 ? 2 : is1h ? 2 : 1;

  const tp1R = 0.45;
  const tp2R = 1.3;
  const tp1Frac = 0.7;
  const beOffsetR = 0.0;
  const maxHold = 48;
  const cooldownBars = 4;
  const minStopPct = 0.0018;
  const maxFeeRatio = 0.2;
  const feeBpsSide = 2.0;
  const adxMax = 24.0;
  const chopMin = 45.0;
  const atrSqMax = 0.96;
  const maxPrevTr = 1.7;
  const maxBodyAtr = 1.2;
  const emaSepMax = 1.5;
  const slopeMax = 0.9;
  const minBoxAtr = 1.1;
  const maxBoxAtr = 4.8;

  const high = bars.map((b) => b.high);
  const low = bars.map((b) => b.low);
  const close = bars.map((b) => b.close);
  const catrArr = customAtr(high, low, close);
  const atr14 = atr(high, low, close, 14);
  const atr100 = atr(high, low, close, 100);
  const ema21 = ema(close, 21);
  const ema84 = ema(close, 84);
  const ema200 = ema(close, 200);
  const rsi14 = rsi(close, 14);
  const { adx } = dmi(high, low, close, 14, 14);
  const tr = trueRange(high, low, close);
  const chopArr = calcChop(high, low, close, 14);
  const boxHiArr = highest(high, boxLen);
  const boxLoArr = lowest(low, boxLen);

  let lastFillBar = -9999;
  let prevArmLong = false;
  let prevArmShort = false;
  let prevLimL = NaN;
  let prevLimS = NaN;
  let prevSlDist = NaN;

  let lastArmLongNext = false;
  let lastArmShortNext = false;
  let lastLimL = NaN;
  let lastLimS = NaN;
  let lastSlDist = NaN;
  let lastRegimeOk = false;

  const signals: Signal[] = [];

  for (let i = 0; i < n; i++) {
    const bar = bars[i]!;
    const catr = catrArr[i]!;
    const a14 = atr14[i]!;
    const a100 = atr100[i]!;
    const atrRatio = Number.isFinite(a14) && Number.isFinite(a100) ? a14 / Math.max(a100, 1e-12) : NaN;
    const e21 = ema21[i]!;
    const e84 = ema84[i]!;
    const e200 = ema200[i]!;
    const rsiVal = rsi14[i]!;
    const adxVal = adx[i]!;
    const chopVal = chopArr[i]!;
    const boxHi = boxHiArr[i]!;
    const boxLo = boxLoArr[i]!;
    const boxHt = boxHi - boxLo;

    // 1. Check previous bar's resting 1-bar limit order on bar i
    const canFill = i - lastFillBar >= cooldownBars;
    const fillLong = canFill && prevArmLong && Number.isFinite(prevLimL) && bar.low <= prevLimL && bar.open > prevLimL;
    const fillShort =
      canFill && !fillLong && prevArmShort && Number.isFinite(prevLimS) && bar.high >= prevLimS && bar.open < prevLimS;

    if (fillLong || fillShort) {
      lastFillBar = i;
      const side: Side = fillLong ? "long" : "short";
      const filledPx = fillLong ? prevLimL : prevLimS;
      const filledSl = fillLong ? filledPx - prevSlDist : filledPx + prevSlDist;
      const filledTp1 = fillLong ? filledPx + tp1R * prevSlDist : filledPx - tp1R * prevSlDist;
      const filledTp2 = fillLong ? filledPx + tp2R * prevSlDist : filledPx - tp2R * prevSlDist;
      const sameBarSl = fillLong ? bar.low <= filledSl : bar.high >= filledSl;
      if (!sameBarSl && i >= WARMUP) {
        signals.push({
          barIndex: i,
          barTime: bar.time,
          indicator: "HALC",
          side,
          entry: filledPx,
          sl: filledSl,
          tp: filledTp2,
          rr: tp2R,
          atr: Number.isFinite(catr) ? catr : prevSlDist / slAtr,
          reason: `HALCYON Limit v2 ${side} · TP1 +${tp1R}R / TP2 +${tp2R}R`,
          tp1: filledTp1,
          tp1Frac,
          beOffsetR,
          maxHoldBars: maxHold,
          cancelOnTp: false,
          openGapGuard: true,
          replaceEveryBar: true,
        });
      }
    }

    // 2. Evaluate closed bar i for NEXT bar resting limit
    let hovL = 0;
    let hovS = 0;
    if (Number.isFinite(boxHi) && Number.isFinite(boxLo) && boxHt > 0 && i >= 3) {
      for (let k = 0; k <= 3; k++) {
        const bk = bars[i - k]!;
        if (bk.low <= boxLo + 0.1 * boxHt && bk.close <= boxLo + 0.25 * boxHt) hovL += 1;
        if (bk.high >= boxHi - 0.1 * boxHt && bk.close >= boxHi - 0.25 * boxHt) hovS += 1;
      }
    }

    const slope84 =
      i >= 12 && Number.isFinite(catr) && catr > 0 && Number.isFinite(e84) && Number.isFinite(ema84[i - 12])
        ? Math.abs(e84 - ema84[i - 12]!) / catr
        : 99.0;

    const regimeOk =
      Number.isFinite(catr) &&
      catr > 0 &&
      Number.isFinite(boxHt) &&
      boxHt > 0 &&
      Number.isFinite(adxVal) &&
      adxVal <= adxMax &&
      Number.isFinite(chopVal) &&
      chopVal >= chopMin &&
      Number.isFinite(atrRatio) &&
      atrRatio <= atrSqMax &&
      tr[i]! <= maxPrevTr * catr &&
      Math.abs(bar.close - bar.open) <= maxBodyAtr * catr &&
      Number.isFinite(e21) &&
      Number.isFinite(e84) &&
      Math.abs(e21 - e84) <= emaSepMax * catr &&
      slope84 <= slopeMax &&
      boxHt >= minBoxAtr * catr &&
      boxHt <= maxBoxAtr * catr;

    const limL = boxLo - sweepAtr * catr;
    const limS = boxHi + sweepAtr * catr;
    const slDist = Number.isFinite(catr) ? Math.max(slAtr * catr, minStopPct * bar.close) : NaN;
    const feeOk = Number.isFinite(slDist) && slDist > 0 && ((2.0 * feeBpsSide) / 10000.0) * bar.close / slDist <= maxFeeRatio;

    const emaOkL = Number.isFinite(e200) && bar.close >= e200;
    const emaOkS = Number.isFinite(e200) && bar.close <= e200;

    const armLongNext =
      regimeOk &&
      feeOk &&
      hovL <= hoverMax &&
      emaOkL &&
      Number.isFinite(rsiVal) &&
      rsiVal <= rsiExt &&
      bar.close > limL + 0.08 * catr;

    const armShortNext =
      regimeOk &&
      feeOk &&
      hovS <= hoverMax &&
      emaOkS &&
      Number.isFinite(rsiVal) &&
      rsiVal >= 100.0 - rsiExt &&
      bar.close < limS - 0.08 * catr;

    prevArmLong = armLongNext;
    prevArmShort = armShortNext;
    prevLimL = limL;
    prevLimS = limS;
    prevSlDist = slDist;

    if (i === n - 1) {
      lastArmLongNext = armLongNext;
      lastArmShortNext = armShortNext;
      lastLimL = limL;
      lastLimS = limS;
      lastSlDist = slDist;
      lastRegimeOk = regimeOk;
    }
  }

  const last = bars[n - 1]!;
  let armedSetup: ArmedSetup | null = null;
  // Next bar is n; cooldown requires (n - lastFillBar) >= cooldownBars
  if (n - 1 >= WARMUP && n - lastFillBar >= cooldownBars && (lastArmLongNext || lastArmShortNext)) {
    const isL = lastArmLongNext;
    const side: Side = isL ? "long" : "short";
    const px = isL ? lastLimL : lastLimS;
    const slP = isL ? px - lastSlDist : px + lastSlDist;
    const t1P = isL ? px + tp1R * lastSlDist : px - tp1R * lastSlDist;
    const t2P = isL ? px + tp2R * lastSlDist : px - tp2R * lastSlDist;
    if (Number.isFinite(px) && Number.isFinite(slP) && Number.isFinite(t2P)) {
      armedSetup = {
        indicator: "HALC",
        side,
        entry: px,
        sl: slP,
        tp: t2P,
        rr: tp2R,
        atr: catrArr[n - 1] ?? NaN,
        armAge: 0,
        ftcWait: 1,
        armedBarIndex: n - 1,
        armedBarTime: last.time,
        reason: `HALCYON Limit v2 ${side} · TP1 +${tp1R}R / TP2 +${tp2R}R`,
        tp1: t1P,
        tp1Frac,
        beOffsetR,
        maxHoldBars: maxHold,
        cancelOnTp: false,
        openGapGuard: true,
        replaceEveryBar: true,
      };
    }
  }

  return {
    signals,
    lastAtr: catrArr[n - 1] ?? NaN,
    lastClose: last.close,
    lastBias: lastArmLongNext ? "LONG" : lastArmShortNext ? "SHORT" : lastRegimeOk ? "FLAT" : "FLAT",
    armed: armedSetup ? (armedSetup.side === "long" ? "LONG" : "SHORT") : null,
    armedSetup,
    armedSetups: armedSetup ? [armedSetup] : [],
  };
}

// ---------------------------------------------------------------------------
// 3. HORI — HALCYON Orion — TRex Limit v2 (halcyon-orion-trex-limit-15m.txt)
// ---------------------------------------------------------------------------

function runHori(bars: Bar[], tf: Timeframe, htfBars?: Bar[], htfMap?: HtfMap): EngineResult {
  const n = bars.length;
  if (!n) return emptyResult();

  const is5m = tf === "5m";
  const is15m = tf === "15m";
  const is1h = tf === "1h";
  const is4h = tf === "4h";

  const boxLen = is5m ? 16 : is15m ? 14 : is1h ? 14 : 10;
  const minCompress = is4h ? 2 : 3;
  const unlockBars = 12;
  const adxMax = is4h ? 32.0 : is1h ? 28.0 : 27.0;
  const adxKill = 31.0;
  const squeezeMax = is4h ? 1.12 : 1.06;
  const chopMin = is4h ? 36.0 : is1h ? 42.0 : 44.0;
  const erMax = is4h ? 0.44 : is1h || is5m ? 0.36 : 0.34;
  const emaSepMax = 1.5;
  const emaSlopeMax = is4h ? 1.2 : 0.9;
  const minRangeAtr = 1.1;
  const maxRangeAtr = 5.5;
  const minBoxPct = is5m ? 0.002 : is15m ? 0.003 : is1h ? 0.004 : 0.006;
  const htfAdxMax = is4h ? 42.0 : is1h ? 28.0 : 30.0;
  const htfErMax = is4h ? 0.62 : 0.4;
  const htfBiasSep = 1.6;

  const rr = is4h || is5m ? 0.75 : is1h ? 0.78 : 0.8;
  const shAtrOffset = is4h ? 0.22 : is5m ? 0.42 : 0.36;
  const slAtrMult = is4h ? 1.05 : is1h ? 1.25 : 1.15;
  const minStopPct = is5m ? 0.003 : 0.004;
  const maxSlFrac = is1h || is4h ? 0.68 : 0.62;
  const bufferFrac = 0.03;
  const awayPct = 0.24;
  const edgePct = 0.22;
  const cooldown = 2;
  const maxBoxAge = 56;
  const maxBoxTrades = 2;
  const ftcWait = 18;
  const rsiGuard = 58.0;
  const maxHold = 52; // from قانون استفاده.txt: maxHoldBarsInPosition: 52

  const high = bars.map((b) => b.high);
  const low = bars.map((b) => b.low);
  const close = bars.map((b) => b.close);

  const catrArr = customAtr(high, low, close);
  const atr14 = atr(high, low, close, 14);
  const atr100 = atr(high, low, close, 100);
  const ema21 = ema(close, 21);
  const ema84 = ema(close, 84);
  const { adx } = dmi(high, low, close, 14, 14);
  const chopArr = calcChop(high, low, close, 14);
  const erArr = kaufmanEr(close, 20);
  const rsi14 = rsi(close, 14);

  const bHiArr = highest(high, boxLen);
  const bLoArr = lowest(low, boxLen);
  const hiBarArr = highestbars(high, boxLen);
  const loBarArr = lowestbars(low, boxLen);

  // HTF alignment: request.security(..., [adx[1], er[1], _localSep[1]], lookahead_off)
  const htfTf = HTF_OF[tf];
  const htf = getHtfBars(bars, tf, htfTf, htfMap, htfBars);
  const htfTimes = htf.map((b) => b.time);
  const hHigh = htf.map((b) => b.high);
  const hLow = htf.map((b) => b.low);
  const hClose = htf.map((b) => b.close);
  const hCatr = customAtr(hHigh, hLow, hClose);
  const hEma21 = ema(hClose, 21);
  const hEma84 = ema(hClose, 84);
  const { adx: hAdx } = dmi(hHigh, hLow, hClose, 14, 14);
  const hEr = kaufmanEr(hClose, 20);
  const hSep = hCatr.map((c, idx) =>
    Number.isFinite(c) && c > 0 && Number.isFinite(hEma21[idx]) && Number.isFinite(hEma84[idx])
      ? (hEma21[idx]! - hEma84[idx]!) / c
      : 0,
  );

  const barMs = TF_MS[tf];
  const htfMs = TF_MS[htfTf];

  let compressRun = 0;
  let unlockRun = 0;
  let locked = false;
  let lockHi = NaN;
  let lockLo = NaN;
  let boxAge = 0;
  let boxTrades = 0;
  let loTouches = 0;
  let hiTouches = 0;
  let leftLo = false;
  let leftHi = false;
  let lastFill = -9999;

  let armed = false;
  let armDir = 0;
  let armLimit = NaN;
  let armSl = NaN;
  let armTp = NaN;
  let armAge = 0;
  let armBar = -1;
  let armAtr = NaN;

  let inPos = false;
  let posDir = 0;
  let posSl = NaN;
  let posTp = NaN;
  let posStart = -1;

  const signals: Signal[] = [];
  let lastBias: "LONG" | "SHORT" | "FLAT" = "FLAT";

  for (let i = 0; i < n; i++) {
    const bar = bars[i]!;
    const c = bar.close;
    const catr = catrArr[i]!;
    const a14 = atr14[i]!;
    const a100 = atr100[i]!;
    const atrRatio = Number.isFinite(a100) && a100 > 0 && Number.isFinite(a14) ? a14 / a100 : 1.0;
    const e21 = ema21[i]!;
    const e84 = ema84[i]!;
    const adxV = adx[i]!;
    const chopV = chopArr[i]!;
    const erV = erArr[i]!;
    const rsiV = rsi14[i]!;

    const htfIdxCur = htfAtIndex(htfTimes, bar.time + barMs, htfMs);
    const hPrev = htfIdxCur - 1; // [1] inside request.security(..., lookahead_off)
    const htfAdx = hPrev >= 0 ? hAdx[hPrev]! : NaN;
    const htfEr = hPrev >= 0 ? hEr[hPrev]! : NaN;
    const htfSep = hPrev >= 0 ? hSep[hPrev]! : NaN;

    const htfOk = (!Number.isFinite(htfAdx) || htfAdx <= htfAdxMax) && (!Number.isFinite(htfEr) || htfEr <= htfErMax);
    const htfBias = Number.isFinite(htfSep) && htfSep > htfBiasSep ? 1 : Number.isFinite(htfSep) && htfSep < -htfBiasSep ? -1 : 0;
    lastBias = htfBias === 1 ? "LONG" : htfBias === -1 ? "SHORT" : "FLAT";

    const bHi = i > 0 ? bHiArr[i - 1]! : NaN;
    const bLo = i > 0 ? bLoArr[i - 1]! : NaN;
    const hiBar = i > 0 && Number.isFinite(hiBarArr[i - 1]) ? Math.abs(hiBarArr[i - 1]!) : NaN;
    const loBar = i > 0 && Number.isFinite(loBarArr[i - 1]) ? Math.abs(loBarArr[i - 1]!) : NaN;
    const ht = bHi - bLo;

    let compressing = false;
    if (Number.isFinite(catr) && catr > 0 && Number.isFinite(ht) && ht > 0) {
      const ha = ht / catr;
      const adxOk = !Number.isFinite(adxV) || adxV <= adxMax;
      const sqOk = atrRatio <= squeezeMax;
      const chopOk = !Number.isFinite(chopV) || chopV >= chopMin;
      const erOk = !Number.isFinite(erV) || erV <= erMax;
      const emaOk = !Number.isFinite(e21) || !Number.isFinite(e84) || Math.abs(e21 - e84) <= emaSepMax * catr;
      const slopeOk =
        i < 8 || !Number.isFinite(e21) || !Number.isFinite(ema21[i - 8]) || Math.abs(e21 - ema21[i - 8]!) <= emaSlopeMax * catr;
      const ageOk = Number.isFinite(hiBar) && Number.isFinite(loBar) && hiBar >= 1 && loBar >= 1;
      const widthOk = ha >= minRangeAtr && ha <= maxRangeAtr;
      const pctOk = ht / c >= minBoxPct;
      compressing = adxOk && sqOk && chopOk && erOk && emaOk && slopeOk && ageOk && widthOk && pctOk && htfOk;
    }

    compressRun = compressing ? compressRun + 1 : 0;
    unlockRun = compressing ? 0 : unlockRun + 1;

    // Active position exit check
    if (inPos) {
      const hitSl = posDir === 1 ? bar.low <= posSl : bar.high >= posSl;
      const hitTp = posDir === 1 ? bar.high >= posTp : bar.low <= posTp;
      const hitTime = i - posStart >= maxHold;
      if (hitSl || hitTp || hitTime) {
        inPos = false;
      }
    }

    let justLocked = false;
    if (!locked) {
      if (compressRun >= minCompress && Number.isFinite(catr) && catr > 0 && Number.isFinite(bHi)) {
        locked = true;
        lockHi = bHi;
        lockLo = bLo;
        boxAge = 0;
        boxTrades = 0;
        justLocked = true;
        loTouches = 1;
        hiTouches = 1;
        const ht0 = lockHi - lockLo;
        leftLo = c >= lockLo + awayPct * ht0;
        leftHi = c <= lockHi - awayPct * ht0;
        armed = false;
      }
    } else {
      boxAge += 1;
      const curH = lockHi - lockLo;
      const broke = Number.isFinite(catr) && (c > lockHi + 0.12 * catr || c < lockLo - 0.12 * catr);
      const adxDead = Number.isFinite(adxV) && adxV >= adxKill;
      const expired = boxAge > maxBoxAge || boxTrades >= maxBoxTrades;
      if (broke || adxDead || unlockRun >= unlockBars || expired || !Number.isFinite(curH) || curH <= 0) {
        locked = false;
        armed = false;
      }
    }

    if (!locked) {
      loTouches = 0;
      hiTouches = 0;
      leftLo = false;
      leftHi = false;
    }

    // 1) Check if currently armed resting Limit Order filled on this bar
    if (locked && !justLocked && armed && !inPos) {
      armAge += 1;
      if (armAge > ftcWait) {
        armed = false;
        armDir = 0;
      } else {
        const isFilled = armDir === 1 ? bar.low <= armLimit : bar.high >= armLimit;
        if (isFilled && i - lastFill >= cooldown) {
          const sameBarSl = armDir === 1 ? bar.low <= armSl : bar.high >= armSl;
          if (armDir === 1) leftLo = false;
          else leftHi = false;
          lastFill = i;
          boxTrades += 1;
          if (!sameBarSl) {
            inPos = true;
            posDir = armDir;
            posSl = armSl;
            posTp = armTp;
            posStart = i;
            if (i >= WARMUP) {
              const side: Side = armDir === 1 ? "long" : "short";
              signals.push({
                barIndex: i,
                barTime: bar.time,
                indicator: "HORI",
                side,
                entry: armLimit,
                sl: armSl,
                tp: armTp,
                rr,
                atr: Number.isFinite(armAtr) ? armAtr : catr,
                reason: `HALCYON Orion ${rr}R stop-hunt ${side} limit`,
                maxHoldBars: maxHold,
                cancelOnTp: false,
              });
            }
          }
          armed = false;
          armDir = 0;
        }
      }
    }

    // 2) Arm an Advance Limit Order BEFORE price reaches liquidity sweep zone
    if (locked && !justLocked && !armed && !inPos && i - lastFill >= cooldown && Number.isFinite(catr) && catr > 0) {
      const height = lockHi - lockLo;
      if (height > 0) {
        const nearLo = bar.low <= lockLo + edgePct * height;
        const nearHi = bar.high >= lockHi - edgePct * height;
        if (nearLo) loTouches += 1;
        else if (c >= lockLo + awayPct * height) leftLo = true;
        if (nearHi) hiTouches += 1;
        else if (c <= lockHi - awayPct * height) leftHi = true;

        const rng = Math.max(bar.high - bar.low, EPS);
        const clL = (c - bar.low) / rng;
        const clS = (bar.high - c) / rng;
        let goL = leftLo && nearLo && loTouches >= 2 && c >= lockLo && clL >= 0.45;
        let goS = leftHi && nearHi && hiTouches >= 2 && c <= lockHi && clS >= 0.45;

        if (!goL && !goS) {
          const mid = 0.5 * (lockLo + lockHi);
          if (c >= lockLo + awayPct * height && c <= lockHi - awayPct * height) {
            if (c >= mid) goL = true;
            else goS = true;
          }
        }

        if (htfBias === 1) goS = false;
        if (htfBias === -1) goL = false;
        if (Number.isFinite(rsiV)) {
          if (rsiV > rsiGuard) goL = false;
          if (rsiV < 100.0 - rsiGuard) goS = false;
        }
        if (goL && goS) {
          if (c - lockLo <= lockHi - c) goS = false;
          else goL = false;
        }

        const candSide = goL ? 1 : goS ? -1 : 0;
        if (candSide !== 0) {
          const limPx = candSide === 1 ? lockLo - shAtrOffset * catr : lockHi + shAtrOffset * catr;
          const validLim = candSide === 1 ? limPx < c : limPx > c;
          if (validLim) {
            const slDist = Math.max(slAtrMult * catr, minStopPct * limPx);
            const slPx = candSide === 1 ? limPx - slDist : limPx + slDist;
            const tpPx = candSide === 1 ? limPx + rr * slDist : limPx - rr * slDist;
            const fit =
              candSide === 1 ? tpPx <= lockHi - bufferFrac * height : tpPx >= lockLo + bufferFrac * height;
            if (fit && slDist <= maxSlFrac * height) {
              armed = true;
              armDir = candSide;
              armLimit = limPx;
              armSl = slPx;
              armTp = tpPx;
              armAge = 0;
              armBar = i;
              armAtr = catr;
            }
          }
        }
      }
    }
  }

  const last = bars[n - 1]!;
  let armedSetup: ArmedSetup | null = null;
  if (n - 1 >= WARMUP && armed && armDir !== 0 && armBar >= 0 && !inPos && Number.isFinite(armLimit)) {
    const side: Side = armDir === 1 ? "long" : "short";
    armedSetup = {
      indicator: "HORI",
      side,
      entry: armLimit,
      sl: armSl,
      tp: armTp,
      rr,
      atr: Number.isFinite(armAtr) ? armAtr : catrArr[n - 1]!,
      armAge,
      ftcWait,
      armedBarIndex: armBar,
      armedBarTime: bars[armBar]!.time,
      reason: `HALCYON Orion ${rr}R stop-hunt ${side} limit`,
      maxHoldBars: maxHold,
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
// 4. HVES — HALCYON Vesper Limit Pro (halcyon_vesper_limit_pro_15m.txt)
// ---------------------------------------------------------------------------

function runHves(bars: Bar[], tf: Timeframe, htfBars?: Bar[], htfMap?: HtfMap): EngineResult {
  const n = bars.length;
  if (!n) return emptyResult();

  const is5 = tf === "5m";
  const is15 = tf === "15m";
  const is1h = tf === "1h";
  const is4h = tf === "4h";

  const boxLen = is5 ? 24 : is15 ? 20 : is1h ? 18 : 14;
  const minCompress = is5 ? 4 : is15 ? 3 : is1h ? 3 : 2;
  const unlockBars = 14;
  const lockAdxMax = is5 ? 24.0 : is15 ? 28.0 : 26.0;
  const lockSqMax = is5 ? 0.98 : is15 ? 1.05 : 1.0;
  const lockChopMin = is5 ? 46.0 : is15 ? 42.0 : is1h ? 44.0 : 42.0;
  const lockEmaSep = is5 ? 1.5 : is15 ? 1.8 : is1h ? 1.6 : 1.8;
  const minRangeAtr = is5 ? 1.4 : is15 ? 1.4 : is1h ? 1.2 : 1.1;
  const maxRangeAtr = is5 ? 5.5 : 6.0;
  const breakAtr = 0.35;
  const adxKill = 32.0;

  const sweepAtr = is5 ? 0.65 : is15 ? 0.5 : is1h ? 0.55 : 0.35;
  const slAtr = is5 ? 1.6 : is15 ? 1.4 : is1h ? 1.45 : 1.45;
  const rr = is5 ? 0.9 : is15 ? 0.85 : is1h ? 0.95 : 0.85;
  const maxTouches = is5 ? 2 : is15 ? 3 : is1h ? 3 : 2;
  const minBoxPct = is5 ? 0.01 : is15 ? 0.01 : is1h ? 0.012 : 0.015;

  const minStopPct = is5 ? 0.0055 : is15 ? 0.005 : is1h ? 0.005 : 0.006;
  const armAdxMax = is5 ? 22.0 : 24.0;
  const armChopMin = is5 ? 48.0 : is15 ? 46.0 : is1h ? 46.0 : 44.0;
  const armSqMax = is5 ? 0.94 : is15 ? 0.98 : is1h ? 0.98 : 0.96;
  const armEmaSepMax = is5 ? 1.4 : is15 ? 1.8 : is1h ? 1.5 : 1.4;
  const maxArmTrAtr = is5 ? 1.3 : is15 ? 1.4 : is1h ? 1.4 : 1.3;
  const htfAdxMax = is5 ? 22.0 : is15 ? 24.0 : is1h ? 24.0 : 28.0;
  const htfChopMin = is5 ? 46.0 : is15 ? 44.0 : is1h ? 44.0 : 40.0;
  const trendGuard = is5 ? 15.0 : 16.0;
  const validBars = is5 ? 24 : is15 ? 20 : is1h ? 16 : 14;
  const maxHold = is5 ? 96 : is15 ? 72 : is1h ? 40 : 28;
  const tpCapBoxFrac = is4h ? 0.98 : 0.95;

  const high = bars.map((b) => b.high);
  const low = bars.map((b) => b.low);
  const close = bars.map((b) => b.close);

  const catrArr = customAtr(high, low, close);
  const atr14 = atr(high, low, close, 14);
  const atr100 = atr(high, low, close, 100);
  const ema21 = ema(close, 21);
  const ema84 = ema(close, 84);
  const { adx } = dmi(high, low, close, 14, 14);
  const chopArr = calcChop(high, low, close, 14);
  const trArr = trueRange(high, low, close);

  const boxHiArr = highest(high, boxLen);
  const boxLoArr = lowest(low, boxLen);
  const hiAgeArr = highestbars(high, boxLen);
  const loAgeArr = lowestbars(low, boxLen);

  // HTF state (closed HTF bar via htfAtIndex)
  const htfTf = HTF_OF[tf];
  const htf = getHtfBars(bars, tf, htfTf, htfMap, htfBars);
  const htfTimes = htf.map((b) => b.time);
  const hHigh = htf.map((b) => b.high);
  const hLow = htf.map((b) => b.low);
  const hClose = htf.map((b) => b.close);
  const hCatr = customAtr(hHigh, hLow, hClose);
  const hEma21 = ema(hClose, 21);
  const hEma84 = ema(hClose, 84);
  const { adx: hAdx } = dmi(hHigh, hLow, hClose, 14, 14);
  const hChop = calcChop(hHigh, hLow, hClose, 14);
  const hEmaDiff = hCatr.map((c, idx) =>
    Number.isFinite(c) && c > 0 && Number.isFinite(hEma21[idx]) && Number.isFinite(hEma84[idx])
      ? (hEma21[idx]! - hEma84[idx]!) / c
      : 0,
  );

  const barMs = TF_MS[tf];
  const htfMs = TF_MS[htfTf];

  let compressRun = 0;
  let unlockRun = 0;
  let locked = false;
  let lockHi = NaN;
  let lockLo = NaN;
  let lockCatr = NaN;
  let prevLocked = false;

  let loTouches = 0;
  let hiTouches = 0;
  let leftLo = false;
  let leftHi = false;
  let prevNearLo = false;
  let prevNearHi = false;
  let lastFill = -9999;

  let armDir = 0;
  let armPx = NaN;
  let armSl = NaN;
  let armTp = NaN;
  let armAge = 0;
  let armBar = -1;
  let armAtr = NaN;

  let posDir = 0;
  let posSl = NaN;
  let posTp = NaN;
  let posBar = 0;

  const signals: Signal[] = [];
  let lastBias: "LONG" | "SHORT" | "FLAT" = "FLAT";

  for (let i = 0; i < n; i++) {
    const bar = bars[i]!;
    const c = bar.close;
    const catr = catrArr[i]!;
    const atrRatio =
      Number.isFinite(atr14[i]) && Number.isFinite(atr100[i]) ? atr14[i]! / Math.max(atr100[i]!, 1e-12) : NaN;
    const e21 = ema21[i]!;
    const e84 = ema84[i]!;
    const adxV = adx[i]!;
    const chopV = chopArr[i]!;
    const trNow = trArr[i]!;

    const htfIdx = htfAtIndex(htfTimes, bar.time + barMs, htfMs);
    const htfAdx = htfIdx >= 0 ? hAdx[htfIdx]! : NaN;
    const htfChop = htfIdx >= 0 ? hChop[htfIdx]! : NaN;
    const htfEmaDiff = htfIdx >= 0 ? hEmaDiff[htfIdx]! : NaN;
    lastBias = Number.isFinite(htfEmaDiff) && htfEmaDiff > 0.25 ? "LONG" : Number.isFinite(htfEmaDiff) && htfEmaDiff < -0.25 ? "SHORT" : "FLAT";

    // Box Compression Lock State Machine
    const boxHi = i > 0 ? boxHiArr[i - 1]! : NaN;
    const boxLo = i > 0 ? boxLoArr[i - 1]! : NaN;
    const hiAge = i > 0 && Number.isFinite(hiAgeArr[i - 1]) ? Math.abs(hiAgeArr[i - 1]!) : NaN;
    const loAge = i > 0 && Number.isFinite(loAgeArr[i - 1]) ? Math.abs(loAgeArr[i - 1]!) : NaN;
    const htCand = boxHi - boxLo;

    let compressing = false;
    if (Number.isFinite(catr) && catr > 0 && Number.isFinite(htCand) && htCand > 0) {
      const ha = htCand / catr;
      const adxOk = !Number.isFinite(adxV) || adxV <= lockAdxMax;
      const sqOk = !Number.isFinite(atrRatio) || atrRatio <= lockSqMax;
      const chopOk = !Number.isFinite(chopV) || chopV >= lockChopMin;
      const emaOk = !Number.isFinite(e21) || !Number.isFinite(e84) || Math.abs(e21 - e84) <= lockEmaSep * catr;
      const ageOk = Number.isFinite(hiAge) && Number.isFinite(loAge) && hiAge >= 1 && loAge >= 1;
      const widthOk = ha >= minRangeAtr && ha <= maxRangeAtr;
      compressing = adxOk && sqOk && chopOk && emaOk && ageOk && widthOk;
    }

    compressRun = compressing ? compressRun + 1 : 0;
    unlockRun = compressing ? 0 : unlockRun + 1;

    if (!locked && compressRun >= minCompress && Number.isFinite(catr) && catr > 0 && Number.isFinite(boxHi)) {
      locked = true;
      lockHi = boxHi;
      lockLo = boxLo;
      lockCatr = catr;
    }

    const height = lockHi - lockLo;
    const broke = locked && Number.isFinite(catr) && (c > lockHi + breakAtr * catr || c < lockLo - breakAtr * catr);
    const adxDead = locked && Number.isFinite(adxV) && adxV >= adxKill;

    if (locked && (broke || adxDead || unlockRun >= unlockBars || !Number.isFinite(height) || height <= 0)) {
      locked = false;
      lockHi = NaN;
      lockLo = NaN;
      lockCatr = NaN;
    }

    const justLocked = locked && !prevLocked;
    prevLocked = locked;

    // 1. Manage open position exit
    if (posDir !== 0) {
      const slHit = posDir === 1 ? bar.low <= posSl : bar.high >= posSl;
      const tpHit = posDir === 1 ? bar.high >= posTp : bar.low <= posTp;
      const toHit = i - posBar >= maxHold;
      if (slHit || tpHit || toHit) {
        posDir = 0;
        posSl = NaN;
        posTp = NaN;
      }
    }

    // 2. Check resting Limit Order fill or cancellation (armed strictly on earlier bar)
    if (armDir !== 0 && posDir === 0) {
      if (!locked) {
        armDir = 0;
        armPx = NaN;
      } else {
        const isL = armDir === 1;
        const filled = isL ? bar.low <= armPx : bar.high >= armPx;
        if (filled) {
          const fillPx = isL ? Math.min(bar.open, armPx) : Math.max(bar.open, armPx);
          const sameBarSl = isL ? bar.low <= armSl : bar.high >= armSl;
          lastFill = i;
          if (isL) leftLo = false;
          else leftHi = false;
          if (!sameBarSl) {
            posDir = armDir;
            posSl = armSl;
            posTp = armTp;
            posBar = i;
            if (i >= WARMUP) {
              const side: Side = isL ? "long" : "short";
              signals.push({
                barIndex: i,
                barTime: bar.time,
                indicator: "HVES",
                side,
                entry: fillPx,
                sl: armSl,
                tp: armTp,
                rr,
                atr: Number.isFinite(armAtr) ? armAtr : catr,
                reason: `HALCYON Vesper ${rr}R stop-hunt ${side} limit`,
                maxHoldBars: maxHold,
                cancelOnTp: true,
              });
            }
          }
          armDir = 0;
          armPx = NaN;
          armSl = NaN;
          armTp = NaN;
        } else {
          armAge += 1;
          const tpFirst = isL ? bar.high >= armTp : bar.low <= armTp;
          const outClose = isL ? c < lockLo : c > lockHi;
          if (armAge >= validBars || outClose || tpFirst) {
            armDir = 0;
            armPx = NaN;
            armSl = NaN;
            armTp = NaN;
          }
        }
      }
    }

    // 3. Reset or update touch tracking inside locked coil
    if (justLocked) {
      loTouches = 1;
      hiTouches = 1;
      const ht0 = lockHi - lockLo;
      leftLo = c >= lockLo + 0.28 * ht0;
      leftHi = c <= lockHi - 0.28 * ht0;
      armDir = 0;
      armPx = NaN;
      prevNearLo = false;
      prevNearHi = false;
    }

    if (!locked) {
      loTouches = 0;
      hiTouches = 0;
      leftLo = false;
      leftHi = false;
      armDir = 0;
      armPx = NaN;
      prevNearLo = false;
      prevNearHi = false;
    }

    if (locked && !justLocked && Number.isFinite(height) && height > 0) {
      const nearLo = bar.low <= lockLo + 0.18 * height;
      const nearHi = bar.high >= lockHi - 0.18 * height;
      if (nearLo && !prevNearLo) loTouches += 1;
      if (nearHi && !prevNearHi) hiTouches += 1;
      if (!nearLo && c >= lockLo + 0.28 * height) leftLo = true;
      if (!nearHi && c <= lockHi - 0.28 * height) leftHi = true;
      prevNearLo = nearLo;
      prevNearHi = nearHi;

      // 4. Arm next pre-placed Stop-Hunt Limit Order at bar close
      const useCatr = Number.isFinite(lockCatr) && lockCatr > 0 ? lockCatr : catr;
      if (posDir === 0 && armDir === 0 && i - lastFill >= 2 && Number.isFinite(useCatr) && useCatr > 0) {
        const eSep = Number.isFinite(e21) && Number.isFinite(e84) && catr > 0 ? Math.abs(e21 - e84) / Math.max(catr, 1e-12) : 99;
        const regOk =
          trNow <= maxArmTrAtr * catr &&
          (!Number.isFinite(adxV) || adxV <= armAdxMax) &&
          (!Number.isFinite(chopV) || chopV >= armChopMin) &&
          (!Number.isFinite(atrRatio) || atrRatio <= armSqMax) &&
          eSep <= armEmaSepMax &&
          (!Number.isFinite(htfAdx) || htfAdx <= htfAdxMax) &&
          (!Number.isFinite(htfChop) || htfChop >= htfChopMin) &&
          height / c >= minBoxPct;

        if (regOk) {
          const allowL = !Number.isFinite(htfAdx) || htfAdx <= trendGuard || !Number.isFinite(htfEmaDiff) || htfEmaDiff >= -0.25;
          const allowS = !Number.isFinite(htfAdx) || htfAdx <= trendGuard || !Number.isFinite(htfEmaDiff) || htfEmaDiff <= 0.25;
          const mid = (lockHi + lockLo) * 0.5;
          const canL = allowL && leftLo && loTouches <= maxTouches && c > lockLo + 0.12 * height && c <= mid + 0.12 * height;
          const canS = allowS && leftHi && hiTouches <= maxTouches && c < lockHi - 0.12 * height && c >= mid - 0.12 * height;

          let candSide = 0;
          if (canL && canS) candSide = c <= mid ? 1 : -1;
          else if (canL) candSide = 1;
          else if (canS) candSide = -1;

          if (candSide !== 0) {
            const px = candSide === 1 ? lockLo - sweepAtr * useCatr : lockHi + sweepAtr * useCatr;
            const slDist = Math.max(slAtr * useCatr, minStopPct * px);
            const tp = candSide === 1 ? px + rr * slDist : px - rr * slDist;
            const roomOk =
              candSide === 1 ? tp <= lockLo + tpCapBoxFrac * height : tp >= lockHi - tpCapBoxFrac * height;
            if (roomOk) {
              armDir = candSide;
              armPx = px;
              armSl = candSide === 1 ? px - slDist : px + slDist;
              armTp = tp;
              armAge = 0;
              armBar = i;
              armAtr = useCatr;
            }
          }
        }
      }
    }
  }

  const last = bars[n - 1]!;
  let armedSetup: ArmedSetup | null = null;
  if (n - 1 >= WARMUP && armDir !== 0 && armBar >= 0 && posDir === 0 && Number.isFinite(armPx)) {
    const side: Side = armDir === 1 ? "long" : "short";
    armedSetup = {
      indicator: "HVES",
      side,
      entry: armPx,
      sl: armSl,
      tp: armTp,
      rr,
      atr: Number.isFinite(armAtr) ? armAtr : catrArr[n - 1]!,
      armAge,
      ftcWait: validBars,
      armedBarIndex: armBar,
      armedBarTime: bars[armBar]!.time,
      reason: `HALCYON Vesper ${rr}R stop-hunt ${side} limit`,
      maxHoldBars: maxHold,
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

export function runCoilEngine(
  bars: Bar[],
  tf: Timeframe,
  name: HalcyonName,
  htfBars?: Bar[],
  _htf2Bars?: Bar[],
  htfMap?: HtfMap,
): EngineResult {
  if (name === "HAEG") return runHaeg(bars, tf, htfBars, htfMap);
  if (name === "HALC") return runHalc(bars, tf);
  if (name === "HORI") return runHori(bars, tf, htfBars, htfMap);
  return runHves(bars, tf, htfBars, htfMap);
}
