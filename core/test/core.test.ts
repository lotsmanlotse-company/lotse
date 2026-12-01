import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadConfig } from "../src/config.js";
import { mapBoard, mapFacilities, boardRequest, type ObResponse } from "../src/db.js";
import { parseCoords, looksLikeStopId, distanceM } from "../src/places.js";
import { berlinOffsetMinutes, clock, clockWithDay, delayMinutes, parseUserTime } from "../src/time.js";
import { evaFromStopId, mapItinerary, mapStopTime, Transitous, type MotisPlanResponse, type MotisStopTimesResponse } from "../src/transitous.js";

const fx = <T>(name: string): T => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8")) as T;
const NOW = new Date("2026-11-30T20:00:00Z");

test("time: Berlin clock, offsets across DST, delays", () => {
  assert.equal(clock("2026-11-30T20:09:00Z"), "21:09");
  assert.equal(berlinOffsetMinutes(new Date("2026-01-15T12:00:00Z")), 60);
  assert.equal(berlinOffsetMinutes(new Date("2026-07-15T12:00:00Z")), 120);
  assert.equal(delayMinutes("2026-11-30T20:09:00Z", "2026-11-30T20:08:00Z"), 1);
  assert.equal(delayMinutes(undefined, "2026-11-30T20:08:00Z"), undefined);
});

test("time: other days get a short Russian weekday", () => {
  assert.equal(clockWithDay("2026-12-01T03:45:00Z", NOW), "вт 01.12 04:45");
  assert.equal(clockWithDay("2026-11-30T21:45:00Z", NOW), "22:45");
});

test("time: parses user times as Berlin local", () => {
  assert.equal(parseUserTime("2026-12-01 07:45")!.toISOString(), "2026-12-01T06:45:00.000Z");
  assert.equal(parseUserTime("2026-07-01T07:45")!.toISOString(), "2026-07-01T05:45:00.000Z");
  assert.equal(parseUserTime("2026-12-01T07:45:00+01:00")!.toISOString(), "2026-12-01T06:45:00.000Z");
  assert.equal(parseUserTime("08:30", NOW)!.toISOString(), "2026-11-30T07:30:00.000Z");
  assert.equal(parseUserTime(""), undefined);
  assert.throws(() => parseUserTime("завтра утром"));
  assert.throws(() => parseUserTime("25:00"));
});

test("places: coordinates, stop ids, distance", () => {
  assert.deepEqual(parseCoords("51.3458, 12.3822"), { lat: 51.3458, lon: 12.3822 });
  assert.equal(parseCoords("Leipzig Hbf"), undefined);
  assert.ok(looksLikeStopId("de-DELFI_de:14713:13000::02"));
  assert.ok(!looksLikeStopId("Karl-Liebknecht-Str. 12"));
  const d = distanceM({ lat: 51.3437, lon: 12.380932 }, { lat: 51.345695, lon: 12.380428 });
  assert.ok(d > 200 && d < 250, `distance ${d}`);
});

test("eva: extracted only from rail station ids", () => {
  assert.equal(evaFromStopId("at-Railway-Current-Reference-Data-2026_de:14713:8010205:4:13"), "8010205");
  assert.equal(evaFromStopId("de-DELFI_de:14713:8098205"), "8098205");
  assert.equal(evaFromStopId("de-DELFI_de:14713:13000::02"), undefined);
  assert.equal(evaFromStopId(undefined), undefined);
});

test("plan: delayed tram shows planned vs expected and platform", () => {
  const res = fx<MotisPlanResponse>("plan-delayed-tram.json");
  const it = mapItinerary(res.itineraries[0], NOW);
  assert.equal(it.depart, "21:04");
  assert.equal(it.arrive, "21:25");
  assert.equal(it.duration_min, 21);
  assert.equal(it.changes, 0);
  assert.equal(it.realtime_coverage, "full");
  assert.equal(it.transfers, undefined);
  const tram = it.legs[1] as Record<string, any>;
  assert.equal(tram.line, "11");
  assert.deepEqual(tram.departure, { planned: "21:08", expected: "21:09", delay_min: 1 });
  assert.equal(tram.to_platform, "Steig 02");
  assert.equal(tram.stops_between, 2);
  const walk = it.legs[0] as Record<string, any>;
  assert.equal(walk.from, "старт");
  assert.equal(walk.meters, 332);
});

