// Message style «B — главное сверху» (chosen 30.11.2026): first the action ("выходите через 9 мин"),
// then the vehicle and arrival, details folded away; boards count down minutes.

import type { ObResponse } from "../../core/src/db.js";
import { mapBoard, type mapFacilities } from "../../core/src/db.js";
import { clockWithDay } from "../../core/src/time.js";
import { lineName, mapItinerary, type MotisItinerary, type MotisStopTime, type TimeInfo } from "../../core/src/transitous.js";
import { esc } from "./telegram.js";

type Lifts = ReturnType<typeof mapFacilities>;
type Leg = Record<string, any>;

const MODE_ICON: Record<string, string> = {
  TRAM: "🚋",
  BUS: "🚌",
  COACH: "🚌",
  SUBURBAN: "🚈",
  REGIONAL_RAIL: "🚆",
  REGIONAL_FAST_RAIL: "🚆",
  RAIL: "🚆",
  NIGHT_RAIL: "🚆",
  LONG_DISTANCE: "🚄",
  HIGHSPEED_RAIL: "🚄",
  SUBWAY: "🚇",
  METRO: "🚇",
  FERRY: "⛴",
  ODM: "🚕",
  WALK: "🚶",
};
const NUM = ["①", "②", "③", "④", "⑤", "⑥"];

export function icon(mode: string): string {
  return MODE_ICON[mode] ?? "🚉";
}

export const short = (s: string) => s.replace(/^Leipzig,\s*/i, "").replace(/\s*\((Tram\/Bus|Tram|Bus)\)$/i, "");

/** 🟢 on time · 🟡 +1–2 · 🔴 +3 and more · ⚪️ no live data · ❌ cancelled */
export function dot(delay: number | undefined, cancelled?: boolean): string {
  if (cancelled) return "❌";
  if (delay === undefined) return "⚪️";
  if (delay <= 0) return "🟢";
  if (delay <= 2) return "🟡";
  return "🔴";
}

export function delayTxt(delay: number | undefined, cancelled?: boolean): string {
  if (cancelled) return "отменён";
  if (delay === undefined) return "по расписанию";
  if (delay === 0) return "вовремя";
  return delay > 0 ? `+${delay} мин` : `${delay} мин`;
}

/** Status after a time: "🟡 +1 мин", "🟢 вовремя". */
export function status(t: TimeInfo, cancelled?: boolean): string {
  return `${dot(t.delay_min, cancelled)} ${delayTxt(t.delay_min, cancelled)}`;
}

/** Kept for short one-line uses: "21:37 (+7)". */
export function when(t: TimeInfo, cancelled?: boolean): string {
  const shown = t.expected ?? t.planned ?? "?";
  if (cancelled) return `<s>${esc(t.planned ?? shown)}</s>`;
  const d = t.delay_min;
  if (!d) return esc(shown);
  return `${esc(shown)} <b>(${d > 0 ? "+" : ""}${d})</b>`;
}

export function changesText(n: number): string {
  return n === 0 ? "без пересадок" : n === 1 ? "1 пересадка" : n < 5 ? `${n} пересадки` : `${n} пересадок`;
}

/** Source with clickable attribution: "Transitous · 22:17". */
export function sourceLine(src: string): string {
  return `<i>${esc(src)
    .replace("Transitous", '<a href="https://transitous.org/sources/">Transitous</a>')
    .replace("Deutsche Bahn", '<a href="https://developers.deutschebahn.com/db-api-marketplace/apis/">Deutsche Bahn</a>')}</i>`;
}

function minutesFrom(iso: string, now: number): number {
  return Math.round((new Date(iso).getTime() - now) / 60_000);
}

/** When to leave: the walk to the first stop plus 2 minutes of reserve before the first vehicle —
 *  the same moment the watch later says «🚶 Пора идти». Only walking → the itinerary's start. */
