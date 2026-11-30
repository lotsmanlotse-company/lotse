// Prototypes of message layouts (/design). Three styles, same live data, so the owner can compare
// them on the phone and pick one. Nothing here is used by the normal answers yet.

import { CATEGORIES, categoryOfMode, CATEGORY_ORDER, type Category } from "../../core/src/modes.js";
import { clock } from "../../core/src/time.js";
import { lineName, mapItinerary, type MotisItinerary, type MotisStopTime } from "../../core/src/transitous.js";
import { icon } from "./format.js";
import { esc } from "./telegram.js";

const short = (s: string) => s.replace(/^Leipzig,\s*/i, "").replace(/\s*\((Tram\/Bus|Tram|Bus)\)$/i, "");
const NUM = ["①", "②", "③", "④", "⑤"];

/** 🟢 on time · 🟡 +1–2 · 🔴 +3 and more · ⚪️ no live data · ❌ cancelled */
export function dot(delay: number | undefined, cancelled?: boolean): string {
  if (cancelled) return "❌";
  if (delay === undefined) return "⚪️";
  if (delay <= 0) return "🟢";
  if (delay <= 2) return "🟡";
  return "🔴";
}

function delayTxt(delay: number | undefined, cancelled?: boolean): string {
  if (cancelled) return "отменён";
  if (delay === undefined) return "по расписанию";
  if (delay === 0) return "вовремя";
  return delay > 0 ? `+${delay} мин` : `${delay} мин`;
}

function inMin(iso: string, now: number): number {
  return Math.round((new Date(iso).getTime() - now) / 60_000);
}

function changes(n: number): string {
  return n === 0 ? "без пересадок" : n === 1 ? "1 пересадка" : n < 5 ? `${n} пересадки` : `${n} пересадок`;
}

type Leg = Record<string, any>;

// ---------- routes ----------

/** A — "карточки": every option in its own quote block, headline first. */
export function routeA(its: MotisItinerary[], from: string, to: string, now: number, source: string): string {
  const out = [`<i>Вариант A — карточки</i>`, "", `🧭 <b>${esc(short(from))} → ${esc(short(to))}</b>`, ""];
  its.forEach((it, i) => {
    const m = mapItinerary(it, new Date(now));
    const body: string[] = [`<b>${NUM[i]} ${esc(m.depart)} → ${esc(m.arrive)}</b>   ${m.duration_min} мин · ${changes(m.changes)}`];
    for (const l of m.legs as Leg[]) {
      if (l.mode === "WALK") {
        if (l.minutes >= 1) body.push(`🚶 ${l.minutes} мин пешком`);
        continue;
      }
      body.push(
        `${icon(l.mode)} <b>${esc(l.line)}</b> → ${esc(l.headsign ?? "")}`,
        `      <b>${esc(l.departure.expected ?? l.departure.planned)}</b> ${esc(short(l.from))}${l.from_platform ? ` · ${esc(l.from_platform)}` : ""}  ${dot(l.departure.delay_min, l.cancelled)} ${delayTxt(l.departure.delay_min, l.cancelled)}`,
      );
    }
    if (m.tightest_transfer_min !== undefined && m.tightest_transfer_min < 3) body.push(`⚠️ пересадка впритык: ${m.tightest_transfer_min} мин`);
    out.push(`<blockquote>${body.join("\n")}</blockquote>`);
  });
  out.push(`<i>${esc(source)}</i>`);
  return out.join("\n");
}

