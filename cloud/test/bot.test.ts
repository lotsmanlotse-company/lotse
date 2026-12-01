import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadConfig } from "../../core/src/config.js";
import { setFetch } from "../../core/src/http.js";
import { Transitous, type MotisItinerary, type MotisPlanResponse } from "../../core/src/transitous.js";
import { checkInitData, handleApp } from "../src/miniapp.js";
import { handleOwnTracks, handleUpdate, routeFromMap, tick, type Deps, type Store } from "../src/bot.js";
import { parseIntent } from "../src/commands.js";
import { formatRoute, when } from "../src/format.js";
import { createWatch, evaluate, applyTrip, nextCheck, updatePosition, evaluateLocation, backOnPlan, forgetPosition, type Watch } from "../src/watch.js";
import { mapItinerary } from "../../core/src/transitous.js";
import type { Keyboard } from "../src/telegram.js";
import type { Obs, ObsStore } from "../src/obs.js";

const coreFx = (name: string) => readFileSync(new URL(`../../core/test/fixtures/${name}`, import.meta.url), "utf8");

/** Real two-change itinerary with trip ids added (bus 65, tram 1, tram 16). */
function planWithTrips(): MotisPlanResponse {
  const p = JSON.parse(coreFx("plan-two-changes.json")) as MotisPlanResponse;
  let n = 0;
  for (const l of p.itineraries[0].legs) if (l.mode !== "WALK") l.tripId = `trip-${++n}`;
  return p;
}

/** A /trip answer for one leg of the itinerary, optionally shifted or cancelled. */
function tripAnswer(itin: MotisItinerary, tripId: string, shiftMin = 0, extra: { cancelled?: boolean; track?: string } = {}): MotisItinerary {
  const leg = structuredClone(itin.legs.find((l) => l.tripId === tripId)!);
  const sh = (iso?: string) => (iso ? new Date(new Date(iso).getTime() + shiftMin * 60000).toISOString() : iso);
  leg.from.departure = sh(leg.from.departure ?? leg.startTime);
  leg.to.arrival = sh(leg.to.arrival ?? leg.endTime);
  if (extra.track) leg.from.track = extra.track;
  if (extra.cancelled) leg.cancelled = true;
  return { duration: leg.duration, startTime: leg.startTime, endTime: leg.endTime, transfers: 0, legs: [leg] };
}

// ---------- commands ----------

test("parses routes, times, arrive-by, tomorrow", () => {
  assert.deepEqual(parseIntent("Hbf → Connewitzer Kreuz"), { kind: "route", from: "Hbf", to: "Connewitzer Kreuz", time: undefined, arriveBy: undefined, tomorrow: undefined });
  assert.deepEqual(parseIntent("от Augustusplatz до Messe в 7:45"), { kind: "route", from: "Augustusplatz", to: "Messe", time: "07:45", arriveBy: undefined, tomorrow: undefined });
  assert.deepEqual(parseIntent("Hbf - Halle Hbf к 9.00"), { kind: "route", from: "Hbf", to: "Halle Hbf", time: "09:00", arriveBy: true, tomorrow: undefined });
  assert.deepEqual(parseIntent("Hbf -> Halle Hbf завтра в 8:10"), { kind: "route", from: "Hbf", to: "Halle Hbf", time: "08:10", arriveBy: undefined, tomorrow: true });
  assert.deepEqual(parseIntent("Karl-Liebknecht-Str. 12 → Messe"), { kind: "route", from: "Karl-Liebknecht-Str. 12", to: "Messe", time: undefined, arriveBy: undefined, tomorrow: undefined });
  assert.deepEqual(parseIntent("/route Hbf → Messe"), { kind: "route", from: "Hbf", to: "Messe", time: undefined, arriveBy: undefined, tomorrow: undefined });
});

test("saved keys survive Russian endings", async () => {
  const { matchSavedKey } = await import("../src/commands.js");
  assert.equal(matchSavedKey("работе", ["дом", "работа"]), "работа");
  assert.equal(matchSavedKey("дому", ["дом", "работа"]), "дом");
  assert.equal(matchSavedKey("спортзала", ["спортзал"]), "спортзал");
  assert.equal(matchSavedKey("Leipzig Hbf", ["дом", "работа"]), undefined);
  assert.equal(matchSavedKey("домодедово", ["дом"]), undefined);
});

test("«до» and «к» work like the arrow", () => {
  assert.deepEqual(parseIntent("Hbf до Messe"), { kind: "route", from: "Hbf", to: "Messe", time: undefined, arriveBy: undefined, tomorrow: undefined });
  assert.deepEqual(parseIntent("Hbf к Messe"), { kind: "route", from: "Hbf", to: "Messe", time: undefined, arriveBy: undefined, tomorrow: undefined });
  assert.deepEqual(parseIntent("от Hbf к Messe к 9:00"), { kind: "route", from: "Hbf", to: "Messe", time: "09:00", arriveBy: true, tomorrow: undefined });
  assert.deepEqual(parseIntent("Hbf до Messe в 7:45"), { kind: "route", from: "Hbf", to: "Messe", time: "07:45", arriveBy: undefined, tomorrow: undefined });
  assert.deepEqual(parseIntent("к Augustusplatz"), { kind: "goto", target: "augustusplatz", time: undefined, arriveBy: undefined, tomorrow: undefined });
  assert.deepEqual(parsePatrol("пн-пт к 9:00 дом к универ"), { days: [1, 2, 3, 4, 5], time: "09:00", arriveBy: true, from: "дом", to: "универ" });
  assert.deepEqual(parsePatrol("будни 7:40 дом до работа"), { days: [1, 2, 3, 4, 5], time: "07:40", arriveBy: false, from: "дом", to: "работа" });
});

test("parses the other commands", () => {
  assert.deepEqual(parseIntent("Augustusplatz"), { kind: "departures", stop: "Augustusplatz" });
  assert.deepEqual(parseIntent("/dep Hbf"), { kind: "departures", stop: "Hbf" });
  assert.deepEqual(parseIntent("/board Leipzig Hbf"), { kind: "board", station: "Leipzig Hbf" });
  assert.deepEqual(parseIntent("лифты Leipzig Hbf"), { kind: "lifts", station: "Leipzig Hbf" });
  assert.deepEqual(parseIntent("/start"), { kind: "start" });
  assert.deepEqual(parseIntent("/watching"), { kind: "watching" });
  assert.deepEqual(parseIntent("стоп"), { kind: "stop" });
  assert.equal(parseIntent("/foo bar").kind, "unknown");
});

// ---------- formatting ----------

test("route message: action first, vehicle, arrival, details folded, HTML escaped", () => {
  const p = JSON.parse(coreFx("plan-delayed-tram.json")) as MotisPlanResponse;
  const p2 = JSON.parse(coreFx("plan-two-changes.json")) as MotisPlanResponse;
  const now = new Date("2026-11-30T19:55:00Z").getTime();
  const msg = formatRoute([...p.itineraries, ...p2.itineraries], "Leipzig Hbf", "Leipzig, Connewitzer <Kreuz>", now, "Transitous · 20:55");
  const lines = msg.split("\n");
  assert.equal(lines[0], "🧭 <b>Leipzig Hbf → Connewitzer &lt;Kreuz&gt;</b>");
  // Leave = walk to the stop + 2 min reserve before the tram — the same moment the watch says «Пора идти».
  assert.equal(lines[2], "🚶 <b>Выходите через 7 мин</b> · в 21:02");
  assert.equal(lines[3], "🚋 <b>11 → Markkleeberg-Ost</b> в <b>21:09</b>  🟡 +1 мин");
  assert.equal(lines[4], "📍 Hauptbahnhof · 5 мин пешком");
  assert.equal(lines[5], "🏁 Приедете в <b>21:25</b> · 21 мин в пути");
  assert.match(msg, /<blockquote expandable>Весь путь ①\n🚶 5 мин \(332 м\)\n🚋 <b>11<\/b> 21:09 Hauptbahnhof → 21:22 Connewitzer Kreuz 🟡 \+1/);
  assert.match(msg, /<b>Другие варианты<\/b>\n② 21:14 → 22:40 · 🚌65 🚋1 🚋16 · 86 мин 🟢/);
  assert.match(msg, /<a href="https:\/\/transitous.org\/sources\/">Transitous<\/a> · 20:55/);
  assert.equal(when({ planned: "21:30" }, true), "<s>21:30</s>");
  const far = formatRoute(p.itineraries, "A", "B", new Date("2026-11-30T12:00:00Z").getTime(), "x");
  assert.match(far, /🚶 <b>Выход в 21:02<\/b>/);
  const changes = formatRoute(p2.itineraries, "A", "B", new Date("2026-11-30T20:00:00Z").getTime(), "x");
  assert.match(changes, /🔁 2 пересадки · запас от <b>6 мин<\/b>/);
});

