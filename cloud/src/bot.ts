// What the bot does with each Telegram update and each alarm tick.
// Dependencies are injected so the whole flow can be tested without Cloudflare or the network.

import type { Config } from "../../core/src/config.js";
import { fetchDepartureBoard, fetchFacilities, mapFacilities, MissingKeysError } from "../../core/src/db.js";
import { HttpError } from "../../core/src/http.js";
import { resolvePlace, type ResolvedPlace } from "../../core/src/places.js";
import { berlinDate, clock, parseUserTime } from "../../core/src/time.js";
import { mapItinerary, type MotisItinerary, type Transitous } from "../../core/src/transitous.js";
import { rankItineraries } from "../../core/src/rank.js";
import { HELP, matchSavedKey, parseIntent, type Filter, type Intent } from "./commands.js";
import { CATEGORIES, categoryOfMode, CATEGORY_ORDER, describeFilter, isCategory, modesFor, type Category } from "../../core/src/modes.js";
import { changesText, formatBoard, formatDepartures, formatLifts, formatPlanB, formatRoute, icon, leaveLine, status } from "./format.js";
import { formatStats, inActiveHours, plural, MAX_TRACKED, nextSample, obsFromStopTimes, SAMPLE_EVERY_MS, toCsv, type Obs, type ObsStore, type TrackedStop } from "./obs.js";
import { describePatrol, dueRun, nextFire, parsePatrol, type Patrol, type PatrolEnd } from "./patrol.js";
import { esc, type Keyboard, type TgMessage, type TgUpdate } from "./telegram.js";
import { activeLegs, applyTrip, backOnPlan, createWatch, DEFAULT_ALIGHT_LEAD, describeWatch, evaluate, evaluateLocation, forgetPosition, isOver, nextCheck, updatePosition, type Alert, type Pos, type Watch } from "./watch.js";

export interface Store {
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<unknown>;
  list<T>(prefix: string): Promise<Map<string, T>>;
}

export interface TgLike {
  send(chatId: number, html: string, keyboard?: Keyboard): Promise<unknown>;
  edit(chatId: number, messageId: number, html: string, keyboard?: Keyboard): Promise<unknown>;
  answer(callbackId: string, text?: string): Promise<unknown>;
  typing(chatId: number): Promise<unknown>;
  sendDocument(chatId: number, filename: string, content: string, caption?: string): Promise<unknown>;
}

export interface Deps {
  tg: TgLike;
  tr: Transitous;
  cfg: Config;
  store: Store;
  obs: ObsStore;
  now: () => number;
  newId: () => string;
  /** Schedule a tick at `at` unless an earlier one is already pending. */
  setAlarm: (at: number) => Promise<void>;
  ownerOverride?: number;
  /** Public address of the Worker (for the OwnTracks link). */
  origin?: string;
}

