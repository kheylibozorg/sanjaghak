import { createFileRoute, Link } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";
import { DeskShell } from "@/components/desk/shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useLocale } from "@/lib/locale";
import { probeBtc } from "@/lib/server/functions";
import { fmtBarOpen, fmtPx } from "@/lib/utils";
import { indicatorLabel } from "@/lib/engine/types";

export const Route = createFileRoute("/audit")({
  component: Page,
});

type Tone = "ok" | "no" | "note";

function Card({
  n,
  title,
  tone,
  toneLabel,
  children,
}: {
  n: string;
  title: string;
  tone: Tone;
  toneLabel: string;
  children: ReactNode;
}) {
  return (
    <article className="rounded-lg border border-border bg-surface p-5 shadow-panel">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-xs text-subtle">{n}</span>
        <h2 className="font-display text-xl tracking-tight">{title}</h2>
        <Badge tone={tone === "ok" ? "long" : tone === "no" ? "short" : "warn"}>{toneLabel}</Badge>
      </div>
      <div className="mt-3 grid gap-3 text-sm leading-relaxed text-muted">{children}</div>
    </article>
  );
}

type Probe = Awaited<ReturnType<typeof probeBtc>>;

function ProbePanel({ fa }: { fa: boolean }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [data, setData] = useState<Probe | null>(null);

  async function run() {
    setBusy(true);
    setErr(null);
    try {
      setData(await probeBtc());
    } catch (e) {
      setErr(e instanceof Error ? e.message : "probe failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" onClick={run} disabled={busy}>
          {busy ? (fa ? "در حال اجرای موتور…" : "Running engines…") : fa ? "پروب زنده BTC 15m" : "Live BTC 15m probe"}
        </Button>
        {data ? (
          <span className="font-mono text-xs text-subtle" dir="ltr">
            {data.symbol} · {data.bars} bars · last {fmtBarOpen(data.lastBar)}
          </span>
        ) : null}
      </div>
      {err ? <p className="text-short">{err}</p> : null}
      {data ? (
        <div className="overflow-x-auto rounded-sm border border-border">
          <table className="w-full min-w-[520px] text-left text-sm" dir="ltr">
            <thead className="bg-bg-elev text-xs uppercase tracking-wide text-subtle">
              <tr>
                <th className="px-3 py-2 font-medium">Engine</th>
                <th className="px-3 py-2 font-medium">Fills</th>
                <th className="px-3 py-2 font-medium">Bias</th>
                <th className="px-3 py-2 font-medium">Armed</th>
                <th className="px-3 py-2 font-medium">Last fill</th>
              </tr>
            </thead>
            <tbody>
              {data.engines.map((e) => {
                const last = e.last[e.last.length - 1];
                return (
                  <tr key={e.name} className="border-t border-border">
                    <td className="px-3 py-2 text-fg">{indicatorLabel(e.name)}</td>
                    <td className="px-3 py-2 font-mono tabular">{e.count}</td>
                    <td className="px-3 py-2">{e.lastBias}</td>
                    <td className="px-3 py-2">{e.armed ?? "—"}</td>
                    <td className="px-3 py-2 text-xs">
                      {last
                        ? `${last.side} @ ${fmtPx(last.entry)} · ${fmtBarOpen(last.barTime)}`
                        : "—"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p>
          {fa
            ? "کندل‌های بسته‌شدهٔ بیت‌کوین از بایننس/استر می‌آید و هر ۱۱ موتور جدید روی همان سری اجرا می‌شود. اگر جدول پر شود، موتور عملیاتی است."
            : "Closed BTC perps candles from Binance/Aster, then all eleven updated engines on the same series. A filled table means the engines are operational."}
        </p>
      )}
    </div>
  );
}

function Page() {
  const { locale } = useLocale();
  const fa = locale === "fa";

  return (
    <DeskShell>
      <h1 className="font-display text-3xl tracking-tight">{fa ? "ممیزی ربات" : "Bot audit"}</h1>
      <p className="mt-2 max-w-2xl text-sm text-muted">
        {fa
          ? "مقایسهٔ خط‌به‌خط یازده موتور جدید با قوانین PineScript هر موتور و نحوهٔ اجرای لیمیت ربات."
          : "Line-by-line summary of the eleven updated PineScript engines and the bot's strict limit-only execution."}
      </p>

      <div className="mt-6 grid gap-4">
        <Card
          n="01"
          title={fa ? "قوانین اجرایی ربات" : "Execution contract"}
          tone="ok"
          toneLabel={fa ? "لیمیت بومی بدون قانون اضافه" : "Native limit · zero overrides"}
        >
          <p>
            {fa
              ? "همهٔ ۱۱ موتور فقط با سفارش لیمیت بومی خودشان وارد می‌شوند. ربات هیچ کف استاپ/تارگت، محدودیت TTL مصنوعی یا پیش‌لیمیت مصنوعی اضافه نمی‌کند."
              : "All 11 engines enter exclusively via their own native limit prices. The bot never injects extra SL/TP floors, artificial TTL caps, or synthetic pre-arm overrides."}
          </p>
          <ul className="grid list-disc gap-1 ps-5">
            <li>
              {fa
                ? "هر تیک همهٔ کندل‌های ۵دقیقهٔ بسته‌شدهٔ بعد از ورود را به‌ترتیب زمانی می‌پیماید تا TP1، انتقال BE، SL، TP2 و خروج زمانی دقیقاً به ترتیب رخداد واقعی ثبت شوند."
                : "Each tick walks every closed 5m bar chronologically from entry so TP1 partial closes, BE moves, SL, TP2, and Time-Stop exits execute in exact historical order."}
            </li>
            <li>
              {fa
                ? "پر شدن لیمیت، ابطال روی TP (فقط برای موتورهایی که در قوانین خودشان این شرط را دارند)، گارد Front-Run ۱.۲R (APEX2 5m)، گارد Gap و آپدیت هر کندل HALC دقیقاً طبق فایل هر موتور انجام می‌شود."
                : "Limit fills, cancel-on-TP (only where specified by the engine), APEX2 5m 1.2R front-run invalidation, HALC open-gap guard, and 1-bar replace match each engine's spec."}
            </li>
            <li>
              {fa
                ? "اگر SL و TP در یک کندل هر دو بخورند، قرارداد استاندارد لاب استاپ برنده است."
                : "If SL and TP both trade inside the same 5m bar, the stop wins conservatively."}
            </li>
          </ul>
        </Card>

        <Card
          n="02"
          title={fa ? "مشخصات یازده موتور جدید" : "Eleven updated engine specs"}
          tone="ok"
          toneLabel={fa ? "پورت وفادار ۱:۱" : "Strict 1:1 port"}
        >
          <ul className="grid list-disc gap-1 ps-5">
            <li>
              {fa
                ? "APEX 1R / 1.5R / 2R: ورود لیمیت FTC از تست دوم پیوت. 1R دارای ۱.۱R روی 5m/15m/1h و ۱.۰R شورت روی 4h. 1.5R هر دو سمت با لغو روی TP. 2R دارای گارد Front-Run ۱.۲R در 5m شورت و فیلترهای بومی تایم‌فریم‌ها."
                : "APEX 1R / 1.5R / 2R: FTC limit entries from second-test pivots. 1R runs 1.1R on 5m/15m/1h and 1.0R short-only on 4h. 1.5R runs both sides with cancel-on-TP. 2R enforces 5m 1.2R front-run invalidation and native TF direction gates."}
            </li>
            <li>
              {fa
                ? "HALCYON (Aegis / Vesper / Orion / Coil): Aegis دوطرفه همزمان (لانگ + شورت) روی یک کویل؛ Vesper لیمیت ۰.۵ cATR سوئیپ + ۲۰ کندل اعتبار + تایم‌استاپ ۷۲ کندل؛ Orion با فیلتر HTF و تایم‌استاپ ۵۲ کندل؛ Coil بدون حالت ۱کندلی با گارد Gap و TP1 +0.45R (۷۰٪ بسته + BE)."
                : "HALCYON (Aegis / Vesper / Orion / Coil): Aegis allows concurrent Dual Long+Short coil limits; Vesper places 0.50 cATR sweep limits (20b TTL, 72b hold); Orion filters via HTF (18b TTL, 52b hold); Coil refreshes every bar with open-gap guard and TP1 +0.45R (70% close + BE)."}
            </li>
            <li>
              {fa
                ? "TREX 1.0R و 1.2R: پولبک BB + RSI + EMA200 (1.0R عمق ۰.۳۰، اعتبار ۸ کندل) و روند EMA50/200/400 + ضداسپایک + RSI 36/64 (1.2R لغو روی TP/SL، اعتبار ۱۲ کندل) — هر دو بدون BE."
                : "TREX 1.0R & 1.2R: BB + RSI + EMA200 pullback (1.0R, 0.30 depth, 8b TTL) and EMA50/200/400 + anti-spike + RSI 36/64 (1.2R, cancel on TP/SL, 12b TTL) — both without BE."}
            </li>
            <li>
              {fa
                ? "KETEX 2.2R: ستاپ‌های FRESH-BOS (اعتبار ۹۰ کندل)، REV2 و 2B-REV (اعتبار ۱۴ کندل) با TP1 +0.64R (۴۰٪ بسته + BE) و TP2 2.2R."
                : "KETEX 2.2R: FRESH-BOS (90-bar TTL), REV2, and 2B-REV (14-bar TTL) with TP1 +0.64R (40% close + BE) and TP2 2.2R."}
            </li>
            <li>
              {fa
                ? "SHETEX 1.8R: عمق ۱۶–۲۰٪ هسته پیوت با هم‌جهتی HTF EMA50، انتقال استاپ به Entry ± 0.05R پس از +0.85R (5m) یا +1.0R، تارگت ۱.۶R–۲.۰R و Time-Stop حدود ۱۵۰ کندل."
                : "SHETEX 1.8R: 16–20% FTC depth with HTF EMA50 alignment, BE move to Entry ± 0.05R at +0.85R (5m) or +1.0R, adaptive 1.6R–2.0R target, and ~150-bar Time-Stop."}
            </li>
          </ul>
        </Card>

        <Card
          n="03"
          title={fa ? "عملیاتی هست؟" : "Is it operational?"}
          tone="ok"
          toneLabel={fa ? "کاغذی بله — زنده با کلید" : "Paper yes — live with keys"}
        >
          <p>
            {fa
              ? "بله. اسکنر روی کلوز بار، صف هوشمند لیمیت، ژورنال، آنالیز فیل‌ها، مسیر ۵دقیقه (TP1/BE/Time-Stop)، و کرون به /api/tick یک حلقه کامل است. کاغذی بدون کلید با داده زنده پرپ کار می‌کند. زنده روی Hyperliquid / Lighter / Aster / OURBIT سفارش لیمیت و محافظ می‌فرستد."
              : "Yes. Closed-bar scanner, smart limit queue, journal, fill analysis, 5m exit management (TP1/BE/Time-Stop), and cron hitting /api/tick are a complete loop. Paper needs no keys and uses live perp data. Live submits limit + protective orders on Hyperliquid / Lighter / Aster / OURBIT."}
          </p>
          <ul className="grid list-disc gap-1 ps-5">
            <li>
              {fa
                ? "از دکمهٔ پایین برای پروب BTC 15m استفاده کن — اگر جدول پر شود، هر ۱۱ موتور جدید روی داده واقعی اجرا شده‌اند."
                : "Use the BTC 15m probe below — a filled table means all 11 updated engines ran on live candles."}
            </li>
            <li>
              {fa ? (
                <>
                  پین اپراتور را از{" "}
                  <Link to="/venues" className="text-long underline-offset-2 hover:underline">
                    صرافی‌ها
                  </Link>{" "}
                  بگذار، وگرنه لینک میز همه تنظیمات را باز می‌گذارد.
                </>
              ) : (
                <>
                  Set the operator PIN on{" "}
                  <Link to="/venues" className="text-long underline-offset-2 hover:underline">
                    Venues
                  </Link>{" "}
                  or the desk URL can change settings.
                </>
              )}
            </li>
          </ul>
          <ProbePanel fa={fa} />
        </Card>

        <Card
          n="04"
          title={fa ? "TP، BE و خروج زمانی" : "TP, BE & Time-Stop"}
          tone="ok"
          toneLabel={fa ? "بومی هر موتور" : "Per-engine native"}
        >
          <pre className="overflow-x-auto rounded-sm bg-bg-elev p-3 font-mono text-xs text-fg" dir="ltr">
            {`APEX 1R / 1.5R / 2R    1.0–1.1R / 1.5R / 2.0R · no BE · APEX2 5m 1.2R front-run
HAEG / HVES / HORI      0.85–0.95R / box cap · HAEG Dual Long+Short · Time-Stop 52–72b
HALC (Coil v2)          1-bar replace · gap guard · TP1 +0.45R (70% -> BE) · TP2
TREX 1.0R / 1.2R        1.0R / 1.2R · no BE · TTL 8b / 12b
KETEX                   TP1 +0.64R (40% -> BE) · TP2 2.2R · TTL 90b (BOS) / 14b (REV)
SHETEX                  BE +0.05R @ +0.85R(5m)/+1.0R · TP 1.6–2.0R · Time-Stop ~150b
same-bar SL+TP → SL`}
          </pre>
        </Card>
      </div>
    </DeskShell>
  );
}