// ---------- watch logic ----------

test("watch: walking, slack, leave reminder, delay and platform alerts", () => {
  const itin = planWithTrips().itineraries[0];
  const w = createWatch(itin, 1, "w1", "A → B", "51.39,12.39");
  assert.deepEqual(w.walkBefore, [8, 5, 5]);
  assert.deepEqual(w.legs.map((l) => l.line), ["65", "1", "16"]);

  // 45 min before the start we begin polling; before that we sleep.
  const start = new Date(itin.startTime).getTime();
  assert.equal(nextCheck(w, start - 3 * 3600_000), start - 45 * 60_000);

  // Bus 65 departs 21:22 Berlin; walk 8 min → leave at 21:12 (incl. 2 min reserve).
  let alerts = evaluate(w, new Date("2026-11-30T20:11:00Z").getTime());
  assert.equal(alerts.length, 0);
  alerts = evaluate(w, new Date("2026-11-30T20:12:00Z").getTime());
  assert.equal(alerts.length, 1);
  assert.equal(
    alerts[0].html,
    [
      "🚶 <b>Пора идти на остановку</b>",
      "🚌 <b>65</b> → (+) Bus&gt; Markranstädt уходит в <b>21:22</b> с Wasserturmweg.",
      "Идти 8 мин — с запасом 2 мин.",
      "Идёт по расписанию.",
      "🏁 Приедете примерно в <b>22:36</b>.",
      "🔁 Пересадку успеваете: запас 6 мин в Schönauer/Ratzelstr.",
    ].join("\n"),
  );

  // Tram 1 now 3 min late and moved to another track (bus already on its way → it is a change).
  applyTrip(w, 1, tripAnswer(itin, "trip-2", 3, { track: "2" }));
  w.legs[1].notifiedTrack = "1";
  alerts = evaluate(w, new Date("2026-11-30T20:15:00Z").getTime());
  assert.equal(alerts.length, 2);
  assert.equal(
    alerts[0].html,
    [
      "🔴 <b>Трамвай 1 опаздывает на 3 мин</b>",
      "Отправление с Schönauer/Ratzelstr.: <b>21:41</b> вместо 21:38.",
      "👉 Это ваша пересадка — времени на неё стало больше.",
      "🏁 Приедете примерно в <b>22:36</b>.",
      "🔁 Пересадку успеваете: запас 6 мин в Hauptbahnhof.",
      "Я слежу дальше и напишу, если что-то изменится.",
    ].join("\n"),
  );
  assert.match(alerts[1].html, /^🔀 <b>Трамвай 1: другой путь — 2 вместо 1<\/b>\nОтправление с Schönauer\/Ratzelstr\. в <b>21:41<\/b> \(опоздание 3 мин\)\.\n👉 Идите сразу к пути <b>2<\/b>/);
  // Same state again → nothing new.
  assert.equal(evaluate(w, new Date("2026-11-30T20:16:00Z").getTime()).length, 0);
});

test("watch: transfer at risk, then recovered; cancellation offers alternative", () => {
  const itin = planWithTrips().itineraries[0];
  const w = createWatch(itin, 1, "w1", "A → B", "51.39,12.39");
  w.leaveSent = true;
  // Tram 1 arrives Hbf 22:03 (+0); tram 16 leaves 22:17; walk 5 → slack 9. Make tram 1 late by 9 → slack 0.
  applyTrip(w, 1, tripAnswer(itin, "trip-2", 9));
  let alerts = evaluate(w, new Date("2026-11-30T20:40:00Z").getTime());
  const risk = alerts.find((a) => a.html.includes("под угрозой</b>"))!;
  assert.ok(risk, JSON.stringify(alerts));
  // The delay message for tram 1 must not say "all fine" while the next change is at risk.
  const late = alerts.find((a) => a.html.startsWith("🔴 <b>Трамвай 1 опаздывает"))!;
  assert.match(late.html, /⚠️ Под угрозой пересадка в Hauptbahnhof: запас 0 мин\./);
  assert.match(late.html, /🏁 Если пересадка получится — приедете в <b>22:36<\/b>\./);
  assert.ok(!late.html.includes("успеваете"));
  assert.equal(
    risk.html,
    [
      "⚠️ <b>Пересадка в Hauptbahnhof под угрозой</b>",
      "Трамвай 1 прибудет в <b>22:12</b>, трамвай 16 уходит в <b>22:17</b>, идти 5 мин — запаса нет.",
      "👉 <b>План А:</b> выходите первым и сразу идите к трамваю 16 — шанс успеть есть.",
      "Если не получится — ищу План Б:",
    ].join("\n"),
  );
  assert.equal(risk.altFromLeg, 2);
  assert.deepEqual(risk.planB, { fromStopId: "de-DELFI_de:14713:13000::02", fromName: "Leipzig, Hauptbahnhof (Tram/Bus)", at: "2026-11-30T21:12:00.000Z", legIdx: 2 });
  applyTrip(w, 1, tripAnswer(itin, "trip-2", 2));
  alerts = evaluate(w, new Date("2026-11-30T20:41:00Z").getTime());
  assert.ok(alerts.some((a) => a.html.includes("снова успевает")));

  applyTrip(w, 2, tripAnswer(itin, "trip-3", 0, { cancelled: true }));
  alerts = evaluate(w, new Date("2026-11-30T20:42:00Z").getTime());
  const canc = alerts.find((a) => a.html.includes("отменён"))!;
  assert.equal(canc.html, "❌ <b>Трамвай 16 в 22:17 отменён</b>\nОстановка: Hauptbahnhof.\nНе переживайте — ищу, как доехать иначе.");
  assert.equal(canc.altFromLeg, 2);
  assert.equal(canc.planB?.fromStopId, "de-DELFI_de:14713:13000::01");
});

// ---------- whole bot flow ----------

class MemStore implements Store {
  m = new Map<string, unknown>();
  async get<T>(k: string) {
    return structuredClone(this.m.get(k)) as T | undefined;
  }
  async put(k: string, v: unknown) {
    this.m.set(k, structuredClone(v));
  }
  async delete(k: string) {
    return this.m.delete(k);
  }
  async list<T>(prefix: string) {
    return new Map([...this.m].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k, structuredClone(v) as T]));
  }
}

class MemObs implements ObsStore {
  rows = new Map<string, Obs>();
  async upsert(rows: Obs[]) {
    for (const r of rows) this.rows.set(`${r.tripId}|${r.stopId}`, { ...r });
  }
  async since(from: string) {
    return [...this.rows.values()].filter((r) => r.sched >= from).sort((a, b) => a.sched.localeCompare(b.sched));
  }
}

