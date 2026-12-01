// The search box speaks the same language as the Telegram bot: «Hbf → Messe к 9:00»,
// «на работу», «Messe завтра в 7:40 только трамваи». A bare name means "from home to there".

import { matchSavedKey, parseIntent } from "../../cloud/src/commands.js";
import type { Category } from "../../core/src/modes.js";
import { berlinDate, parseUserTime } from "../../core/src/time.js";

export interface SavedPlace {
  key: string;
  label: string;
  lat: number;
  lon: number;
}

export interface Query {
  from: string;
  fromLabel: string;
  to: string;
  toLabel: string;
  /** ISO time for the router, or undefined for "now". */
  time?: string;
  arriveBy?: boolean;
  include?: Category[];
  exclude?: Category[];
}

export type QueryResult = { ok: true; q: Query } | { ok: false; error: string };

function place(text: string, places: SavedPlace[]): { value: string; label: string; saved: boolean } {
  const key = matchSavedKey(text, places.map((p) => p.key));
  const p = key ? places.find((x) => x.key === key) : undefined;
  if (p) return { value: `${p.lat.toFixed(6)},${p.lon.toFixed(6)}`, label: p.key, saved: true };
  return { value: text.trim(), label: text.trim(), saved: false };
}

/** "07:45" (+ tomorrow) → ISO instant in Berlin time. */
export function isoAt(hhmm: string, tomorrow: boolean, now: Date): string {
  const day = berlinDate(new Date(now.getTime() + (tomorrow ? 86_400_000 : 0)));
  return parseUserTime(`${day} ${hhmm}`, now)!.toISOString();
}

/** The parser lowercases a destination («messe»); give back the words as typed («Messe»). */
function originalCase(text: string, lower: string): string {
  const i = text.toLowerCase().replace(/ё/g, "е").indexOf(lower);
  return i >= 0 ? text.slice(i, i + lower.length) : lower;
}

export function parseQuery(raw: string, places: SavedPlace[], now: Date, defaultFrom = "дом"): QueryResult {
  const text = raw.trim();
  if (!text) return { ok: false, error: "Напишите, куда едем: например «Messe», «на работу к 9:00» или «Hbf → Connewitz»." };
  let it = parseIntent(text);
  // On the desktop a bare name is a destination, not a departure board: «Messe в 9:00» = «в Messe в 9:00».
  if (it.kind === "departures" || it.kind === "unknown") {
    const again = parseIntent(`в ${text}`);
    if (again.kind === "goto") it = again;
  }
  let fromText: string;
  let toText: string;
  if (it.kind === "route") {
    fromText = it.from;
    toText = it.to;
  } else if (it.kind === "goto") {
    toText = originalCase(text, it.target);
    const home = places.find((p) => p.key === defaultFrom);
    if (!home) return { ok: false, error: "Откуда едем? Напишите «откуда → куда» или сохраните «дом» в профиле — тогда хватит одного «куда»." };
    fromText = home.key;
  } else {
    return { ok: false, error: "Не понял запрос. Примеры: «Messe», «на работу к 9:00», «Hbf → Connewitzer Kreuz завтра в 7:40»." };
  }
  const from = place(fromText, places);
  const to = place(toText, places);
  if (from.value.toLowerCase() === to.value.toLowerCase())
    return { ok: false, error: it.kind === "goto" ? `Откуда едем ${to.label === "дом" ? "домой" : `в «${to.label}»`}? Напишите так: «Messe → ${to.label === "дом" ? "домой" : to.label}».` : "Откуда и куда совпадают." };
  return {
    ok: true,
    q: {
      from: from.value,
      fromLabel: from.label,
      to: to.value,
      toLabel: to.label,
      time: it.time ? isoAt(it.time, !!it.tomorrow, now) : it.tomorrow ? isoAt("08:00", true, now) : undefined,
      arriveBy: it.arriveBy,
      include: it.include,
      exclude: it.exclude,
    },
  };
}
