// Delay observations: the raw material for stage 2 ("you make this change in 87% of cases").
// One row per (trip, stop); later samples of the same departure overwrite earlier ones,
// so after departure the row holds the last known delay.

import type { MotisStopTime } from "../../core/src/transitous.js";
import { lineName } from "../../core/src/transitous.js";
import { berlinDate } from "../../core/src/time.js";
import { esc } from "./telegram.js";

export interface Obs {
  tripId: string;
  stopId: string;
  stop: string;
  line: string;
  mode: string;
  headsign: string;
  sched: string;
  delayS: number | null;
  cancelled: boolean;
  realtime: boolean;
  seen: string;
}

export interface ObsStore {
  upsert(rows: Obs[]): Promise<void>;
  since(fromIso: string): Promise<Obs[]>;
}

export interface TrackedStop {
  stopId: string;
  label: string;
  auto?: boolean;
}

export const SAMPLE_EVERY_MS = 15 * 60_000;
export const MAX_TRACKED = 5;

/** Departures scheduled from 10 min ago to 20 min ahead — close enough for a reliable delay. */
export function obsFromStopTimes(sts: MotisStopTime[], now: number): Obs[] {
  const seen = new Date(now).toISOString();
  const out: Obs[] = [];
  for (const st of sts) {
    const p = st.place;
    const sched = p.scheduledDeparture ?? p.scheduledArrival;
    const actual = p.departure ?? p.arrival;
    if (!sched || !st.tripId || !p.stopId) continue;
    const s = new Date(sched).getTime();
    if (s < now - 10 * 60_000 || s > now + 20 * 60_000) continue;
    out.push({
      tripId: st.tripId,
      stopId: p.stopId,
      stop: p.name,
      line: lineName(st) ?? st.mode,
      mode: st.mode,
      headsign: st.headsign ?? "",
      sched,
      delayS: st.realTime && actual ? Math.round((new Date(actual).getTime() - s) / 1000) : null,
      cancelled: !!(st.cancelled || st.tripCancelled || p.cancelled),
      realtime: st.realTime,
      seen,
    });
  }
  return out;
}

/** Sampling runs 05:30–23:30 Berlin time. */
export function inActiveHours(now: number): boolean {
  const hm = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Berlin", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(now));
  return hm >= "05:30" && hm < "23:30";
}

export function nextSample(now: number, last: number | undefined): number {
  const due = Math.max(now + 1000, (last ?? 0) + SAMPLE_EVERY_MS);
  if (inActiveHours(due)) return due;
  // Jump to 05:30 of the next active morning (search in 15-min steps, at most 8 h).
  for (let t = due; t < due + 8 * 3600_000; t += 15 * 60_000) if (inActiveHours(t)) return t;
  return due + 6 * 3600_000;
}

function quantile(sorted: number[], q: number): number {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1));
  return sorted[i];
}

export interface Summary {
  stop: string;
  line: string;
  mode: string;
  n: number;
  medianMin: number;
  p90Min: number;
  onTimeShare: number;
  cancelled: number;
}

export function summarize(rows: Obs[], minN = 5): Summary[] {
  const groups = new Map<string, Obs[]>();
  for (const r of rows) {
    const k = `${r.stop}|${r.line}`;
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(r);
  }
  const out: Summary[] = [];
  for (const list of groups.values()) {
    const live = list.filter((r) => r.realtime && !r.cancelled && r.delayS !== null).map((r) => r.delayS! / 60).sort((a, b) => a - b);
    if (live.length < minN) continue;
    out.push({
      stop: list[0].stop,
      line: list[0].line,
      mode: list[0].mode,
      n: live.length,
      medianMin: Math.round(quantile(live, 0.5)),
      p90Min: Math.round(quantile(live, 0.9)),
      onTimeShare: live.filter((d) => d <= 1).length / live.length,
      cancelled: list.filter((r) => r.cancelled).length,
    });
  }
  return out.sort((a, b) => b.n - a.n);
}

export function plural(n: number, one: string, few: string, many: string): string {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

export function formatStats(rows: Obs[], tracked: TrackedStop[], now: number): string {
  const days = new Set(rows.map((r) => berlinDate(new Date(r.sched)))).size;
  const head = `📊 <b>Опоздания</b>: ${rows.length} ${plural(rows.length, "наблюдение", "наблюдения", "наблюдений")} за ${days} ${plural(days, "день", "дня", "дней")}`;
  const where = tracked.length ? `Собираю на: ${tracked.map((t) => esc(t.label.replace(/^Leipzig,\s*/i, ""))).join(", ")}` : "Остановок для сбора нет — добавьте: <code>/track Augustusplatz</code>";
  const sums = summarize(rows).slice(0, 12);
  if (!sums.length) return `${head}\n${where}\n\nПока мало данных: нужно хотя бы 5 наблюдений на линию. Загляните через пару дней.`;
  const lines = [head, where, ""];
  let lastStop = "";
  for (const s of sums) {
    if (s.stop !== lastStop) {
      lines.push(`<b>${esc(s.stop.replace(/^Leipzig,\s*/i, ""))}</b>`);
      lastStop = s.stop;
    }
    const med = s.medianMin === 0 ? "обычно вовремя" : `обычно ${s.medianMin > 0 ? "+" : ""}${s.medianMin} мин`;
    lines.push(`  <b>${esc(s.line)}</b>: ${med} · 9 из 10 ≤ ${s.p90Min > 0 ? "+" : ""}${s.p90Min} · вовремя ${Math.round(s.onTimeShare * 100)}%${s.cancelled ? ` · отмен ${s.cancelled}` : ""} · n=${s.n}`);
  }
  void now;
  return lines.join("\n");
}

export function toCsv(rows: Obs[]): string {
  const head = "trip_id,stop_id,stop,line,mode,headsign,scheduled,delay_s,cancelled,realtime,seen";
  const q = (v: unknown) => {
    const s = v === null || v === undefined ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [head, ...rows.map((r) => [r.tripId, r.stopId, r.stop, r.line, r.mode, r.headsign, r.sched, r.delayS, r.cancelled ? 1 : 0, r.realtime ? 1 : 0, r.seen].map(q).join(","))].join("\n");
}
