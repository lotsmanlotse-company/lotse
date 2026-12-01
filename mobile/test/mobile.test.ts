import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { MotisItinerary, MotisPlanResponse } from "../../core/src/transitous.js";
import { evaluate, type Alert } from "../../cloud/src/watch.js";
import { newTrip } from "../../desktop/src/trip.js";
import { classify, minutesWord, partsFor, PATTERNS, speakable, speechFor } from "../src/speech.js";
import { minutesRu, num, sayNumbers, timeRu } from "../src/ru.js";
import { tripNow } from "../src/status.js";
import { Engine, planBSpeech } from "../src/engine.js";
import { memoryNative } from "../src/native.js";
import type { PhoneData } from "../src/data.js";

const fx = (n: string) => readFileSync(join(process.cwd(), "..", "core", "test", "fixtures", n), "utf8");
const T = (iso: string) => new Date(iso).getTime();

/** Recorded trip: walk 8 min, bus 65 21:22, tram 1 21:38, tram 16 22:17 → Messe 22:36 (Berlin). */
function itin(): MotisItinerary {
  const p = JSON.parse(fx("plan-two-changes.json")) as MotisPlanResponse;
  let n = 0;
  for (const l of p.itineraries[0].legs) if (l.mode !== "WALK") l.tripId = `trip-${++n}`;
  return p.itineraries[0];
}

const META = { title: "дом → Messe", fromValue: "51.3017,12.3048", fromLabel: "дом", toValue: "Messe", toLabel: "Messe", fromLat: 51.3017, fromLon: 12.3048, toLat: 51.396, toLon: 12.4 };

/** Transitous stand-in: /trip answers shifted by `shift[tripId]` minutes; one can be cancelled. */
function fakeData(shift: Record<string, number> = {}, opts: { cancel?: string } = {}): PhoneData & { calls: string[] } {
  const base = itin();
  const calls: string[] = [];
  return {
    calls,
    async trip(id: string) {
      calls.push(`trip ${id}`);
      const leg = structuredClone(base.legs.find((l) => l.tripId === id)!);
      const sh = (iso?: string) => (iso ? new Date(new Date(iso).getTime() + (shift[id] ?? 0) * 60000).toISOString() : iso);
      leg.from.departure = sh(leg.from.departure ?? leg.startTime);
      leg.to.arrival = sh(leg.to.arrival ?? leg.endTime);
      if (opts.cancel === id) leg.cancelled = true;
      return { line: leg.routeShortName, checked_at: "21:00", source: "Transitous", raw_trip: { ...base, legs: [leg] } };
    },
    async plan() {
      calls.push("plan");
      const it = itin();
      return { from: { understood_as: "x" }, to: { understood_as: "y" }, searched_for: "сейчас", options: [], raw_itineraries: [it], source: "Transitous", fetched_at: "21:40" };
    },
    async find() {
      return [];
    },
    async whatIsHere() {
      return undefined;
    },
  };
}

// ---------- speech ----------

test("speech: minutes in Russian and names a voice can say", () => {
  assert.deepEqual([1, 2, 4, 5, 11, 12, 21, 22, 25].map(minutesWord), ["минуту", "минуты", "минуты", "минут", "минут", "минут", "минуту", "минуты", "минут"]);
  assert.equal(speakable("🔔 Через 3 мин выходить: Hbf"), "Через 3 мин выходить: Hauptbahnhof");
  assert.equal(speakable("🚋 16 → Messe · 1 пересадка"), "16, в сторону Messe, 1 пересадка");
  assert.equal(speakable("Ratzelstr. и Str. des 18. Oktober"), "Ratzelstraße и Straße des 18. Oktober");
});

test("numbers in words: cases, times, hours", () => {
  assert.deepEqual([0, 1, 2, 5, 11, 20, 21, 22, 45, 101].map((n) => num(n)), ["ноль", "один", "два", "пять", "одиннадцать", "двадцать", "двадцать один", "двадцать два", "сорок пять", "сто один"]);
  assert.equal(minutesRu(1, true), "одну минуту");
  assert.equal(minutesRu(21, true), "двадцать одну минуту");
  assert.equal(minutesRu(2), "две минуты");
  assert.equal(minutesRu(1), "одна минута");
  assert.equal(minutesRu(12, true), "двенадцать минут");
  assert.equal(timeRu(21, 4), "двадцать один ноль четыре");
  assert.equal(timeRu(8, 0), "восемь ноль-ноль");
  assert.equal(timeRu(19, 38), "девятнадцать тридцать восемь");
  assert.equal(sayNumbers("Через 1 мин выходить — в 21:12. Запас 2 мин, идти 3 мин."), "Через одну минуту выходить — в двадцать один двенадцать. Запас две минуты, идти три минуты.");
  assert.equal(sayNumbers("Автобус 65 опаздывает на 4 минуты"), "Автобус 65 опаздывает на четыре минуты");
});