function harness(now: number) {
  const sent: { chat: number; html: string; kb?: Keyboard }[] = [];
  const docs: { name: string; content: string }[] = [];
  const obs = new MemObs();
  const answers: string[] = [];
  let alarm: number | undefined;
  let clock = now;
  let ids = 0;
  const plan = planWithTrips();
  const tripShift: Record<string, number> = {};
  const urls: string[] = [];
  setFetch(async (url) => {
    urls.push(url);
    const u = new URL(url);
    if (u.pathname === "/api/v1/geocode") return new Response(coreFx("geocode-hbf.json"));
    if (u.pathname === "/api/v1/reverse-geocode")
      return new Response(JSON.stringify([{ type: "ADDRESS", name: "Brühl 1", id: "a", lat: 51.343, lon: 12.377 }, { type: "STOP", name: "Leipzig, Hauptbahnhof", id: "s", lat: 51.3446, lon: 12.3811 }]));
    if (u.pathname === "/api/v6/plan") return new Response(JSON.stringify(plan));
    if (u.pathname === "/api/v6/trip") {
      const id = u.searchParams.get("tripId")!;
      return new Response(JSON.stringify(tripAnswer(plan.itineraries[0], id, tripShift[id] ?? 0)));
    }
    if (u.pathname === "/api/v6/stoptimes") return new Response(coreFx("stoptimes-hbf.json"));
    return new Response("nope", { status: 404 });
  });
  const cfg = loadConfig({});
  const d: Deps = {
    tg: {
      send: async (chat, html, kb) => void sent.push({ chat, html, kb }),
      edit: async (chat, msgId, html, kb) => void sent.push({ chat, html, kb, edited: msgId } as any),
      answer: async (_id, text) => void answers.push(text ?? ""),
      typing: async () => undefined,
      sendDocument: async (_chat, name, content) => void docs.push({ name, content }),
    },
    tr: new Transitous(cfg),
    cfg,
    store: new MemStore(),
    obs,
    now: () => clock,
    newId: () => `id${++ids}`,
    setAlarm: async (at) => {
      if (alarm === undefined || at < alarm) alarm = at;
    },
  };
  return {
    d,
    sent,
    urls,
    docs,
    obs,
    plan,
    answers,
    tripShift,
    setNow: (t: number) => (clock = t),
    takeAlarm: () => {
      const a = alarm;
      alarm = undefined;
      return a;
    },
  };
}

const msg = (chat: number, text: string) => ({ update_id: 1, message: { message_id: 1, date: 0, chat: { id: chat, type: "private" }, text } });
const cb = (chat: number, data: string) => ({ update_id: 2, callback_query: { id: "c", from: { id: chat }, data, message: { message_id: 2, date: 0, chat: { id: chat, type: "private" } } } });

test("bot: first /start claims the bot, strangers are ignored", async () => {
  const h = harness(new Date("2026-11-30T19:00:00Z").getTime());
  await handleUpdate(msg(42, "/start"), h.d);
  assert.match(h.sent[0].html, /Привет/);
  await handleUpdate(msg(99, "/start"), h.d);
  await handleUpdate(msg(99, "Hbf → Messe"), h.d);
  assert.equal(h.sent.length, 1);
  assert.equal(await h.d.store.get("owner"), 42);
});

test("bot: route → watch → alerts → end-of-trip question", async () => {
  const h = harness(new Date("2026-11-30T19:00:00Z").getTime());
  await handleUpdate(msg(42, "/start"), h.d);

  await handleUpdate(msg(42, "51.3017,12.3048 → Leipzig Hbf"), h.d);
  const route = h.sent.at(-1)!;
  assert.match(route.html, /2 пересадки/);
  assert.equal(route.kb?.[0][0].callback_data, "w:id2:0");

  await handleUpdate(cb(42, "w:id2:0"), h.d);
  assert.equal(h.answers.at(-1), "Слежу 👁");
  assert.match(h.sent.at(-1)!.html, /👁 <b>Слежу<\/b> · .*🚌 <b>65<\/b>/);
  assert.match(h.sent.at(-1)!.html, /Начну проверять сегодня в 20:29/);
  // First tick 45 min before the 21:14 start.
  assert.equal(h.takeAlarm(), new Date("2026-11-30T19:29:00Z").getTime());

  // 21:12 Berlin: time to leave.
  h.setNow(new Date("2026-11-30T20:12:00Z").getTime());
  await tick(h.d);
  assert.match(h.sent.at(-1)!.html, /Пора идти на остановку/);
  assert.match(h.sent.at(-1)!.html, /📍 <i>Хотите, чтобы я вёл по геопозиции\? Скрепка → Геопозиция → «Транслировать»\.<\/i>$/);
  assert.equal(h.takeAlarm(), new Date("2026-11-30T20:13:00Z").getTime());

  // Tram 1 picks up 9 minutes of delay → the change at Hbf is at risk.
  h.tripShift["trip-2"] = 9;
  const wBackup = await h.d.store.get("watch:id3");
  h.setNow(new Date("2026-11-30T20:30:00Z").getTime());
  const before = h.sent.length;
  await tick(h.d);
  const fresh = h.sent.slice(before).map((s) => s.html).join("\n");
  assert.match(fresh, /🔴 <b>Трамвай 1 опаздывает на 9 мин<\/b>\nОтправление с Schönauer\/Ratzelstr\.: <b>21:47<\/b> вместо 21:38\./);
  const risky = h.sent.slice(before).find((s) => s.html.includes("под угрозой"))!;
  assert.match(risky.html, /👉 <b>План Б:<\/b> /);
  assert.match(risky.html, /Нажмите «👁 Следить за Планом Б»/);
  assert.match(risky.kb![0][0].callback_data, /^sw:id\d+:id3$/);
  assert.equal(risky.kb![1][0].callback_data, "alt:id3:2");
  // Switching to plan B replaces the watch.
  await handleUpdate(cb(42, risky.kb![0][0].callback_data), h.d);
  assert.match(h.sent.at(-1)!.html, /👁 <b>Слежу за Планом Б<\/b>/);
  const watches = [...(await h.d.store.list<{ id: string }>("watch:")).values()];
  assert.equal(watches.length, 1);
  assert.notEqual(watches[0].id, "id3");
  // Put the original watch back for the rest of the story.
  for (const k of (await h.d.store.list("watch:")).keys()) await h.d.store.delete(k);
  await h.d.store.put("watch:id3", wBackup);
  // Asking for an alternative re-plans from the transfer stop.
  await handleUpdate(cb(42, "alt:id3:2"), h.d);
  assert.match(h.sent.at(-1)!.html, /Hauptbahnhof/);

  // After arrival (+5 min) the watch ends and asks how it went.
  h.setNow(new Date("2026-11-30T21:50:00Z").getTime());
  await tick(h.d);
  assert.match(h.sent.at(-1)!.html, /🏁 Поездка/);
  assert.equal((await h.d.store.list("watch:")).size, 0);
  await handleUpdate(cb(42, "done:id3:ok"), h.d);
  assert.equal(((await h.d.store.get("trip:id3")) as { result: string }).result, "ok");
});

test("bot: board without DB keys says so instead of crashing", async () => {
  const h = harness(Date.now());
  await handleUpdate(msg(7, "/start"), h.d);
  await handleUpdate(msg(7, "/board Leipzig Hbf"), h.d);
  assert.match(h.sent.at(-1)!.html, /Ключи DB API не заданы/);
});

test("bot: departures by stop name", async () => {
  const h = harness(new Date("2026-11-30T19:55:00Z").getTime());
  await handleUpdate(msg(7, "/start"), h.d);
  await handleUpdate(msg(7, "Leipzig Hbf"), h.d);
  assert.match(h.sent.at(-1)!.html, /<b>4 мин<\/b> · 🚈 <b>S5X<\/b> → Gößnitz 🟡 \+1  <i>20:59<\/i>/);
});

// ---------- places, patrols, data ----------

