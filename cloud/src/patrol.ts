// "Утренний дозор": a trip the person makes on fixed days. Before it, the bot plans the route,
// sends a short summary and starts watching on its own.

import { berlinDate, parseUserTime } from "../../core/src/time.js";
import { describeFilter, extractCategories, type Category } from "../../core/src/modes.js";

export interface PatrolEnd {
  label: string;
  value: string;
  key?: string;
}

export interface Patrol {
  id: string;
  days: number[]; // 1 = Monday … 7 = Sunday
  time: string; // "07:40"
  arriveBy: boolean;
  from: PatrolEnd;
  to: PatrolEnd;
  lastFired?: string; // Berlin date of the last run
  include?: Category[];
  exclude?: Category[];
}

const DAY: Record<string, number> = { пн: 1, вт: 2, ср: 3, чт: 4, пт: 5, сб: 6, вс: 7 };
const DAY_NAMES = ["", "пн", "вт", "ср", "чт", "пт", "сб", "вс"];
const DAYS_RE = /(по будням|будни|выходные|ежедневно|каждый день)|((?:пн|вт|ср|чт|пт|сб|вс)(?:\s*[-–]\s*(?:пн|вт|ср|чт|пт|сб|вс)|(?:\s*,\s*(?:пн|вт|ср|чт|пт|сб|вс))+)?)(?=[\s,]|$)/gi;
const TIME_RE = /(?:^|\s)(?:(в|к)\s*)?(\d{1,2})[:.](\d{2})(?=\s|$)/i;
const SEP = /\s*(?:→|->|—|–|\s-\s|\s+до\s+|\s+ко?\s+)\s*/i;

export function parseDays(text: string): { days: number[]; rest: string } {
  const set = new Set<number>();
  const rest = text.replace(DAYS_RE, (_m, word: string | undefined, spec: string | undefined) => {
    if (word) {
      const w = word.toLowerCase();
      const range = /будни|по будням/.test(w) ? [1, 2, 3, 4, 5] : w === "выходные" ? [6, 7] : [1, 2, 3, 4, 5, 6, 7];
      range.forEach((d) => set.add(d));
    } else if (spec) {
      const s = spec.toLowerCase().replace(/\s/g, "");
      const r = /^(\S{2})[-–](\S{2})$/.exec(s);
      if (r) {
        const a = DAY[r[1]];
        const b = DAY[r[2]];
        for (let d = a; ; d = (d % 7) + 1) {
          set.add(d);
          if (d === b) break;
        }
      } else s.split(",").forEach((x) => DAY[x] && set.add(DAY[x]));
    }
    return " ";
  });
  return { days: [...set].sort((a, b) => a - b), rest: rest.replace(/\s+/g, " ").trim() };
}

export function parsePatrol(text: string): { days: number[]; time: string; arriveBy: boolean; from: string; to: string; include?: Category[]; exclude?: Category[] } | string {
  const cats = extractCategories(text);
  const { days, rest: r1 } = parseDays(cats.rest);
  const t = TIME_RE.exec(r1);
  if (!t) return "Нужно время: например <code>/daily пн-пт 7:40 дом → работа</code> или <code>/daily будни к 9:00 дом → универ</code>.";
  const h = Number(t[2]);
  const m = Number(t[3]);
  if (h > 23 || m > 59) return "Не понял время.";
  const rest = (r1.slice(0, t.index) + " " + r1.slice(t.index + t[0].length)).replace(/\s+/g, " ").trim().replace(/^(?:от|из|с)\s+/i, "");
  const parts = rest.split(SEP).map((p) => p.trim()).filter(Boolean);
  if (parts.length !== 2) return "Нужно «откуда → куда»: например <code>дом → работа</code>.";
  return {
    days: days.length ? days : [1, 2, 3, 4, 5],
    time: `${String(h).padStart(2, "0")}:${t[3]}`,
    arriveBy: /^к$/i.test(t[1] ?? ""),
    from: parts[0],
    to: parts[1],
    ...(cats.include.length ? { include: cats.include } : {}),
    ...(cats.exclude.length ? { exclude: cats.exclude } : {}),
  };
}

/** Minutes before the target time when the bot checks the road and starts watching. */
export function leadMinutes(p: Patrol): number {
  return p.arriveBy ? 100 : 50;
}

function weekday(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return wd === 0 ? 7 : wd;
}

/** Upcoming runs: {date, target time, fire time}. */
export function upcoming(p: Patrol, now: number, horizonDays = 8): { date: string; target: number; fire: number }[] {
  const out: { date: string; target: number; fire: number }[] = [];
  for (let k = -1; k <= horizonDays; k++) {
    const date = berlinDate(new Date(now + k * 86_400_000));
    if (!p.days.includes(weekday(date))) continue;
    const target = parseUserTime(`${date} ${p.time}`)!.getTime();
    out.push({ date, target, fire: target - leadMinutes(p) * 60_000 });
  }
  return out;
}

/** A run that is due now (fired, not stale, not done today). */
export function dueRun(p: Patrol, now: number): { date: string; target: number } | undefined {
  return upcoming(p, now).find((r) => r.fire <= now && r.target > now && r.date !== p.lastFired);
}

export function nextFire(p: Patrol, now: number): number | undefined {
  return upcoming(p, now).find((r) => r.fire > now && r.date !== p.lastFired)?.fire;
}

export function describeDays(days: number[]): string {
  const key = days.join(",");
  if (key === "1,2,3,4,5") return "пн–пт";
  if (key === "6,7") return "сб–вс";
  if (key === "1,2,3,4,5,6,7") return "ежедневно";
  return days.map((d) => DAY_NAMES[d]).join(", ");
}

export function describePatrol(p: Patrol): string {
  const f = describeFilter(p.include, p.exclude);
  return `${describeDays(p.days)} ${p.arriveBy ? "к " : ""}${p.time} · ${p.from.key ?? p.from.label} → ${p.to.key ?? p.to.label}${f ? ` · ${f}` : ""}`;
}