test("plan: slack at each change subtracts the walk in between", () => {
  const res = fx<MotisPlanResponse>("plan-two-changes.json");
  const it = mapItinerary(res.itineraries[0], NOW);
  assert.equal(it.changes, 2);
  assert.deepEqual(it.transfers, [
    { at: "Leipzig, Schönauer/Ratzelstr.", slack_min: 6 },
    { at: "Leipzig, Hauptbahnhof (Tram/Bus)", slack_min: 9 },
  ]);
  assert.equal(it.tightest_transfer_min, 6);
  assert.deepEqual(
    it.legs.filter((l: any) => l.line).map((l: any) => l.line),
    ["65", "1", "16"],
  );
});

test("stoptimes: maps line, direction, delay", () => {
  const res = fx<MotisStopTimesResponse>("stoptimes-hbf.json");
  const rows = res.stopTimes.map((s) => mapStopTime(s, NOW));
  assert.equal(rows[0].line, "S5X");
  assert.equal(rows[0].direction, "Gößnitz");
  assert.deepEqual(rows[0].time, { planned: "20:58", expected: "20:59", delay_min: 1 });
  assert.equal(rows[2].mode, "TRAM");
  assert.equal(rows[2].cancelled, undefined);
});

test("transitous: URLs carry walking speed, buffer and step-free profile", () => {
  const t = new Transitous(loadConfig({}));
  const u = new URL(t.planUrl({ from: "51.3,12.3", to: "de-DELFI_de:14713:13000::02", walkingSpeedKmh: 6, transferBufferMin: 2, stepFree: true, maxResults: 3, arriveBy: true, time: new Date("2026-12-01T06:45:00Z") }));
  assert.equal(u.pathname, "/api/v6/plan");
  assert.equal(u.searchParams.get("pedestrianSpeed"), "1.67");
  assert.equal(u.searchParams.get("additionalTransferTime"), "2");
  assert.equal(u.searchParams.get("pedestrianProfile"), "WHEELCHAIR");
  assert.equal(u.searchParams.get("arriveBy"), "true");
  assert.equal(u.searchParams.get("time"), "2026-12-01T06:45:00.000Z");
  assert.equal(u.searchParams.get("toPlace"), "de-DELFI_de:14713:13000::02");
});