export function leaveTime(it: MotisItinerary): string {
  let walk = 0;
  for (const l of it.legs) {
    if (l.mode !== "WALK" && l.mode !== "BIKE" && l.mode !== "CAR") {
      return new Date(new Date(l.startTime).getTime() - (Math.round(walk / 60) + 2) * 60_000).toISOString();
    }
    walk += l.duration;
  }
  return it.startTime;
}

/** The first line of a route: what to do and when. */
export function leaveLine(iso: string, now: number): string {
  const m = minutesFrom(iso, now);
  const at = clockWithDay(iso, new Date(now)) ?? "";
  if (m <= 0) return `🚶 <b>Выходите сейчас</b>`;
  if (m < 60) return `🚶 <b>Выходите через ${m} мин</b> · в ${esc(at)}`;
  if (m < 180) return `🚶 <b>Выходите через ${Math.floor(m / 60)} ч ${m % 60} мин</b> · в ${esc(at)}`;
  return `🚶 <b>Выход в ${esc(at)}</b>`;
}

/** "4 мин", "сейчас", "1 ч 05" — for boards. */
function countdown(iso: string, now: number): string {
  const m = minutesFrom(iso, now);
  if (m <= 0) return "сейчас";
  if (m < 60) return `${m} мин`;
  return `${Math.floor(m / 60)} ч ${String(m % 60).padStart(2, "0")}`;
}

// ---------- routes ----------

export function formatRoute(its: MotisItinerary[], fromLabel: string, toLabel: string, now: number, source: string, filter?: string): string {
  const head = `🧭 <b>${esc(short(fromLabel))} → ${esc(short(toLabel))}</b>${filter ? ` · ${esc(filter)}` : ""}`;
  if (!its.length)
    return filter
      ? `${head}\nТак доехать не получится. Выберите другой транспорт кнопками ниже.`
      : `Маршрутов от «${esc(fromLabel)}» до «${esc(toLabel)}» не нашёл. Попробуйте другое время или уточните места.`;

  const best = its[0];
  const m = mapItinerary(best, new Date(now));
  const legs = m.legs as Leg[];
  const transit = legs.filter((l) => l.mode !== "WALK");
  const first = transit[0];
  const walk0 = legs[0]?.mode === "WALK" ? legs[0].minutes : 0;
  const out = [head, "", leaveLine(leaveTime(best), now)];

  if (first) {
    if (first.cancelled) out.push(`❌ <b>${esc(first.line)} → ${esc(first.headsign ?? "")} отменён</b>`);
    else out.push(`${icon(first.mode)} <b>${esc(first.line)} → ${esc(first.headsign ?? "")}</b> в <b>${esc(first.departure.expected ?? first.departure.planned)}</b>  ${status(first.departure)}`);
    out.push(`📍 ${esc(short(first.from))}${first.from_platform ? `, ${esc(first.from_platform)}` : ""}${walk0 ? ` · ${walk0} мин пешком` : ""}`);
  } else {
    out.push(`Только пешком: ${m.duration_min} мин`);
  }
  if (m.changes > 0 && m.transfers?.length) {
    const tight = m.tightest_transfer_min ?? 0;
    out.push(`🔁 ${changesText(m.changes)} · запас от <b>${tight} мин</b>${tight < 3 ? " ⚠️ впритык" : ""}`);
  }
  out.push(`🏁 Приедете в <b>${esc(m.arrive)}</b> · ${m.duration_min} мин в пути`);
  if (m.realtime_coverage === "schedule_only") out.push(`⚪️ Данных в реальном времени нет — по расписанию`);
  const alerts = [...new Set(transit.flatMap((l) => l.alerts ?? []))];
  if (alerts.length) out.push(`⚠️ <i>${esc(alerts[0])}</i>`);

  if (transit.length) {
    const steps = legs
      .map((l) =>
        l.mode === "WALK"
          ? l.minutes >= 1
            ? `🚶 ${l.minutes} мин${l.meters ? ` (${l.meters} м)` : ""}`
            : ""
          : `${icon(l.mode)} <b>${esc(l.line)}</b> ${esc(l.departure.expected ?? l.departure.planned)} ${esc(short(l.from))}${l.from_platform ? ` (${esc(l.from_platform)})` : ""} → ${esc(l.arrival.expected ?? l.arrival.planned)} ${esc(short(l.to))}${l.cancelled ? " ❌" : l.departure.delay_min ? ` ${dot(l.departure.delay_min)} +${l.departure.delay_min}` : ""}`,
      )
      .filter(Boolean);
    out.push(`<blockquote expandable>Весь путь ①\n${steps.join("\n")}</blockquote>`);
  }

  if (its.length > 1) {
    out.push("<b>Другие варианты</b>");
    its.slice(1).forEach((it, i) => {
      const o = mapItinerary(it, new Date(now));
      const t = (o.legs as Leg[]).filter((l) => l.mode !== "WALK");
      const worst = Math.max(0, ...t.map((l) => l.departure.delay_min ?? 0));
      const live = t.some((l) => l.realtime);
      out.push(`${NUM[i + 1]} ${esc(o.depart)} → ${esc(o.arrive)} · ${t.map((l) => `${icon(l.mode)}${esc(l.line)}`).join(" ")} · ${o.duration_min} мин ${dot(live ? worst : undefined, t.some((l) => l.cancelled))}`);
    });
  }
  out.push("", sourceLine(source));
  return out.join("\n");
}

