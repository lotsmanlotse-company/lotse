// Understands short messages typed on a phone. Pure functions — no network.

import { extractCategories, type Category } from "../../core/src/modes.js";

export interface Filter {
  include?: Category[];
  exclude?: Category[];
}

/** Only non-empty filter fields, so plain messages keep plain intents. */
function filterOf(include: Category[], exclude: Category[]): Filter {
  return { ...(include.length ? { include } : {}), ...(exclude.length ? { exclude } : {}) };
}

export type Intent =
  | { kind: "start" }
  | { kind: "handoff"; from: string; to: string; at: number }
  | { kind: "help" }
  | ({ kind: "route"; from: string; to: string; time?: string; arriveBy?: boolean; tomorrow?: boolean } & Filter)
  | ({ kind: "goto"; target: string; time?: string; arriveBy?: boolean; tomorrow?: boolean } & Filter)
  | ({ kind: "departures"; stop: string } & Filter)
  | { kind: "board"; station: string }
  | { kind: "lifts"; station: string }
  | { kind: "watching" }
  | { kind: "stop" }
  | { kind: "setPlace"; key: string; query: string }
  | { kind: "delPlace"; key: string }
  | { kind: "places" }
  | { kind: "map" }
  | { kind: "addPatrol"; text: string }
  | { kind: "delPatrol"; index: number }
  | { kind: "patrols" }
  | { kind: "track"; stop: string }
  | { kind: "untrack"; index: number }
  | { kind: "tracked" }
  | { kind: "stats" }
  | { kind: "owntracks"; action: "show" | "new" | "off" }
  | { kind: "export" }
  | { kind: "alightLead"; minutes?: number }
  | { kind: "unknown"; text: string };

// "→" can also be written as "до" or "к": «Hbf до Messe», «Hbf к Messe» (the time «к 9:00» is taken off first).
const ROUTE_SEP = /\s*(?:→|->|—|–|\s-\s|\s+до\s+|\s+ко?\s+|\s+nach\s+|\s+to\s+)\s*/i;
const TIME_TAIL = /\s+(?:(в|к|um|at|bis)\s+)?(завтра\s+|morgen\s+)?(\d{1,2})[:.](\d{2})\s*$/i;
const TOMORROW_TAIL = /\s+(?:завтра|morgen)\s*$/i;
const DELETE_WORD = /^(?:удалить|убрать|delete|del|rm|-)\s+/i;

/** Everyday words for saved places: "домой" → "дом", "на работу" → "работа". */
export const PLACE_SYNONYMS: [RegExp, string][] = [
  [/^(домой|дом|дома|дому|до дома|из дома|от дома|nach hause|home)$/i, "дом"],
  [/^(на работу|работа|работы|работе|работу|на работе|до работы|с работы|от работы|zur arbeit|arbeit|work)$/i, "работа"],
  [/^(в универ|универ|универа|универу|до универа|из универа|на учёбу|на учебу|в университет|uni)$/i, "универ"],
];

/** "работе", "дому", "спортзала" → a saved key, tolerating Russian endings (up to 2 letters). */
export function matchSavedKey(text: string, keys: string[]): string | undefined {
  const t = canonicalPlaceKey(text);
  if (keys.includes(t)) return t;
  return keys.find((k) => {
    const stem = k.slice(0, Math.max(3, k.length - 1));
    return t.startsWith(stem) && Math.abs(t.length - k.length) <= 2;
  });
}

export function canonicalPlaceKey(s: string): string {
  const t = s.trim().toLowerCase().replace(/ё/g, "е");
  for (const [re, key] of PLACE_SYNONYMS) if (re.test(t)) return key;
  return t;
}

function stripCommand(text: string, ...names: string[]): string | undefined {
  for (const n of names) {
    const m = new RegExp(`^/?${n}(?:@\\w+)?(?:\\s+|$)`, "i").exec(text);
    if (m) return text.slice(m[0].length).trim();
  }
  return undefined;
}

function takeTime(body: string): { body: string; time?: string; arriveBy?: boolean; tomorrow?: boolean } {
  let time: string | undefined;
  let arriveBy: boolean | undefined;
  let tomorrow = false;
  const t = TIME_TAIL.exec(body);
  if (t) {
    const h = Number(t[3]);
    const m = Number(t[4]);
    if (h < 24 && m < 60) {
      time = `${String(h).padStart(2, "0")}:${t[4]}`;
      arriveBy = /^(к|bis)$/i.test(t[1] ?? "") || undefined;
      tomorrow = !!t[2];
      body = body.slice(0, t.index).trim();
    }
  }
  if (TOMORROW_TAIL.test(body)) {
    tomorrow = true;
    body = body.replace(TOMORROW_TAIL, "").trim();
  }
  return { body, time, arriveBy, tomorrow: tomorrow || undefined };
}