test("two voices: German names in German, the rest in Russian with words for numbers", () => {
  assert.deepEqual(partsFor("Через 3 мин выходить: Eilenburg, Dr.-Külz-Ring. Следующая остановка — ваша."), [
    { text: "Через три минуты выходить:", lang: "ru" },
    { text: "Eilenburg, Dr.-Külz-Ring.", lang: "de" },
    { text: "Следующая остановка — ваша.", lang: "ru" },
  ]);
  assert.deepEqual(partsFor("Поезд S4 уходит в 19:46, путь 4."), [{ text: "Поезд S4 уходит в девятнадцать сорок шесть, путь 4.", lang: "ru" }]);
  assert.deepEqual(partsFor("Дальше трамвай 11, в сторону Lößnig über Connewitzer Kreuz в 19:38."), [
    { text: "Дальше трамвай 11, в сторону", lang: "ru" },
    { text: "Lößnig über Connewitzer Kreuz", lang: "de" },
    { text: "в девятнадцать тридцать восемь.", lang: "ru" },
  ]);
});

test("speech: each alert gets its own words, vibration and music rule", () => {
  const now = T("2026-11-30T20:12:30Z");
  const t = newTrip(itin(), META, "t1", T("2026-11-30T19:00:00Z"));
  const out = evaluate(t.watch, now);
  const leave = out.find((a) => a.kind === "leave")!;
  assert.ok(leave, "leave alert at 21:12");
  assert.equal(classify(leave), "leave");
  assert.equal(speechFor(leave, t.watch), "Пора идти на остановку. Автобус 65 уходит в 21:22.");

  // On the tram 1, three minutes before Hauptbahnhof: get off, then the tram 16.
  const later = evaluate(t.watch, T("2026-11-30T21:00:30Z"));
  const alight = later.find((a) => classify(a) === "alight")!;
  assert.ok(alight, later.map((a) => a.html).join("\n---\n"));
  const said = speechFor(alight, t.watch);
  assert.match(said, /^Через 3 мин выходить: Hauptbahnhof\./);
  assert.match(said, /Дальше трамвай 16 в 22:17\.$/);
  assert.deepEqual(PATTERNS.alight.slice(0, 2), [0, 900]);

  const cancel: Alert = { html: "❌ <b>Трамвай 1 в 21:38 отменён</b>\nОстановка: Schönauer/Ratzelstr.\nНе переживайте — ищу, как доехать иначе." };
  assert.equal(classify(cancel), "warn");
  assert.equal(speechFor(cancel), "Трамвай 1 в 21:38 отменён.");
  const delay: Alert = { html: "🔴 <b>Автобус 65 опаздывает на 4 мин</b>\nОтправление с Wasserturmweg: <b>21:26</b> вместо 21:22.\n👉 <b>Выходите в 21:16</b> вместо 21:12 — можно не спешить." };
  assert.equal(speechFor(delay), "Автобус 65 опаздывает на 4 мин. Выходите в 21:16 вместо 21:12 — можно не спешить.");
  assert.equal(partsFor(speechFor(delay))[0].text, "Автобус 65 опаздывает на четыре минуты. Выходите в двадцать один шестнадцать вместо двадцать один двенадцать — можно не спешить.");
});

// ---------- status line ----------