import { parsePatrol, parseDays, dueRun, nextFire, describePatrol, type Patrol } from "../src/patrol.js";
import { obsFromStopTimes, summarize, toCsv, inActiveHours, nextSample, formatStats } from "../src/obs.js";
import type { MotisStopTimesResponse } from "../../core/src/transitous.js";

test("commands: places, going somewhere, patrols, tracking", () => {
  assert.deepEqual(parseIntent("/place дом Karl-Liebknecht-Str. 12"), { kind: "setPlace", key: "дом", query: "Karl-Liebknecht-Str. 12" });
  assert.deepEqual(parseIntent("работа = Augustusplatz 10"), { kind: "setPlace", key: "работа", query: "Augustusplatz 10" });
  assert.deepEqual(parseIntent("/place удалить работа"), { kind: "delPlace", key: "работа" });
  assert.deepEqual(parseIntent("домой"), { kind: "goto", target: "дом", time: undefined, arriveBy: undefined, tomorrow: undefined });
  assert.deepEqual(parseIntent("на работу к 9:00"), { kind: "goto", target: "работа", time: "09:00", arriveBy: true, tomorrow: undefined });
  assert.deepEqual(parseIntent("в Halle Hbf"), { kind: "goto", target: "halle hbf", time: undefined, arriveBy: undefined, tomorrow: undefined });
  assert.deepEqual(parseIntent("/daily пн-пт 7:40 дом → работа"), { kind: "addPatrol", text: "пн-пт 7:40 дом → работа" });
  assert.deepEqual(parseIntent("/daily удалить 2"), { kind: "delPatrol", index: 2 });
  assert.deepEqual(parseIntent("/daily"), { kind: "patrols" });
  assert.deepEqual(parseIntent("/track Augustusplatz"), { kind: "track", stop: "Augustusplatz" });
  assert.deepEqual(parseIntent("/untrack 1"), { kind: "untrack", index: 1 });
  assert.deepEqual(parseIntent("/stats"), { kind: "stats" });
  assert.deepEqual(parseIntent("Augustusplatz"), { kind: "departures", stop: "Augustusplatz" });
});

test("patrol: days, time, route; runs on the right mornings", () => {
  assert.deepEqual(parseDays("пн-пт 7:40").days, [1, 2, 3, 4, 5]);
  assert.deepEqual(parseDays("пн, ср, пт").days, [1, 3, 5]);
  assert.deepEqual(parseDays("сб-вс").days, [6, 7]);
  assert.deepEqual(parseDays("пт-пн").days, [1, 5, 6, 7]);
  assert.deepEqual(parsePatrol("будни к 9:00 дом → универ"), { days: [1, 2, 3, 4, 5], time: "09:00", arriveBy: true, from: "дом", to: "универ" });
  assert.deepEqual(parsePatrol("дом → работа в 7:40"), { days: [1, 2, 3, 4, 5], time: "07:40", arriveBy: false, from: "дом", to: "работа" });
  assert.equal(typeof parsePatrol("пн-пт дом → работа"), "string");

  const p: Patrol = { id: "p", days: [1, 2, 3, 4, 5], time: "07:40", arriveBy: false, from: { label: "A", value: "1,1", key: "дом" }, to: { label: "B", value: "2,2", key: "работа" } };
  assert.equal(describePatrol(p), "пн–пт 07:40 · дом → работа");
  // Monday 30.11.2026, 22:00 Berlin → next run Tuesday 07:40 − 50 min = 06:50 Berlin (05:50Z).
  const mondayEvening = new Date("2026-11-30T21:00:00Z").getTime();
  assert.equal(new Date(nextFire(p, mondayEvening)!).toISOString(), "2026-12-01T05:50:00.000Z");
  assert.equal(dueRun(p, mondayEvening), undefined);
  const due = dueRun(p, new Date("2026-12-01T05:51:00Z").getTime())!;
  assert.equal(due.date, "2026-12-01");
  p.lastFired = "2026-12-01";
  assert.equal(dueRun(p, new Date("2026-12-01T05:52:00Z").getTime()), undefined);
  // Friday evening → Monday morning.
  assert.equal(new Date(nextFire(p, new Date("2026-12-04T20:00:00Z").getTime())!).toISOString(), "2026-12-07T05:50:00.000Z");
});

test("obs: only near departures, stats and CSV", () => {
  const st = JSON.parse(coreFx("stoptimes-hbf.json")) as MotisStopTimesResponse;
  const rows = obsFromStopTimes(st.stopTimes, new Date("2026-11-30T19:55:00Z").getTime());
  assert.equal(rows.length, 3);
  assert.equal(rows[0].line, "S5X");
  assert.equal(rows[0].delayS, 60);
  assert.equal(obsFromStopTimes(st.stopTimes, new Date("2026-11-30T23:00:00Z").getTime()).length, 0);

  const many = Array.from({ length: 10 }, (_, i) => ({ ...rows[2], tripId: `t${i}`, sched: `2026-11-${10 + i}T07:00:00Z`, delayS: i * 60 }));
  const [s] = summarize(many);
  assert.deepEqual([s.line, s.n, s.medianMin, s.p90Min, Math.round(s.onTimeShare * 100)], ["11", 10, 4, 8, 20]);
  const text = formatStats(many, [{ stopId: "x", label: "Leipzig, Hauptbahnhof (Tram/Bus)" }], Date.now());
  assert.match(text, /<b>11<\/b>: обычно \+4 мин · 9 из 10 ≤ \+8 · вовремя 20% · n=10/);
  assert.match(toCsv(rows).split("\n")[1], /^20261130_20:18_de-DELFI_3500767179,de-DELFI_de:14713:8098205,Leipzig Hbf,S5X,SUBURBAN,Gößnitz,/);

  assert.match(text, /10 наблюдений за 10 дней/);
  assert.equal(inActiveHours(new Date("2026-11-30T05:00:00Z").getTime()), true); // 06:00 Berlin
  assert.equal(inActiveHours(new Date("2026-11-30T23:00:00Z").getTime()), false); // 00:00 Berlin
  const n = nextSample(new Date("2026-11-30T22:40:00Z").getTime(), new Date("2026-11-30T22:30:00Z").getTime());
  assert.equal(new Date(n).toISOString(), "2026-12-01T04:30:00.000Z"); // 05:30 Berlin
});

test("bot: saved places, «домой» asks where from, location answers it", async () => {
  const h = harness(new Date("2026-11-30T19:00:00Z").getTime());
  await handleUpdate(msg(5, "/start"), h.d);
  await handleUpdate(msg(5, "/place дом Leipzig Hbf"), h.d);
  assert.match(h.sent.at(-1)!.html, /✅ «дом» = Leipzig Hbf/);
  await handleUpdate(msg(5, "/place работа 51.3017,12.3048"), h.d);
  await handleUpdate(msg(5, "домой"), h.d);
  assert.match(h.sent.at(-1)!.html, /Откуда едем в «дом»/);
  assert.equal(h.sent.at(-1)!.kb?.[0][0].callback_data, "gf:работа");
  await handleUpdate({ update_id: 9, message: { message_id: 9, date: 0, chat: { id: 5, type: "private" }, location: { latitude: 51.3, longitude: 12.3 } } }, h.d);
  assert.match(h.sent.at(-1)!.html, /📍 здесь → дом/);
  // Within 30 minutes the location is reused directly.
  await handleUpdate(msg(5, "на работу"), h.d);
  assert.match(h.sent.at(-1)!.html, /📍 здесь → работа/);
  await handleUpdate(msg(5, "работа → дом"), h.d);
  assert.match(h.sent.at(-1)!.html, /<b>работа → дом<\/b>/);
  await handleUpdate(msg(5, "дом до работы"), h.d);
  assert.match(h.sent.at(-1)!.html, /<b>дом → работа<\/b>/);
  await handleUpdate(msg(5, "от дома к работе"), h.d);
  assert.match(h.sent.at(-1)!.html, /<b>дом → работа<\/b>/);
});