// ---------- plan B ----------

/** «👉 План Б: 🚋 16 → Messe в 08:20 с Hbf · 1 пересадка» + arrival, compared with the plan. */
export function formatPlanB(it: MotisItinerary, plannedArr: string | undefined, now: number): { how: string; arrive: string; later: number; html: string } {
  const m = mapItinerary(it, new Date(now));
  const legs = m.legs as Leg[];
  const first = legs.find((l) => l.mode !== "WALK");
  const later = plannedArr ? Math.round((new Date(it.endTime).getTime() - new Date(plannedArr).getTime()) / 60_000) : 0;
  const how = first
    ? `${icon(first.mode)} <b>${esc(first.line)} → ${esc(first.headsign ?? "")}</b> в <b>${esc(first.departure.expected ?? first.departure.planned)}</b> с ${esc(short(first.from))}${first.from_platform ? `, ${esc(first.from_platform)}` : ""}${m.changes ? ` · ${changesText(m.changes)}` : ""}`
    : `пешком ${m.duration_min} мин`;
  const html = [`👉 <b>План Б:</b> ${how}`, `🏁 Тогда приедете в <b>${esc(m.arrive)}</b>${later > 0 ? ` — на ${later} мин позже, чем планировали` : ""}.`].join("\n");
  return { how, arrive: m.arrive ?? "", later, html };
}

// ---------- departures ----------

export function formatDepartures(stopLabel: string, sts: MotisStopTime[], now: number, source: string, filter?: string): string {
  const head = `🚉 <b>${esc(short(stopLabel))}</b>${filter ? ` · ${esc(filter)}` : ""}`;
  if (!sts.length) return `${head}\nВ ближайшее время ничего не уходит.`;
  const out = [head, ""];
  for (const st of sts) {
    const p = st.place;
    const sched = p.scheduledDeparture ?? p.scheduledArrival ?? p.departure ?? "";
    const act = p.departure ?? p.arrival ?? sched;
    const cancelled = !!(st.cancelled || st.tripCancelled || p.cancelled);
    const delay = st.realTime ? Math.round((new Date(act).getTime() - new Date(sched).getTime()) / 60_000) : undefined;
    const line = esc(lineName(st) ?? st.mode);
    const plat = p.track ?? p.description?.replace(/^Steig\s+/i, "Steig ");
    if (cancelled) {
      out.push(`❌ <s>${esc(clockWithDay(sched, new Date(now)))}</s> · ${icon(st.mode)} <b>${line}</b> → ${esc(st.headsign ?? "")} <b>отменён</b>`);
      continue;
    }
    const late = delay && delay > 0 ? ` ${dot(delay)} +${delay}` : "";
    out.push(`<b>${countdown(act, now)}</b> · ${icon(st.mode)} <b>${line}</b> → ${esc(st.headsign ?? "")}${late}  <i>${esc(clockWithDay(act, new Date(now)))}${plat ? ` · ${esc(plat)}` : ""}</i>`);
  }
  out.push("", sourceLine(source));
  return out.join("\n");
}