export function parseIntent(raw: string): Intent {
  const text = raw.trim().replace(/\s+/g, " ");
  if (!text) return { kind: "help" };
  // Lotse Desktop hands a trip over: /start w<fromLat×1e5>_<fromLon>_<toLat>_<toLon>_<start minute>.
  const ho = /^\/start(?:@\w+)?\s+w(\d{6,8})_(\d{6,8})_(\d{6,8})_(\d{6,8})_(\d{7,9})$/i.exec(text);
  if (ho) {
    const c = (a: string, b: string) => `${(Number(a) / 1e5).toFixed(5)},${(Number(b) / 1e5).toFixed(5)}`;
    return { kind: "handoff", from: c(ho[1], ho[2]), to: c(ho[3], ho[4]), at: Number(ho[5]) * 60_000 };
  }
  if (/^\/start\b/i.test(text)) return { kind: "start" };
  if (/^\/?(help|помощь|\?)$/i.test(text)) return { kind: "help" };
  if (/^\/?(watching|слежу|слежка)$/i.test(text)) return { kind: "watching" };
  if (/^\/?(stop|стоп|хватит)$/i.test(text)) return { kind: "stop" };
  if (/^\/?(places|места|мои места)$/i.test(text)) return { kind: "places" };
  if (/^\/?(map|карта|на карте)$/i.test(text)) return { kind: "map" };
  if (/^\/?(stats|статистика)$/i.test(text)) return { kind: "stats" };
  const ot = /^\/?owntracks(?:\s+(new|новый|off|выкл|выключить))?$/i.exec(text);
  if (ot) return { kind: "owntracks", action: !ot[1] ? "show" : /^(new|новый)$/i.test(ot[1]) ? "new" : "off" };
  if (/^\/?(export|экспорт|выгрузка)$/i.test(text)) return { kind: "export" };
  // "/exit 4", "выходить за 4 мин" — how early to say "скоро выходить".
  const ex = /^(?:\/exit(?:@\w+)?|выходить за|напоминать выходить за)(?:\s+(\d{1,2}))?(?:\s*мин\w*)?$/i.exec(text);
  if (ex) return { kind: "alightLead", minutes: ex[1] ? Number(ex[1]) : undefined };

  let rest: string | undefined;
  if ((rest = stripCommand(text, "place", "место")) !== undefined) {
    if (!rest) return { kind: "places" };
    if (DELETE_WORD.test(rest)) return { kind: "delPlace", key: canonicalPlaceKey(rest.replace(DELETE_WORD, "")) };
    const m = /^(\S+)\s*(?:=|:)?\s+(.+)$/.exec(rest);
    return m ? { kind: "setPlace", key: canonicalPlaceKey(m[1]), query: m[2].trim() } : { kind: "unknown", text };
  }
  // "дом = Karl-Liebknecht-Str. 12"
  const eq = /^([\p{L}\d_-]{2,20})\s*=\s*(.+)$/u.exec(text);
  if (eq) return { kind: "setPlace", key: canonicalPlaceKey(eq[1]), query: eq[2].trim() };

  if ((rest = stripCommand(text, "daily", "ежедневно", "дозор")) !== undefined) {
    if (!rest) return { kind: "patrols" };
    if (DELETE_WORD.test(rest)) return { kind: "delPatrol", index: Number(rest.replace(DELETE_WORD, "")) || 0 };
    return { kind: "addPatrol", text: rest };
  }
  if ((rest = stripCommand(text, "untrack")) !== undefined) return { kind: "untrack", index: Number(rest) || 0 };
  if ((rest = stripCommand(text, "track", "собирать")) !== undefined) {
    if (!rest) return { kind: "tracked" };
    if (DELETE_WORD.test(rest)) return { kind: "untrack", index: Number(rest.replace(DELETE_WORD, "")) || 0 };
    return { kind: "track", stop: rest };
  }

  if ((rest = stripCommand(text, "dep", "табло", "отправления", "abfahrt")) !== undefined) {
    if (!rest) return { kind: "help" };
    const c = extractCategories(rest);
    return { kind: "departures", stop: c.rest || rest, ...filterOf(c.include, c.exclude) };
  }
  if ((rest = stripCommand(text, "board", "поезда", "züge", "zuege")) !== undefined) return rest ? { kind: "board", station: rest } : { kind: "help" };
  if ((rest = stripCommand(text, "lift", "lifts", "лифты", "лифт", "aufzug")) !== undefined) return rest ? { kind: "lifts", station: rest } : { kind: "help" };

  let body = stripCommand(text, "route", "маршрут") ?? text;
  body = body.replace(/^(?:от|из|с|von|from)\s+/i, "");
  const cats = extractCategories(body);
  body = cats.rest;
  const f = filterOf(cats.include, cats.exclude);
  const t = takeTime(body);
  body = t.body;

  const parts = body.split(ROUTE_SEP).map((p) => p.trim()).filter(Boolean);
  if (parts.length === 2) return { kind: "route", from: parts[0], to: parts[1], time: t.time, arriveBy: t.arriveBy, tomorrow: t.tomorrow, ...f };

  // "домой", "на работу к 9:00", "в Halle Hbf", "к Augustusplatz" — from where you are.
  if (parts.length === 1) {
    const one = parts[0];
    if (PLACE_SYNONYMS.some(([re]) => re.test(one.toLowerCase()))) {
      return { kind: "goto", target: canonicalPlaceKey(one), time: t.time, arriveBy: t.arriveBy, tomorrow: t.tomorrow, ...f };
    }
    const to = /^(?:в|во|на|к|ко|zu|zum|zur|nach)\s+(.+)$/i.exec(one);
    if (to) return { kind: "goto", target: canonicalPlaceKey(to[1]), time: t.time, arriveBy: t.arriveBy, tomorrow: t.tomorrow, ...f };
    if (!t.time && !text.startsWith("/")) return { kind: "departures", stop: one, ...f };
  }
  return { kind: "unknown", text };
}

