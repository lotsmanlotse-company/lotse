// Time helpers. Everything user-facing is Europe/Berlin; the APIs speak UTC ISO-8601.

export const TZ = "Europe/Berlin";

const hm = new Intl.DateTimeFormat("de-DE", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false });
const dayParts = new Intl.DateTimeFormat("ru-RU", { timeZone: TZ, weekday: "short", day: "2-digit", month: "2-digit" });
const ymd = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" });
const parts = new Intl.DateTimeFormat("en-US", {
  timeZone: TZ,
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

/** "20:09" in Berlin time. */
export function clock(iso: string | undefined): string | undefined {
  if (!iso) return undefined;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return undefined;
  return hm.format(d);
}

/** "2026-11-30" in Berlin time. */
export function berlinDate(d: Date): string {
  return ymd.format(d);
}

/** "20:09" or "Di 01.12. 07:45" when the date differs from `now`. */
export function clockWithDay(iso: string | undefined, now: Date = new Date()): string | undefined {
  if (!iso) return undefined;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return undefined;
  if (berlinDate(d) === berlinDate(now)) return hm.format(d);
  const p = Object.fromEntries(dayParts.formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.weekday} ${p.day}.${p.month} ${hm.format(d)}`;
}

/** Whole minutes between scheduled and actual time (positive = late). */
export function delayMinutes(actual: string | undefined, scheduled: string | undefined): number | undefined {
  if (!actual || !scheduled) return undefined;
  const a = new Date(actual).getTime();
  const s = new Date(scheduled).getTime();
  if (!Number.isFinite(a) || !Number.isFinite(s)) return undefined;
  return Math.round((a - s) / 60000);
}

export function minutesBetween(fromIso: string | undefined, toIso: string | undefined): number | undefined {
  if (!fromIso || !toIso) return undefined;
  return Math.round((new Date(toIso).getTime() - new Date(fromIso).getTime()) / 60000);
}

/** Offset of Berlin from UTC (minutes) at the given instant. */
export function berlinOffsetMinutes(at: Date): number {
  const p = Object.fromEntries(parts.formatToParts(at).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return Math.round((asUtc - Math.floor(at.getTime() / 1000) * 1000) / 60000);
}

/**
 * Parses user/LLM supplied times into a Date.
 * Accepts: ISO with offset ("2026-12-01T07:45:00+01:00"), ISO without offset (taken as Berlin local),
 * "YYYY-MM-DD HH:MM", or "HH:MM" (today in Berlin).
 */
export function parseUserTime(input: string | undefined, now: Date = new Date()): Date | undefined {
  if (!input || !input.trim()) return undefined;
  const s = input.trim();
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(s)) {
    const d = new Date(s);
    if (Number.isNaN(d.getTime())) throw new Error(`Не понимаю время: ${input}`);
    return d;
  }
  let y: number, mo: number, da: number, h: number, mi: number;
  let m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{1,2}):(\d{2})(?::\d{2})?$/.exec(s);
  if (m) {
    [y, mo, da, h, mi] = [+m[1], +m[2], +m[3], +m[4], +m[5]];
  } else if ((m = /^(\d{1,2}):(\d{2})$/.exec(s))) {
    const [ty, tm, td] = berlinDate(now).split("-").map(Number);
    [y, mo, da, h, mi] = [ty, tm, td, +m[1], +m[2]];
  } else {
    throw new Error(`Не понимаю время: ${input}. Формат: ISO 8601 или ЧЧ:ММ.`);
  }
  if (h > 23 || mi > 59) throw new Error(`Не понимаю время: ${input}`);
  // Two-pass conversion handles DST edges.
  const guess = new Date(Date.UTC(y, mo - 1, da, h, mi));
  const off1 = berlinOffsetMinutes(guess);
  const first = new Date(guess.getTime() - off1 * 60000);
  const off2 = berlinOffsetMinutes(first);
  return off2 === off1 ? first : new Date(guess.getTime() - off2 * 60000);
}