test("status: the big line follows the trip", () => {
  const t = newTrip(itin(), META, "t1", T("2026-11-30T19:00:00Z"));
  let s = tripNow(t, T("2026-11-30T20:05:00Z"));
  assert.equal(s.title, "Выходите через 7 мин");
  assert.equal(s.precise, true);
  assert.match(s.text, /^Автобус 65 🟢 21:22 с Wasserturmweg · приезд 22:40$/);
  assert.equal(tripNow(t, T("2026-11-30T18:00:00Z")).precise, false);
  assert.equal(tripNow(t, T("2026-11-30T18:00:00Z")).title, "Выход в 21:12");
  s = tripNow(t, T("2026-11-30T20:15:00Z"));
  assert.equal(s.title, "Пора идти на остановку");
  s = tripNow(t, T("2026-11-30T20:30:00Z"));
  assert.equal(s.title, "Пересадка: трамвай 1 через 8 мин");
  s = tripNow(t, T("2026-11-30T20:50:00Z"));
  assert.equal(s.title, "Выход через 13 мин: Hauptbahnhof");
  assert.equal(s.targetLabel, "до вашей остановки");
});

// ---------- engine ----------

test("engine: a whole trip — leave, delay, get off, journal; nothing stays behind", async () => {
  let now = T("2026-11-30T19:50:00Z");
  const native = memoryNative();
  const data = fakeData();
  const e = new Engine({ native, data, now: () => now });
  await e.start(itin(), META);
  assert.equal(native.running, true);
  assert.equal(native.said.length, 0, "nothing to say yet");

  now = T("2026-11-30T20:07:30Z"); // 5 min before leaving: heads-up
  await e.tick();
  assert.match(native.said.at(-1) ?? "", /^Через пять минут выходить/);

  now = T("2026-11-30T20:12:10Z");
  await e.tick();
  assert.equal(native.said.at(-1), "Пора идти на остановку. Автобус 65 уходит в двадцать один двадцать два.");
  assert.deepEqual(native.buzzed.at(-1), PATTERNS.leave);
  assert.equal(native.notes.at(-1)?.title, "Пора идти на остановку");

  // Positions are taken while the trip runs.
  e.onLocation({ lat: 51.3017, lon: 12.3048, acc: 6, speed: 1.2, heading: null, at: now });
  assert.ok(e.trip?.watch.pos);

  now = T("2026-11-30T21:00:30Z");
  await e.tick();
  assert.match(native.said.join("\n"), /Через три минуты выходить: Hauptbahnhof/);

  now = T("2026-11-30T22:00:00Z");
  await e.tick();
  assert.equal(e.trip, null, "over → finished");
  assert.equal(native.running, false);
  assert.equal(native.getItem("trip"), null, "the trip (and its positions) is gone");
  assert.equal(e.journal().length, 1);
});

test("engine: a cancelled tram finds Plan B, says it, and can follow it", async () => {
  let now = T("2026-11-30T20:20:00Z");
  const native = memoryNative();
  const e = new Engine({ native, data: fakeData({}, { cancel: "trip-2" }), now: () => now });
  await e.start(itin(), META);
  now = T("2026-11-30T20:21:00Z");
  await e.tick();
  const said = native.said.join("\n");
  assert.match(said, /Трамвай 1 в двадцать один тридцать восемь отменён/);
  assert.match(said, /^План Б: автобус 65 в двадцать один двадцать два/m, said);
  const offer = e.trip!.feed.find((f) => f.planB)?.planB;
  assert.ok(offer);
  assert.match(planBSpeech(offer!), /На месте будете в 22:40\.$/);
  e.followPlanB(offer!);
  assert.match(e.trip!.feed[0].html, /Веду по Плану Б/);
});

test("engine: settings stay, music rule and silence are honoured", async () => {
  const native = memoryNative();
  const e = new Engine({ native, data: fakeData() });
  e.saveSettings({ speak: false, music: "duck" });
  const again = new Engine({ native, data: fakeData() });
  assert.equal(again.settings.speak, false);
  assert.equal(again.settings.music, "duck");
  assert.equal(again.settings.alightLead, 3);
  again.savePlace({ key: "дом", label: "Дом", lat: 51.3, lon: 12.3 });
  assert.equal(new Engine({ native, data: fakeData() }).mapData().places[0].key, "дом");
});

test("one version everywhere: app config, package and User-Agent", async () => {
  const app = JSON.parse(readFileSync(join(process.cwd(), "app.json"), "utf8")).expo;
  const pkg = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8"));
  const { APP_VERSION, cfg } = await import("../src/data.js");
  assert.equal(app.version, APP_VERSION);
  assert.equal(pkg.version, APP_VERSION);
  assert.match(cfg.userAgent, new RegExp(`^Lotse/${APP_VERSION.replace(/\./g, "\\.")}-android \\(\\+https://github.com/lotsmanlotse-company/lotse\\)$`));
});
