// Understands short messages typed on a phone. Pure functions — no network.

export type Intent =
  | { kind: "start" }
  | { kind: "help" }
  | { kind: "route"; from: string; to: string; time?: string; arriveBy?: boolean; tomorrow?: boolean }
  | { kind: "departures"; stop: string }
  | { kind: "board"; station: string }
  | { kind: "lifts"; station: string }
  | { kind: "watching" }
  | { kind: "stop" }
  | { kind: "unknown"; text: string };

const ROUTE_SEP = /\s*(?:→|->|—|–|\s-\s|\s+до\s+|\s+nach\s+|\s+to\s+)\s*/i;
const TIME_TAIL = /\s+(?:(в|к|um|at|bis)\s+)?(завтра\s+|morgen\s+)?(\d{1,2})[:.](\d{2})\s*$/i;
const TOMORROW_TAIL = /\s+(?:завтра|morgen)\s*$/i;

function stripCommand(text: string, ...names: string[]): string | undefined {
  for (const n of names) {
    const m = new RegExp(`^/?${n}(?:@\\w+)?(?:\\s+|$)`, "i").exec(text);
    if (m) return text.slice(m[0].length).trim();
  }
  return undefined;
}

export function parseIntent(raw: string): Intent {
  const text = raw.trim().replace(/\s+/g, " ");
  if (!text) return { kind: "help" };
  if (/^\/start\b/i.test(text)) return { kind: "start" };
  if (/^\/?(help|помощь|\?)$/i.test(text)) return { kind: "help" };
  if (/^\/?(watching|слежу|слежка)$/i.test(text)) return { kind: "watching" };
  if (/^\/?(stop|стоп|хватит)$/i.test(text)) return { kind: "stop" };

  let rest: string | undefined;
  if ((rest = stripCommand(text, "dep", "табло", "отправления", "abfahrt")) !== undefined) return rest ? { kind: "departures", stop: rest } : { kind: "help" };
  if ((rest = stripCommand(text, "board", "поезда", "züge", "zuege")) !== undefined) return rest ? { kind: "board", station: rest } : { kind: "help" };
  if ((rest = stripCommand(text, "lift", "lifts", "лифты", "лифт", "aufzug")) !== undefined) return rest ? { kind: "lifts", station: rest } : { kind: "help" };

  let body = stripCommand(text, "route", "маршрут") ?? text;
  body = body.replace(/^(?:от|из|с|von|from)\s+/i, "");

  // Time at the end: "… в 7:45", "… к 9:00" (arrive by), "… завтра в 8.10".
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

  const parts = body.split(ROUTE_SEP).map((p) => p.trim()).filter(Boolean);
  if (parts.length === 2) return { kind: "route", from: parts[0], to: parts[1], time, arriveBy, tomorrow: tomorrow || undefined };
  if (parts.length === 1 && !time && !text.startsWith("/")) return { kind: "departures", stop: parts[0] };
  return { kind: "unknown", text };
}

export const HELP = [
  "<b>Lotse</b> — ваш лоцман по транспорту.",
  "",
  "<b>Маршрут:</b> <code>Hbf → Connewitzer Kreuz</code>",
  "  с временем: <code>Hbf → Messe в 7:45</code>, к сроку: <code>Hbf → Messe к 9:00</code>",
  "  на завтра: <code>Hbf → Halle Hbf завтра в 8:10</code>",
  "<b>Отправления с остановки:</b> просто название, например <code>Augustusplatz</code>",
  "<b>Поезда DB (пути, отмены):</b> <code>/board Leipzig Hbf</code>",
  "<b>Лифты:</b> <code>/lift Leipzig Hbf</code>",
  "<b>Слежение:</b> под маршрутом нажмите «👁 Следить» — я напишу об опоздании, отмене, смене пути и когда пора выходить.",
  "<code>/watching</code> — за чем слежу, <code>/stop</code> — перестать.",
].join("\n");
