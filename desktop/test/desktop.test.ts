import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { MotisItinerary, MotisPlanResponse } from "../../core/src/transitous.js";
import { parseQuery, type SavedPlace } from "../src/query.js";
import { alerts, due, findPlanB, handoffPayload, journalEntry, leaveAt, newTrip, phase, plain, refresh, switchTo } from "../src/trip.js";
import { Lotse, LotseError, olderThan } from "../src/lotse.js";
import { controllerPrompt, unknownTimes } from "../src/ai.js";
import { ago, countdown, delayClass, delayText } from "../src/fmt.js";
import { effectiveKmh, DEFAULT_PROFILE, stats } from "../src/store.js";
import { leaveTime } from "../../cloud/src/format.js";

const fx = (n: string) => readFileSync(new URL(`../../core/test/fixtures/${n}`, import.meta.url), "utf8");
const T = (iso: string) => new Date(iso).getTime();

/** The recorded two-change trip (bus 65 21:22, tram 1 21:38, tram 16 22:17 Berlin) with trip ids. */
function itin(): MotisItinerary {
  const p = JSON.parse(fx("plan-two-changes.json")) as MotisPlanResponse;
  let n = 0;
  for (const l of p.itineraries[0].legs) if (l.mode !== "WALK") l.tripId = `trip-${++n}`;
  return p.itineraries[0];
}

/** A fake Lotse Core: /trip answers shifted by `shift[tripId]` minutes. */
function fakeLotse(shift: Record<string, number> = {}, opts: { cancel?: string; fail?: boolean } = {}) {
  const base = itin();
  const calls: { tool: string; input: any }[] = [];
  const mcp = {
    async callTool(_server: string, tool: string, input: any) {
      calls.push({ tool, input });
      if (opts.fail) throw { code: "server_unavailable", message: "down" };
      if (tool === "trip_status") {
        const leg = structuredClone(base.legs.find((l) => l.tripId === input.trip_id)!);
        const sh = (iso?: string) => (iso ? new Date(new Date(iso).getTime() + (shift[input.trip_id] ?? 0) * 60000).toISOString() : iso);
        leg.from.departure = sh(leg.from.departure ?? leg.startTime);
        leg.to.arrival = sh(leg.to.arrival ?? leg.endTime);
        if (opts.cancel === input.trip_id) leg.cancelled = true;
        return { payload: { line: leg.routeShortName, checked_at: "21:00", source: "Transitous", raw_trip: { ...base, legs: [leg] } } };
      }
      if (tool === "plan_trip") {
        return { payload: { from: { understood_as: "x" }, to: { understood_as: "y" }, searched_for: "сейчас", options: [], raw_itineraries: [itin()], source: "Transitous", fetched_at: "21:40" } };
      }
      if (tool === "lotse_about") return { payload: { version: "0.3.0", settings: {} } };
      throw { code: "tool_error", message: "nope", result: { content: [{ type: "text", text: "Unknown tool" }] } };
    },
  };
  return { lotse: new Lotse(mcp), calls };
}

const META = { title: "дом → Hbf", fromValue: "51.3017,12.3048", fromLabel: "дом", toValue: "Leipzig Hbf", toLabel: "Leipzig Hbf", fromLat: 51.3017, fromLon: 12.3048, toLat: 51.3446, toLon: 12.3811 };

// ---------- the search box ----------

test("query: the bot's language, a bare name means from home", () => {
  const places: SavedPlace[] = [{ key: "дом", label: "Karl-Liebknecht-Str. 12", lat: 51.3247, lon: 12.3721 }, { key: "работа", label: "Messe", lat: 51.397, lon: 12.395 }];
  const now = new Date("2026-12-01T07:00:00Z");
  let r = parseQuery("Messe", places, now);
  assert.ok(r.ok);
  if (r.ok) assert.deepEqual([r.q.from, r.q.fromLabel, r.q.to], ["51.324700,12.372100", "дом", "Messe"]);
  r = parseQuery("на работу к 9:00", places, now);
  assert.ok(r.ok && r.q.arriveBy && r.q.to === "51.397000,12.395000" && r.q.time === "2026-12-01T08:00:00.000Z");
  r = parseQuery("Hbf → Connewitzer Kreuz завтра в 7:40 только трамваи", places, now);
  assert.ok(r.ok && r.q.from === "Hbf" && r.q.to === "Connewitzer Kreuz" && r.q.time === "2026-12-02T06:40:00.000Z" && r.q.include?.[0] === "tram");
  r = parseQuery("Messe в 9:15", places, now);
  assert.ok(r.ok && r.q.time === "2026-12-01T08:15:00.000Z" && !r.q.arriveBy);
  r = parseQuery("Messe", [], now);
  assert.ok(!r.ok && /дом/.test(r.error));
  r = parseQuery("домой", places, now);
  assert.ok(!r.ok, "from home to home");
});

