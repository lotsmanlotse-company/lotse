// What the bot does with each Telegram update and each alarm tick.
// Dependencies are injected so the whole flow can be tested without Cloudflare or the network.

import type { Config } from "../../core/src/config.js";
import { fetchDepartureBoard, fetchFacilities, mapBoard, mapFacilities, DB_ATTRIBUTION, MissingKeysError } from "../../core/src/db.js";
import { HttpError } from "../../core/src/http.js";
import { resolvePlace } from "../../core/src/places.js";
import { berlinDate, clock, parseUserTime } from "../../core/src/time.js";
import { mapItinerary, mapStopTime, TRANSITOUS_ATTRIBUTION, type MotisItinerary, type Transitous } from "../../core/src/transitous.js";
import { HELP, parseIntent, type Intent } from "./commands.js";
import { formatBoard, formatDepartures, formatLifts, formatRoute } from "./format.js";
import { esc, type Keyboard, type TgUpdate } from "./telegram.js";
import { activeLegs, applyTrip, createWatch, describeWatch, evaluate, isOver, nextCheck, type Watch } from "./watch.js";

export interface Store {
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<unknown>;
  list<T>(prefix: string): Promise<Map<string, T>>;
}

export interface TgLike {
  send(chatId: number, html: string, keyboard?: Keyboard): Promise<unknown>;
  answer(callbackId: string, text?: string): Promise<unknown>;
  typing(chatId: number): Promise<unknown>;
}

export interface Deps {
  tg: TgLike;
  tr: Transitous;
  cfg: Config;
  store: Store;
  now: () => number;
  newId: () => string;
  /** Schedule a tick at `at` unless an earlier one is already pending. */
  setAlarm: (at: number) => Promise<void>;
  ownerOverride?: number;
}

interface SavedPlan {
  itineraries: MotisItinerary[];
  title: string;
  toPlace: string;
  savedAt: number;
}

interface TripLog {
  title: string;
  start: string;
  end: string;
  lines: string[];
  result?: "ok" | "missed";
}

const PLAN_TTL = 6 * 3600_000;

export async function handleUpdate(u: TgUpdate, d: Deps): Promise<void> {
  const chatId = u.message?.chat.id ?? u.callback_query?.message?.chat.id;
  if (chatId === undefined) return;

  // Personal bot: the first /start claims it; everyone else is ignored.
  let owner = d.ownerOverride ?? (await d.store.get<number>("owner"));
  if (owner === undefined && u.message?.text?.trim().startsWith("/start")) {
    owner = chatId;
    await d.store.put("owner", chatId);
  }
  if (owner !== chatId) return;

  try {
    if (u.callback_query) return await onCallback(u.callback_query.id, u.callback_query.data ?? "", chatId, d);
    const text = u.message?.text;
    if (!text) return;
    await onIntent(parseIntent(text), chatId, d);
  } catch (err) {
    await d.tg.send(chatId, `😕 ${esc(explain(err))}`);
  }
}

function explain(err: unknown): string {
  if (err instanceof MissingKeysError) return "Ключи DB API не заданы в облаке Lotse — табло поездов и лифты недоступны.";
  if (err instanceof HttpError) {
    if (err.status === 401 || err.status === 403) return "DB API отклонил ключи. Проверьте секреты в GitHub.";
    if (err.status === 429) return "Слишком много запросов. Попробуйте через минуту.";
    return `Источник данных не ответил (${err.message.slice(0, 80)}).`;
  }
  return (err as Error)?.message ?? String(err);
}

function routeTime(intent: Extract<Intent, { kind: "route" }>, now: Date): Date | undefined {
  if (!intent.time && !intent.tomorrow) return undefined;
  const day = intent.tomorrow ? berlinDate(new Date(now.getTime() + 24 * 3600_000)) : berlinDate(now);
  const hhmm = intent.time ?? clock(now.toISOString())!;
  let t = parseUserTime(`${day} ${hhmm}`, now)!;
  // "в 7:45" typed late in the evening means tomorrow morning.
  if (!intent.tomorrow && t.getTime() < now.getTime() - 3600_000) t = new Date(t.getTime() + 24 * 3600_000);
  return t;
}