/** B — "главное сверху": what to do now in big letters, the rest folded away. */
export function routeB(its: MotisItinerary[], from: string, to: string, now: number, source: string): string {
  const out = [`<i>Вариант B — главное сверху</i>`, ""];
  const best = its[0];
  if (!best) return out.concat("Маршрутов нет.").join("\n");
  const m = mapItinerary(best, new Date(now));
  const first = (m.legs as Leg[]).find((l) => l.mode !== "WALK");
  const walk0 = (m.legs as Leg[])[0]?.mode === "WALK" ? (m.legs as Leg[])[0].minutes : 0;
  const leaveIn = inMin(best.startTime, now);
  out.push(`🧭 <b>${esc(short(from))} → ${esc(short(to))}</b>`, "");
  out.push(leaveIn <= 0 ? `🚶 <b>Выходите сейчас</b>` : `🚶 <b>Выходите через ${leaveIn} мин</b> · в ${esc(m.depart)}`);
  if (first) {
    out.push(`${icon(first.mode)} <b>${esc(first.line)} → ${esc(first.headsign ?? "")}</b> в <b>${esc(first.departure.expected ?? first.departure.planned)}</b>  ${dot(first.departure.delay_min, first.cancelled)} ${delayTxt(first.departure.delay_min, first.cancelled)}`);
    out.push(`📍 ${esc(short(first.from))}${first.from_platform ? `, ${esc(first.from_platform)}` : ""}${walk0 ? ` · ${walk0} мин пешком` : ""}`);
  }
  out.push(`🏁 Приедете в <b>${esc(m.arrive)}</b> · ${m.duration_min} мин · ${changes(m.changes)}`);
  if (m.tightest_transfer_min !== undefined && m.tightest_transfer_min < 3) out.push(`⚠️ Пересадка впритык: ${m.tightest_transfer_min} мин`);

  const details = (m.legs as Leg[])
    .map((l) => (l.mode === "WALK" ? (l.minutes >= 1 ? `🚶 ${l.minutes} мин` : "") : `${icon(l.mode)} ${esc(l.line)} ${esc(l.departure.expected ?? l.departure.planned)} ${esc(short(l.from))} → ${esc(l.arrival.expected ?? l.arrival.planned)} ${esc(short(l.to))}`))
    .filter(Boolean);
  out.push(`<blockquote expandable>Весь путь ①:\n${details.join("\n")}</blockquote>`);

  if (its.length > 1) {
    out.push("<b>Другие варианты</b>");
    its.slice(1).forEach((it, i) => {
      const o = mapItinerary(it, new Date(now));
      const t = (o.legs as Leg[]).filter((l) => l.mode !== "WALK");
      const worst = Math.max(0, ...t.map((l) => l.departure.delay_min ?? 0));
      out.push(`${NUM[i + 1]} ${esc(o.depart)} → ${esc(o.arrive)} · ${t.map((l) => `${icon(l.mode)}${esc(l.line)}`).join(" ")} · ${o.duration_min} мин ${dot(t.length ? worst : undefined, t.some((l) => l.cancelled))}`);
    });
  }
  out.push("", `<i>${esc(source)}</i>`);
  return out.join("\n");
}

/** C — "табличка": options side by side in a fixed-width table, then the best one in words. */
export function routeC(its: MotisItinerary[], from: string, to: string, now: number, source: string): string {
  const out = [`<i>Вариант C — табличка</i>`, "", `🧭 <b>${esc(short(from))} → ${esc(short(to))}</b>`];
  const rows = its.map((it, i) => {
    const m = mapItinerary(it, new Date(now));
    const t = (m.legs as Leg[]).filter((l) => l.mode !== "WALK");
    const delay = Math.max(0, ...t.map((l) => l.departure.delay_min ?? 0));
    const lines = t.map((l) => `${l.mode === "TRAM" ? "T" : l.mode === "BUS" ? "B" : ""}${l.line}`).join(">");
    const ln = lines.length > 11 ? `${lines.slice(0, 10)}…` : lines.padEnd(11);
    return `${i + 1} ${m.depart} ${m.arrive} ${String(m.duration_min).padStart(3)} ${ln} ${delay ? `+${delay}` : ""}`;
  });
  out.push(`<pre># выход приб.  мин линии       +\n${rows.map(esc).join("\n")}</pre>`);
  const m = its[0] ? mapItinerary(its[0], new Date(now)) : undefined;
  const first = m && (m.legs as Leg[]).find((l) => l.mode !== "WALK");
  if (m && first) out.push(`① ${icon(first.mode)} <b>${esc(first.line)}</b> ${esc(short(first.from))} <b>${esc(first.departure.expected ?? first.departure.planned)}</b> ${dot(first.departure.delay_min, first.cancelled)} → ${esc(short(to))} ${esc(m.arrive)}`);
  out.push(`<i>${esc(source)}</i>`);
  return out.join("\n");
}

// ---------- departures ----------

interface DepRow {
  cat: Category | undefined;
  mode: string;
  line: string;
  dir: string;
  planned: string;
  actual: string;
  delay?: number;
  cancelled: boolean;
  platform?: string;
}

function depRows(sts: MotisStopTime[]): DepRow[] {
  return sts.map((st) => {
    const p = st.place;
    const sched = p.scheduledDeparture ?? p.scheduledArrival ?? p.departure ?? "";
    const act = p.departure ?? p.arrival ?? sched;
    return {
      cat: categoryOfMode(st.mode),
      mode: st.mode,
      line: lineName(st) ?? st.mode,
      dir: st.headsign ?? "",
      planned: sched,
      actual: act,
      delay: st.realTime ? Math.round((new Date(act).getTime() - new Date(sched).getTime()) / 60_000) : undefined,
      cancelled: !!(st.cancelled || st.tripCancelled || p.cancelled),
      platform: p.track ?? p.description?.replace(/^Steig\s+/i, "Steig ") ?? undefined,
    };
  });
}