export interface SavedPlace {
  key: string;
  label: string;
  value: string;
  lat?: number;
  lon?: number;
  stopId?: string;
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

interface Pending {
  target: string;
  time?: string;
  arriveBy?: boolean;
  tomorrow?: boolean;
  at: number;
}

interface LastLocation {
  lat: number;
  lon: number;
  at: number;
}

type Query =
  | { kind: "dep"; stopId?: string; center?: string; label: string; present: Category[]; savedAt: number }
  | { kind: "route"; from: { value: string; label: string }; to: { value: string; label: string }; t: Pending | Record<string, never>; savedAt: number };

const PLAN_TTL = 6 * 3600_000;
const MAIN_CATS: Category[] = ["train", "sbahn", "tram", "bus"];

/** Buttons that re-ask the same question with one kind of transport. */
function filterRows(qid: string, cats: Category[], active?: Category): Keyboard {
  const btns = cats.map((c) => ({ text: `${active === c ? "✓ " : ""}${CATEGORIES[c].icon} ${CATEGORIES[c].label}`, callback_data: `f:${qid}:${c}` }));
  btns.push({ text: `${active ? "" : "✓ "}Все`, callback_data: `f:${qid}:all` });
  const rows: Keyboard = [];
  for (let i = 0; i < btns.length; i += 3) rows.push(btns.slice(i, i + 3));
  return rows;
}

async function reply(d: Deps, chatId: number, html: string, kb?: Keyboard, editId?: number): Promise<void> {
  if (editId !== undefined) await d.tg.edit(chatId, editId, html, kb);
  else await d.tg.send(chatId, html, kb);
}
const LOCATION_TTL = 30 * 60_000;
const short = (s: string) => s.replace(/^Leipzig,\s*/i, "").replace(/\s*\((Tram\/Bus|Tram|Bus)\)$/i, "");

// ---------- entry points ----------

export async function handleUpdate(u: TgUpdate, d: Deps): Promise<void> {
  const msg = u.message ?? u.edited_message;
  const chatId = msg?.chat.id ?? u.callback_query?.message?.chat.id;
  if (chatId === undefined) return;

  // Personal bot: the first /start claims it; everyone else is ignored.
  let owner = d.ownerOverride ?? (await d.store.get<number>("owner"));
  if (owner === undefined && u.message?.text?.trim().startsWith("/start")) {
    owner = chatId;
    await d.store.put("owner", chatId);
  }
  if (owner !== chatId) return;

  try {
    if (u.callback_query) return await onCallback(u.callback_query.id, u.callback_query.data ?? "", chatId, d, u.callback_query.message?.message_id);
    if (msg?.location) return await onLocation(msg.location, chatId, d, !!u.edited_message);
    if (u.edited_message) return; // an edited text is not a new command
    const text = u.message?.text;
    if (!text) return;
    await onIntent(parseIntent(text), chatId, d);
  } catch (err) {
    await d.tg.send(chatId, `😕 ${esc(explain(err))}`);
  }
}

/** One alarm tick: watches, morning patrols, delay sampling; then plan the next tick. */
export async function tick(d: Deps): Promise<void> {
  const now = d.now();
  let next = Infinity;
  const owner = d.ownerOverride ?? (await d.store.get<number>("owner"));

  next = Math.min(next, await tickWatches(d, now));
  if (owner !== undefined) next = Math.min(next, await tickPatrols(d, now, owner));
  next = Math.min(next, await tickSampling(d, now));

  // Housekeeping: forget route suggestions older than 6 hours.
  for (const prefix of ["plan:", "q:"]) {
    const items = await d.store.list<{ savedAt: number }>(prefix);
    for (const [k, p] of items) if (now - p.savedAt > PLAN_TTL) await d.store.delete(k);
  }

  if (Number.isFinite(next)) await d.setAlarm(next);
}

// ---------- helpers ----------

function explain(err: unknown): string {
  if (err instanceof MissingKeysError) return "Ключи DB API не заданы в облаке Lotse — табло поездов и лифты недоступны.";
  if (err instanceof HttpError) {
    if (err.status === 401 || err.status === 403) return "DB API отклонил ключи. Проверьте секреты в GitHub.";
    if (err.status === 429) return "Слишком много запросов. Попробуйте через минуту.";
    return `Источник данных не ответил (${err.message.slice(0, 80)}).`;
  }
  return (err as Error)?.message ?? String(err);
}

async function places(d: Deps): Promise<Record<string, SavedPlace>> {
  return (await d.store.get<Record<string, SavedPlace>>("places")) ?? {};
}

/** Saved place by name ("дом", "работа") or a normal search. */
async function resolveAny(d: Deps, text: string, opts: { stopsOnly?: boolean } = {}): Promise<ResolvedPlace & { key?: string }> {
  const ps = await places(d);
  const key = matchSavedKey(text, Object.keys(ps));
  const saved = key ? ps[key] : undefined;
  if (saved && !opts.stopsOnly) return { routerValue: saved.value, label: saved.key, lat: saved.lat, lon: saved.lon, stopId: saved.stopId, key: saved.key };
  return resolvePlace(d.tr, text, opts);
}

function travelTime(t: { time?: string; tomorrow?: boolean }, now: Date): Date | undefined {
  if (!t.time && !t.tomorrow) return undefined;
  const day = t.tomorrow ? berlinDate(new Date(now.getTime() + 24 * 3600_000)) : berlinDate(now);
  const hhmm = t.time ?? clock(now.toISOString())!;
  let at = parseUserTime(`${day} ${hhmm}`, now)!;
  // "в 7:45" typed late in the evening means tomorrow morning.
  if (!t.tomorrow && at.getTime() < now.getTime() - 3600_000) at = new Date(at.getTime() + 24 * 3600_000);
  return at;
}

/** Late at night the router fills the list with the first bus of the morning; keep only options near the best one. */
export function nearOptions(its: MotisItinerary[]): MotisItinerary[] {
  if (its.length <= 1) return its;
  const first = Math.min(...its.map((it) => new Date(it.startTime).getTime()));
  return its.filter((it) => new Date(it.startTime).getTime() - first <= 90 * 60_000);
}

/** For the map: the same route message as a typed «откуда → куда». */
export function routeFromMap(chatId: number, d: Deps, from: { value: string; label: string }, to: { value: string; label: string }): Promise<void> {
  return routeAndSend(chatId, d, from, to, {});
}

async function routeAndSend(
  chatId: number,
  d: Deps,
  from: { value: string; label: string },
  to: { value: string; label: string },
  t: { time?: string; arriveBy?: boolean; tomorrow?: boolean },
  f: Filter = {},
  editId?: number,
  qid?: string,
): Promise<void> {
  const now = new Date(d.now());
  const res = await d.tr.plan({
    from: from.value,
    to: to.value,
    time: travelTime(t, now),
    arriveBy: t.arriveBy,
    walkingSpeedKmh: d.cfg.walkingSpeedKmh,
    transferBufferMin: d.cfg.transferBufferMin,
    maxResults: 3,
    modes: modesFor(f.include, f.exclude),
  });
  // For "к 9:00" the main option is the latest one that still arrives in time.
  let its = rankItineraries(res.itineraries).slice(0, 3);
  const target = travelTime(t, now);
  if (t.arriveBy && target) {
    const main = pickOption(its, target.getTime(), true);
    if (main) its = [main, ...its.filter((x) => x !== main)];
  }
  const id = qid ?? d.newId();
  if (!qid) {
    const pend: Pending | Record<string, never> = t.time || t.tomorrow || t.arriveBy ? { target: "", time: t.time, arriveBy: t.arriveBy, tomorrow: t.tomorrow, at: 0 } : {};
    await d.store.put(`q:${id}`, { kind: "route", from, to, t: pend, savedAt: d.now() } satisfies Query);
  }
  const active = f.include?.length === 1 ? f.include[0] : undefined;
  await sendPlan(chatId, d, its, from.label, to.label, to.value, now, { qid: id, active, label: describeFilter(f.include, f.exclude) }, editId);
}

async function sendPlan(
  chatId: number,
  d: Deps,
  allIts: MotisItinerary[],
  fromLabel: string,
  toLabel: string,
  toPlace: string,
  now: Date,
  filter?: { qid: string; active?: Category; label?: string },
  editId?: number,
): Promise<void> {
  const its = nearOptions(allIts);
  const pid = d.newId();
  const title = `${short(fromLabel)} → ${short(toLabel)}`;
  if (its.length) await d.store.put(`plan:${pid}`, { itineraries: its, title, toPlace, savedAt: d.now() } satisfies SavedPlan);
  const keyboard: Keyboard = its.length ? [its.map((_, i) => ({ text: `👁 Следить ${i + 1}`, callback_data: `w:${pid}:${i}` }))] : [];
  if (filter) keyboard.push(...filterRows(filter.qid, MAIN_CATS, filter.active));
  await reply(d, chatId, formatRoute(its, fromLabel, toLabel, now.getTime(), `Transitous · ${clock(now.toISOString())}`, filter?.label), keyboard.length ? keyboard : undefined, editId);
}

async function departuresAndSend(chatId: number, d: Deps, q: Extract<Query, { kind: "dep" }>, qid: string | undefined, f: Filter = {}, editId?: number): Promise<void> {
  const now = new Date(d.now());
  const res = await d.tr.stopTimes({ stopId: q.stopId, center: q.center, n: 10, modes: modesFor(f.include, f.exclude) });
  await d.obs.upsert(obsFromStopTimes(res.stopTimes, d.now()));
  const id = qid ?? d.newId();
  if (!qid) {
    // Buttons offer only the kinds of transport that actually stop here.
    const seen = new Set(res.stopTimes.map((s) => categoryOfMode(s.mode)).filter((c): c is Category => !!c));
    q.present = f.include?.length || f.exclude?.length ? CATEGORY_ORDER.filter((c) => c !== "subway") : CATEGORY_ORDER.filter((c) => seen.has(c));
    await d.store.put(`q:${id}`, q);
  }
  const active = f.include?.length === 1 ? f.include[0] : undefined;
  const kb = q.present.length > 1 || active ? filterRows(id, q.present, active) : undefined;
  await reply(d, chatId, formatDepartures(q.label, res.stopTimes, now.getTime(), `Transitous · ${clock(now.toISOString())}`, describeFilter(f.include, f.exclude)), kb, editId);
}

async function startWatch(d: Deps, it: MotisItinerary, chatId: number, title: string, toPlace: string, trackStops = false): Promise<Watch | undefined> {
  const lead = (await d.store.get<number>("alightLead")) ?? DEFAULT_ALIGHT_LEAD;
  const w = createWatch(it, chatId, d.newId(), title, toPlace, lead);
  if (!w.legs.length) return undefined;
  await d.store.put(`watch:${w.id}`, w);
  // Boarding stops of regular (patrol) trips become delay-sampling stops, up to the limit.
  if (trackStops) for (const l of w.legs) await addTracked(d, { stopId: l.fromStopId, label: l.fromName, auto: true });
  const begin = new Date(w.start).getTime() - 45 * 60_000;
  await d.setAlarm(begin > d.now() ? begin : d.now() + 1000);
  return w;
}

async function addTracked(d: Deps, s: TrackedStop): Promise<"added" | "exists" | "full"> {
  if (!s.stopId) return "exists";
  const list = (await d.store.get<TrackedStop[]>("tracked")) ?? [];
  if (list.some((x) => x.stopId === s.stopId || x.label === s.label)) return "exists";
  if (list.length >= MAX_TRACKED) {
    // Manual stops push out automatic ones; automatic ones never push out anything.
    const autoIdx = list.findIndex((x) => x.auto);
    if (s.auto || autoIdx < 0) return "full";
    list.splice(autoIdx, 1);
  }
  list.push(s);
  await d.store.put("tracked", list);
  await d.setAlarm(d.now() + 1000);
  return "added";
}

// ---------- messages ----------

async function onIntent(intent: Intent, chatId: number, d: Deps): Promise<void> {
  const now = new Date(d.now());
  switch (intent.kind) {
    case "start":
      await d.tg.send(chatId, `Привет! Я на связи.\n\n${HELP}`);
      return;
    case "help":
      await d.tg.send(chatId, HELP);
      return;

    case "handoff": {
      // The same trip, chosen on the computer: re-plan it here and watch it on the phone.
      await d.tg.typing(chatId);
      const res = await d.tr.plan({ from: intent.from, to: intent.to, time: new Date(intent.at - 60_000), walkingSpeedKmh: d.cfg.walkingSpeedKmh, transferBufferMin: d.cfg.transferBufferMin, maxResults: 4 });
      const same = res.itineraries.find((x) => Math.abs(new Date(x.startTime).getTime() - intent.at) <= 3 * 60_000);
      const it = same ?? pickOption(res.itineraries, intent.at, false);
      if (!it) {
        await d.tg.send(chatId, "😕 Не нашёл эту поездку. Постройте маршрут здесь — например, <code>Hbf → Messe</code>.");
        return;
      }
      const w = await startWatch(d, it, chatId, "Поездка с компьютера", intent.to);
      if (!w) {
        await d.tg.send(chatId, "Тут только пешком — следить не за чем.");
        return;
      }
      await d.tg.send(
        chatId,
        [
          `👁 <b>Слежу за поездкой с компьютера</b> · ${describeWatch(w)}`,
          same ? "Это та же поездка, что в Lotse Desktop." : "Ровно ту же поездку не нашёл — взял ближайшую по времени.",
          "Напишу, когда пора выходить, и если что-то изменится.",
        ].join("\n"),
        [[{ text: "✖️ Не следить", callback_data: `unw:${w.id}` }]],
      );
      return;
    }
    case "unknown":
      await d.tg.send(chatId, `Не понял «${esc(intent.text)}».\n\n${HELP}`);
      return;

    case "route": {
      await d.tg.typing(chatId);
      const [from, to] = await Promise.all([resolveAny(d, intent.from), resolveAny(d, intent.to)]);
      await routeAndSend(chatId, d, { value: from.routerValue, label: from.label }, { value: to.routerValue, label: to.label }, intent, intent);
      return;
    }

    case "goto": {
      const ps = await places(d);
      const loc = await d.store.get<LastLocation>("lastLocation");
      const tk = matchSavedKey(intent.target, Object.keys(ps));
      const target = tk ? ps[tk] : undefined;
      if (!target && ["дом", "работа", "универ"].includes(intent.target)) {
        await d.tg.send(chatId, `Сначала сохраните место «${esc(intent.target)}»: <code>/place ${esc(intent.target)} улица и дом</code>`);
        return;
      }
      const to = target ? { value: target.value, label: target.key } : await resolvePlace(d.tr, intent.target).then((p) => ({ value: p.routerValue, label: p.label }));
      if (loc && d.now() - loc.at < LOCATION_TTL) {
        await d.tg.typing(chatId);
        await routeAndSend(chatId, d, { value: `${loc.lat},${loc.lon}`, label: "📍 здесь" }, to, intent, intent);
        return;
      }
      await d.store.put("pending", { target: to.value + "|" + to.label, time: intent.time, arriveBy: intent.arriveBy, tomorrow: intent.tomorrow, at: d.now() } satisfies Pending);
      const others = Object.values(ps).filter((p) => p.value !== to.value);
      await d.tg.send(
        chatId,
        `Откуда едем в «${esc(short(to.label))}»? Пришлите 📍 геопозицию (скрепка → Геопозиция) или выберите:`,
        others.length ? [others.slice(0, 6).map((p) => ({ text: p.key, callback_data: `gf:${p.key}` }))] : undefined,
      );
      return;
    }

    case "departures": {
      await d.tg.typing(chatId);
      const p = await resolvePlace(d.tr, intent.stop, { stopsOnly: true });
      await departuresAndSend(chatId, d, { kind: "dep", stopId: p.stopId, center: p.lat !== undefined ? `${p.lat},${p.lon}` : undefined, label: p.label, present: [], savedAt: d.now() }, undefined, intent);
      return;
    }
    case "board": {
      if (!d.cfg.dbClientId || !d.cfg.dbApiKey) throw new MissingKeysError();
      await d.tg.typing(chatId);
      const eva = /^80\d{5}$/.test(intent.station) ? intent.station : (await resolvePlace(d.tr, intent.station, { stopsOnly: true })).eva;
      if (!eva) throw new Error(`«${intent.station}» — не вокзал DB. Для трамваев и автобусов просто напишите название остановки.`);
      const res = await fetchDepartureBoard(d.cfg, eva, now, 60);
      await d.tg.send(chatId, formatBoard(res, now.getTime(), `Deutsche Bahn (CC BY 4.0) · ${clock(now.toISOString())}`));
      return;
    }
    case "lifts": {
      if (!d.cfg.dbClientId || !d.cfg.dbApiKey) throw new MissingKeysError();
      await d.tg.typing(chatId);
      const p = await resolvePlace(d.tr, intent.station, { stopsOnly: true });
      if (p.lat === undefined || p.lon === undefined) throw new Error(`Не нашёл «${intent.station}».`);
      const list = await fetchFacilities(d.cfg, { lat: p.lat, lon: p.lon });
      await d.tg.send(chatId, formatLifts(p.label, mapFacilities(list), `Deutsche Bahn (CC BY 4.0) · ${clock(now.toISOString())}`));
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

    case "setPlace": {
      await d.tg.typing(chatId);
      const p = await resolvePlace(d.tr, intent.query);
      const ps = await places(d);
      ps[intent.key] = { key: intent.key, label: p.label, value: p.routerValue, lat: p.lat, lon: p.lon, stopId: p.stopId };
      await d.store.put("places", ps);
      const alt = p.alternatives?.length ? `\nЕсли не то — уточните, например: ${p.alternatives.map((a) => `<code>${esc(a)}</code>`).join(", ")}` : "";
      await d.tg.send(chatId, `✅ «${esc(intent.key)}» = ${esc(p.label)}${alt}`);
      return;
    }
    case "delPlace": {
      const ps = await places(d);
      const had = !!ps[intent.key];
      delete ps[intent.key];
      await d.store.put("places", ps);
      await d.tg.send(chatId, had ? `Удалил «${esc(intent.key)}».` : `Места «${esc(intent.key)}» нет.`);
      return;
    }
    case "places": {
      const ps = Object.values(await places(d));
      await d.tg.send(
        chatId,
        ps.length
          ? ["<b>Мои места:</b>", ...ps.map((p) => `• <b>${esc(p.key)}</b> — ${esc(p.label)}`), "", "Изменить: <code>/place дом новый адрес</code>, удалить: <code>/place удалить дом</code>"].join("\n")
          : "Мест пока нет. Добавьте: <code>/place дом Karl-Liebknecht-Str. 12</code>, <code>/place работа …</code>",
      );
      return;
    }

    case "addPatrol": {
      const parsed = parsePatrol(intent.text);
      if (typeof parsed === "string") {
        await d.tg.send(chatId, parsed);
        return;
      }
      await d.tg.typing(chatId);
      const [f, t] = await Promise.all([resolveAny(d, parsed.from), resolveAny(d, parsed.to)]);
      const end = (r: ResolvedPlace & { key?: string }): PatrolEnd => ({ label: r.label, value: r.routerValue, key: r.key });
      const p: Patrol = { id: d.newId(), days: parsed.days, time: parsed.time, arriveBy: parsed.arriveBy, from: end(f), to: end(t), include: parsed.include, exclude: parsed.exclude };
      const list = (await d.store.get<Patrol[]>("patrols")) ?? [];
      list.push(p);
      await d.store.put("patrols", list);
      const nf = nextFire(p, d.now());
      if (nf) await d.setAlarm(nf);
      await d.tg.send(
        chatId,
        `☀️ Дозор добавлен: ${esc(describePatrol(p))}\n` +
          (nf ? `Первый раз проверю ${esc(clockLabel(nf, d.now()))}: построю маршрут, напишу сводку и сам начну следить.` : ""),
      );
      return;
    }
    case "patrols": {
      const list = (await d.store.get<Patrol[]>("patrols")) ?? [];
      await d.tg.send(
        chatId,
        list.length
          ? ["<b>Утренний дозор:</b>", ...list.map((p, i) => `${i + 1}. ${esc(describePatrol(p))}`), "", "Удалить: <code>/daily удалить 1</code>"].join("\n")
          : "Дозоров нет. Пример: <code>/daily пн-пт 7:40 дом → работа</code>",
      );
      return;
    }
    case "delPatrol": {
      const list = (await d.store.get<Patrol[]>("patrols")) ?? [];
      const [gone] = intent.index >= 1 ? list.splice(intent.index - 1, 1) : [];
      await d.store.put("patrols", list);
      await d.tg.send(chatId, gone ? `Удалил дозор: ${esc(describePatrol(gone))}` : "Нет дозора с таким номером. Список: <code>/daily</code>");
      return;
    }

    case "track": {
      const p = await resolvePlace(d.tr, intent.stop, { stopsOnly: true });
      const r = p.stopId ? await addTracked(d, { stopId: p.stopId, label: p.label }) : "exists";
      await d.tg.send(
        chatId,
        r === "added"
          ? `📈 Собираю опоздания на «${esc(short(p.label))}» каждые 15 минут с 5:30 до 23:30. Сводка — <code>/stats</code>.`
          : r === "full"
            ? `Уже собираю на ${MAX_TRACKED} остановках — это предел, чтобы не перегружать бесплатный Transitous. Уберите одну: <code>/track</code>`
            : `«${esc(short(p.label))}» уже в списке.`,
      );
      return;
    }
    case "tracked": {
      const list = (await d.store.get<TrackedStop[]>("tracked")) ?? [];
      await d.tg.send(
        chatId,
        list.length
          ? ["<b>Собираю опоздания на:</b>", ...list.map((t, i) => `${i + 1}. ${esc(short(t.label))}${t.auto ? " (из поездок)" : ""}`), "", "Убрать: <code>/untrack 1</code>"].join("\n")
          : "Пока ни на одной. Добавьте: <code>/track Augustusplatz</code>",
      );
      return;
    }
    case "untrack": {
      const list = (await d.store.get<TrackedStop[]>("tracked")) ?? [];
      const [gone] = intent.index >= 1 ? list.splice(intent.index - 1, 1) : [];
      await d.store.put("tracked", list);
      await d.tg.send(chatId, gone ? `Больше не собираю на «${esc(short(gone.label))}».` : "Нет остановки с таким номером: <code>/track</code>");
      return;
    }
    case "map":
      if (!d.origin) {
        await d.tg.send(chatId, "Карта открывается кнопкой «🗺 Карта» слева от поля ввода.");
        return;
      }
      await d.tg.send(chatId, "🗺 <b>Карта Lotse</b>\nКоснитесь точки — построю туда маршрут или сохраню её как ваше место. Во время поездки там видно линии, сам транспорт и вас.", [
        [{ text: "🗺 Открыть карту", web_app: { url: `${d.origin}/app` } }],
      ]);
      return;

    case "owntracks":
      await ownTracksSetup(d, chatId, intent.action);
      return;

    case "stats": {
      const rows = await d.obs.since(new Date(d.now() - 28 * 86_400_000).toISOString());
      const tracked = (await d.store.get<TrackedStop[]>("tracked")) ?? [];
      await d.tg.send(chatId, formatStats(rows, tracked, d.now()));
      return;
    }
    case "alightLead": {
      const cur = (await d.store.get<number>("alightLead")) ?? DEFAULT_ALIGHT_LEAD;
      if (intent.minutes === undefined) {
        await d.tg.send(chatId, `🔔 Напоминаю «скоро выходить» за <b>${cur} мин</b> до вашей остановки. Изменить: <code>/exit 5</code> (от 1 до 10).`);
        return;
      }
      const m = Math.min(10, Math.max(1, intent.minutes));
      await d.store.put("alightLead", m);
      for (const [k, w] of await d.store.list<Watch>("watch:")) await d.store.put(k, { ...w, alightLeadMin: m });
      await d.tg.send(chatId, `🔔 Готово: буду напоминать выходить за <b>${m} мин</b> до вашей остановки.`);
      return;
    }
    case "export": {
      const rows = await d.obs.since("2000-01-01T00:00:00Z");
      if (!rows.length) {
        await d.tg.send(chatId, "Данных пока нет.");
        return;
      }
      await d.tg.sendDocument(chatId, `lotse-delays-${berlinDate(now)}.csv`, toCsv(rows), `${rows.length} ${plural(rows.length, "наблюдение", "наблюдения", "наблюдений")}`);
      return;
    }
  }
}

function clockLabel(at: number, now: number): string {
  const sameDay = berlinDate(new Date(at)) === berlinDate(new Date(now));
  const tomorrow = berlinDate(new Date(at)) === berlinDate(new Date(now + 86_400_000));
  const t = clock(new Date(at).toISOString());
  if (sameDay) return `сегодня в ${t}`;
  if (tomorrow) return `завтра в ${t}`;
  return `${new Intl.DateTimeFormat("ru-RU", { timeZone: "Europe/Berlin", weekday: "short", day: "2-digit", month: "2-digit" }).format(new Date(at))} в ${t}`;
}

type TgLocation = NonNullable<TgMessage["location"]>;

/** Watches that are running right now (from 45 min before leaving until the end). */
async function runningWatches(d: Deps, now: number): Promise<[string, Watch][]> {
  return [...(await d.store.list<Watch>("watch:"))].filter(([, w]) => !w.finished && !isOver(w, now) && now >= new Date(w.start).getTime() - 45 * 60_000);
}

/**
 * One live point (Telegram live location or OwnTracks) for every running watch: kept inside the
 * watch only, matched to the vehicle's line, turned into alerts. Returns how many watches took it.
 */
async function livePoint(d: Deps, chatId: number, p: Pos, source: "telegram" | "owntracks"): Promise<number> {
  const now = d.now();
  const running = await runningWatches(d, now);
  for (const [key, w] of running) {
    if (!updatePosition(w, p)) continue;
    if (!w.live) {
      w.live = true;
      await d.tg.send(
        chatId,
        [
          source === "owntracks" ? "📍 <b>OwnTracks на связи — вижу, где вы.</b>" : "📍 <b>Вижу, где вы.</b>",
          "Сверяю вас с линией и с самим транспортом: подскажу выходить по месту и замечу, если вы не сели или проехали остановку.",
          "<i>Координаты нигде не сохраняю — стираю, как только поездка закончится.</i>",
        ].join("\n"),
      );
    }
    await sendAlerts(d, w, evaluateLocation(w, now));
    await d.store.put(key, w);
  }
  return running.length;
}

/**
 * OwnTracks (HTTP mode) posts points to /owntracks/<token>. Only the owner's token is accepted,
 * and a point is used only while a trip is watched; otherwise it is dropped unread.
 */
export async function handleOwnTracks(token: string, body: string, d: Deps): Promise<number> {
  const saved = await d.store.get<string>("owntracks");
  if (!saved || !token || token !== saved) return 401;
  const owner = d.ownerOverride ?? (await d.store.get<number>("owner"));
  if (!owner || !body.trim()) return 200;
  let m: any;
  try {
    m = JSON.parse(body);
  } catch {
    return 200;
  }
  if (m?._type !== "location" || typeof m.lat !== "number" || typeof m.lon !== "number") return 200;
  const at = typeof m.tst === "number" ? Math.min(m.tst * 1000, d.now()) : d.now();
  if (d.now() - at > 10 * 60_000) return 200; // an old point the phone queued offline
  await livePoint(d, owner, { lat: m.lat, lon: m.lon, at, acc: typeof m.acc === "number" ? m.acc : undefined, kmh: typeof m.vel === "number" && m.vel >= 0 ? m.vel : undefined }, "owntracks");
  return 200;
}

function newToken(): string {
  const b = new Uint8Array(18);
  crypto.getRandomValues(b);
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function ownTracksSetup(d: Deps, chatId: number, action: "show" | "new" | "off"): Promise<void> {
  if (action === "off") {
    await d.store.delete("owntracks");
    await d.tg.send(chatId, "📍 OwnTracks отключён: ссылка больше не работает. Включить снова — <code>/owntracks</code>.");
    return;
  }
  let token = await d.store.get<string>("owntracks");
  if (!token || action === "new") {
    token = newToken();
    await d.store.put("owntracks", token);
  }
  const url = `${d.origin ?? "https://<адрес бота>"}/owntracks/${token}`;
  await d.tg.send(
    chatId,
    [
      "📍 <b>OwnTracks — геопозиция без Telegram</b>",
      "Приложение само передаёт точки в фоне, а я использую их <b>только во время поездки, за которой слежу</b>. В остальное время точки выбрасываю не читая.",
      "",
      "1. Установите <b>OwnTracks</b> (Google Play / App Store, бесплатно).",
      "2. Настройки → Подключение → Режим: <b>HTTP</b>.",
      "3. Адрес (URL) — вставьте целиком:",
      `<code>${esc(url)}</code>`,
      "4. Режим слежения: <b>Move</b> на время поездки (точки каждые несколько секунд) или <b>Significant</b> — бережёт батарею.",
      "",
      "<i>Это ваш личный ключ — никому не пересылайте. Новый ключ: <code>/owntracks new</code>, отключить: <code>/owntracks off</code>.</i>",
    ].join("\n"),
  );
}

/**
 * A location from Telegram. A one-off point → "route from here". A live location (shared for
 * 15 min / 1 h / 8 h) arrives first as a message and then as edits; during a watched trip it
 * drives the get-off reminder and spots a missed vehicle or stop. Points are kept only inside
 * the running watch and dropped when the trip ends or sharing stops.
 */
async function onLocation(loc: TgLocation, chatId: number, d: Deps, edited: boolean): Promise<void> {
  const now = d.now();
  const { latitude: lat, longitude: lon } = loc;
  const live = loc.live_period !== undefined;

  if (edited && !live) {
    // Sharing stopped: forget the points and go on by the timetable.
    await d.store.delete("lastLocation");
    for (const [key, w] of await runningWatches(d, now)) {
      if (!w.live) continue;
      forgetPosition(w);
      await d.store.put(key, w);
      await d.tg.send(chatId, "📍 Геопозиция больше не транслируется — координаты стёр. Дальше веду вас по расписанию и живым данным транспорта.");
    }
    return;
  }

  if (live) {
    await d.store.put("lastLocation", { lat, lon, at: now } satisfies LastLocation);
    const running = await livePoint(d, chatId, { lat, lon, at: now, acc: loc.horizontal_accuracy }, "telegram");
    if (running || edited) return;
    // Live location without a trip: offer to plan one from here.
    const ps = Object.values(await places(d));
    await d.tg.send(
      chatId,
      "📍 Вижу трансляцию геопозиции. Сейчас я ни за чем не слежу.\nНапишите, куда едем, и нажмите «👁 Следить» — тогда буду вести вас по геопозиции.",
      ps.length ? [ps.slice(0, 6).map((p) => ({ text: p.key, callback_data: `gt:${p.key}` }))] : undefined,
    );
    return;
  }

  await d.store.put("lastLocation", { lat, lon, at: now } satisfies LastLocation);
  const pending = await d.store.get<Pending>("pending");
  if (pending && d.now() - pending.at < 10 * 60_000) {
    await d.store.delete("pending");
    const [value, label] = pending.target.split("|");
    await d.tg.typing(chatId);
    await routeAndSend(chatId, d, { value: `${lat},${lon}`, label: "📍 здесь" }, { value, label }, pending);
    return;
  }
  const ps = Object.values(await places(d));
  await d.tg.send(
    chatId,
    "📍 Получил. Куда едем? Выберите или напишите название (например, <code>в Halle Hbf</code>). Полчаса буду считать маршруты отсюда.",
    ps.length ? [ps.slice(0, 6).map((p) => ({ text: p.key, callback_data: `gt:${p.key}` }))] : undefined,
  );
}

// ---------- buttons ----------

async function onCallback(cbId: string, data: string, chatId: number, d: Deps, msgId?: number): Promise<void> {
  const [kind, id, arg] = data.split(":");
  if (kind === "w") {
    const plan = await d.store.get<SavedPlan>(`plan:${id}`);
    const it = plan?.itineraries[Number(arg)];
    if (!plan || !it) {
      await d.tg.answer(cbId, "Этот маршрут устарел — постройте заново.");
      return;
    }
    const w = await startWatch(d, it, chatId, plan.title, plan.toPlace);
    if (!w) {
      await d.tg.answer(cbId, "Тут только пешком — следить не за чем.");
      return;
    }
    await d.tg.answer(cbId, "Слежу 👁");
    const begin = new Date(w.start).getTime() - 45 * 60_000;
    const whenText = begin > d.now() ? `Начну проверять ${clockLabel(begin, d.now())}, за 45 мин до выхода.` : "Проверяю каждую минуту.";
    await d.tg.send(chatId, `👁 <b>Слежу</b> · ${describeWatch(w)}\n${whenText} Напишу, когда пора выходить и если что-то изменится.`, [
      [{ text: "✖️ Не следить", callback_data: `unw:${w.id}` }, ...(d.origin ? [{ text: "🗺 На карте", web_app: { url: `${d.origin}/app` } }] : [])],
    ]);
    return;
  }
  if (kind === "f") {
    const q = await d.store.get<Query>(`q:${id}`);
    if (!q) {
      await d.tg.answer(cbId, "Запрос устарел — спросите заново.");
      return;
    }
    const f: Filter = arg && arg !== "all" && isCategory(arg) ? { include: [arg] } : {};
    await d.tg.answer(cbId, f.include ? CATEGORIES[f.include[0]].label : "Все виды транспорта");
    if (q.kind === "dep") await departuresAndSend(chatId, d, q, id, f, msgId);
    else await routeAndSend(chatId, d, q.from, q.to, q.t, f, msgId, id);
    return;
  }
  if (kind === "sw") {
    const plan = await d.store.get<SavedPlan>(`plan:${id}`);
    const it = plan?.itineraries[0];
    if (!plan || !it) {
      await d.tg.answer(cbId, "План Б устарел — нажмите «Другие варианты».");
      return;
    }
    const old = arg ? await d.store.get<Watch>(`watch:${arg}`) : undefined;
    if (arg) await d.store.delete(`watch:${arg}`);
    const w = await startWatch(d, it, chatId, plan.title, plan.toPlace);
    if (w && old?.live) {
      // Live location carries over to Plan B.
      Object.assign(w, { live: true, pos: old.pos, prevPos: old.prevPos });
      await d.store.put(`watch:${w.id}`, w);
    }
    await d.tg.answer(cbId, "Слежу за Планом Б 👁");
    if (w) await d.tg.send(chatId, `👁 <b>Слежу за Планом Б</b> · ${describeWatch(w)}\nСтарый маршрут больше не отслеживаю. ${"Напишу, когда пора выходить на пересадку и если что-то изменится."}`, [[{ text: "✖️ Не следить", callback_data: `unw:${w.id}` }]]);
    return;
  }
  if (kind === "ok") {
    const w = await d.store.get<Watch>(`watch:${id}`);
    if (!w) {
      await d.tg.answer(cbId, "Поездка уже закончилась.");
      return;
    }
    backOnPlan(w, d.now());
    await d.store.put(`watch:${id}`, w);
    await d.tg.answer(cbId, "Понял, веду дальше 👍");
    await d.tg.send(chatId, `👍 Хорошо, значит я ошибся. Веду дальше по плану: ${describeWatch(w)}`);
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
    const res = await d.tr.plan({ from: leg.fromStopId || leg.fromName, to: w.toPlace, walkingSpeedKmh: d.cfg.walkingSpeedKmh, transferBufferMin: d.cfg.transferBufferMin, maxResults: 3 });
    await sendPlan(chatId, d, res.itineraries.slice(0, 3), leg.fromName, w.title.split(" → ").pop() ?? "цель", w.toPlace, new Date(d.now()));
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
  if (kind === "gf" || kind === "gt") {
    const ps = await places(d);
    const p = ps[id];
    if (!p) {
      await d.tg.answer(cbId, "Такого места больше нет.");
      return;
    }
    await d.tg.answer(cbId);
    await d.tg.typing(chatId);
    if (kind === "gf") {
      const pending = await d.store.get<Pending>("pending");
      if (!pending) return;
      await d.store.delete("pending");
      const [value, label] = pending.target.split("|");
      await routeAndSend(chatId, d, { value: p.value, label: p.key }, { value, label }, pending);
    } else {
      const loc = await d.store.get<LastLocation>("lastLocation");
      if (!loc) return;
      await routeAndSend(chatId, d, { value: `${loc.lat},${loc.lon}`, label: "📍 здесь" }, { value: p.value, label: p.key }, {});
    }
    return;
  }
  await d.tg.answer(cbId);
}

// ---------- alarm work ----------

async function tickWatches(d: Deps, now: number): Promise<number> {
  let next = Infinity;
  const watches = await d.store.list<Watch>("watch:");
  for (const [key, w] of watches) {
    if (isOver(w, now)) {
      await d.store.delete(key);
      if (w.live) await d.store.delete("lastLocation");
      await d.store.put(`trip:${w.id}`, { title: w.title, start: w.start, end: w.end, lines: w.legs.map((l) => l.line) } satisfies TripLog);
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
      const rows: Obs[] = [];
      for (const i of activeLegs(w, now)) {
        try {
          applyTrip(w, i, await d.tr.trip(w.legs[i].tripId));
          const l = w.legs[i];
          rows.push({
            tripId: l.tripId,
            stopId: l.fromStopId,
            stop: l.fromName,
            line: l.line,
            mode: l.mode,
            headsign: l.headsign ?? "",
            sched: l.schedDep,
            delayS: Math.round((new Date(l.dep).getTime() - new Date(l.schedDep).getTime()) / 1000),
            cancelled: l.cancelled,
            realtime: true,
            seen: new Date(now).toISOString(),
          });
        } catch (err) {
          console.error(`trip refresh failed: ${(err as Error).message}`);
        }
      }
      if (rows.length) await d.obs.upsert(rows);
      await sendAlerts(d, w, [...evaluate(w, now), ...evaluateLocation(w, now)]);
      await d.store.put(key, w);
    }
    next = Math.min(next, nextCheck(w, now) ?? Infinity);
  }
  return next;
}

/** Sends alerts; a cancelled vehicle, a missed change or a GPS guess comes with a ready Plan B. */
async function sendAlerts(d: Deps, w: Watch, alerts: Alert[]): Promise<void> {
  for (const a of alerts) {
    if (a.kind === "leave" && !w.live && !(await d.store.get<string>("owntracks"))) {
      // Once per trip, at the moment it helps: live location makes the get-off reminder exact.
      a.html += "\n📍 <i>Хотите, чтобы я вёл по геопозиции? Скрепка → Геопозиция → «Транслировать».</i>";
    }
    const ok: Keyboard = a.guess ? [[{ text: "✅ Я еду, всё в порядке", callback_data: `ok:${w.id}` }]] : [];
    if (a.planB) {
      const b = await planB(d, w, a.planB);
      await d.tg.send(w.chatId, `${a.html}\n${b.html}`, [...b.kb, ...ok]);
      continue;
    }
    const kb: Keyboard = [...(a.altFromLeg !== undefined ? [[{ text: "🔁 Другие варианты", callback_data: `alt:${w.id}:${a.altFromLeg}` }]] : []), ...ok];
    await d.tg.send(w.chatId, a.html, kb.length ? kb : undefined);
  }
}

/** Finds a plan B for a cancelled vehicle or a missed change and words it as a clear next step. */
async function planB(d: Deps, w: Watch, req: NonNullable<Alert["planB"]>): Promise<{ html: string; kb: Keyboard }> {
  const more = { text: "🔁 Другие варианты", callback_data: `alt:${w.id}:${req.legIdx}` };
  try {
    const res = await d.tr.plan({
      from: req.fromStopId || req.fromName,
      to: w.toPlace,
      time: new Date(req.at),
      walkingSpeedKmh: d.cfg.walkingSpeedKmh,
      transferBufferMin: d.cfg.transferBufferMin,
      maxResults: 3,
    });
    const at = new Date(req.at).getTime();
    const it = res.itineraries.find((x) => new Date(x.startTime).getTime() >= at - 60_000) ?? res.itineraries[0];
    if (!it) return { html: "👉 Другого пути сейчас не вижу. Нажмите «🔁 Другие варианты» через пару минут — проверю снова.", kb: [[more]] };
    const lastLeg = w.legs[w.legs.length - 1];
    const b = formatPlanB(it, lastLeg?.schedArr, d.now());
    const pid = d.newId();
    await d.store.put(`plan:${pid}`, { itineraries: [it], title: w.title, toPlace: w.toPlace, savedAt: d.now() } satisfies SavedPlan);
    return {
      html: [b.html, "Нажмите «👁 Следить за Планом Б» — и я буду вести вас по нему."].join("\n"),
      kb: [[{ text: "👁 Следить за Планом Б", callback_data: `sw:${pid}:${w.id}` }], [more]],
    };
  } catch {
    return { html: "👉 Нажмите «🔁 Другие варианты» — подберу другой путь.", kb: [[more]] };
  }
}

/** Pick the option to watch: arrive-by → the latest that still arrives in time; otherwise the first. */
export function pickOption(its: MotisItinerary[], target: number, arriveBy: boolean): MotisItinerary | undefined {
  if (!its.length) return undefined;
  if (!arriveBy) return its.find((it) => new Date(it.startTime).getTime() >= target - 2 * 60_000) ?? its[0];
  const ok = its.filter((it) => new Date(it.endTime).getTime() <= target);
  return (ok.length ? ok : its).reduce((a, b) => (new Date(b.startTime) > new Date(a.startTime) ? b : a));
}

async function tickPatrols(d: Deps, now: number, chatId: number): Promise<number> {
  const list = (await d.store.get<Patrol[]>("patrols")) ?? [];
  let next = Infinity;
  let changed = false;
  for (const p of list) {
    const run = dueRun(p, now);
    if (run) {
      p.lastFired = run.date;
      changed = true;
      try {
        const res = await d.tr.plan({
          from: p.from.value,
          to: p.to.value,
          time: new Date(run.target),
          arriveBy: p.arriveBy,
          walkingSpeedKmh: d.cfg.walkingSpeedKmh,
          transferBufferMin: d.cfg.transferBufferMin,
          maxResults: 4,
          modes: modesFor(p.include, p.exclude),
        });
        const best = pickOption(res.itineraries, run.target, p.arriveBy);
        const title = `${p.from.key ?? short(p.from.label)} → ${p.to.key ?? short(p.to.label)}`;
        if (!best) {
          await d.tg.send(chatId, `☀️ ${esc(title)}: не нашёл дороги на ${esc(p.time)}. Проверьте вручную.`);
        } else {
          await d.tg.send(chatId, patrolSummary(best, title, new Date(now)));
          await startWatch(d, best, chatId, title, p.to.value, true);
        }
      } catch (err) {
        await d.tg.send(chatId, `☀️ Не смог проверить дорогу «${esc(describePatrol(p))}»: ${esc(explain(err))}`);
      }
    }
    next = Math.min(next, nextFire(p, now) ?? Infinity);
  }
  if (changed) await d.store.put("patrols", list);
  return next;
}

function patrolSummary(it: MotisItinerary, title: string, now: Date): string {
  const m = mapItinerary(it, now);
  const legs = m.legs as Record<string, any>[];
  const transit = legs.filter((l) => l.mode !== "WALK");
  const issues = transit.filter((l) => l.cancelled || (l.departure?.delay_min ?? 0) >= 3);
  const first = transit[0];
  const out = [`☀️ <b>${esc(title)}</b> · ${issues.length ? "⚠️ есть изменения" : "🟢 всё по плану"}`, "", leaveLine(it.startTime, now.getTime())];
  if (first) out.push(`${icon(first.mode)} <b>${esc(first.line)} → ${esc(first.headsign ?? "")}</b> в <b>${esc(first.departure.expected ?? first.departure.planned)}</b>  ${status(first.departure, first.cancelled)}`);
  for (const l of issues.filter((x) => x !== first)) out.push(`${icon(l.mode)} <b>${esc(l.line)}</b> ${status(l.departure, l.cancelled)} · ${esc(short(l.from))}`);
  if (m.changes > 0) out.push(`🔁 ${changesText(m.changes)} · запас от <b>${m.tightest_transfer_min ?? 0} мин</b>${(m.tightest_transfer_min ?? 0) < 3 ? " ⚠️ впритык" : ""}`);
  out.push(`🏁 Приедете в <b>${esc(m.arrive)}</b>`, "", "👁 Слежу за поездкой — напишу, если что-то изменится.");
  return out.join("\n");
}

async function tickSampling(d: Deps, now: number): Promise<number> {
  const tracked = (await d.store.get<TrackedStop[]>("tracked")) ?? [];
  if (!tracked.length) return Infinity;
  const last = await d.store.get<number>("lastSample");
  if (inActiveHours(now) && (last === undefined || now - last >= SAMPLE_EVERY_MS - 30_000)) {
    await d.store.put("lastSample", now);
    for (const t of tracked) {
      try {
        const res = await d.tr.stopTimes({ stopId: t.stopId, n: 15 });
        await d.obs.upsert(obsFromStopTimes(res.stopTimes, now));
      } catch (err) {
        console.error(`sampling ${t.label} failed: ${(err as Error).message}`);
      }
    }
    return nextSample(now, now);
  }
  return nextSample(now, last);
}