// ---------- DB board ----------

function trainIcon(type: string): string {
  if (type.includes("SEV")) return "🚌";
  if (type.startsWith("CITY_TRAIN")) return "🚈";
  if (type.startsWith("HIGH_SPEED") || type.startsWith("INTERCITY")) return "🚄";
  return "🚆";
}

export function formatBoard(res: ObResponse, now: number, source: string): string {
  const b = mapBoard(res, new Date(now));
  const out = [`🚉 <b>${esc(b.station ?? "Вокзал")}</b> · поезда DB`, ""];
  if (b.station_messages?.length) out.push(...b.station_messages.slice(0, 2).map((m) => `⚠️ <i>${esc(m)}</i>`), "");
  b.departures.slice(0, 15).forEach((d, i) => {
    const raw = res.departures[i];
    const plat = d.platform_changed ? ` · путь <b>${esc(d.platform)}</b> 🔀 (был ${esc(d.platform_changed.split(" → ")[0])})` : d.platform ? ` · путь ${esc(d.platform)}` : "";
    const sev = d.type.includes("SEV") ? " · 🚌 автобус вместо поезда" : "";
    if (d.cancelled) {
      out.push(`❌ <s>${esc(d.time.planned)}</s> · ${trainIcon(d.type)} <b>${esc(d.train)}</b> → ${esc(d.destination ?? "")} <b>отменён</b>`);
    } else {
      const late = d.time.delay_min && d.time.delay_min > 0 ? ` ${dot(d.time.delay_min)} +${d.time.delay_min}` : "";
      out.push(`<b>${countdown(raw.time, now)}</b> · ${trainIcon(d.type)} <b>${esc(d.train)}</b> → ${esc(d.destination ?? "")}${late}${plat}${sev}  <i>${esc(d.time.expected ?? d.time.planned)}</i>`);
    }
    if (d.messages?.length && (d.cancelled || d.time.delay_min || d.platform_changed)) out.push(`      <i>${esc(d.messages[0])}</i>`);
  });
  out.push("", sourceLine(source));
  return out.join("\n");
}

// ---------- lifts ----------

export function formatLifts(station: string, l: Lifts, source: string): string {
  const s = l.summary;
  if (s.elevators_total + s.escalators_total === 0) return `🛗 <b>${esc(short(station))}</b>\nВ данных DB нет лифтов и эскалаторов.`;
  const broken = l.facilities.filter((f) => f.state !== "работает");
  const out = [`🛗 <b>${esc(short(station))}</b>`, ""];
  out.push(
    s.elevators_out + s.escalators_out === 0
      ? `🟢 <b>Всё работает</b> · лифтов ${s.elevators_total}, эскалаторов ${s.escalators_total}`
      : `🔴 <b>Не работают: лифтов ${s.elevators_out} из ${s.elevators_total}, эскалаторов ${s.escalators_out} из ${s.escalators_total}</b>`,
  );
  for (const f of broken) out.push(`❌ ${esc(f.type)} ${esc(f.where)}${f.back_on ? ` · обещают к ${esc(f.back_on)}` : ""}`);
  out.push("", sourceLine(`${source} · только оборудование DB`));
  return out.join("\n");
}
