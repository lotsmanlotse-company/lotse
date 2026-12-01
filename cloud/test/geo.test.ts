// Live location on a real-shaped line: a U-shaped tram route where straight distances lie.
import { test } from "node:test";
import assert from "node:assert/strict";
import { decodePolyline, encodeForTest, makeTrack, project, vehicleAlong, length, dist, thin } from "../src/geo.js";
import { applyTrip, createWatch, evaluate, evaluateLocation, updatePosition } from "../src/watch.js";
import type { MotisItinerary, MotisLeg } from "../../core/src/transitous.js";

const T = (hhmm: string) => new Date(`2026-12-01T${hhmm}:00Z`).getTime();
const iso = (hhmm: string) => new Date(T(hhmm)).toISOString();

// A (start) north to B, east to C, south to D (your stop), on to E. A and D are only 700 m apart,
// but 5.1 km along the line.
const A = { lat: 51.3, lon: 12.3 };
const B = { lat: 51.32, lon: 12.3 };
const C = { lat: 51.32, lon: 12.31 };
const D = { lat: 51.3, lon: 12.31 };
const E = { lat: 51.282, lon: 12.31 };
const seg = (p: typeof A, q: typeof A, n = 10) => Array.from({ length: n }, (_, k) => ({ lat: p.lat + ((q.lat - p.lat) * k) / n, lon: p.lon + ((q.lon - p.lon) * k) / n }));
const lineAD = [...seg(A, B), ...seg(B, C, 4), ...seg(C, D), D];
const lineAE = [...seg(A, B), ...seg(B, C, 4), ...seg(C, D), ...seg(D, E, 8), E];
/** A point `m` metres along the line A→…→E. */
function at(m: number) {
  const t = makeTrack(lineAE.map((p) => [p.lat, p.lon]));
  let k = 1;
  while (k < t.cum.length - 1 && t.cum[k] < m) k++;
  const f = (m - t.cum[k - 1]) / (t.cum[k] - t.cum[k - 1]);
  return { lat: t.pts[k - 1].lat + f * (t.pts[k].lat - t.pts[k - 1].lat), lon: t.pts[k - 1].lon + f * (t.pts[k].lon - t.pts[k - 1].lon) };
}

const place = (name: string, p: typeof A, time: string, kind: "dep" | "arr" | "both") => ({
  name,
  stopId: `s-${name}`,
  lat: p.lat,
  lon: p.lon,
  ...(kind !== "arr" ? { departure: iso(time), scheduledDeparture: iso(time) } : {}),
  ...(kind !== "dep" ? { arrival: iso(time), scheduledArrival: iso(time) } : {}),
});

function tramLeg(geometry: typeof A[]): MotisLeg {
  return {
    mode: "TRAM",
    tripId: "tram-u",
    routeShortName: "4",
    headsign: "Ende",
    from: place("Anger", A, "10:00", "dep"),
    to: place("Dorfplatz", D, "10:16", "arr"),
    intermediateStops: [place("Berg", B, "10:07", "both"), place("Center", C, "10:09", "both")],
    startTime: iso("10:00"),
    endTime: iso("10:16"),
    scheduledStartTime: iso("10:00"),
    scheduledEndTime: iso("10:16"),
    duration: 960,
    realTime: true,
    legGeometry: { points: encodeForTest(geometry, 6), precision: 6, length: geometry.length },
  } as unknown as MotisLeg;
}

function watch() {
  const it = { startTime: iso("10:00"), endTime: iso("10:16"), duration: 960, transfers: 0, legs: [tramLeg(lineAD)] } as unknown as MotisItinerary;
  const w = createWatch(it, 1, "w", "Anger → Dorfplatz", "x");
  w.leaveSent = true;
  return w;
}

test("geo: polyline, projection on the line, where the vehicle is", () => {
  const back = decodePolyline(encodeForTest(lineAD, 6), 6);
  assert.equal(back.length, lineAD.length);
  assert.ok(dist(back[5], lineAD[5]) < 0.5);
  const t = makeTrack(lineAD.map((p) => [p.lat, p.lon]));
  assert.ok(Math.abs(length(t) - 5145) < 30, `length ${length(t)}`);
  const p = project(t, { lat: 51.31, lon: 12.3005 });
  assert.ok(Math.abs(p.along - 1112) < 15 && Math.abs(p.off - 35) < 5, JSON.stringify(p));
  assert.equal(vehicleAlong([{ along: 0, at: 0 }, { along: 1000, at: 100 }], 50), 500);
  assert.equal(vehicleAlong([{ along: 0, at: 0 }, { along: 1000, at: 100 }], 500), 1000);
});

test("geo: the line comes from the route geometry and keeps the stops on it", () => {
  const w = watch();
  assert.equal(w.legs[0].shapeExact, true);
  assert.ok(w.legs[0].shape!.length >= 20);
});

