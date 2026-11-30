import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadConfig } from "../../core/src/config.js";
import { setFetch } from "../../core/src/http.js";
import { Transitous, type MotisItinerary, type MotisPlanResponse } from "../../core/src/transitous.js";
import { handleUpdate, tick, type Deps, type Store } from "../src/bot.js";
import { parseIntent } from "../src/commands.js";
import { formatRoute, when } from "../src/format.js";
import { createWatch, evaluate, applyTrip, nextCheck, type Watch } from "../src/watch.js";
import { mapItinerary } from "../../core/src/transitous.js";
import type { Keyboard } from "../src/telegram.js";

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

test("route message shows delays and escapes HTML", () => {
  const p = JSON.parse(coreFx("plan-delayed-tram.json")) as MotisPlanResponse;
  const now = new Date("2026-11-30T20:00:00Z");
  const msg = formatRoute("Leipzig Hbf", "Leipzig, Connewitzer <Kreuz>", p.itineraries.map((i) => mapItinerary(i, now)), "Transitous");
  assert.match(msg, /21:04 → 21:25 · 21 мин · без пересадок/);
  assert.match(msg, /🚋 <b>11<\/b> Markkleeberg-Ost/);
  assert.match(msg, /21:09 <b>\(\+1\)<\/b> Hauptbahnhof → 21:22 <b>\(\+1\)<\/b> Connewitzer Kreuz/);
  assert.match(msg, /Connewitzer &lt;Kreuz&gt;/);
  assert.equal(when({ planned: "21:30" }, true), "<s>21:30</s>");
});

test("night: options hours after the best one are dropped", async () => {
  const { nearOptions } = await import("../src/bot.js");
  const mk = (start: string) => ({ duration: 1, startTime: start, endTime: start, transfers: 0, legs: [] });
  const kept = nearOptions([mk("2026-11-30T21:45:00Z"), mk("2026-11-30T21:45:00Z"), mk("2026-12-01T03:45:00Z")]);
  assert.equal(kept.length, 2);
  assert.equal(nearOptions([mk("2026-12-01T03:45:00Z")]).length, 1);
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
  assert.match(alerts[0].html, /Пора выходить: <b>65<\/b>.*21:22.*идти 8 мин/);

  // Tram 1 now 3 min late and moved to another track.
  applyTrip(w, 1, tripAnswer(itin, "trip-2", 3, { track: "2" }));
  w.legs[1].notifiedTrack = "1";
  alerts = evaluate(w, new Date("2026-11-30T20:15:00Z").getTime());
  assert.equal(alerts.length, 2);
  assert.match(alerts[0].html, /⏱ <b>1<\/b>.*теперь в <b>21:41<\/b> \(на 3 мин позже; к расписанию \+3\)/);
  assert.match(alerts[1].html, /путь изменён <b>1 → 2<\/b>/);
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
  const risk = alerts.find((a) => a.html.includes("под угрозой"))!;
  assert.ok(risk, JSON.stringify(alerts));
  assert.match(risk.html, /Запас: <b>0 мин<\/b>/);
  assert.equal(risk.altFromLeg, 2);
  applyTrip(w, 1, tripAnswer(itin, "trip-2", 2));
  alerts = evaluate(w, new Date("2026-11-30T20:41:00Z").getTime());
  assert.ok(alerts.some((a) => a.html.includes("снова успевает")));

  applyTrip(w, 2, tripAnswer(itin, "trip-3", 0, { cancelled: true }));
  alerts = evaluate(w, new Date("2026-11-30T20:42:00Z").getTime());
  const canc = alerts.find((a) => a.html.includes("отменён"))!;
  assert.match(canc.html, /❌ <b>16<\/b> → Messegelände в 22:17 с Hauptbahnhof <b>отменён<\/b>/);
  assert.equal(canc.altFromLeg, 2);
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

function harness(now: number) {
  const sent: { chat: number; html: string; kb?: Keyboard }[] = [];
  const answers: string[] = [];
  let alarm: number | undefined;
  let clock = now;
  let ids = 0;
  const plan = planWithTrips();
  const tripShift: Record<string, number> = {};
  setFetch(async (url) => {
    const u = new URL(url);
    if (u.pathname === "/api/v1/geocode") return new Response(coreFx("geocode-hbf.json"));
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
      answer: async (_id, text) => void answers.push(text ?? ""),
      typing: async () => undefined,
    },
    tr: new Transitous(cfg),
    cfg,
    store: new MemStore(),
    now: () => clock,
    newId: () => `id${++ids}`,
    setAlarm: async (at) => {
      if (alarm === undefined || at < alarm) alarm = at;
    },
  };
  return {
    d,
    sent,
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
  assert.equal(route.kb?.[0][0].callback_data, "w:id1:0");

  await handleUpdate(cb(42, "w:id1:0"), h.d);
  assert.equal(h.answers.at(-1), "Слежу 👁");
  assert.match(h.sent.at(-1)!.html, /👁 Слежу: .*<b>65<\/b>/);
  assert.match(h.sent.at(-1)!.html, /Начну проверять в 20:29/);
  // First tick 45 min before the 21:14 start.
  assert.equal(h.takeAlarm(), new Date("2026-11-30T19:29:00Z").getTime());

  // 21:12 Berlin: time to leave.
  h.setNow(new Date("2026-11-30T20:12:00Z").getTime());
  await tick(h.d);
  assert.match(h.sent.at(-1)!.html, /Пора выходить/);
  assert.equal(h.takeAlarm(), new Date("2026-11-30T20:13:00Z").getTime());

  // Tram 1 picks up 9 minutes of delay → the change at Hbf is at risk.
  h.tripShift["trip-2"] = 9;
  h.setNow(new Date("2026-11-30T20:30:00Z").getTime());
  const before = h.sent.length;
  await tick(h.d);
  const fresh = h.sent.slice(before).map((s) => s.html).join("\n");
  assert.match(fresh, /теперь в <b>21:47<\/b>/);
  assert.match(fresh, /под угрозой/);
  const risky = h.sent.slice(before).find((s) => s.html.includes("под угрозой"))!;
  assert.equal(risky.kb?.[0][0].callback_data, "alt:id2:2");

  // Asking for an alternative re-plans from the transfer stop.
  await handleUpdate(cb(42, "alt:id2:2"), h.d);
  assert.match(h.sent.at(-1)!.html, /Hauptbahnhof/);

  // After arrival (+5 min) the watch ends and asks how it went.
  h.setNow(new Date("2026-11-30T21:50:00Z").getTime());
  await tick(h.d);
  assert.match(h.sent.at(-1)!.html, /🏁 Поездка/);
  assert.equal((await h.d.store.list("watch:")).size, 0);
  await handleUpdate(cb(42, "done:id2:ok"), h.d);
  assert.equal(((await h.d.store.get("trip:id2")) as { result: string }).result, "ok");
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
  assert.match(h.sent.at(-1)!.html, /🚆 <b>S5X<\/b> → Gößnitz/);
});
