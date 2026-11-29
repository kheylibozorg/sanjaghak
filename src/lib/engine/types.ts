export type Timeframe = "5m" | "15m" | "1h" | "4h";
export type KlineTf = Timeframe | "1d" | "1w";
export type Side = "long" | "short";
export type ApexName = "APEX1" | "APEX15" | "APEX2";
export type HalcyonName = "HAEG" | "HVES" | "HORI" | "HALC";
export type TrexName = "TREX1" | "TREX12";
export type KetexName = "KETEX";
export type ShetexName = "SHETEX";
export type IndicatorName = ApexName | HalcyonName | TrexName | KetexName | ShetexName;
export type VenueId = "paper" | "hyperliquid" | "lighter" | "aster" | "ourbit";
export type TradeMode = "paper" | "live";
export type SidesFilter = "Both" | "Long" | "Short";

export type Bar = {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
};

export type HtfMap = Partial<Record<KlineTf, Bar[]>>;

export const INDICATOR_LABEL: Record<IndicatorName, string> = {
  APEX1: "1R",
  APEX15: "1.5R",
  APEX2: "2R",
  HAEG: "Aegis",
  HVES: "Vesper",
  HORI: "Orion",
  HALC: "Coil",
  TREX1: "T1.0",
  TREX12: "T1.2",
  KETEX: "KETEX",
  SHETEX: "SHETEX",
};

export function indicatorLabel(name: string): string {
  if (name === "APEX1") return "1R";
  if (name === "APEX15") return "1.5R";
  if (name === "APEX2") return "2R";
  if (name === "HAEG") return "Aegis";
  if (name === "HVES") return "Vesper";
  if (name === "HORI") return "Orion";
  if (name === "HALC") return "Coil";
  if (name === "TREX1") return "T1.0";
  if (name === "TREX12") return "T1.2";
  if (name === "KETEX") return "KETEX";
  if (name === "SHETEX") return "SHETEX";
  return name;
}

export function isApexName(name: string): name is ApexName {
  return name === "APEX1" || name === "APEX15" || name === "APEX2";
}

export function isHalcyonName(name: string): name is HalcyonName {
  return name === "HAEG" || name === "HVES" || name === "HORI" || name === "HALC";
}

export function isTrexName(name: string): name is TrexName {
  return name === "TREX1" || name === "TREX12";
}

export function isKetexName(name: string): name is KetexName {
  return name === "KETEX";
}

export function isShetexName(name: string): name is ShetexName {
  return name === "SHETEX";
}

export type NativeExitRules = {
  /** Scaled exit TP1 price (HALC +0.45R, KETEX +0.64R). */
  tp1?: number;
  /** Fraction of qty closed at TP1 (HALC 0.70, KETEX 0.40). Remaining qty moves SL to BE. */
  tp1Frac?: number;
  /** R multiple trigger to move stop to entry + beOffsetR * risk (SHETEX 0.85 on 5m / 1.00 otherwise). */
  beAtR?: number;
  /** Offset in R for BE stop placement (SHETEX +0.05R, TP1 remainder 0.0R). */
  beOffsetR?: number;
  /** Max bars held after fill before time-stop exit. */
  maxHoldBars?: number;
  /** Cancel resting limit if TP is reached before fill (false for APEX1 / HAEG / HALC / HORI / KETEX / SHETEX / TREX1). */
  cancelOnTp?: boolean;
  /** APEX2 5m front-run invalidation R multiple (1.2R). */
  frontRunR?: number;
  /** HALC gap-open guard: if bar opens past limit and tags backwards, cancel rather than fill. */
  openGapGuard?: boolean;
  /** HALC stateless 1-bar cancel/replace behavior. */
  replaceEveryBar?: boolean;
};

export type Signal = NativeExitRules & {
  barIndex: number;
  barTime: number;
  indicator: IndicatorName;
  side: Side;
  entry: number;
  sl: number;
  tp: number;
  rr: number;
  atr: number;
  reason: string;
};

export type ArmedSetup = NativeExitRules & {
  indicator: IndicatorName;
  side: Side;
  entry: number;
  sl: number;
  tp: number;
  rr: number;
  atr: number;
  armAge: number;
  ftcWait: number;
  armedBarIndex: number;
  armedBarTime: number;
  reason: string;
};

export type EngineResult = {
  signals: Signal[];
  lastAtr: number;
  lastClose: number;
  lastBias: "LONG" | "SHORT" | "FLAT";
  armed: "LONG" | "SHORT" | null;
  armedSetup?: ArmedSetup | null;
  /** Used by HAEG Dual Mode (or any engine capable of concurrent Long + Short setups). */
  armedSetups?: ArmedSetup[];
};

export const FEE_BPS = 4;
/** Longest custom ATR length is 264. Signals before this bar are noise. */
export const WARMUP = 266;

export const TF_MS: Record<KlineTf, number> = {
  "5m": 5 * 60 * 1000,
  "15m": 15 * 60 * 1000,
  "1h": 60 * 60 * 1000,
  "4h": 4 * 60 * 60 * 1000,
  "1d": 24 * 60 * 60 * 1000,
  "1w": 7 * 24 * 60 * 60 * 1000,
};

/** @deprecated alias — same map as TF_MS */
export const HTF_MS = TF_MS;

/** Pine htfOf() — 4x */
export const HTF_OF: Record<Timeframe, KlineTf> = {
  "5m": "15m",
  "15m": "1h",
  "1h": "4h",
  "4h": "1d",
};

/** Pine htf2Of() — 16x */
export const HTF2_OF: Record<Timeframe, KlineTf> = {
  "5m": "1h",
  "15m": "4h",
  "1h": "1d",
  "4h": "1w",
};

export const APEX_INDICATORS: ApexName[] = ["APEX1", "APEX15", "APEX2"];
export const HALCYON_INDICATORS: HalcyonName[] = ["HAEG", "HVES", "HORI", "HALC"];
export const TREX_INDICATORS: TrexName[] = ["TREX12", "TREX1"];
export const KETEX_INDICATORS: KetexName[] = ["KETEX"];
export const SHETEX_INDICATORS: ShetexName[] = ["SHETEX"];

export const SCAN_RULE: Record<Timeframe, IndicatorName[]> = {
  "5m": ["APEX2", "APEX15", "APEX1", "HORI", "HVES", "HAEG", "HALC", "TREX12", "TREX1", "KETEX", "SHETEX"],
  "15m": ["APEX2", "APEX15", "APEX1", "HORI", "HVES", "HAEG", "HALC", "TREX12", "TREX1", "KETEX", "SHETEX"],
  "1h": ["APEX2", "APEX15", "APEX1", "HORI", "HVES", "HAEG", "HALC", "TREX12", "TREX1", "KETEX", "SHETEX"],
  "4h": ["APEX2", "APEX15", "APEX1", "HORI", "HVES", "HAEG", "HALC", "TREX12", "TREX1", "KETEX", "SHETEX"],
};

export const ALL_INDICATORS: IndicatorName[] = [
  "APEX1",
  "APEX15",
  "APEX2",
  "HAEG",
  "HVES",
  "HORI",
  "HALC",
  "TREX1",
  "TREX12",
  "KETEX",
  "SHETEX",
];