// ---------- the trip ----------

test("trip: leave time = walk + 2 min before the bus, phases, the same as the route message", () => {
  const it = itin();
  const t = newTrip(it, META, "t1", T("2026-11-30T19:00:00Z"));
  // Bus 65 leaves 21:22 Berlin (20:22Z), 8 min walk → leave 21:12.
  assert.equal(new Date(leaveAt(t)).toISOString(), "2026-11-30T20:12:00.000Z");
  assert.equal(leaveTime(it), "2026-11-30T20:12:00.000Z", "route card and countdown agree");
  assert.equal(phase(t, T("2026-11-30T20:00:00Z")), "before");
  assert.equal(phase(t, T("2026-11-30T20:15:00Z")), "go");
  assert.equal(phase(t, T("2026-11-30T20:40:00Z")), "riding");
  assert.equal(phase(t, T("2026-11-30T21:41:00Z")), "arrived");
  assert.equal(phase(t, T("2026-11-30T21:50:00Z")), "over");
  assert.equal(due(t, T("2026-11-30T19:20:00Z")), false);
  assert.equal(due(t, T("2026-11-30T19:30:00Z")), true, "45 min before");
});

test("trip: live refresh, heads-up 5 min before leaving, the bot's alerts, Plan B", async () => {
  const { lotse, calls } = fakeLotse({ "trip-1": 4 });
  const t = newTrip(itin(), META, "t1", T("2026-11-30T19:00:00Z"));
  await refresh(t, lotse, T("2026-11-30T20:05:00Z"));
  assert.deepEqual(calls.map((c) => c.input.trip_id), ["trip-1", "trip-2", "trip-3"]);
  assert.equal(new Date(leaveAt(t)).toISOString(), "2026-11-30T20:16:00.000Z", "leave moves with the delay");
  let a = alerts(t, T("2026-11-30T20:05:00Z"), 5);
  assert.match(a[0].html, /^🔴 <b>Автобус 65 опаздывает на 4 мин<\/b>/);
  assert.match(a[0].html, /👉 <b>Выходите в 21:16<\/b> вместо 21:12 — можно не спешить/);
  a = alerts(t, T("2026-11-30T20:11:00Z"), 5);
  assert.equal(a.length, 1);
  assert.match(a[0].html, /^⏰ <b>Через 5 мин выходить<\/b> — в <b>21:16<\/b>/);
  assert.equal(alerts(t, T("2026-11-30T20:12:00Z"), 5).length, 0, "only once");
  a = alerts(t, T("2026-11-30T20:16:00Z"), 5);
  assert.match(a[0].html, /^🚶 <b>Пора идти на остановку<\/b>/);

  // Cancelled tram 16 → the alert asks for Plan B, which is found from the stop.
  const c = fakeLotse({}, { cancel: "trip-3" });
  const t2 = newTrip(itin(), META, "t2", T("2026-11-30T19:00:00Z"));
  t2.watch.leaveSent = true;
  await refresh(t2, c.lotse, T("2026-11-30T21:00:00Z"));
  const cancel = alerts(t2, T("2026-11-30T21:00:00Z"), 5).find((x) => x.planB)!;
  assert.match(cancel.html, /❌ <b>Трамвай 16 в 22:17 отменён<\/b>/);
  const offer = await findPlanB(t2, cancel.planB!, c.lotse, { walking_speed_kmh: 5 }, T("2026-11-30T21:00:00Z"));
  assert.match(offer!.html, /^👉 <b>План Б:<\/b> 🚌 <b>65/);
  assert.equal(c.calls.at(-1)!.input.to, "Leipzig Hbf");
  const t3 = switchTo(t2, offer!.itinerary, T("2026-11-30T21:01:00Z"));
  assert.equal(t3.promisedArr, t2.promisedArr, "the journal keeps the first promise");
  assert.match(t3.feed[0].html, /Плану Б/);
});

test("trip: a failed refresh keeps the last data and says so", async () => {
  const { lotse } = fakeLotse({}, { fail: true });
  const t = newTrip(itin(), META, "t1", T("2026-11-30T19:00:00Z"));
  await refresh(t, lotse, T("2026-11-30T20:05:00Z"));
  assert.match(t.stale!, /не отвечает/);
  assert.equal(t.checkedAt, T("2026-11-30T20:05:00Z"));
});