test("geo: on board, get-off by distance along the line — not by the 700 m shortcut", () => {
  const w = watch();
  // 10:03, 1.0–1.3 km along, moving with the tram (which should be ~1.1 km along).
  updatePosition(w, { ...at(1000), at: T("10:02") + 30_000, acc: 10 });
  updatePosition(w, { ...at(1300), at: T("10:03"), acc: 10 });
  let a = evaluateLocation(w, T("10:03"));
  assert.equal(a.length, 1);
  assert.match(a[0].html, /^✅ <b>Вижу, вы едете: трамвай 4 → Ende<\/b>\nВыходить на Dorfplatz в <b>11:16<\/b>, остановок: 3\./);

  // Still near the start: only ~700 m from Dorfplatz in a straight line, but 4.5 km to go on the tram.
  updatePosition(w, { ...at(1500), at: T("10:03") + 40_000, acc: 10 });
  assert.equal(evaluateLocation(w, T("10:03") + 40_000).length, 0, "no «скоро выходить» from the straight distance");
  assert.equal(evaluate(w, T("10:04")).length, 0);

  // 700 m before Dorfplatz along the line → «through 2 min, 1 stop».
  updatePosition(w, { ...at(4300), at: T("10:13"), acc: 10 });
  updatePosition(w, { ...at(4445), at: T("10:13") + 30_000, acc: 10 });
  a = evaluateLocation(w, T("10:13") + 30_000);
  assert.equal(a.length, 1);
  assert.match(a[0].html, /^🔔 <b>Через 2 мин выходить: Dorfplatz<\/b>\nСледующая остановка — ваша\. До неё около 700 м\./);
});

test("geo: behind the tram on its line, or away from the line → «не сели» with Plan B from here", () => {
  let w = watch();
  // 10:05: the tram should be ~1.6 km along; you are 400 m along, walking.
  updatePosition(w, { ...at(380), at: T("10:04") + 30_000, acc: 15 });
  updatePosition(w, { ...at(400), at: T("10:05"), acc: 15 });
  let a = evaluateLocation(w, T("10:05"));
  assert.equal(a.length, 1);
  assert.match(a[0].html, /^🤔 <b>Похоже, вы не сели: трамвай 4<\/b>\nОн уже на 1,2 км впереди вас\./);
  assert.equal(a[0].guess, true);
  assert.equal(a[0].planB?.fromStopId, `${at(400).lat.toFixed(5)},${at(400).lon.toFixed(5)}`);

  // 500 m west of the line, twice, 4 minutes after departure.
  w = watch();
  updatePosition(w, { lat: 51.305, lon: 12.2925, at: T("10:03") + 30_000, acc: 20 });
  updatePosition(w, { lat: 51.306, lon: 12.2925, at: T("10:04"), acc: 20 });
  a = evaluateLocation(w, T("10:04"));
  assert.match(a[0].html, /в стороне от его маршрута/);

  // Same place but a bad fix (accuracy 400 m) is not even taken.
  w = watch();
  assert.equal(updatePosition(w, { lat: 51.306, lon: 12.2925, at: T("10:04"), acc: 400 }), false);
});

test("geo: a GPS jump is dropped; the trip's own line shows «проехали» past the stop", () => {
  const w = watch();
  updatePosition(w, { ...at(2000), at: T("10:08"), acc: 10 });
  assert.equal(updatePosition(w, { lat: 51.40, lon: 12.40, at: T("10:08") + 20_000, acc: 15 }), false, "12 km in 20 s");

  // The /trip answer carries the whole line, past Dorfplatz to the end.
  const trip = { startTime: iso("10:00"), endTime: iso("10:20"), duration: 1200, transfers: 0, legs: [{ ...tramLeg(lineAE), to: place("Ende", E, "10:20", "arr"), intermediateStops: [place("Berg", B, "10:07", "both"), place("Center", C, "10:09", "both"), place("Dorfplatz", D, "10:16", "both")] }] } as unknown as MotisItinerary;
  applyTrip(w, 0, trip);
  assert.equal(w.legs[0].shapeExtended, true);
  // 10:17: 600–800 m past Dorfplatz on the same line, still riding.
  w.legs[0].alightNotified = true;
  updatePosition(w, { ...at(5145 + 600), at: T("10:17"), acc: 10 });
  updatePosition(w, { ...at(5145 + 800), at: T("10:17") + 30_000, acc: 10 });
  const a = evaluateLocation(w, T("10:17") + 30_000);
  assert.equal(a.length, 1);
  assert.match(a[0].html, /^⚠️ <b>Похоже, вы проехали свою остановку: Dorfplatz<\/b>\nВы уже примерно в 800 м от неё/);
});

test("thin keeps the shape: curves survive, straight stretches lose points", () => {
  // 600 points straight east, then a tight 90° bend north with 30 points, then 600 straight north.
  const pts: { lat: number; lon: number }[] = [];
  for (let k = 0; k < 600; k++) pts.push({ lat: 51.3, lon: 12.3 + k * 0.00005 });
  for (let k = 1; k <= 30; k++) {
    const a = (k / 30) * (Math.PI / 2);
    pts.push({ lat: 51.3 + 0.002 * (1 - Math.cos(a)), lon: 12.33 + 0.002 * Math.sin(a) });
  }
  for (let k = 1; k <= 600; k++) pts.push({ lat: 51.302 + k * 0.00005, lon: 12.332 });
  const t = thin(pts, 40);
  assert.ok(t.length <= 40 && t.length >= 5, String(t.length));
  assert.deepEqual(t[0], [51.3, 12.3]);
  assert.deepEqual(t[t.length - 1], [51.332, 12.332]);
  const inBend = t.filter(([lat, lon]) => lat > 51.3001 && lat < 51.3019 && lon > 12.3301);
  assert.ok(inBend.length >= 3, `bend points: ${inBend.length}`);
});
