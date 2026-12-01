import { test } from "node:test";
import assert from "node:assert/strict";
import { berlinNow, CATEGORIES, detailsQuery, overpassQuery, PlaceSearch, rankPlaces, toPlace, type OverpassElement } from "../src/places.js";

const MARKT = { lat: 51.3397, lon: 12.3731 };
// Tuesday 1 Dec 2026, 21:10 Berlin (20:10 UTC)
const NOW = new Date("2026-12-01T20:10:00Z");

test("Berlin weekday and minutes", () => {
  assert.deepEqual(berlinNow(NOW), { day: 1, min: 21 * 60 + 10 });
});

test("an OSM café becomes a place card: kind, hours, distance, walk", () => {
  const e: OverpassElement = { type: "node", id: 1, lat: 51.3407, lon: 12.3741, tags: { amenity: "cafe", name: "Kaffeehaus Riquet", opening_hours: "Mo-Su 09:00-22:00", website: "https://riquet.de", "addr:street": "Schuhmachergäßchen", "addr:housenumber": "1" } };
  const p = toPlace(e, MARKT, NOW)!;
  assert.equal(p.kind, "кафе");
  assert.equal(p.group, "food");
  assert.deepEqual(p.open, { open: true, text: "до 22:00" });
  assert.equal(p.address, "Schuhmachergäßchen 1");
  assert.ok(p.distM > 100 && p.distM < 160, String(p.distM));
  assert.equal(p.walkMin, 2);
  const sushi = toPlace({ type: "way", id: 2, center: { lat: 51.34, lon: 12.38 }, tags: { amenity: "restaurant", cuisine: "sushi;japanese", name: "Sushi Bar" } }, MARKT, NOW)!;
  assert.equal(sushi.kind, "суши");
  assert.equal(toPlace({ type: "node", id: 3, lat: 1, lon: 1, tags: { amenity: "cafe" } }, MARKT, NOW), undefined, "no name: no card");
});

test("recommendation order: open and near first, closed last", () => {
  const mk = (name: string, walkMin: number, open?: boolean) => ({ id: name, name, lat: 0, lon: 0, group: "food" as const, kind: "кафе", distM: walkMin * 80, walkMin, open: open === undefined ? undefined : { open, text: "" } });
  const r = rankPlaces([mk("closed near", 1, false), mk("unknown", 3), mk("open far", 12, true), mk("open near", 4, true)]);
  assert.deepEqual(r.map((p) => p.name), ["open near", "open far", "unknown", "closed near"]);
  assert.equal(r[0].tip, "рядом и открыто");
  assert.equal(r[1].tip, "открыто сейчас");
});

test("Overpass queries", () => {
  const q = overpassQuery(CATEGORIES.find((c) => c.key === "culture")!, 51.3397, 12.3731, 1200);
  assert.match(q, /^\[out:json\]\[timeout:20\];\(nwr\["amenity"~"\^\(theatre\|arts_centre\|concert_hall\)\$"\]\["name"\]\(around:1200,51\.340,12\.373\);nwr\["tourism"/);
  assert.match(q, /out center tags 80;$/);
  assert.match(detailsQuery('Café "Riquet"', 51.34, 12.37), /\["name"="Café \\"Riquet\\""\]\(around:60,51\.34000,12\.37000\)/);
});

test("search falls back to the mirror and widens the circle when there are few results", async () => {
  const calls: string[] = [];
  const s = new PlaceSearch("Lotse/test", async (url, init) => {
    calls.push(`${url.includes("//z.") ? "mirror" : "main"} ${decodeURIComponent(init.body).match(/around:(\d+)/)?.[1]}`);
    if (!url.includes("//z.")) return { ok: false, status: 504, json: async () => ({}) };
    const around = decodeURIComponent(init.body).includes("around:1200,");
    return { ok: true, status: 200, json: async () => ({ elements: around ? [] : [{ type: "node", id: 9, lat: 51.35, lon: 12.38, tags: { amenity: "cinema", name: "Passage Kinos", opening_hours: "Mo-Su 14:00-23:30" } }] }) };
  });
  const r = await s.near(CATEGORIES.find((c) => c.key === "cinema")!, MARKT, NOW);
  assert.deepEqual(calls, ["main 1200", "mirror 1200", "main 3500", "mirror 3500"]);
  assert.equal(r.radiusM, 3500);
  assert.equal(r.places[0].name, "Passage Kinos");
  assert.deepEqual(r.places[0].open, { open: true, text: "до 23:30" });
});

import { fromTiles } from "../src/places.js";

test("instant results from the map's own dots: kind filter, sushi by name, no duplicates", () => {
  const feats = [
    { name: "Kaffeehaus Riquet", subclass: "cafe", lat: 51.3407, lon: 12.3741 },
    { name: "Kaffeehaus Riquet", subclass: "cafe", lat: 51.34071, lon: 12.37411 },
    { name: "Sakura Sushi", subclass: "restaurant", lat: 51.3326, lon: 12.3738 },
    { name: "Zum Wilden Mann", subclass: "restaurant", lat: 51.3399, lon: 12.3747 },
    { name: "Lidl", subclass: "supermarket", lat: 51.3376, lon: 12.374 },
  ];
  const coffee = fromTiles(feats, CATEGORIES.find((c) => c.key === "coffee")!, MARKT);
  assert.deepEqual(coffee.map((p) => p.name), ["Kaffeehaus Riquet"]);
  assert.equal(coffee[0].open, undefined, "no hours from tiles");
  const sushi = fromTiles(feats, CATEGORIES.find((c) => c.key === "sushi")!, MARKT);
  assert.deepEqual(sushi.map((p) => p.name), ["Sakura Sushi"]);
});

test("the same search again comes from the cache", async () => {
  let n = 0;
  const s = new PlaceSearch("Lotse/test", async () => {
    n++;
    return { ok: true, status: 200, json: async () => ({ elements: [{ type: "node", id: 1, lat: 51.34, lon: 12.37, tags: { amenity: "cafe", name: "A" } }, { type: "node", id: 2, lat: 51.341, lon: 12.371, tags: { amenity: "cafe", name: "B" } }, { type: "node", id: 3, lat: 51.342, lon: 12.372, tags: { amenity: "cafe", name: "C" } }, { type: "node", id: 4, lat: 51.343, lon: 12.373, tags: { amenity: "cafe", name: "D" } }, { type: "node", id: 5, lat: 51.344, lon: 12.374, tags: { amenity: "cafe", name: "E" } }] }) };
  });
  const cat = CATEGORIES.find((c) => c.key === "coffee")!;
  await s.near(cat, MARKT, NOW);
  await s.near(cat, { lat: MARKT.lat + 0.0001, lon: MARKT.lon }, NOW);
  assert.equal(n, 1);
});