/** A — grouped by kind of transport, each group in a quote block. */
export function depA(sts: MotisStopTime[], stop: string, now: number, source: string): string {
  const rows = depRows(sts);
  const out = [`<i>Вариант A — по видам транспорта</i>`, "", `🚉 <b>${esc(short(stop))}</b>`, `<i>${esc(source)}</i>`, ""];
  for (const c of CATEGORY_ORDER) {
    const g = rows.filter((r) => r.cat === c);
    if (!g.length) continue;
    out.push(`${CATEGORIES[c].icon} <b>${CATEGORIES[c].label}</b>`);
    out.push(
      `<blockquote>${g
        .map((r) => `<b>${esc(clock(r.cancelled ? r.planned : r.actual))}</b>  <b>${esc(r.line)}</b> → ${esc(r.dir)}${r.delay && r.delay > 0 ? `  ${dot(r.delay)} +${r.delay}` : ""}${r.cancelled ? "  ❌ отменён" : ""}`)
        .join("\n")}</blockquote>`,
    );
  }
  return out.join("\n");
}

/** B — countdown first: "через 3 мин" is what you need when you are running. */
export function depB(sts: MotisStopTime[], stop: string, now: number, source: string): string {
  const rows = depRows(sts);
  const out = [`<i>Вариант B — сколько осталось</i>`, "", `🚉 <b>${esc(short(stop))}</b>`, ""];
  for (const r of rows) {
    const mins = inMin(r.cancelled ? r.planned : r.actual, now);
    const left = r.cancelled ? "❌" : mins <= 0 ? "<b>сейчас</b>" : `<b>${mins} мин</b>`;
    const late = r.delay && r.delay > 0 ? ` ${dot(r.delay)} +${r.delay}` : "";
    out.push(`${left} · ${icon(r.mode)} <b>${esc(r.line)}</b> → ${esc(r.dir)}${late}  <i>${esc(clock(r.actual))}</i>`);
  }
  out.push("", `<i>${esc(source)}</i>`);
  return out.join("\n");
}

/** C — fixed-width board like on the station display. */
export function depC(sts: MotisStopTime[], stop: string, now: number, source: string): string {
  const rows = depRows(sts);
  const lines = rows.map((r) => {
    const t = clock(r.planned) ?? "";
    const d = r.cancelled ? "X" : r.delay && r.delay > 0 ? `+${r.delay}` : "";
    return `${t} ${d.padEnd(3)} ${r.line.padEnd(5).slice(0, 5)} ${r.dir.length > 18 ? `${r.dir.slice(0, 17)}…` : r.dir}`;
  });
  void now;
  return [`<i>Вариант C — табло</i>`, "", `🚉 <b>${esc(short(stop))}</b>`, `<pre>время +/- линия куда\n${lines.map(esc).join("\n")}</pre>`, `<i>${esc(source)}</i>`].join("\n");
}

// ---------- alerts (examples) ----------

export function alertsA(): string {
  return [
    `<i>Вариант A — оповещения (пример)</i>`,
    "",
    `⏱ <b>Трамвай 11 опаздывает на 7 мин</b>`,
    `Отправление <b>21:37</b> вместо 21:30 · Hauptbahnhof`,
    `Можно выйти позже: в <b>21:39</b>`,
    "",
    `⚠️ <b>Пересадка под угрозой</b>`,
    `S3 прибывает в 22:12, трамвай 16 уходит в 22:17, идти 5 мин`,
    `Запас: <b>0 мин</b> → нажмите «Запасной вариант»`,
    "",
    `🔀 <b>Путь изменён: 11 → 10</b>`,
    `ICE 594 в Berlin, 21:57`,
  ].join("\n");
}

export function alertsB(): string {
  return [
    `<i>Вариант B — оповещения (пример)</i>`,
    "",
    `🔴 <b>11 +7 мин</b> — выходите в 21:39, а не в 21:32`,
    `🔴 <b>Пересадка не успевает</b> — запас 0 мин в Hauptbahnhof`,
    `🔀 <b>ICE 594: путь 10</b> (был 11)`,
    `❌ <b>16 отменён</b> — вот запасной вариант ↓`,
  ].join("\n");
}

export function alertsC(): string {
  return [
    `<i>Вариант C — оповещения (пример)</i>`,
    "",
    `<blockquote><b>⏱ Опоздание</b>\nТрамвай 11 · Hauptbahnhof\n<s>21:30</s> → <b>21:37</b> (+7)\nВыходите в <b>21:39</b></blockquote>`,
    `<blockquote><b>⚠️ Пересадка</b>\nHauptbahnhof: S3 22:12 → 🚋 16 22:17\nИдти 5 мин · запас <b>0 мин</b></blockquote>`,
    `<blockquote><b>🔀 Смена пути</b>\nICE 594 → Berlin · 21:57\nПуть <s>11</s> → <b>10</b></blockquote>`,
  ].join("\n");
}
