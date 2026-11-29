import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Area, AreaChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { DeskShell } from "@/components/desk/shell";
import { StatusChip } from "@/components/desk/status-chip";
import { Kpi, LimitOrdersTable, PositionsTable, SignalsTable } from "@/components/desk/tables";
import { LevSizeEditor } from "@/components/desk/lev-size-editor";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/field";
import { cancelQueuedLimitOrder, getDesk, saveDeskSettings, tickNow } from "@/lib/server/functions";
import { useCronWatchdog, useLiveDesk } from "@/lib/use-live-desk";
import { useLocale } from "@/lib/locale";
import { fmtPct, fmtR, fmtUsd, millionsToUsd, usdToMillions } from "@/lib/utils";
import { CRON_STALE_MS } from "@/lib/engine/scan-schedule";
import { bookVenue, chartHostLabel, venueLabel } from "@/lib/exchanges/meta";
import { DEFAULT_CAPITAL_PCT, DEFAULT_LEV_SIZE_TIERS, capitalPctForLeverage, type CapitalBase } from "@/lib/engine/lev-size";
import { countHtfOpen } from "@/lib/engine/fill-gates";

export const Route = createFileRoute("/")({
  loader: () => getDesk(),
  component: Home,
});

function Home() {
  const data = Route.useLoaderData();
  const { t, locale } = useLocale();
  const router = useRouter();
  const s = data.settings;
  const unlocked = data.lock.unlocked;
  useLiveDesk(20000);
  useCronWatchdog({ enabled: unlocked, lastTickAt: s.lastTickAt });
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [capital, setCapital] = useState(String(s.capitalPct ?? DEFAULT_CAPITAL_PCT));
  const [capitalBase, setCapitalBase] = useState<CapitalBase>(s.capitalBase === "free" ? "free" : "total");
  const [batch, setBatch] = useState(String(s.scanBatch ?? 0));
  const [maxPos, setMaxPos] = useState(String(s.maxPositions ?? 4));
  const [htfMaxPos, setHtfMaxPos] = useState(String(s.htfMaxPositions ?? 4));
  const [minLev, setMinLev] = useState(String(s.minLeverage ?? 1));
  const [maxLev, setMaxLev] = useState(String(s.maxLeverage ?? 200));
  const [stackCount, setStackCount] = useState(String(s.stackLevCount ?? 2));
  const [stackCap, setStackCap] = useState(String(s.stackLevCap ?? 75));
  const [tiers, setTiers] = useState(s.levSizeTiers ?? DEFAULT_LEV_SIZE_TIERS);
  const [minCap, setMinCap] = useState(String(usdToMillions(s.minMarketCapUsd)));
  const [marginMode, setMarginMode] = useState<"cross" | "isolated">(
    s.marginMode === "isolated" ? "isolated" : "cross",
  );
  const [safeLimitMode, setSafeLimitMode] = useState<boolean>(s.safeLimitMode ?? true);
  const [maxLimitQueue, setMaxLimitQueue] = useState(String(s.maxLimitQueue ?? 8));
  const [autoTrimExcess, setAutoTrimExcess] = useState<boolean>(s.autoTrimExcess ?? false);
  const [queueFilter, setQueueFilter] = useState<"all" | "pending" | "watch">("all");
  const [cancellingLimitId, setCancellingLimitId] = useState<number | null>(null);
  const [savedOk, setSavedOk] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  useEffect(() => {
    setCapital(String(s.capitalPct ?? DEFAULT_CAPITAL_PCT));
    setCapitalBase(s.capitalBase === "free" ? "free" : "total");
    setBatch(String(s.scanBatch ?? 0));
    setMaxPos(String(s.maxPositions ?? 4));
    setHtfMaxPos(String(s.htfMaxPositions ?? 4));
    setMinLev(String(s.minLeverage ?? 1));
    setMaxLev(String(s.maxLeverage ?? 200));
    setStackCount(String(s.stackLevCount ?? 2));
    setStackCap(String(s.stackLevCap ?? 75));
    setTiers(s.levSizeTiers ?? DEFAULT_LEV_SIZE_TIERS);
    setMinCap(String(usdToMillions(s.minMarketCapUsd)));
    setMarginMode(s.marginMode === "isolated" ? "isolated" : "cross");
    setSafeLimitMode(s.safeLimitMode ?? true);
    setMaxLimitQueue(String(s.maxLimitQueue ?? 8));
    setAutoTrimExcess(s.autoTrimExcess ?? false);
  }, [s.capitalPct, s.capitalBase, s.scanBatch, s.maxPositions, s.htfMaxPositions, s.minLeverage, s.maxLeverage, s.stackLevCount, s.stackLevCap, s.levSizeTiers, s.minMarketCapUsd, s.marginMode, s.safeLimitMode, s.maxLimitQueue, s.autoTrimExcess]);
  const pnl = Number(data.stats.pnl);
  const curve = data.equity.map((e) => ({
    t: new Date(e.ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
    equity: Number(e.equity_usd),
  }));
  const stale = !s.lastTickAt || Date.now() - new Date(s.lastTickAt).getTime() > CRON_STALE_MS;

  async function saveSizing() {
    setSaving(true);
    setSavedOk(false);
    setErrMsg(null);
    try {
      const maxLevNum = Math.min(200, Math.max(1, Math.round(Number(maxLev) || 200)));
      const minLevNum = Math.min(maxLevNum, Math.max(1, Math.round(Number(minLev) || 1)));
      const saved = await saveDeskSettings({
        data: {
          capital_pct: Math.min(100, Math.max(1, Number(capital) || DEFAULT_CAPITAL_PCT)),
          capital_base: capitalBase,
          scan_batch: Math.min(250, Math.max(0, Math.round(Number(batch) || 0))),
          max_positions: Math.min(20, Math.max(1, Math.round(Number(maxPos) || 4))),
          htf_max_positions: Math.min(20, Math.max(0, Math.round(Number(htfMaxPos) || 0))),
          min_leverage: minLevNum,
          max_leverage: maxLevNum,
          stack_lev_count: Math.min(20, Math.max(0, Math.round(Number(stackCount) || 0))),
          stack_lev_cap: Math.min(200, Math.max(1, Math.round(Number(stackCap) || 75))),
          lev_size_tiers: tiers,
          min_market_cap_usd: millionsToUsd(Number(minCap) || 0),
          margin_mode: marginMode,
          safe_limit_mode: safeLimitMode ? 1 : 0,
          max_limit_queue: Math.min(40, Math.max(0, Math.round(Number(maxLimitQueue) || 0))),
          auto_trim_excess: autoTrimExcess ? 1 : 0,
        },
      });
      setCapital(String(saved.capitalPct ?? capital));
      setCapitalBase(saved.capitalBase === "free" ? "free" : "total");
      setBatch(String(saved.scanBatch ?? batch));
      setMaxPos(String(saved.maxPositions ?? maxPos));
      setHtfMaxPos(String(saved.htfMaxPositions ?? htfMaxPos));
      setMinLev(String(saved.minLeverage ?? minLevNum));
      setMaxLev(String(saved.maxLeverage ?? maxLevNum));
      setStackCount(String(saved.stackLevCount ?? stackCount));
      setStackCap(String(saved.stackLevCap ?? stackCap));
      setTiers(saved.levSizeTiers ?? tiers);
      setMinCap(String(usdToMillions(saved.minMarketCapUsd)));
      setMarginMode(saved.marginMode === "isolated" ? "isolated" : "cross");
      setSafeLimitMode(saved.safeLimitMode ?? true);
      setMaxLimitQueue(String(saved.maxLimitQueue ?? 8));
      setAutoTrimExcess(saved.autoTrimExcess ?? false);
      setSavedOk(true);
      await router.invalidate({ sync: true });
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : "save failed");
    } finally {
      setSaving(false);
    }
  }

  async function cancelPending(id: number) {
    setCancellingLimitId(id);
    setErrMsg(null);
    try {
      await cancelQueuedLimitOrder({ data: { id } });
      await router.invalidate({ sync: true });
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : "cancel failed");
    } finally {
      setCancellingLimitId(null);
    }
  }

  async function scan() {
    setBusy(true);
    setErrMsg(null);
    try {
      await tickNow({ data: { forceUniverse: data.universe.length === 0 || data.settings.universeVenue !== data.settings.venue } });
      await router.invalidate({ sync: true });
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : "scan failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <DeskShell
      status={
        <StatusChip
          botEnabled={s.botEnabled}
          mode={s.mode}
          venue={s.venue}
          lastTickAt={s.lastTickAt}
          lastTickSource={s.lastTickSource}
          durable={s.durable}
        />
      }
    >
      <div className="flex flex-col gap-6">
        {!data.lock.hasPin ? (
          <div className="rounded-lg border border-short/40 bg-short-dim/30 p-4 text-sm text-fg">
            {locale === "fa"
              ? "لینک این میز عمومی است. تا پین نگذاری هر کس می‌تواند کلید و Live را عوض کند. از صرافی‌ها پین بگذار."
              : "This URL is public. Until you set a PIN, anyone can change keys and Live. Set it on Venues."}{" "}
            <Link to="/venues" className="text-long underline-offset-2 hover:underline">
              {locale === "fa" ? "صرافی‌ها" : "Venues"}
            </Link>
            {" · "}
            <Link to="/audit" className="text-long underline-offset-2 hover:underline">
              {locale === "fa" ? "نتیجه ممیزی" : "Audit"}
            </Link>
          </div>
        ) : !s.durable ? (
          <div className="rounded-lg border border-warn/40 bg-surface p-4 text-sm text-muted">
            {s.serverless
              ? locale === "fa"
                ? "روی Vercel بدون Neon دیتابیس ذخیره نمی‌شود و با هر درخواست پاک می‌شود. در Vercel → Settings → Environment Variables مقدار DATABASE_URL را از Neon بگذار و Redeploy کن."
                : "On Vercel without Neon, nothing is saved. Add DATABASE_URL from Neon in Vercel → Settings → Environment Variables, then Redeploy."
              : locale === "fa"
                ? "این پیش‌نمایش است. برای اینکه از هر سیستم و بعد از بستن کروم همه چیز همان بماند، اپ را Publish کن تا دیتابیس Neon وصل شود. بعد کرون کلادفلر را از صفحه همیشه روشن وصل کن."
                : "This is the preview. Publish so Neon keeps the desk identical on every device. Then connect Cloudflare cron from Always-on."}{" "}
            <Link to="/always-on" className="text-long underline-offset-2 hover:underline">
              {locale === "fa" ? "همیشه روشن" : "Always on"}
            </Link>
          </div>
        ) : s.botEnabled && stale ? (
          <div className="rounded-lg border border-warn/40 bg-surface p-4 text-sm text-muted">
            {locale === "fa"
              ? "دیتابیس پایدار است ولی کرون هنوز تیک نزده. از همیشه روشن Worker کلادفلر را وصل کن تا با کامپیوتر خاموش هم معامله ثبت شود."
              : "Database is durable, but cron has not ticked yet. Connect the Cloudflare worker on Always-on."}{" "}
            <Link to="/always-on" className="text-long underline-offset-2 hover:underline">
              {locale === "fa" ? "همیشه روشن" : "Always on"}
            </Link>
          </div>
        ) : null}

        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-3xl tracking-tight sm:text-4xl">{t.desk}</h1>
            <p className="mt-1 max-w-xl text-sm text-muted">
              {locale === "fa"
                ? `${data.universe.length} پرپ روی ${venueLabel(s.venue)} · چارت ${chartHostLabel(bookVenue(s.venue))} · سیگنال فقط روی آخرین کندل بسته‌شده.`
                : `${data.universe.length} perps on ${venueLabel(s.venue)} · ${chartHostLabel(bookVenue(s.venue))} candles · signals on the just-closed bar only.`}
            </p>
          </div>
          <Button onClick={scan} disabled={busy}>
            {busy ? t.scanning : t.scanNow}
          </Button>
        </div>


      <div className="mt-4 grid gap-3 rounded-lg border-2 border-accent bg-surface p-4">
        <div>
          <h2 className="text-base font-medium">{t.capitalBase}</h2>
          <div className="mt-2 grid grid-cols-2 gap-2 sm:max-w-md">
            {(["total", "free"] as const).map((base) => (
              <button
                key={base}
                type="button"
                disabled={!unlocked}
                onClick={() => setCapitalBase(base)}
                className={`min-h-11 rounded-sm border px-3 text-sm ${
                  capitalBase === base ? "border-accent bg-surface-2 text-fg" : "border-border text-muted"
                } disabled:opacity-40`}
              >
                {base === "total" ? t.capitalBaseTotal : t.capitalBaseFree}
              </button>
            ))}
          </div>
          <p className="mt-2 text-xs leading-relaxed text-muted">{t.capitalBaseHint}</p>
        </div>
        <div className="grid gap-1.5 sm:max-w-xs">
          <Label>{t.htfMaxPos}</Label>
          <Input
            type="number"
            min={0}
            max={20}
            step={1}
            value={htfMaxPos}
            disabled={!unlocked}
            onChange={(e) => setHtfMaxPos(e.target.value)}
          />
          <div className="flex flex-wrap gap-1">
            {[0, 2, 3, 4, 6].map((n) => (
              <button
                key={n}
                type="button"
                disabled={!unlocked}
                onClick={() => setHtfMaxPos(String(n))}
                className={`min-h-8 rounded-sm border px-2 text-xs ${
                  Number(htfMaxPos) === n ? "border-accent bg-surface-2 text-fg" : "border-border text-muted"
                } disabled:opacity-40`}
              >
                {n === 0 ? (locale === "fa" ? "خاموش" : "off") : n}
              </button>
            ))}
          </div>
          <p className="text-xs leading-relaxed text-muted">{t.htfMaxPosHint}</p>
        </div>
      </div>


        <div className="grid gap-3 sm:grid-cols-3">
          {[
            {
              k: "1.0–1.1R",
              name: "APEX 1R",
              fa: "تست دوم پیوت + FTC لیمیت · ۵م/۱۵م/۱س هر دو سمت (۱.۱R)، ۴س فقط شورت (۱.۰R) · انقضا ۴–۶ کندل",
              en: "Second-test pivot + FTC limit · 5m/15m/1h both sides (1.1R), 4h short only (1.0R) · 4–6 bar TTL",
            },
            {
              k: "1.5R",
              name: "APEX 1.5R",
              fa: "فروشگاه لیمیت ساختار · همهٔ تایم‌ها هر دو سمت (۱.۵R) · لغو روی TP قبل از پر شدن · انقضا ۶–۱۲ کندل",
              en: "Structural limit · all TFs both sides (1.5R) · cancels if TP hits before fill · 6–12 bar TTL",
            },
            {
              k: "2.0R",
              name: "APEX 2R",
              fa: "۵م شورت با گارد Front-Run ۱.۲R · ۱۵م و ۱س لانگ · ۴س دوطرفه · انقضا ۱۲ کندل",
              en: "5m short with 1.2R front-run cancel · 15m/1h long · 4h both · 12 bar TTL",
            },
          ].map((p) => (
            <article key={p.k} className="rounded-lg border border-border bg-surface p-4 shadow-panel">
              <div className="flex items-baseline justify-between gap-2">
                <h2 className="font-display text-xl tracking-tight">{p.name}</h2>
                <span className="font-mono text-xs text-long">{p.k}</span>
              </div>
              <p className="mt-2 text-xs leading-relaxed text-muted">{locale === "fa" ? p.fa : p.en}</p>
            </article>
          ))}
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {[
            {
              k: "0.85–0.95R",
              name: "Aegis",
              fa: "کویل فشرده دوطرفه (لانگ + شورت همزمان) · سوئیپ لبه باکس + خروج زمانی",
              en: "Dual-side compression coil (simultaneous Long + Short limits) · box edge sweep + time-stop",
            },
            {
              k: "0.85–0.95R",
              name: "Vesper",
              fa: "باکس قفل‌شده + لیمیت ۰.۵ cATR پشت لبه · اعتبار ۲۰ کندل · خروج زمانی ۷۲ کندل",
              en: "Locked box + 0.50 cATR sweep limit · 20 bar TTL · 72 bar time-stop",
            },
            {
              k: "Box R:R",
              name: "Orion",
              fa: "کویل فیلترشده با تایم بالاتر · اعتبار ۱۸ کندل · خروج زمانی ۵۲ کندل",
              en: "HTF-filtered coil · 18 bar TTL · 52 bar time-stop",
            },
            {
              k: "TP1 + TP2",
              name: "Coil",
              fa: "لیمیت ۱کندلی بدون حالت (آپدیت/لغو هر کندل) · گارد Gap · TP1 ۰.۴۵R (۷۰٪ + BE)",
              en: "Stateless 1-bar replace limit · open-gap guard · TP1 +0.45R (70% + BE) & TP2",
            },
          ].map((p) => (
            <article key={p.name} className="rounded-lg border border-border bg-surface p-4 shadow-panel">
              <div className="flex items-baseline justify-between gap-2">
                <h2 className="font-display text-xl tracking-tight">{p.name}</h2>
                <span className="font-mono text-xs text-muted">{p.k}</span>
              </div>
              <p className="mt-2 text-xs leading-relaxed text-muted">{locale === "fa" ? p.fa : p.en}</p>
            </article>
          ))}
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {[
            {
              k: "1.0R",
              name: "TREX 1.0R",
              fa: "پولبک BB + RSI + EMA200 · لیمیت عمق ۰.۳۰ · بدون BE · اعتبار ۸ کندل",
              en: "BB + RSI + EMA200 pullback · 0.30 depth limit · no BE · 8 bar TTL",
            },
            {
              k: "1.2R",
              name: "TREX 1.2R",
              fa: "روند EMA50/200/400 + گارد ضداسپایک + RSI 36/64 · لغو روی TP/SL · اعتبار ۱۲ کندل",
              en: "EMA50/200/400 trend + anti-spike + RSI 36/64 · cancel on TP/SL · 12 bar TTL",
            },
            {
              k: "TP1 + 2.2R",
              name: "KETEX",
              fa: "FRESH-BOS (اعتبار ۹۰ کندل) / REV2 / 2B (۱۴ کندل) · TP1 ۰.۶۴R (۴۰٪ + BE) · TP2 ۲.۲R",
              en: "FRESH-BOS (90 bar TTL) / REV2 / 2B (14 bars) · TP1 +0.64R (40% + BE) · TP2 2.2R",
            },
            {
              k: "1.6–2.0R",
              name: "SHETEX",
              fa: "عمق ۱۶–۲۰٪ FTC + هم‌جهتی HTF EMA50 · BE روی +۰.۰۵R در +۰.۸۵/۱.۰R · تایم‌استاپ ۱۵۰ کندل",
              en: "16–20% FTC depth + HTF EMA50 · BE +0.05R @ +0.85/1.0R · 150 bar time-stop",
            },
          ].map((p) => (
            <article key={p.k} className="rounded-lg border border-border bg-surface p-4 shadow-panel">
              <div className="flex items-baseline justify-between gap-2">
                <h2 className="font-display text-xl tracking-tight">{p.name}</h2>
                <span className="font-mono text-xs text-muted">{p.k}</span>
              </div>
              <p className="mt-2 text-xs leading-relaxed text-muted">{locale === "fa" ? p.fa : p.en}</p>
            </article>
          ))}
        </div>

        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          <Kpi
            label={t.equity}
            value={fmtUsd(s.equityUsd, 0)}
            hint={`${t.free} ${fmtUsd(s.availableUsd ?? s.equityUsd, 0)} · ${t.locked} ${fmtUsd(Math.max(0, s.equityUsd - (s.availableUsd ?? s.equityUsd)), 0)}`}
          />
          <Kpi
            label={t.open}
            value={String(data.stats.open)}
            hint={[
              `max ${s.maxPositions}`,
              Number(s.htfMaxPositions) > 0
                ? `1h/4h ${countHtfOpen(data.open.map((p) => p.timeframe))}/${s.htfMaxPositions}`
                : "",
              data.pendingLimits?.length ? `${locale === "fa" ? "صرافی" : "venue"} ${data.pendingLimits.length}` : "",
              data.watchLimits?.length ? `${locale === "fa" ? "کمین" : "watch"} ${data.watchLimits.length}` : "",
            ]
              .filter(Boolean)
              .join(" · ")}
          />
          <Kpi
            label={t.winRate}
            value={fmtPct(data.stats.winRate)}
            hint={`${data.stats.closed} ${t.trades}`}
            tone={data.stats.winRate >= 50 ? "long" : "fg"}
          />
          <Kpi label={t.netR} value={fmtR(data.stats.r)} tone={data.stats.r >= 0 ? "long" : "short"} />
          <Kpi label={t.pnl} value={fmtUsd(pnl)} tone={pnl >= 0 ? "long" : "short"} />
        </div>

        <section className="rounded-lg border border-border bg-surface p-4 shadow-panel">
          <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="text-sm font-medium">{t.capital}</h2>
              <p className="mt-1 max-w-xl text-xs text-muted">{t.capitalHint}</p>
            </div>
            <span className="text-xs text-subtle">
              {locale === "fa"
                ? `${(s.minLeverage ?? 1) > 1 ? `محدوده اهرم ${s.minLeverage}x تا ${s.maxLeverage ?? 200}x` : `سقف اهرم ${s.maxLeverage ?? 200}x`}${Number(s.stackLevCount) > 0 ? (s.minLeverage ?? 1) > 1 ? ` · بعد از ${s.stackLevCount} معامله در محدوده می‌شود ${s.stackLevCap}x` : ` · بعد از ${s.stackLevCount} معاملهٔ >${s.stackLevCap}x می‌شود ${s.stackLevCap}x` : ""}`
                : `${(s.minLeverage ?? 1) > 1 ? `Leverage range ${s.minLeverage}x–${s.maxLeverage ?? 200}x` : `Leverage cap ${s.maxLeverage ?? 200}x`}${Number(s.stackLevCount) > 0 ? (s.minLeverage ?? 1) > 1 ? ` · after ${s.stackLevCount} in range → ${s.stackLevCap}x` : ` · after ${s.stackLevCount} opens >${s.stackLevCap}x → ${s.stackLevCap}x` : ""}`}
            </span>
          </div>
          <div className="mb-4 grid gap-3 rounded-lg border border-accent/50 bg-surface-2 p-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="grid gap-1.5">
                <Label htmlFor="desk-minlev">{t.minLev}</Label>
                <Input
                  id="desk-minlev"
                  type="number"
                  min={1}
                  max={200}
                  step={1}
                  value={minLev}
                  disabled={!unlocked || saving}
                  onChange={(e) => setMinLev(e.target.value)}
                />
                <div className="flex flex-wrap gap-1">
                  {[
                    { n: 1, label: locale === "fa" ? "بدون کف (1x)" : "Any (1x)" },
                    { n: 25, label: "25x" },
                    { n: 50, label: "50x" },
                    { n: 75, label: "75x" },
                    { n: 100, label: "100x" },
                    { n: 125, label: "125x" },
                    { n: 150, label: "150x" },
                  ].map((p) => (
                    <button
                      key={p.n}
                      type="button"
                      disabled={!unlocked || saving}
                      onClick={() => setMinLev(String(p.n))}
                      className={`min-h-8 rounded-sm border px-2 text-xs ${
                        Math.max(1, Math.round(Number(minLev) || 1)) === p.n
                          ? "border-accent bg-surface text-fg"
                          : "border-border text-muted hover:border-border-strong"
                      } disabled:opacity-40`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="desk-maxlev">{t.autoLev}</Label>
                <Input
                  id="desk-maxlev"
                  type="number"
                  min={1}
                  max={200}
                  step={1}
                  value={maxLev}
                  disabled={!unlocked || saving}
                  onChange={(e) => setMaxLev(e.target.value)}
                />
                <div className="flex flex-wrap gap-1">
                  {[5, 10, 20, 25, 50, 100, 125, 200].map((n) => (
                    <button
                      key={n}
                      type="button"
                      disabled={!unlocked || saving}
                      onClick={() => setMaxLev(String(n))}
                      className={`min-h-8 rounded-sm border px-2 text-xs ${
                        Number(maxLev) === n
                          ? "border-accent bg-surface text-fg"
                          : "border-border text-muted hover:border-border-strong"
                      } disabled:opacity-40`}
                    >
                      {n}x
                    </button>
                  ))}
                </div>
              </div>
            </div>
            <p className="text-xs text-subtle">
              {(() => {
                const userCap = Math.min(200, Math.max(1, Math.round(Number(maxLev) || 200)));
                const userMin = Math.min(userCap, Math.max(1, Math.round(Number(minLev) || 1)));
                const btc = data.universe.find((a) => a.base === "BTC") ?? data.universe[0];
                const venueLev = Number(btc?.max_leverage) || 25;
                const lev = Math.min(userCap, venueLev);
                const capN = capitalPctForLeverage(venueLev, Number(capital) || DEFAULT_CAPITAL_PCT, tiers);
                const pile = capitalBase === "free" ? (s.availableUsd ?? s.equityUsd) : s.equityUsd;
                const notional = pile * (capN / 100) * lev;
                const coin = btc?.base ?? "BTC";
                return locale === "fa"
                  ? `${userMin > 1 ? `محدوده ${userMin}x تا ${userCap}x (ارزهای زیر ${userMin}x با سقف خودشان وارد می‌شوند).` : `سقف ${userCap}x.`} ربات از سقف خود ارز بالاتر نمی‌رود. الان: ${capN}٪ مارجین × ${lev}x روی ${coin} ≈ ${fmtUsd(notional, 0)} حجم · سقف ارز ${venueLev}x`
                  : `${userMin > 1 ? `Range ${userMin}x–${userCap}x (coins below ${userMin}x still enter at their own max).` : `Cap ${userCap}x.`} Never above that coin's venue max. Now: ${capN}% margin × ${lev}x on ${coin} ≈ ${fmtUsd(notional, 0)} notional · venue max ${venueLev}x`;
              })()}
            </p>
            <div className="mt-2 grid grid-cols-2 gap-2 border-t border-border/60 pt-3">
              <div className="grid gap-1">
                <Label htmlFor="desk-stack-count">{t.stackLevCount}</Label>
                <Input
                  id="desk-stack-count"
                  type="number"
                  min={0}
                  max={20}
                  step={1}
                  value={stackCount}
                  disabled={!unlocked || saving}
                  onChange={(e) => setStackCount(e.target.value)}
                />
              </div>
              <div className="grid gap-1">
                <Label htmlFor="desk-stack-cap">{t.stackLevCap}</Label>
                <Input
                  id="desk-stack-cap"
                  type="number"
                  min={1}
                  max={200}
                  step={1}
                  value={stackCap}
                  disabled={!unlocked || saving}
                  onChange={(e) => setStackCap(e.target.value)}
                />
              </div>
              <p className="col-span-2 text-xs text-subtle">{t.stackLevHint}</p>
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <LevSizeEditor
              capital={capital}
              onCapital={setCapital}
              capitalBase={capitalBase}
              onCapitalBase={setCapitalBase}
              tiers={tiers}
              onTiers={setTiers}
              disabled={!unlocked || saving}
              equityUsd={capitalBase === "free" ? (s.availableUsd ?? s.equityUsd) : s.equityUsd}
              universe={data.universe}
            />
            <div className="grid gap-1.5">
              <Label htmlFor="desk-batch">{locale === "fa" ? "ارز در هر تیک (۰ = همه)" : "Coins per tick (0 = all)"}</Label>
              <Input
                id="desk-batch"
                type="number"
                min={0}
                max={250}
                step={1}
                value={batch}
                disabled={!unlocked || saving}
                onChange={(e) => setBatch(e.target.value)}
              />
              <div className="flex flex-wrap gap-1">
                {[
                  { n: 0, label: locale === "fa" ? "همه" : "all" },
                  { n: 40, label: "40" },
                  { n: 80, label: "80" },
                  { n: 120, label: "120" },
                ].map((p) => (
                  <button
                    key={p.n}
                    type="button"
                    disabled={!unlocked || saving}
                    onClick={() => setBatch(String(p.n))}
                    className={`min-h-8 rounded-sm border px-2 text-xs ${
                      Number(batch) === p.n
                        ? "border-accent bg-surface-2 text-fg"
                        : "border-border text-muted hover:border-border-strong"
                    } disabled:opacity-40`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="desk-mincap">{t.minCap} · {locale === "fa" ? "میلیون $" : "USD millions"}</Label>
              <Input
                id="desk-mincap"
                type="number"
                min={0}
                step={1}
                value={minCap}
                disabled={!unlocked || saving}
                onChange={(e) => setMinCap(e.target.value)}
              />
              <div className="flex flex-wrap gap-1">
                {[
                  { n: 0, label: t.minCapAll },
                  { n: 100, label: "100" },
                  { n: 300, label: "300" },
                  { n: 800, label: "800" },
                  { n: 1000, label: "1B" },
                ].map((p) => (
                  <button
                    key={p.n}
                    type="button"
                    disabled={!unlocked || saving}
                    onClick={() => setMinCap(String(p.n))}
                    className={`min-h-8 rounded-sm border px-2 text-xs ${
                      Number(minCap) === p.n
                        ? "border-accent bg-surface-2 text-fg"
                        : "border-border text-muted hover:border-border-strong"
                    } disabled:opacity-40`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="desk-maxpos">{t.maxPos}</Label>
              <Input
                id="desk-maxpos"
                type="number"
                min={1}
                max={20}
                step={1}
                value={maxPos}
                disabled={!unlocked || saving}
                onChange={(e) => setMaxPos(e.target.value)}
              />
              <div className="flex flex-wrap gap-1">
                {[1, 2, 3, 4, 6, 8].map((n) => (
                  <button
                    key={n}
                    type="button"
                    disabled={!unlocked || saving}
                    onClick={() => setMaxPos(String(n))}
                    className={`min-h-8 rounded-sm border px-2 text-xs ${
                      Number(maxPos) === n
                        ? "border-accent bg-surface-2 text-fg"
                        : "border-border text-muted hover:border-border-strong"
                    } disabled:opacity-40`}
                  >
                    {n}
                  </button>
                ))}
              </div>
              <p className="text-xs text-subtle">{t.maxPosHint}</p>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="desk-htfmax">{t.htfMaxPos}</Label>
              <Input
                id="desk-htfmax"
                type="number"
                min={0}
                max={20}
                step={1}
                value={htfMaxPos}
                disabled={!unlocked || saving}
                onChange={(e) => setHtfMaxPos(e.target.value)}
              />
              <div className="flex flex-wrap gap-1">
                {[0, 2, 3, 4, 6].map((n) => (
                  <button
                    key={n}
                    type="button"
                    disabled={!unlocked || saving}
                    onClick={() => setHtfMaxPos(String(n))}
                    className={`min-h-8 rounded-sm border px-2 text-xs ${
                      Number(htfMaxPos) === n
                        ? "border-accent bg-surface-2 text-fg"
                        : "border-border text-muted hover:border-border-strong"
                    } disabled:opacity-40`}
                  >
                    {n === 0 ? (locale === "fa" ? "خاموش" : "off") : n}
                  </button>
                ))}
              </div>
              <p className="text-xs text-subtle">{t.htfMaxPosHint}</p>
            </div>
            <div className="grid gap-1.5">
              <Label>{t.marginMode}</Label>
              <div className="grid grid-cols-2 gap-1.5">
                {(["cross", "isolated"] as const).map((mm) => (
                  <button
                    key={mm}
                    type="button"
                    disabled={!unlocked || saving}
                    onClick={() => setMarginMode(mm)}
                    className={`min-h-10 rounded-sm border px-2 text-xs ${
                      marginMode === mm
                        ? "border-accent bg-surface-2 text-fg"
                        : "border-border text-muted hover:border-border-strong"
                    } disabled:opacity-40`}
                  >
                    {mm === "cross" ? t.marginModeCross : t.marginModeIsolated}
                  </button>
                ))}
              </div>
              <p className="text-xs text-subtle">{t.marginModeHint}</p>
            </div>
            <div className="grid gap-1.5">
              <Label>{t.safeLimitMode}</Label>
              <div className="grid grid-cols-2 gap-1.5">
                {([true, false] as const).map((on) => (
                  <button
                    key={String(on)}
                    type="button"
                    disabled={!unlocked || saving}
                    onClick={() => setSafeLimitMode(on)}
                    className={`min-h-10 rounded-sm border px-2 text-xs ${
                      safeLimitMode === on
                        ? "border-accent bg-surface-2 text-fg"
                        : "border-border text-muted hover:border-border-strong"
                    } disabled:opacity-40`}
                  >
                    {on ? t.safeLimitOn : t.safeLimitOff}
                  </button>
                ))}
              </div>
              <p className="text-xs text-subtle">{t.safeLimitHint}</p>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="desk-max-queue">{t.maxLimitQueue}</Label>
              <Input
                id="desk-max-queue"
                type="number"
                min={0}
                max={40}
                step={1}
                value={maxLimitQueue}
                disabled={!unlocked || saving}
                onChange={(e) => setMaxLimitQueue(e.target.value)}
              />
              <div className="flex flex-wrap gap-1">
                {[0, 4, 8, 12, 16, 20].map((n) => (
                  <button
                    key={n}
                    type="button"
                    disabled={!unlocked || saving}
                    onClick={() => setMaxLimitQueue(String(n))}
                    className={`min-h-8 rounded-sm border px-2 text-xs ${
                      Number(maxLimitQueue) === n
                        ? "border-accent bg-surface-2 text-fg"
                        : "border-border text-muted hover:border-border-strong"
                    } disabled:opacity-40`}
                  >
                    {n === 0 ? (locale === "fa" ? "خودکار" : "auto") : n}
                  </button>
                ))}
              </div>
              <p className="text-xs text-subtle">{t.maxLimitQueueHint}</p>
            </div>
            <div className="grid gap-1.5">
              <Label>{t.autoTrimExcess}</Label>
              <div className="grid grid-cols-2 gap-1.5">
                {([true, false] as const).map((on) => (
                  <button
                    key={String(on)}
                    type="button"
                    disabled={!unlocked || saving}
                    onClick={() => setAutoTrimExcess(on)}
                    className={`min-h-10 rounded-sm border px-2 text-xs ${
                      autoTrimExcess === on
                        ? "border-accent bg-surface-2 text-fg"
                        : "border-border text-muted hover:border-border-strong"
                    } disabled:opacity-40`}
                  >
                    {on ? t.autoTrimOn : t.autoTrimOff}
                  </button>
                ))}
              </div>
              <p className="text-xs text-subtle">{t.autoTrimHint}</p>
            </div>
          </div>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-border/60 pt-3">
            <div className="min-h-4 text-xs">
              {errMsg ? <span className="text-short">{errMsg}</span> : null}
              {!errMsg && savedOk ? <span className="text-long">{t.saved}</span> : null}
            </div>
            <Button className="min-w-28 sm:w-auto" onClick={saveSizing} disabled={!unlocked || saving}>
              {saving ? "…" : t.save}
            </Button>
          </div>
          <p className="mt-3 text-xs text-subtle">
            {locale === "fa"
              ? Number(s.scanBatch) > 0
                ? `کرون هر دقیقه می‌زند. هر تیک تا ${s.scanBatch} ارز از ${data.universe.length} تا (لیست خود صرافی) را روی آخرین کندل بسته‌شدهٔ همان صرافی اسکن می‌کند؛ بقیه دقیقه بعد. کندل قبلی و کندل باز هرگز معامله نمی‌شود.`
                : `کرون هر دقیقه می‌زند. هر تیک هر ${data.universe.length} ارز لیست‌شده روی صرافی را فقط روی آخرین کندل بسته‌شدهٔ همان چارت اسکن می‌کند — نه کندل در حال شکل‌گیری، نه کندل صرافی دیگر.`
              : Number(s.scanBatch) > 0
                ? `Cron fires every minute. Each tick scans up to ${s.scanBatch} of ${data.universe.length} venue-listed coins on that exchange's just-closed bar; the rest continue next minute. Forming and previous candles are never filled.`
                : `Cron fires every minute. Each tick scans all ${data.universe.length} venue-listed coins on that exchange's just-closed bar only — not the forming candle, not another venue's chart.`}
            {Number(s.minMarketCapUsd) > 0
              ? locale === "fa"
                ? ` فیلتر مارکت‌کپ: ≥ ${fmtUsd(s.minMarketCapUsd, 0)}.`
                : ` Market-cap floor: ≥ ${fmtUsd(s.minMarketCapUsd, 0)}.`
              : locale === "fa"
                ? " بدون کف مارکت‌کپ."
                : " No market-cap floor."}
            {locale === "fa"
              ? ` ${(s.minLeverage ?? 1) > 1 ? `محدوده اهرم ${s.minLeverage}x تا ${s.maxLeverage ?? 200}x (ارزهای زیر ${s.minLeverage}x هم با سقف خودشان باز می‌شوند)` : `سقف اهرم ${s.maxLeverage ?? 200}x`} — بالاتر از سقف خود ارز نمی‌رود.${Number(s.stackLevCount) > 0 ? (s.minLeverage ?? 1) > 1 ? ` اگر ${s.stackLevCount} معامله در محدوده ${s.minLeverage}–${s.maxLeverage ?? 200}x همزمان باز باشد سقف بعدی می‌شود ${s.stackLevCap}x.` : ` اگر ${s.stackLevCount} معامله با اهرم >${s.stackLevCap}x همزمان باز باشد سقف می‌شود ${s.stackLevCap}x.` : ""}`
              : ` ${(s.minLeverage ?? 1) > 1 ? `Leverage range ${s.minLeverage}x–${s.maxLeverage ?? 200}x (below-${s.minLeverage}x coins still enter at their own max)` : `Leverage cap ${s.maxLeverage ?? 200}x`} — never above that coin's venue max.${Number(s.stackLevCount) > 0 ? (s.minLeverage ?? 1) > 1 ? ` After ${s.stackLevCount} concurrent opens in ${s.minLeverage}–${s.maxLeverage ?? 200}x, the cap becomes ${s.stackLevCap}x.` : ` After ${s.stackLevCount} concurrent opens above ${s.stackLevCap}x, the cap becomes ${s.stackLevCap}x.` : ""}`}
            {locale === "fa"
              ? ` مارجین: ${s.marginMode === "isolated" ? "ایزوله" : "کراس"} · ورود: لیمیت بومی طبق قوانین هر موتور (بدون کف استاپ/تارگت یا محدودیت TTL ربات).`
              : ` Margin: ${s.marginMode === "isolated" ? "Isolated" : "Cross"} · Entry: native limit per each engine's rules (no robot SL/TP floors or TTL caps).`}
            {!unlocked
              ? locale === "fa"
                ? " · برای ذخیره، از صرافی‌ها پین را باز کن."
                : " · Unlock the PIN on Venues to save."
              : ""}
          </p>
        </section>

        <section className="rounded-lg border border-border bg-surface p-4 shadow-panel">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-medium">{t.equity}</h2>
            <span className="text-xs text-subtle">paper ledger</span>
          </div>
          <div className="h-48">
            {curve.length > 1 ? (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={curve}>
                  <defs>
                    <linearGradient id="eq" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="var(--color-long)" stopOpacity={0.35} />
                      <stop offset="100%" stopColor="var(--color-long)" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <XAxis dataKey="t" hide />
                  <YAxis hide domain={["auto", "auto"]} />
                  <Tooltip
                    contentStyle={{
                      background: "var(--color-surface)",
                      border: "1px solid var(--color-border)",
                      borderRadius: 8,
                      color: "var(--color-fg)",
                      fontSize: 12,
                    }}
                  />
                  <Area type="monotone" dataKey="equity" stroke="var(--color-long)" fill="url(#eq)" strokeWidth={1.5} />
                </AreaChart>
              </ResponsiveContainer>
            ) : (
              <div className="grid h-full place-items-center text-sm text-muted">
                {locale === "fa" ? "منحنی بعد از اولین تیک پر می‌شود." : "The curve fills after the first tick."}
              </div>
            )}
          </div>
        </section>

        <section className="rounded-lg border border-border bg-surface p-4 shadow-panel">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-medium">{t.limitQueue}</h2>
              <span className="text-xs text-subtle">
                {locale === "fa"
                  ? `${data.pendingLimits?.length ?? 0} روی صرافی · ${data.watchLimits?.length ?? 0} در کمین ربات · سقف صرافی ${s.safeLimitMode ? `${s.maxPositions} (امن)` : s.maxLimitQueue > 0 ? s.maxLimitQueue : "خودکار"}${s.autoTrimExcess ? " · بستن مازاد روشن" : ""}`
                  : `${data.pendingLimits?.length ?? 0} on venue · ${data.watchLimits?.length ?? 0} bot watch · venue cap ${s.safeLimitMode ? `${s.maxPositions} (safe)` : s.maxLimitQueue > 0 ? s.maxLimitQueue : "auto"}${s.autoTrimExcess ? " · auto-trim on" : ""}`}
              </span>
            </div>
            <div className="flex flex-wrap gap-1">
              {(
                [
                  { id: "all", fa: "همه", en: "All" },
                  { id: "pending", fa: `صف صرافی (${data.pendingLimits?.length ?? 0})`, en: `Venue (${data.pendingLimits?.length ?? 0})` },
                  { id: "watch", fa: `کمین ربات (${data.watchLimits?.length ?? 0})`, en: `Watch (${data.watchLimits?.length ?? 0})` },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setQueueFilter(tab.id)}
                  className={`min-h-8 rounded-sm border px-2.5 text-xs ${
                    queueFilter === tab.id
                      ? "border-accent bg-surface-2 text-fg"
                      : "border-border text-muted hover:border-border-strong"
                  }`}
                >
                  {locale === "fa" ? tab.fa : tab.en}
                </button>
              ))}
            </div>
          </div>
          <LimitOrdersTable
            rows={(data.recentLimits ?? []).filter((r) =>
              queueFilter === "all" ? true : r.status === queueFilter,
            )}
            empty={t.noLimits}
            onCancel={cancelPending}
            cancellingId={cancellingLimitId}
            unlocked={unlocked}
          />
        </section>

        <section className="rounded-lg border border-border bg-surface p-4 shadow-panel">
          <h2 className="mb-1 text-sm font-medium">{t.positions}</h2>
          <p className="mb-3 text-xs text-subtle">
            {locale === "fa"
              ? "ستون TP هدف نهایی هر موتور است (TP1، BE و Time-Stop بومی هر موتور روی مسیر ۵دقیقه و سفارش‌های محافظ صرافی اعمال می‌شوند)."
              : "The TP column is each engine's final target (native TP1 partial closes, BE moves, and Time-Stops execute on the 5m path and venue protective orders)."}
          </p>
          <PositionsTable rows={data.open} empty={t.noPositions} />
        </section>

        <section className="rounded-lg border border-border bg-surface p-4 shadow-panel">
          <h2 className="mb-3 text-sm font-medium">{t.recentSignals}</h2>
          <SignalsTable rows={data.signals} empty={t.noSignals} />
        </section>

        {data.scans[0] ? (
          <p className="text-xs text-subtle">
            last scan · {data.scans[0].source || "manual"} · {data.scans[0].scanned} charts · {data.scans[0].signals}{" "}
            signals · {data.scans[0].duration_ms} ms · {data.scans[0].note}
          </p>
        ) : null}
        <p className="text-xs text-subtle">{t.disclaimer}</p>
      </div>
    </DeskShell>
  );
}