export const HELP = [
  "<b>Lotse</b> — ваш лоцман по транспорту.",
  "",
  "<b>Маршрут:</b> <code>Hbf → Connewitzer Kreuz</code> (вместо стрелки можно «до» или «к»: <code>Hbf до Messe</code>, <code>дом до работы</code>)",
  "  с временем: <code>Hbf → Messe в 7:45</code>, к сроку: <code>… к 9:00</code>, на завтра: <code>… завтра в 8:10</code>",
  "<b>Мои места:</b> <code>/place дом Karl-Liebknecht-Str. 12</code> — потом просто <code>домой</code>, <code>на работу к 9:00</code>, <code>работа → дом</code>",
  "  📍 пришлите геопозицию — спрошу, куда ехать. <code>/places</code> — список",
  "<b>Отправления:</b> просто название остановки, например <code>Augustusplatz</code>",
  "<b>Только нужный транспорт:</b> <code>Augustusplatz трамваи</code>, <code>Hbf → Halle только поезда</code>, <code>… без автобусов</code> — или кнопки 🚆 🚈 🚋 🚌 под ответом",
  "<b>Поезда DB:</b> <code>/board Leipzig Hbf</code> · <b>Лифты:</b> <code>/lift Leipzig Hbf</code>",
  "<b>Слежение:</b> кнопка «👁 Следить» под маршрутом. Напомню, когда пора выходить из дома и за 3 мин до вашей остановки (<code>/exit 5</code> — за 5 мин). <code>/watching</code>, <code>/stop</code>",
  "  📍 Включите трансляцию геопозиции (скрепка → Геопозиция → Транслировать) — подскажу выходить по тому, где вы на самом деле, и замечу, если вы не сели или проехали. Координаты стираю после поездки",
  "<b>Утренний дозор:</b> <code>/daily пн-пт 7:40 дом → работа</code> или <code>/daily будни к 9:00 дом → универ</code> — сам проверю дорогу и начну следить. <code>/daily</code> — список",
  "<b>Карта:</b> кнопка «🗺 Карта» слева от поля ввода или <code>/map</code> — коснитесь точки, и я построю туда маршрут; там же поездка, транспорт и ваши места",
  "<b>Геопозиция без Telegram:</b> <code>/owntracks</code> — подключить приложение OwnTracks, оно само передаёт точки во время поездки",
  "<b>Данные:</b> <code>/track Augustusplatz</code> — собирать опоздания остановки, <code>/stats</code> — что накопилось, <code>/export</code> — файл CSV",
].join("\n");