test("bot: morning patrol plans, reports, watches and starts collecting data", async () => {
  // Patrol for 21:14 Berlin (the fixture trip), created at 19:00 Berlin on Monday.
  const h = harness(new Date("2026-11-30T18:00:00Z").getTime());
  await handleUpdate(msg(5, "/start"), h.d);
  await handleUpdate(msg(5, "/place дом 51.3017,12.3048"), h.d);
  await handleUpdate(msg(5, "/daily пн-пт 21:14 дом → Leipzig Hbf"), h.d);
  assert.match(h.sent.at(-1)!.html, /Дозор добавлен: пн–пт 21:14 · дом → Leipzig Hbf/);
  assert.match(h.sent.at(-1)!.html, /Первый раз проверю сегодня в 20:24/);
  const fire = h.takeAlarm()!;
  assert.equal(new Date(fire).toISOString(), "2026-11-30T19:24:00.000Z");

  h.setNow(fire + 30_000);
  await tick(h.d);
  const summary = h.sent.find((s) => s.html.includes("☀️ <b>дом"))!;
  assert.match(summary.html, /☀️ <b>дом → Leipzig Hbf<\/b> · 🟢 всё по плану/);
  assert.match(summary.html, /🚶 <b>Выходите через 50 мин<\/b> · в 21:14/);
  assert.equal((await h.d.store.list("watch:")).size, 1);
  const tracked = (await h.d.store.get<{ label: string }[]>("tracked"))!;
  assert.deepEqual(tracked.map((t) => t.label), ["Leipzig, Wasserturmweg", "Leipzig, Schönauer/Ratzelstr.", "Leipzig, Hauptbahnhof (Tram/Bus)"]);
  // The same tick sampled the tracked stops; the patrol does not fire twice.
  assert.equal(await h.d.store.get("lastSample"), fire + 30_000);
  const before = h.sent.length;
  h.setNow(fire + 90_000);
  await tick(h.d);
  assert.ok(!h.sent.slice(before).some((s) => s.html.includes("☀️ <b>дом")));
});

test("bot: /stats and /export", async () => {
  const h = harness(new Date("2026-11-30T19:55:00Z").getTime());
  await handleUpdate(msg(5, "/start"), h.d);
  await handleUpdate(msg(5, "/stats"), h.d);
  assert.match(h.sent.at(-1)!.html, /Пока мало данных/);
  await handleUpdate(msg(5, "Leipzig Hbf"), h.d); // departures also feed the data
  assert.equal(h.obs.rows.size, 3);
  await handleUpdate(msg(5, "/export"), h.d);
  assert.equal(h.docs[0].name, "lotse-delays-2026-11-30.csv");
  assert.equal(h.docs[0].content.split("\n").length, 4);
});

// ---------- transport categories ----------

test("commands: transport filters in messages and patrols", () => {
  assert.deepEqual(parseIntent("Augustusplatz трамваи"), { kind: "departures", stop: "Augustusplatz", include: ["tram"] });
  assert.deepEqual(parseIntent("/dep Hbf без автобусов"), { kind: "departures", stop: "Hbf", exclude: ["bus"] });
  assert.deepEqual(parseIntent("Hbf → Messe только трамвай в 7:45"), { kind: "route", from: "Hbf", to: "Messe", time: "07:45", arriveBy: undefined, tomorrow: undefined, include: ["tram"] });
  assert.deepEqual(parseIntent("домой без автобусов"), { kind: "goto", target: "дом", time: undefined, arriveBy: undefined, tomorrow: undefined, exclude: ["bus"] });
  const p = parsePatrol("пн-пт 7:40 дом → работа только трамваи");
  assert.ok(typeof p !== "string" && p.include?.[0] === "tram" && p.to === "работа");
});

test("bot: departures offer category buttons; a tap edits the message with the filter", async () => {
  const h = harness(new Date("2026-11-30T19:55:00Z").getTime());
  await handleUpdate(msg(5, "/start"), h.d);
  await handleUpdate(msg(5, "Leipzig Hbf"), h.d);
  const first = h.sent.at(-1)!;
  const texts = first.kb!.flat().map((b) => b.text);
  assert.deepEqual(texts, ["🚈 S-Bahn", "🚋 Трамваи", "🚌 Автобусы", "✓ Все"]);
  const tram = first.kb!.flat().find((b) => b.text.includes("Трамваи"))!.callback_data;
  await handleUpdate({ update_id: 3, callback_query: { id: "c", from: { id: 5 }, data: tram, message: { message_id: 77, date: 0, chat: { id: 5, type: "private" } } } }, h.d);
  const edited = h.sent.at(-1)! as any;
  assert.equal(edited.edited, 77);
  assert.match(edited.html, /^🚉 <b>Leipzig Hbf<\/b> · только трамваи/);
  assert.ok(edited.kb.flat().some((b: any) => b.text === "✓ 🚋 Трамваи"));
  assert.equal(new URL(h.urls.at(-1)!).searchParams.get("mode"), "TRAM");
});

test("bot: route with «только трамвай» filters the router and shows category buttons", async () => {
  const h = harness(new Date("2026-11-30T19:00:00Z").getTime());
  await handleUpdate(msg(5, "/start"), h.d);
  await handleUpdate(msg(5, "51.3017,12.3048 → Leipzig Hbf только трамвай"), h.d);
  const plan = new URL(h.urls.find((u) => u.includes("/api/v6/plan"))!);
  assert.equal(plan.searchParams.get("transitModes"), "TRAM");
  const out = h.sent.at(-1)!;
  assert.match(out.html, /· только трамваи/);
  assert.equal(out.kb![0][0].text, "👁 Следить 1");
  assert.deepEqual(out.kb!.slice(1).flat().map((b) => b.text), ["🚆 Поезда", "🚈 S-Bahn", "✓ 🚋 Трамваи", "🚌 Автобусы", "Все"]);
});

import { formatBoard, formatLifts } from "../src/format.js";
import { mapFacilities, type ObResponse } from "../../core/src/db.js";

test("DB board and lifts in style B", () => {
  const res = JSON.parse(coreFx("openboards-synthetic.json")) as ObResponse;
  const b = formatBoard(res, new Date("2026-12-01T06:40:00Z").getTime(), "Deutsche Bahn (CC BY 4.0) · 07:40");
  const lines = b.split("\n");
  assert.equal(lines[0], "🚉 <b>Leipzig Hbf</b> · поезда DB");
  assert.match(b, /⚠️ <i>Bauarbeiten Leipzig–Markkleeberg<\/i>/);
  assert.match(b, /❌ <s>07:58<\/s> · 🚈 <b>S5X<\/b> → Gößnitz <b>отменён<\/b>/);
  assert.match(b, /<b>12 мин<\/b> · 🚆 <b>RE6<\/b> → Chemnitz Hbf 🔴 \+7 · путь <b>14<\/b> 🔀 \(был 12\)  <i>07:52<\/i>/);
  assert.match(b, /<a href="https:\/\/developers.deutschebahn.com\/db-api-marketplace\/apis\/">Deutsche Bahn<\/a> \(CC BY 4.0\) · 07:40/);
  const ok = formatLifts("Leipzig Hbf", mapFacilities([{ equipmentnumber: 1, type: "ELEVATOR", state: "ACTIVE", stationnumber: 1 }]), "DB · 07:40");
  assert.match(ok, /🟢 <b>Всё работает<\/b> · лифтов 1, эскалаторов 0/);
  const bad = formatLifts("Leipzig Hbf", mapFacilities([{ equipmentnumber: 2, type: "ELEVATOR", state: "INACTIVE", stationnumber: 1, description: "zu Gleis 10", operationalResumeDate: "2026-12-03" }]), "DB");
  assert.match(bad, /🔴 <b>Не работают: лифтов 1 из 1, эскалаторов 0 из 0<\/b>\n❌ лифт zu Gleis 10 · обещают к 2026-12-03/);
});

