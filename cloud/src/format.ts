// Turns Lotse Core answers into short Telegram messages (HTML).

import type { mapBoard, mapFacilities } from "../../core/src/db.js";
import type { mapItinerary, mapStopTime, TimeInfo } from "../../core/src/transitous.js";
import { esc } from "./telegram.js";

type Itin = ReturnType<typeof mapItinerary>;
type StopRow = ReturnType<typeof mapStopTime>;
type Board = ReturnType<typeof mapBoard>;
type Lifts = ReturnType<typeof mapFacilities>;

const MODE_ICON: Record<string, string> = {
  TRAM: "🚋",
  BUS: "🚌",
  SUBURBAN: "🚈",
  REGIONAL_RAIL: "🚆",
  REGIONAL_FAST_RAIL: "🚆",
  RAIL: "🚆",
  LONG_DISTANCE: "🚄",
  HIGHSPEED_RAIL: "🚄",
  NIGHT_RAIL: "🚆",
  SUBWAY: "🚇",
  METRO: "🚇",
  FERRY: "⛴",
  COACH: "🚌",
  ODM: "🚕",
  WALK: "🚶",
};

export function icon(mode: string): string {
  return MODE_ICON[mode] ?? "🚉";
}

/** "21:37 (+7)" / "21:30" / "<s>21:30</s>" — expected time first, delay in brackets. */
export function when(t: TimeInfo, cancelled?: boolean): string {
  const shown = t.expected ?? t.planned ?? "?";
  if (cancelled) return `<s>${esc(t.planned ?? shown)}</s>`;
  const d = t.delay_min;
  if (d === undefined) return esc(shown);
  if (d === 0) return `${esc(shown)}`;
  return `${esc(shown)} <b>(${d > 0 ? "+" : ""}${d})</b>`;
}

function changesText(n: number): string {
  if (n === 0) return "без пересадок";
  if (n === 1) return "1 пересадка";
  if (n < 5) return `${n} пересадки`;
  return `${n} пересадок`;
}

function shortStop(name: string): string {
  return name.replace(/^Leipzig,\s*/i, "").replace(/\s*\((Tram\/Bus|Tram|Bus)\)$/i, "");
}

export function formatRoute(fromLabel: string, toLabel: string, options: Itin[], source: string, filter?: string): string {
  if (!options.length)
    return filter
      ? `<b>${esc(shortStop(fromLabel))} → ${esc(shortStop(toLabel))}</b> · ${esc(filter)}\nТак доехать не получится. Выберите другой транспорт кнопками ниже.`
      : `Маршрутов от «${esc(fromLabel)}» до «${esc(toLabel)}» не нашёл. Попробуйте другое время или уточните места.`;
  const lines: string[] = [`<b>${esc(shortStop(fromLabel))} → ${esc(shortStop(toLabel))}</b>${filter ? ` · ${esc(filter)}` : ""}`];
  options.forEach((o, i) => {
    const warn = o.tightest_transfer_min !== undefined && o.tightest_transfer_min < 3 ? ` ⚠️ пересадка ${o.tightest_transfer_min} мин` : "";
    const rt = o.realtime_coverage === "schedule_only" ? " · только расписание" : "";
    lines.push("", `<b>${i + 1})</b> ${esc(o.depart)} → ${esc(o.arrive)} · ${o.duration_min} мин · ${changesText(o.changes)}${warn}${rt}`);
    for (const l of o.legs as Record<string, any>[]) {
      if (l.mode === "WALK") {
        if (l.minutes >= 1) lines.push(`   🚶 ${l.minutes} мин${l.meters ? ` (${l.meters} м)` : ""}`);
        continue;
      }
      const canc = l.cancelled ? " ❌ <b>отменён</b>" : "";
      const plat = l.from_platform ? ` · ${esc(l.from_platform)}` : "";
      lines.push(
        `   ${icon(l.mode)} <b>${esc(l.line ?? "")}</b> ${esc(l.headsign ?? "")}${canc}`,
        `      ${when(l.departure, l.cancelled)} ${esc(shortStop(l.from))}${plat} → ${when(l.arrival, l.cancelled)} ${esc(shortStop(l.to))}`,
      );
    }
  });
  lines.push("", `<i>${esc(source)}</i>`);
  return lines.join("\n");
}

export function formatDepartures(stopLabel: string, rows: StopRow[], source: string, filter?: string): string {
  if (!rows.length) return `С «${esc(stopLabel)}» в ближайшее время ничего не уходит${filter ? ` (${esc(filter)})` : ""}.`;
  const lines = [`<b>${esc(shortStop(stopLabel))}</b> — отправления${filter ? ` · ${esc(filter)}` : ""}`];
  for (const r of rows) {
    const plat = r.platform ? ` · ${esc(r.platform)}` : "";
    const canc = r.cancelled ? " ❌" : "";
    lines.push(`${when(r.time, r.cancelled)} ${icon(r.mode)} <b>${esc(r.line ?? "")}</b> → ${esc(r.direction ?? "")}${plat}${canc}`);
  }
  lines.push("", `<i>${esc(source)}</i>`);
  return lines.join("\n");
}

export function formatBoard(b: Board, source: string): string {
  const lines = [`<b>${esc(b.station ?? "Вокзал")}</b> — поезда DB`];
  if (b.station_messages?.length) lines.push(...b.station_messages.map((m) => `⚠️ ${esc(m)}`), "");
  for (const d of b.departures.slice(0, 15)) {
    const t = d.cancelled ? `<s>${esc(d.time.planned)}</s>` : d.time.delay_min ? `${esc(d.time.expected)} <b>(+${d.time.delay_min})</b>` : esc(d.time.planned);
    const plat = d.platform_changed ? ` · путь <b>${esc(d.platform_changed)}</b> 🔀` : d.platform ? ` · путь ${esc(d.platform)}` : "";
    const canc = d.cancelled ? " ❌ <b>отменён</b>" : "";
    const sev = d.type.includes("SEV") ? " 🚌 замена автобусом" : "";
    lines.push(`${t} <b>${esc(d.train)}</b> → ${esc(d.destination ?? "")}${plat}${canc}${sev}`);
    if (d.messages?.length && (d.cancelled || d.time.delay_min || d.platform_changed)) lines.push(`      <i>${esc(d.messages[0])}</i>`);
  }
  lines.push("", `<i>${esc(source)}</i>`);
  return lines.join("\n");
}

export function formatLifts(station: string, l: Lifts, source: string): string {
  const s = l.summary;
  if (s.elevators_total + s.escalators_total === 0) return `На «${esc(station)}» в данных DB нет лифтов и эскалаторов.`;
  const head =
    s.elevators_out + s.escalators_out === 0
      ? `✅ Все работают: лифтов ${s.elevators_total}, эскалаторов ${s.escalators_total}.`
      : `⚠️ Не работают: лифтов ${s.elevators_out} из ${s.elevators_total}, эскалаторов ${s.escalators_out} из ${s.escalators_total}.`;
  const broken = l.facilities.filter((f) => f.state !== "работает");
  const lines = [`<b>${esc(shortStop(station))}</b> — лифты и эскалаторы`, head];
  for (const f of broken) lines.push(`• ${esc(f.type)} ${esc(f.where)}: ${esc(f.state)}${f.back_on ? `, обещают к ${esc(f.back_on)}` : ""}`);
  lines.push("", `<i>${esc(source)} · только оборудование DB</i>`);
  return lines.join("\n");
}