test("trip: journal entry, Telegram hand-off, plain text", () => {
  const t = newTrip(itin(), META, "t9", T("2026-11-30T19:00:00Z"));
  t.watch.legs[2].arr = "2026-11-30T21:40:00Z";
  const e = journalEntry(t);
  assert.equal(e.arrDelayMin, 4);
  assert.deepEqual(e.lines, ["65", "1", "16"]);
  assert.equal(e.changes, 2);
  const p = handoffPayload(t)!;
  assert.match(p, /^w5130170_1230480_5134460_1238110_\d{8}$/);
  assert.ok(p.length <= 64);
  assert.equal(handoffPayload({ ...t, meta: { ...META, toLat: undefined } }), undefined);
  assert.equal(plain("🔔 <b>Через 3 мин</b>\nДальше: <i>Hbf</i> &amp; Messe &lt;3"), "🔔 Через 3 мин\nДальше: Hbf & Messe <3");
});

// ---------- data layer ----------

test("lotse: errors become plain advice; old Core is detected", async () => {
  await assert.rejects(new Lotse(null).about(), (e: LotseError) => e.kind === "no_host");
  const failing = (code: string, extra: object = {}) => new Lotse({ callTool: async () => Promise.reject({ code, message: "x", ...extra }) });
  await assert.rejects(failing("server_not_connected").about(), (e: LotseError) => e.kind === "no_host" && /расширение Lotse/.test(e.message));
  await assert.rejects(failing("not_in_manifest").about(), (e: LotseError) => e.kind === "not_allowed");
  await assert.rejects(failing("tool_error", { result: { content: [{ type: "text", text: "Не нашёл координаты" }] } }).about(), (e: LotseError) => e.kind === "tool" && e.message === "Не нашёл координаты");
  const old = new Lotse({ callTool: async () => ({ payload: { options: [], source: "T", fetched_at: "1" } }) });
  await assert.rejects(old.plan({ from: "a", to: "b" }), (e: LotseError) => e.kind === "old_core");
  assert.equal(olderThan("0.2.0"), true);
  assert.equal(olderThan("0.3.0"), false);
  assert.equal(olderThan("1.0.0"), false);
  // The plan call asks for raw itineraries and drops empty filters.
  const { lotse, calls } = fakeLotse();
  await lotse.plan({ from: "a", to: "b", only: [] });
  assert.deepEqual(calls[0].input, { from: "a", to: "b", raw: true, max_results: 3 });
});

// ---------- AI and formatting ----------

test("ai: times not in the data are caught; the prompt carries the data", () => {
  const data = { option: { depart: "21:14", arrive: "22:40", legs: [{ departure: { expected: "21:22" } }] } };
  assert.deepEqual(unknownTimes("✅ Надёжно: автобус в 21:22, прибытие 22:40.", data), []);
  assert.deepEqual(unknownTimes("Выходите в 21:05, автобус в 21:22 и в 9.30", data), ["21:05", "09:30"]);
  const p = controllerPrompt({ depart: "21:14", arrive: "22:40", duration_min: 86, changes: 2, realtime_coverage: "full", tightest_transfer_min: 6, legs: [] }, { from: "a", to: "b", walkKmh: 5, now: "21:00", source: "Transitous" });
  assert.match(p, /"tightest_transfer_min":6/);
  assert.match(p, /«✅ Надёжно»/);
});

test("fmt and stats", () => {
  const now = T("2026-12-01T07:00:00Z");
  assert.deepEqual(countdown(9 * 60_000 + 45_000, 0, now), { text: "10", unit: "мин", far: false });
  assert.deepEqual(countdown(105_000, 0, now), { text: "1:45", unit: "", far: false });
  assert.deepEqual(countdown(65 * 60_000, 0, now), { text: "1 ч 05", unit: "", far: false });
  assert.equal(countdown(5 * 3600_000, T("2026-12-01T12:00:00Z"), now).text, "13:00");
  assert.equal(countdown(-5, 0, now).text, "0:00");
  assert.deepEqual([delayClass(undefined), delayClass(0), delayClass(2), delayClass(5), delayClass(1, true)], ["", "ok", "warn", "bad", "x"]);
  assert.equal(delayText(-2), "на 2 мин раньше");
  assert.equal(ago(42_000), "42 с назад");
  assert.equal(effectiveKmh({ ...DEFAULT_PROFILE, luggage: true }), 4);
  const s = stats([
    { outcome: "ok", arrDelayMin: 2 } as any,
    { outcome: "miss", arrDelayMin: 6 } as any,
    { arrDelayMin: -1 } as any,
  ]);
  assert.deepEqual(s, { trips: 3, answered: 2, ok: 1, avgDelay: 2.3, gate: 1 });
});