// ---------- «скоро выходить» ----------

test("watch: reminds to get off a few minutes before each stop where you leave the vehicle", () => {
  const itin = planWithTrips().itineraries[0];
  const w = createWatch(itin, 1, "w1", "дом → Messe", "x");
  w.leaveSent = true;
  assert.equal(w.alightLeadMin, 3);
  assert.equal(w.walkAfter, 4);
  // Bus 65: 21:22 → 21:27 Berlin. Before it leaves — nothing.
  assert.ok(!evaluate(w, new Date("2026-11-30T20:20:00Z").getTime()).some((a) => a.html.startsWith("🔔")));
  // 21:24 → three minutes before Schönauer/Ratzelstr., where the change to tram 1 is.
  w.legs[0].between = [{ name: "Leipzig, Weidenweg", time: "2026-11-30T20:25:00Z" }];
  let a = evaluate(w, new Date("2026-11-30T20:24:00Z").getTime()).filter((x) => x.html.startsWith("🔔"));
  assert.equal(
    a[0].html,
    [
      "🔔 <b>Через 3 мин выходить: Schönauer/Ratzelstr.</b>",
      "Осталось остановок: 2.",
      "Дальше пересадка: 🚋 <b>1</b> → Mockau, Post в <b>21:38</b> — идти 5 мин, запас 6 мин.",
    ].join("\n"),
  );
  // Only once.
  assert.equal(evaluate(w, new Date("2026-11-30T20:25:00Z").getTime()).filter((x) => x.html.startsWith("🔔")).length, 0);
  // Last vehicle: tram 16 arrives 22:36 → reminder at 22:33 with the walk to the destination.
  a = evaluate(w, new Date("2026-11-30T21:33:00Z").getTime()).filter((x) => x.html.startsWith("🔔"));
  assert.equal(a[0].html, "🔔 <b>Через 3 мин выходить: Messegelände</b>\nСледующая остановка — ваша.\nДальше пешком 4 мин — и вы на месте.");
});

test("/exit changes how early the bot says «выходить»", async () => {
  const h = harness(new Date("2026-11-30T19:00:00Z").getTime());
  await handleUpdate(msg(5, "/start"), h.d);
  await handleUpdate(msg(5, "/exit"), h.d);
  assert.match(h.sent.at(-1)!.html, /за <b>3 мин<\/b>/);
  await handleUpdate(msg(5, "/exit 5"), h.d);
  assert.match(h.sent.at(-1)!.html, /за <b>5 мин<\/b>/);
  await handleUpdate(msg(5, "51.3017,12.3048 → Leipzig Hbf"), h.d);
  const cbData = h.sent.at(-1)!.kb![0][0].callback_data;
  await handleUpdate(cb(5, cbData), h.d);
  const w = [...(await h.d.store.list<Watch>("watch:")).values()][0];
  assert.equal(w.alightLeadMin, 5);
  assert.deepEqual(parseIntent("выходить за 4 мин"), { kind: "alightLead", minutes: 4 });
});

// ---------- live location ----------

/** A point a fraction f of the way from a to b (straight line is fine at city scale). */
const along = (a: { lat: number; lon: number }, b: { lat: number; lon: number }, f: number) => ({ lat: a.lat + (b.lat - a.lat) * f, lon: a.lon + (b.lon - a.lon) * f });
const T = (iso: string) => new Date(iso).getTime();

test("live location: get-off reminder by distance, not boarded, rode past the stop", () => {
  const itin = planWithTrips().itineraries[0];
  const w = createWatch(itin, 1, "w1", "дом → Messe", "x");
  w.leaveSent = true;
  const tram1 = w.legs[1];
  const from = { lat: tram1.fromLat!, lon: tram1.fromLon! };
  const hbf = { lat: tram1.toLat!, lon: tram1.toLon! };
  assert.ok(hbf.lat > 51.34 && hbf.lon > 12.38, "leg keeps stop coordinates");

  // Tram 1, 21:38 → 22:03 Berlin. At 21:52 the timetable says 11 min left — too early by time,
  // but the phone is already ~800 m from Hauptbahnhof and getting closer → remind now.
  updatePosition(w, { ...along(from, hbf, 0.84), at: T("2026-11-30T20:51:00Z") });
  updatePosition(w, { ...along(from, hbf, 0.87), at: T("2026-11-30T20:52:00Z") });
  let a = evaluateLocation(w, T("2026-11-30T20:52:10Z"));
  assert.equal(a.length, 1);
  assert.match(a[0].html, /^🔔 <b>Через \d мин выходить: Hauptbahnhof<\/b>/);
  assert.match(a[0].html, /До неё около (8|7|9)\d0 м\./);
  assert.match(a[0].html, /Дальше пересадка: 🚋 <b>16<\/b>/);
  // Only once — the timetable reminder later stays quiet too.
  assert.equal(evaluateLocation(w, T("2026-11-30T20:53:00Z")).length, 0);
  assert.equal(evaluate(w, T("2026-11-30T21:00:00Z")).filter((x) => x.html.startsWith("🔔")).length, 0);

  // Fresh GPS far from the stop holds back the timetable reminder for tram 16 (22:17 → 22:36).
  const t16 = w.legs[2];
  const mess = { lat: t16.toLat!, lon: t16.toLon! };
  const hbf16 = { lat: t16.fromLat!, lon: t16.fromLon! };
  updatePosition(w, { ...along(hbf16, mess, 0.3), at: T("2026-11-30T21:32:30Z") });
  assert.equal(evaluate(w, T("2026-11-30T21:33:00Z")).filter((x) => x.html.startsWith("🔔")).length, 0);

  // Rode past Messegelände: after 22:37, 1+ km beyond and moving away fast.
  const beyond = (f: number) => along(hbf16, mess, f);
  updatePosition(w, { ...beyond(1.12), at: T("2026-11-30T21:37:30Z") });
  updatePosition(w, { ...beyond(1.17), at: T("2026-11-30T21:38:30Z") });
  a = evaluateLocation(w, T("2026-11-30T21:38:40Z"));
  assert.equal(a.length, 1);
  assert.match(a[0].html, /^⚠️ <b>Похоже, вы проехали свою остановку: Messegelände<\/b>/);
  assert.equal(a[0].guess, true);
  assert.match(a[0].planB!.fromStopId, /^51\.\d+,12\.\d+$/);
  assert.equal(w.offPlan, true);
  assert.equal(evaluate(w, T("2026-11-30T21:39:00Z")).length, 0, "old plan pauses while off plan");
});

test("live location: still at the stop after the bus left → «не сели», «всё в порядке» resumes", () => {
  const itin = planWithTrips().itineraries[0];
  const w = createWatch(itin, 1, "w1", "дом → Messe", "x");
  w.leaveSent = true;
  const stop = { lat: w.legs[0].fromLat!, lon: w.legs[0].fromLon! };
  // Bus 65 leaves 21:22. The phone stands at Wasserturmweg.
  updatePosition(w, { ...stop, at: T("2026-11-30T20:20:00Z"), acc: 20 });
  assert.equal(evaluateLocation(w, T("2026-11-30T20:23:00Z")).length, 0, "2 min grace without a fresh point");
  const a = evaluateLocation(w, T("2026-11-30T20:25:30Z"));
  assert.equal(a.length, 1);
  assert.match(a[0].html, /^🤔 <b>Похоже, вы не сели: автобус 65<\/b>/i);
  assert.match(a[0].html, /Ничего страшного/);
  assert.equal(a[0].planB?.legIdx, 0);
  // A bad fix (accuracy 400 m) is ignored.
  const w2 = createWatch(itin, 1, "w2", "x", "x");
  updatePosition(w2, { ...stop, at: T("2026-11-30T20:25:00Z"), acc: 400 });
  assert.equal(evaluateLocation(w2, T("2026-11-30T20:25:30Z")).length, 0);
  // «✅ Я еду» → back on the plan, the get-off reminder works again.
  backOnPlan(w, T("2026-11-30T20:26:00Z"));
  assert.equal(w.offPlan, false);
  forgetPosition(w);
  assert.equal(evaluate(w, T("2026-11-30T20:24:00Z")).filter((x) => x.html.startsWith("🔔")).length, 1);
});