async function onIntent(intent: Intent, chatId: number, d: Deps): Promise<void> {
  const now = new Date(d.now());
  switch (intent.kind) {
    case "start":
      await d.tg.send(chatId, `Привет! Я на связи.\n\n${HELP}`);
      return;
    case "help":
      await d.tg.send(chatId, HELP);
      return;
    case "unknown":
      await d.tg.send(chatId, `Не понял «${esc(intent.text)}».\n\n${HELP}`);
      return;
    case "route": {
      await d.tg.typing(chatId);
      const [from, to] = await Promise.all([resolvePlace(d.tr, intent.from), resolvePlace(d.tr, intent.to)]);
      const res = await d.tr.plan({
        from: from.routerValue,
        to: to.routerValue,
        time: routeTime(intent, now),
        arriveBy: intent.arriveBy,
        walkingSpeedKmh: d.cfg.walkingSpeedKmh,
        transferBufferMin: d.cfg.transferBufferMin,
        maxResults: 3,
      });
      await sendPlan(chatId, d, res.itineraries.slice(0, 3), from.label, to.label, to.routerValue, now);
      return;
    }
    case "departures": {
      await d.tg.typing(chatId);
      const p = await resolvePlace(d.tr, intent.stop, { stopsOnly: true });
      const res = await d.tr.stopTimes({ stopId: p.stopId, center: p.lat !== undefined ? `${p.lat},${p.lon}` : undefined, n: 10 });
      await d.tg.send(chatId, formatDepartures(p.label, res.stopTimes.map((s) => mapStopTime(s, now)), `${TRANSITOUS_ATTRIBUTION}, ${clock(now.toISOString())}`));
      return;
    }
    case "board": {
      if (!d.cfg.dbClientId || !d.cfg.dbApiKey) throw new MissingKeysError();
      await d.tg.typing(chatId);
      const eva = /^80\d{5}$/.test(intent.station) ? intent.station : (await resolvePlace(d.tr, intent.station, { stopsOnly: true })).eva;
      if (!eva) throw new Error(`«${intent.station}» — не вокзал DB. Для трамваев и автобусов просто напишите название остановки.`);
      const res = await fetchDepartureBoard(d.cfg, eva, now, 60);
      await d.tg.send(chatId, formatBoard(mapBoard(res, now), `${DB_ATTRIBUTION}, ${clock(now.toISOString())}`));
      return;
    }
    case "lifts": {
      if (!d.cfg.dbClientId || !d.cfg.dbApiKey) throw new MissingKeysError();
      await d.tg.typing(chatId);
      const p = await resolvePlace(d.tr, intent.station, { stopsOnly: true });
      if (p.lat === undefined || p.lon === undefined) throw new Error(`Не нашёл «${intent.station}».`);
      const list = await fetchFacilities(d.cfg, { lat: p.lat, lon: p.lon });
      await d.tg.send(chatId, formatLifts(p.label, mapFacilities(list), `${DB_ATTRIBUTION}, ${clock(now.toISOString())}`));
      return;
    }
    case "watching": {
      const ws = [...(await d.store.list<Watch>("watch:")).values()].filter((w) => !w.finished);
      if (!ws.length) {
        await d.tg.send(chatId, "Сейчас ни за чем не слежу. Постройте маршрут и нажмите «👁 Следить».");
        return;
      }
      await d.tg.send(
        chatId,
        ["<b>Слежу:</b>", ...ws.map((w) => `• ${describeWatch(w)}`)].join("\n"),
        ws.map((w) => [{ text: `✖️ Не следить: ${w.title.slice(0, 40)}`, callback_data: `unw:${w.id}` }]),
      );
      return;
    }
    case "stop": {
      const ws = await d.store.list<Watch>("watch:");
      for (const k of ws.keys()) await d.store.delete(k);
      await d.tg.send(chatId, ws.size ? `Перестал следить (${ws.size}).` : "Я и так ни за чем не слежу.");
      return;
    }
  }
}

/** Late at night the router fills the list with the first bus of the morning; keep only options near the best one. */
export function nearOptions(its: MotisItinerary[]): MotisItinerary[] {
  if (its.length <= 1) return its;
  const first = Math.min(...its.map((it) => new Date(it.startTime).getTime()));
  return its.filter((it) => new Date(it.startTime).getTime() - first <= 90 * 60_000);
}

async function sendPlan(chatId: number, d: Deps, allIts: MotisItinerary[], fromLabel: string, toLabel: string, toPlace: string, now: Date): Promise<void> {
  const its = nearOptions(allIts);
  const options = its.map((it) => mapItinerary(it, now));
  const pid = d.newId();
  const title = `${fromLabel.replace(/^Leipzig,\s*/i, "")} → ${toLabel.replace(/^Leipzig,\s*/i, "")}`;
  if (its.length) await d.store.put(`plan:${pid}`, { itineraries: its, title, toPlace, savedAt: d.now() } satisfies SavedPlan);
  const keyboard: Keyboard | undefined = its.length
    ? [its.map((_, i) => ({ text: `👁 Следить ${i + 1}`, callback_data: `w:${pid}:${i}` }))]
    : undefined;
  await d.tg.send(chatId, formatRoute(fromLabel, toLabel, options, `${TRANSITOUS_ATTRIBUTION}, ${clock(now.toISOString())}`), keyboard);
}