test("config: defaults, clamping, empty placeholders", () => {
  const c = loadConfig({ LOTSE_WALKING_SPEED_KMH: "5,5", LOTSE_DB_API_KEY: "${user_config.db_api_key}", LOTSE_TRANSFER_BUFFER_MIN: "99" });
  assert.equal(c.walkingSpeedKmh, 5.5);
  assert.equal(c.dbApiKey, undefined);
  assert.equal(c.transferBufferMin, 15);
  assert.match(c.userAgent, /^Lotse\/\d+\.\d+\.\d+ \(\+https:\/\/github\.com\//);
});

test("openboards: request shape and board mapping (synthetic fixture)", () => {
  const body = boardRequest("8010205", new Date("2026-12-01T06:40:00Z"), 60);
  assert.deepEqual(body.stopPlaceOrStation, { evaNumbers: ["8010205"] });
  assert.equal(body.timeWindow.timeEnd, "2026-12-01T07:40:00.000Z");
  const b = mapBoard(fx<ObResponse>("openboards-synthetic.json"), new Date("2026-12-01T06:00:00Z"));
  assert.equal(b.station, "Leipzig Hbf");
  assert.equal(b.stada, "3631");
  assert.deepEqual(b.station_messages, ["Bauarbeiten Leipzig–Markkleeberg"]);
  const [s, re, ice] = b.departures;
  assert.equal(re.train, "RE6");
  assert.equal(re.destination, "Chemnitz Hbf");
  assert.deepEqual(re.time, { planned: "07:45", expected: "07:52", delay_min: 7, source: "PREVIEW" });
  assert.equal(re.platform_changed, "12 → 14");
  assert.deepEqual(re.messages, ["Verspätung eines vorausfahrenden Zuges"]);
  assert.equal(s.train, "S5X");
  assert.equal(s.cancelled, true);
  assert.equal(s.time.expected, undefined);
  assert.equal(ice.train, "ICE 1601");
  assert.equal(ice.platform_changed, undefined);
});

test("fasta: broken elevators come first", () => {
  const m = mapFacilities([
    { equipmentnumber: 1, type: "ESCALATOR", state: "ACTIVE", stationnumber: 3631, description: "zu Gleis 1" },
    { equipmentnumber: 2, type: "ELEVATOR", state: "INACTIVE", stationnumber: 3631, description: "zu Gleis 10/11", stateExplanation: "under maintenance", operationalResumeDate: "2026-12-03" },
    { equipmentnumber: 3, type: "ELEVATOR", state: "ACTIVE", stationnumber: 3631, description: "zu Gleis 12/13" },
  ]);
  assert.deepEqual(m.summary, { elevators_total: 2, elevators_out: 1, escalators_total: 1, escalators_out: 0, unknown: 0 });
  assert.equal(m.facilities[0].where, "zu Gleis 10/11");
  assert.equal(m.facilities[0].state, "не работает");
  assert.equal(m.facilities[0].back_on, "2026-12-03");
  assert.equal(m.facilities[2].reason, undefined);
});

import { extractCategories, modesFor, categoryOfMode, describeFilter } from "../src/modes.js";

test("modes: words → categories → MOTIS modes", () => {
  assert.deepEqual(extractCategories("Augustusplatz трамваи"), { rest: "Augustusplatz", include: ["tram"], exclude: [] });
  assert.deepEqual(extractCategories("Hbf → Messe только трамвай"), { rest: "Hbf → Messe", include: ["tram"], exclude: [] });
  assert.deepEqual(extractCategories("Hbf → Halle без автобусов в 7:45"), { rest: "Hbf → Halle в 7:45", include: [], exclude: ["bus"] });
  assert.deepEqual(extractCategories("Hbf только трамваи и автобусы"), { rest: "Hbf", include: ["tram", "bus"], exclude: [] });
  assert.deepEqual(extractCategories("Leipzig Hbf поезда"), { rest: "Leipzig Hbf", include: ["train", "sbahn"], exclude: [] });
  assert.deepEqual(extractCategories("Hbf s-bahn"), { rest: "Hbf", include: ["sbahn"], exclude: [] });
  // Names that only look like categories stay untouched.
  assert.deepEqual(extractCategories("Paunsdorf, Straßenbahnhof"), { rest: "Paunsdorf, Straßenbahnhof", include: [], exclude: [] });
  assert.deepEqual(extractCategories("Busbahnhof"), { rest: "Busbahnhof", include: [], exclude: [] });
  assert.deepEqual(extractCategories("трамваи"), { rest: "трамваи", include: [], exclude: [] });

  assert.deepEqual(modesFor(["tram", "bus"]), ["TRAM", "BUS", "COACH"]);
  assert.ok(!modesFor([], ["bus"])!.includes("BUS"));
  assert.ok(modesFor([], ["bus"])!.includes("TRAM"));
  assert.equal(modesFor(), undefined);
  assert.equal(categoryOfMode("SUBURBAN"), "sbahn");
  assert.equal(categoryOfMode("REGIONAL_RAIL"), "train");
  assert.equal(describeFilter(["tram"]), "только трамваи");
  assert.equal(describeFilter([], ["bus", "train"]), "без: автобусы, поезда");

  const t = new Transitous(loadConfig({}));
  assert.equal(new URL(t.planUrl({ from: "a", to: "b", walkingSpeedKmh: 5, transferBufferMin: 0, maxResults: 2, modes: ["TRAM", "BUS"] })).searchParams.get("transitModes"), "TRAM,BUS");
  assert.equal(new URL(t.stopTimesUrl({ stopId: "x", n: 5, modes: ["SUBURBAN"] })).searchParams.get("mode"), "SUBURBAN");
});

// ---------- which route to recommend ----------

import { laterStart, longestWait, rankItineraries } from "../src/rank.js";

function fakeIt(start: string, end: string, legs: [string, string, string][], transfers = legs.length - 1) {
  // legs: [mode, start, end] in HH:MM (same day, UTC for simplicity)
  const iso = (hm: string) => (hm.includes("T") ? `${hm}:00Z` : `2026-12-01T${hm}:00Z`);
  return {
    duration: 0,
    startTime: iso(start),
    endTime: iso(end),
    transfers,
    legs: legs.map(([mode, a, b], i) => ({ mode, startTime: iso(a), endTime: iso(b), duration: (new Date(iso(b)).getTime() - new Date(iso(a)).getTime()) / 1000, from: { name: `S${i}`, lat: 0, lon: 0 }, to: { name: `S${i + 1}`, lat: 0, lon: 0 }, scheduledStartTime: iso(a), scheduledEndTime: iso(b), realTime: false })),
  } as any;
}

test("rank: earliest arrival first, not earliest departure; far-off options dropped", () => {
  // Eilenburg → Leipzig, 1 Dec 2026 evening: the router's first answer waited an hour in Bad Düben.
  const viaDueben = fakeIt("19:24", "21:59", [["BUS", "19:24", "19:53"], ["BUS", "20:50", "21:46"], ["WALK", "21:46", "21:59"]], 1);
  const viaS4 = fakeIt("19:28", "21:39", [["WALK", "19:28", "19:36"], ["BUS", "19:36", "19:38"], ["SUBURBAN", "20:46", "21:03"], ["BUS", "21:09", "21:28"], ["WALK", "21:28", "21:39"]], 2);
  const re10 = fakeIt("21:08", "22:04", [["BUS", "21:16", "21:18"], ["REGIONAL_RAIL", "21:31", "21:52"]], 1);
  const nextMorning = fakeIt("21:24", "2026-12-02T04:08", [["BUS", "21:24", "21:53"], ["BUS", "2026-12-02T02:59", "2026-12-02T03:55"]], 1);
  const r = rankItineraries([viaDueben, viaS4, re10, nextMorning]);
  assert.equal(r[0], viaS4);
  assert.ok(!r.includes(nextMorning));
  assert.equal(longestWait(viaS4).min, 68);
  assert.equal(longestWait(viaDueben).min, 57);
  // The same arrival, leaving an hour later (walk to the station instead of the early bus):
  const walkLater = fakeIt("20:31", "21:39", [["WALK", "20:31", "20:46"], ["SUBURBAN", "20:46", "21:03"], ["BUS", "21:09", "21:28"], ["WALK", "21:28", "21:39"]], 1);
  assert.equal(laterStart(viaS4, [viaS4, walkLater]), walkLater);
  assert.equal(laterStart(viaS4, [re10]), undefined, "arrives later: not an option");
});

import { missChance, reliability } from "../src/rank.js";

test("reliability: margin against how late each kind of vehicle runs", () => {
  assert.ok(missChance(2, "SUBURBAN", true) > missChance(2, "TRAM", true), "S-Bahn tails are longer than trams'");
  assert.ok(missChance(10, "TRAM", true) < 0.01);
  assert.ok(missChance(2, "SUBURBAN", false) > missChance(2, "SUBURBAN", true), "no live data: less sure");
  assert.equal(missChance(-1, "TRAM", true), 0.95);

  const it = JSON.parse(readFileSync(new URL("./fixtures/plan-two-changes.json", import.meta.url), "utf8")).itineraries[0];
  const r = reliability(it);
  assert.equal(r.level, "high", JSON.stringify(r));
  assert.ok(r.p_all > 0.9);

  // The same trip, but the bus arrives 1 minute before the tram leaves (5 min walk in between → late).
  const tight = structuredClone(it);
  const bus = tight.legs.find((l: any) => l.mode === "BUS");
  bus.endTime = new Date(new Date(bus.endTime).getTime() + 10 * 60_000).toISOString();
  const rt = reliability(tight);
  assert.equal(rt.level, "low");
  assert.match(rt.reasons[0], /^пересадка 0 мин в Schönauer\/Ratzelstr\. — автобус может опоздать$/);

  const sev = structuredClone(it);
  sev.legs.find((l: any) => l.mode === "TRAM").displayName = "S4";
  sev.legs.find((l: any) => l.mode === "TRAM").mode = "BUS";
  assert.ok(reliability(sev).reasons.includes("S4: автобус вместо поезда"));
});