const liveLoc = (chat: number, lat: number, lon: number, opts: { edited?: boolean; live?: boolean } = {}) => {
  const m = { message_id: 7, date: 0, chat: { id: chat, type: "private" }, location: { latitude: lat, longitude: lon, ...(opts.live === false ? {} : { live_period: 3600 }), horizontal_accuracy: 15 } };
  return opts.edited ? { update_id: 9, edited_message: m } : { update_id: 9, message: m };
};

test("bot: live location during a watch — note, «не сели» with Plan B, «всё в порядке», stop sharing", async () => {
  const h = harness(T("2026-11-30T19:00:00Z"));
  await handleUpdate(msg(42, "/start"), h.d);
  await handleUpdate(msg(42, "51.3017,12.3048 → Leipzig Hbf"), h.d);
  await handleUpdate(cb(42, "w:id2:0"), h.d);
  const wid = [...(await h.d.store.list<Watch>("watch:")).values()][0].id;

  // Live location starts while the trip runs.
  h.setNow(T("2026-11-30T20:15:00Z"));
  await handleUpdate(liveLoc(42, 51.3017, 12.3048), h.d);
  assert.match(h.sent.at(-1)!.html, /📍 <b>Вижу, где вы\.<\/b>/);
  assert.match(h.sent.at(-1)!.html, /Координаты нигде не сохраняю/);
  const n = h.sent.length;
  // Later points arrive as edits; walking to the stop says nothing.
  h.setNow(T("2026-11-30T20:20:00Z"));
  await handleUpdate(liveLoc(42, 51.30122, 12.31385, { edited: true }), h.d);
  assert.equal(h.sent.length, n);

  // Still at the stop 3 minutes after the bus left.
  h.setNow(T("2026-11-30T20:25:00Z"));
  await handleUpdate(liveLoc(42, 51.30123, 12.31388, { edited: true }), h.d);
  const alert = h.sent.at(-1)!;
  assert.match(alert.html, /🤔 <b>Похоже, вы не сели/);
  assert.match(alert.html, /👉 <b>План Б:<\/b>/);
  const buttons = alert.kb!.flat().map((b) => b.callback_data);
  assert.ok(buttons.some((x) => x.startsWith("sw:")));
  assert.ok(buttons.includes(`ok:${wid}`));
  assert.ok(h.urls.some((u) => u.includes("/api/v6/plan") && u.includes("fromPlace=51.30123%2C12.31388")), "Plan B starts where you are");

  // Wrong guess → resume.
  await handleUpdate(cb(42, `ok:${wid}`), h.d);
  assert.match(h.sent.at(-1)!.html, /значит я ошибся/);
  assert.equal((await h.d.store.get<Watch>(`watch:${wid}`))!.offPlan, false);

  // An edited text is not a command.
  const before = h.sent.length;
  await handleUpdate({ update_id: 10, edited_message: { message_id: 3, date: 0, chat: { id: 42, type: "private" }, text: "/stats" } }, h.d);
  assert.equal(h.sent.length, before);

  // Sharing stopped → coordinates wiped.
  await handleUpdate(liveLoc(42, 51.30123, 12.31388, { edited: true, live: false }), h.d);
  assert.match(h.sent.at(-1)!.html, /координаты стёр/);
  const w = (await h.d.store.get<Watch>(`watch:${wid}`))!;
  assert.equal(w.pos, undefined);
  assert.equal(await h.d.store.get("lastLocation"), undefined);
});

test("bot: live location with no trip offers to plan one", async () => {
  const h = harness(T("2026-11-30T19:00:00Z"));
  await handleUpdate(msg(42, "/start"), h.d);
  await handleUpdate(liveLoc(42, 51.3017, 12.3048), h.d);
  assert.match(h.sent.at(-1)!.html, /Вижу трансляцию геопозиции\. Сейчас я ни за чем не слежу/);
  const n = h.sent.length;
  await handleUpdate(liveLoc(42, 51.3018, 12.3049, { edited: true }), h.d);
  assert.equal(h.sent.length, n, "edits stay silent");
});

test("live location: riding on after a change is not «проехали»", () => {
  const w = createWatch(planWithTrips().itineraries[0], 1, "w1", "x", "x");
  w.leaveSent = true;
  const t1 = w.legs[1];
  const a = { lat: t1.fromLat!, lon: t1.fromLon! };
  const b = { lat: t1.toLat!, lon: t1.toLon! };
  // On tram 1 (left Schönauer 21:38), moving fast away from where bus 65 ended.
  updatePosition(w, { ...along(a, b, 0.1), at: T("2026-11-30T20:40:00Z") });
  updatePosition(w, { ...along(a, b, 0.15), at: T("2026-11-30T20:41:00Z") });
  const a1 = evaluateLocation(w, T("2026-11-30T20:41:10Z"));
  assert.deepEqual(a1.map((x) => x.html.split("\n")[0]), ["✅ <b>Вижу, вы едете: трамвай 1 → Mockau, Post</b>"], "only «on board», no «проехали»");
  assert.equal(w.offPlan, undefined);
});

test("bot: a trip handed over from Lotse Desktop is re-planned and watched", async () => {
  const h = harness(T("2026-11-30T19:00:00Z"));
  await handleUpdate(msg(42, "/start"), h.d);
  // Desktop link: from 51.30170,12.30480 to 51.34460,12.38110, start 21:14 Berlin.
  const minute = T("2026-11-30T20:14:00Z") / 60_000;
  assert.deepEqual(parseIntent(`/start w5130170_1230480_5134460_1238110_${minute}`), { kind: "handoff", from: "51.30170,12.30480", to: "51.34460,12.38110", at: minute * 60_000 });
  await handleUpdate(msg(42, `/start w5130170_1230480_5134460_1238110_${minute}`), h.d);
  const m = h.sent.at(-1)!;
  assert.match(m.html, /👁 <b>Слежу за поездкой с компьютера<\/b> · Поездка с компьютера: 🚌 <b>65<\/b>/);
  assert.match(m.html, /Это та же поездка/);
  const plan = new URL(h.urls.find((u) => u.includes("/api/v6/plan"))!);
  assert.equal(plan.searchParams.get("fromPlace"), "51.30170,12.30480");
  assert.equal((await h.d.store.list("watch:")).size, 1);
  assert.deepEqual(parseIntent("/start"), { kind: "start" });
});