async function onCallback(cbId: string, data: string, chatId: number, d: Deps): Promise<void> {
  const [kind, id, arg] = data.split(":");
  if (kind === "w") {
    const plan = await d.store.get<SavedPlan>(`plan:${id}`);
    const it = plan?.itineraries[Number(arg)];
    if (!plan || !it) {
      await d.tg.answer(cbId, "Этот маршрут устарел — постройте заново.");
      return;
    }
    const w = createWatch(it, chatId, d.newId(), plan.title, plan.toPlace);
    if (!w.legs.length) {
      await d.tg.answer(cbId, "Тут только пешком — следить не за чем.");
      return;
    }
    await d.store.put(`watch:${w.id}`, w);
    await d.tg.answer(cbId, "Слежу 👁");
    const begin = new Date(w.start).getTime() - 45 * 60_000;
    const when = begin > d.now() ? `Начну проверять в ${clock(new Date(begin).toISOString())}, за 45 мин до выхода.` : "Проверяю каждую минуту.";
    await d.tg.send(chatId, `👁 Слежу: ${describeWatch(w)}\n${when} Напишу, если что-то изменится, и когда пора выходить.`, [
      [{ text: "✖️ Не следить", callback_data: `unw:${w.id}` }],
    ]);
    // setAlarm keeps the earliest pending alarm, so other watches are not delayed.
    await d.setAlarm(begin > d.now() ? begin : d.now() + 1000);
    return;
  }
  if (kind === "unw") {
    await d.store.delete(`watch:${id}`);
    await d.tg.answer(cbId, "Больше не слежу");
    return;
  }
  if (kind === "alt") {
    const w = await d.store.get<Watch>(`watch:${id}`);
    const leg = w?.legs[Number(arg)];
    if (!w || !leg) {
      await d.tg.answer(cbId, "Поездка уже закончилась.");
      return;
    }
    await d.tg.answer(cbId, "Ищу запасной вариант…");
    const now = new Date(d.now());
    const res = await d.tr.plan({
      from: leg.fromStopId || leg.fromName,
      to: w.toPlace,
      walkingSpeedKmh: d.cfg.walkingSpeedKmh,
      transferBufferMin: d.cfg.transferBufferMin,
      maxResults: 3,
    });
    await sendPlan(chatId, d, res.itineraries.slice(0, 3), leg.fromName, w.title.split(" → ").pop() ?? "цель", w.toPlace, now);
    return;
  }
  if (kind === "done") {
    const log = await d.store.get<TripLog>(`trip:${id}`);
    if (log) {
      log.result = arg === "ok" ? "ok" : "missed";
      await d.store.put(`trip:${id}`, log);
    }
    await d.tg.answer(cbId, arg === "ok" ? "Отлично, записал ✅" : "Записал. Учту в расчётах.");
    return;
  }
  await d.tg.answer(cbId);
}

/** One alarm tick: refresh every active watch, send alerts, plan the next tick. */
export async function tick(d: Deps): Promise<void> {
  const now = d.now();
  const watches = await d.store.list<Watch>("watch:");
  let next = Infinity;
  for (const [key, w] of watches) {
    if (isOver(w, now)) {
      await d.store.delete(key);
      await d.store.put(`trip:${w.id}`, {
        title: w.title,
        start: w.start,
        end: w.end,
        lines: w.legs.map((l) => l.line),
      } satisfies TripLog);
      await d.tg.send(w.chatId, `🏁 Поездка «${esc(w.title)}» закончилась. Как прошло?`, [
        [
          { text: "✅ Всё успел", callback_data: `done:${w.id}:ok` },
          { text: "❌ Не успел", callback_data: `done:${w.id}:miss` },
        ],
      ]);
      continue;
    }
    const begin = new Date(w.start).getTime() - 45 * 60_000;
    if (now >= begin) {
      for (const i of activeLegs(w, now)) {
        try {
          applyTrip(w, i, await d.tr.trip(w.legs[i].tripId));
        } catch (err) {
          console.error(`trip refresh failed: ${(err as Error).message}`);
        }
      }
      for (const a of evaluate(w, now)) {
        const kb: Keyboard | undefined = a.altFromLeg !== undefined ? [[{ text: "🔁 Запасной вариант", callback_data: `alt:${w.id}:${a.altFromLeg}` }]] : undefined;
        await d.tg.send(w.chatId, a.html, kb);
      }
      await d.store.put(key, w);
    }
    next = Math.min(next, nextCheck(w, now) ?? Infinity);
  }

  // Housekeeping: forget route suggestions older than 6 hours.
  const plans = await d.store.list<SavedPlan>("plan:");
  for (const [k, p] of plans) if (now - p.savedAt > PLAN_TTL) await d.store.delete(k);

  if (Number.isFinite(next)) await d.setAlarm(next);
}