test("bot: OwnTracks — personal link, points only during a watched trip, off", async () => {
  const h = harness(T("2026-11-30T19:00:00Z"));
  h.d.origin = "https://lotse.example.workers.dev";
  await handleUpdate(msg(42, "/start"), h.d);
  await handleUpdate(msg(42, "/owntracks"), h.d);
  const setup = h.sent.at(-1)!.html;
  const token = /owntracks\/([A-Za-z0-9_-]{20,})/.exec(setup)?.[1];
  assert.ok(token, setup);
  assert.match(setup, /<code>https:\/\/lotse\.example\.workers\.dev\/owntracks\//);
  assert.match(setup, /только во время поездки, за которой слежу/);

  const point = (lat: number, lon: number, at: number) => JSON.stringify({ _type: "location", lat, lon, acc: 12, vel: 4, tst: Math.round(at / 1000), tid: "ph" });
  assert.equal(await handleOwnTracks("wrong", point(51.3, 12.3, h.d.now()), h.d), 401);
  const before = h.sent.length;
  assert.equal(await handleOwnTracks(token!, point(51.3017, 12.3048, h.d.now()), h.d), 200);
  assert.equal(h.sent.length, before, "no trip → the point is dropped");
  assert.equal(await h.d.store.get("lastLocation"), undefined);

  // With a watched trip the point is used.
  await handleUpdate(msg(42, "51.3017,12.3048 → Leipzig Hbf"), h.d);
  await handleUpdate(cb(42, "w:id2:0"), h.d);
  h.setNow(T("2026-11-30T20:05:00Z"));
  assert.equal(await handleOwnTracks(token!, point(51.3017, 12.3048, h.d.now()), h.d), 200);
  assert.match(h.sent.at(-1)!.html, /📍 <b>OwnTracks на связи — вижу, где вы\.<\/b>/);
  const w = [...(await h.d.store.list<Watch>("watch:")).values()][0];
  assert.equal(w.pos?.kmh, 4);
  // A point the phone kept offline for 20 minutes is ignored.
  assert.equal(await handleOwnTracks(token!, point(51.31, 12.31, h.d.now() - 20 * 60_000), h.d), 200);
  assert.equal([...(await h.d.store.list<Watch>("watch:")).values()][0].pos?.lat, 51.3017);
  // With OwnTracks on, the leave message does not ask to share location in Telegram.
  h.setNow(T("2026-11-30T20:12:00Z"));
  await tick(h.d);
  const leave = h.sent.find((m) => m.html.includes("Пора идти"))!;
  assert.doesNotMatch(leave.html, /Скрепка/);

  await handleUpdate(msg(42, "/owntracks off"), h.d);
  assert.match(h.sent.at(-1)!.html, /OwnTracks отключён/);
  assert.equal(await handleOwnTracks(token!, point(51.3, 12.3, h.d.now()), h.d), 401);
});

// ---------- the map inside Telegram ----------

/** Signs initData the way Telegram does, to test the check. */
async function signInitData(fields: Record<string, string>, botToken: string): Promise<string> {
  const enc = new TextEncoder();
  const key = async (k: ArrayBuffer | Uint8Array) => crypto.subtle.importKey("raw", k, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const secret = await crypto.subtle.sign("HMAC", await key(enc.encode("WebAppData")), enc.encode(botToken));
  const dcs = Object.entries(fields).map(([k, v]) => `${k}=${v}`).sort().join("\n");
  const hash = [...new Uint8Array(await crypto.subtle.sign("HMAC", await key(secret), enc.encode(dcs)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  return new URLSearchParams({ ...fields, hash }).toString();
}

test("map: Telegram's signature is checked; old or forged data is refused", async () => {
  const now = T("2026-12-01T10:00:00Z");
  const fields = { auth_date: String(now / 1000 - 60), query_id: "AAH", user: JSON.stringify({ id: 42, first_name: "Owner" }) };
  const good = await signInitData(fields, "123:ABC");
  assert.equal(await checkInitData(good, "123:ABC", now), 42);
  assert.equal(await checkInitData(good, "123:XYZ", now), undefined, "another bot's token");
  assert.equal(await checkInitData(good.replace("first_name%22%3A%22Owner", "first_name%22%3A%22Eve"), "123:ABC", now), undefined, "changed data");
  assert.equal(await checkInitData(good, "123:ABC", now + 2 * 86_400_000), undefined, "older than a day");
  assert.equal(await checkInitData("", "123:ABC", now), undefined);
});

test("map: state with the trip, vehicle and places; tap → route in the chat; save and delete a place", async () => {
  const h = harness(T("2026-11-30T19:00:00Z"));
  await handleUpdate(msg(42, "/start"), h.d);
  await handleUpdate(msg(42, "дом = 51.3017,12.3048"), h.d);
  const hooks = { routeAndSend: routeFromMap };
  assert.deepEqual((await handleApp(7, { op: "state" }, h.d, hooks))[0], 403, "only the owner");

  // Watch a trip; at 21:25 Berlin bus 65 is on its way.
  await handleUpdate(msg(42, "дом → Leipzig Hbf"), h.d);
  await handleUpdate(cb(42, "w:id2:0"), h.d);
  h.setNow(T("2026-11-30T20:25:00Z"));
  const [st, state] = (await handleApp(42, { op: "state" }, h.d, hooks)) as [number, any];
  assert.equal(st, 200);
  assert.deepEqual(state.places.map((p: any) => p.key), ["дом"]);
  assert.equal(state.trips.length, 1);
  const legs = state.trips[0].legs;
  assert.deepEqual(legs.map((l: any) => l.line), ["65", "1", "16"]);
  assert.ok(legs[0].shape.length >= 2 && legs[0].stops.length >= 2);
  assert.ok(legs[0].vehicle, "bus 65 is on the map");
  assert.equal(legs[1].vehicle, undefined, "tram 1 has not left yet");

  // Tap a point → its name and the nearest stop.
  const [, near] = (await handleApp(42, { op: "near", lat: 51.343, lon: 12.377 }, h.d, hooks)) as [number, any];
  assert.deepEqual(near, { name: "Brühl 1", stop: { name: "Leipzig, Hauptbahnhof", lat: 51.3446, lon: 12.3811 } });
  // «Маршрут сюда» from home → the usual route message in the chat.
  const before = h.sent.length;
  const [ps] = await handleApp(42, { op: "plan", to: { lat: 51.343, lon: 12.377, label: "Brühl 1" }, from: { key: "дом" } }, h.d, hooks);
  assert.equal(ps, 200);
  assert.equal(h.sent.length, before + 1);
  assert.match(h.sent.at(-1)!.html, /дом → Brühl 1/);
  const plan = new URL(h.urls.filter((u) => u.includes("/api/v6/plan")).at(-1)!);
  assert.equal(plan.searchParams.get("toPlace"), "51.343000,12.377000");
  assert.equal(plan.searchParams.get("fromPlace"), "51.3017,12.3048");
  assert.equal((await handleApp(42, { op: "plan", to: { lat: 51.343, lon: 12.377 } }, h.d, hooks))[0], 400, "no start point");

  // Save the point as «спорт», then delete it.
  assert.equal((await handleApp(42, { op: "save", key: " Спорт ", lat: 51.33, lon: 12.36, label: "Arena" }, h.d, hooks))[0], 200);
  assert.match(h.sent.at(-1)!.html, /⭐ Сохранил «<b>спорт<\/b>» с карты/);
  assert.deepEqual(((await handleApp(42, { op: "state" }, h.d, hooks))[1] as any).places.map((p: any) => p.key).sort(), ["дом", "спорт"]);
  assert.equal((await handleApp(42, { op: "delete", key: "спорт" }, h.d, hooks))[0], 200);
  assert.equal((await handleApp(42, { op: "delete", key: "спорт" }, h.d, hooks))[0], 404);
});

test("map: /map opens the map; the watch message has «🗺 На карте»", async () => {
  const h = harness(T("2026-11-30T19:00:00Z"));
  h.d.origin = "https://lotse.example.workers.dev";
  await handleUpdate(msg(42, "/start"), h.d);
  await handleUpdate(msg(42, "/map"), h.d);
  assert.deepEqual(h.sent.at(-1)!.kb, [[{ text: "🗺 Открыть карту", web_app: { url: "https://lotse.example.workers.dev/app" } }]]);
  await handleUpdate(msg(42, "51.3017,12.3048 → Leipzig Hbf"), h.d);
  await handleUpdate(cb(42, "w:id2:0"), h.d);
  assert.deepEqual(h.sent.at(-1)!.kb![0][1], { text: "🗺 На карте", web_app: { url: "https://lotse.example.workers.dev/app" } });
});
