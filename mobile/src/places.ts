// «Куда сходить»: cafés, sushi, shops, cinemas, parks… from OpenStreetMap through the free
// Overpass API, with opening hours read properly and a plain recommendation order:
// open now first, then close by, then the ones with known hours. No ratings exist in open data,
// so Lotse never pretends to have them.

import { groupOf, type PlaceGroup } from "../../cloud/app/style.js";
import { berlinDate, clock } from "../../core/src/time.js";
import { distanceM } from "../../core/src/places.js";
import { openState, parseHours, type OpenState } from "./hours.js";

export interface Category {
  key: string;
  label: string;
  emoji: string;
  group: PlaceGroup;
  /** Overpass selectors (one or more statements), `{a}` = the area filter. */
  select: string;
  /** The same kind among the base map's place dots (OpenMapTiles `subclass`), for instant results. */
  tile: string[];
  /** Only names like this (sushi is a cuisine, which the map tiles do not carry). */
  tileName?: RegExp;
}

export const CATEGORIES: Category[] = [
  { key: "coffee", label: "Кофе", emoji: "☕", group: "food", select: `nwr["amenity"="cafe"]["name"]({a});`, tile: ["cafe"] },
  { key: "sushi", label: "Суши", emoji: "🍣", group: "food", select: `nwr["cuisine"~"sushi|japanese|poke",i]["name"]({a});`, tile: ["restaurant", "fast_food"], tileName: /sushi|japan|nippon|tokyo|sakura|maki|poke|ramen|asia/i },
  { key: "food", label: "Поесть", emoji: "🍽", group: "food", select: `nwr["amenity"~"^(restaurant|fast_food|food_court)$"]["name"]({a});`, tile: ["restaurant", "fast_food", "food_court"] },
  { key: "bakery", label: "Пекарни", emoji: "🥐", group: "food", select: `nwr["shop"~"^(bakery|pastry|confectionery)$"]["name"]({a});`, tile: ["bakery", "pastry", "confectionery"] },
  { key: "bar", label: "Бары", emoji: "🍺", group: "food", select: `nwr["amenity"~"^(bar|pub|biergarten)$"]["name"]({a});`, tile: ["bar", "pub", "biergarten"] },
  { key: "grocery", label: "Продукты", emoji: "🛒", group: "shop", select: `nwr["shop"~"^(supermarket|convenience|greengrocer)$"]["name"]({a});`, tile: ["supermarket", "convenience", "greengrocer"] },
  { key: "shopping", label: "Шопинг", emoji: "🛍", group: "shop", select: `nwr["shop"~"^(mall|department_store|clothes|shoes|books|electronics)$"]["name"]({a});`, tile: ["mall", "department_store", "clothes", "shoes", "books", "electronics"] },
  { key: "cinema", label: "Кино", emoji: "🎬", group: "culture", select: `nwr["amenity"="cinema"]["name"]({a});`, tile: ["cinema"] },
  { key: "culture", label: "Музеи и театры", emoji: "🎭", group: "culture", select: `nwr["amenity"~"^(theatre|arts_centre|concert_hall)$"]["name"]({a});nwr["tourism"~"^(museum|gallery)$"]["name"]({a});`, tile: ["theatre", "arts_centre", "concert_hall", "museum", "gallery"] },
  { key: "park", label: "Парки", emoji: "🌳", group: "green", select: `nwr["leisure"~"^(park|garden)$"]["name"]({a});`, tile: ["park", "garden"] },
  { key: "pharmacy", label: "Аптеки", emoji: "💊", group: "health", select: `nwr["amenity"="pharmacy"]({a});`, tile: ["pharmacy"] },
];

export interface Place {
  id: string;
  name: string;
  lat: number;
  lon: number;
  group: PlaceGroup;
  /** «кафе», «суши», «кинотеатр»… */
  kind: string;
  cuisine?: string;
  hoursRaw?: string;
  open?: OpenState;
  website?: string;
  phone?: string;
  address?: string;
  wheelchair?: boolean;
  outdoor?: boolean;
  distM: number;
  walkMin: number;
  /** Why it is on top: «рядом и открыто». */
  tip?: string;
}

const KIND: Record<string, string> = {
  cafe: "кафе",
  restaurant: "ресторан",
  fast_food: "фастфуд",
  food_court: "фудкорт",
  bar: "бар",
  pub: "паб",
  biergarten: "биргартен",
  ice_cream: "мороженое",
  bakery: "пекарня",
  pastry: "кондитерская",
  confectionery: "кондитерская",
  supermarket: "супермаркет",
  convenience: "магазин у дома",
  greengrocer: "овощи и фрукты",
  mall: "торговый центр",
  department_store: "универмаг",
  clothes: "одежда",
  shoes: "обувь",
  books: "книги",
  electronics: "электроника",
  cinema: "кинотеатр",
  theatre: "театр",
  arts_centre: "арт-центр",
  concert_hall: "концертный зал",
  museum: "музей",
  gallery: "галерея",
  park: "парк",
  garden: "сад",
  pharmacy: "аптека",
};

const CUISINE: Record<string, string> = {
  sushi: "суши",
  japanese: "японская кухня",
  poke: "поке",
  italian: "итальянская кухня",
  pizza: "пицца",
  burger: "бургеры",
  vietnamese: "вьетнамская кухня",
  asian: "азиатская кухня",
  chinese: "китайская кухня",
  thai: "тайская кухня",
  indian: "индийская кухня",
  german: "немецкая кухня",
  regional: "местная кухня",
  greek: "греческая кухня",
  turkish: "турецкая кухня",
  kebab: "кебаб",
  coffee_shop: "кофейня",
  cake: "торты",
  ice_cream: "мороженое",
  vegan: "веганская",
  vegetarian: "вегетарианская",
  mexican: "мексиканская кухня",
  korean: "корейская кухня",
  ramen: "рамен",
  noodle: "лапша",
};

/**
 * Overpass servers of FOSSGIS (Germany), tried in order. Measured 1.12.2026 evening: ~36 s per query
 * when busy, sometimes «at capacity» — so the map's own dots show at once and hours follow. Faster
 * public mirrors exist abroad; Lotse does not send your position there.
 */
export const OVERPASS = ["https://overpass-api.de/api/interpreter", "https://z.overpass-api.de/api/interpreter"];
const TIMEOUT_MS = [45_000, 35_000];
/** Answers are kept for a few hours: the same search again is instant and spares the servers. */
const CACHE_MS = 6 * 3600_000;

export interface OverpassElement {
  type: string;
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string>;
}

/** Berlin weekday (0 = Monday) and minutes since midnight. */
export function berlinNow(now: Date): { day: number; min: number } {
  const [y, m, d] = berlinDate(now).split("-").map(Number);
  const day = (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
  const [hh, mm] = (clock(now.toISOString()) ?? "00:00").split(":").map(Number);
  return { day, min: hh * 60 + mm };
}

function kindOf(tags: Record<string, string>, cat?: Category): { kind: string; group: PlaceGroup } {
  const sub = tags.amenity ?? tags.shop ?? tags.tourism ?? tags.leisure ?? "";
  const cuisine = (tags.cuisine ?? "").split(/[;,]/)[0]?.trim();
  const group = groupOf(sub) ?? cat?.group ?? "food";
  let kind = KIND[sub] ?? sub.replace(/_/g, " ");
  if (cuisine && CUISINE[cuisine] && (sub === "restaurant" || sub === "fast_food" || cat?.key === "sushi")) kind = CUISINE[cuisine];
  return { kind, group };
}

export function toPlace(e: OverpassElement, from: { lat: number; lon: number }, now: Date, walkKmh = 5, cat?: Category): Place | undefined {
  const t = e.tags ?? {};
  const lat = e.lat ?? e.center?.lat;
  const lon = e.lon ?? e.center?.lon;
  if (lat === undefined || lon === undefined) return undefined;
  const name = t.name ?? (t.amenity === "pharmacy" ? "Аптека" : undefined);
  if (!name) return undefined;
  const { kind, group } = kindOf(t, cat);
  const distM = Math.round(distanceM(from, { lat, lon }));
  const { day, min } = berlinNow(now);
  const addr = [t["addr:street"] && `${t["addr:street"]}${t["addr:housenumber"] ? ` ${t["addr:housenumber"]}` : ""}`].filter(Boolean)[0];
  return {
    id: `${e.type}/${e.id}`,
    name,
    lat,
    lon,
    group,
    kind,
    cuisine: t.cuisine,
    hoursRaw: t.opening_hours,
    open: openState(parseHours(t.opening_hours), day, min),
    website: t.website ?? t["contact:website"],
    phone: t.phone ?? t["contact:phone"],
    address: addr,
    wheelchair: t.wheelchair === "yes" ? true : t.wheelchair === "no" ? false : undefined,
    outdoor: t.outdoor_seating === "yes" || undefined,
    distM,
    // Streets are not straight: about a third longer than as the crow flies.
    walkMin: Math.max(1, Math.round((distM * 1.3) / ((walkKmh * 1000) / 60))),
  };
}

/**
 * Recommendation order: open now (or a park, always «open») first, then by walking time;
 * known-closed places go last. The top open ones get a short reason.
 */
export function rankPlaces(list: Place[]): Place[] {
  const weight = (p: Place) => (p.open?.open === false ? 2 : p.open ? 0 : p.group === "green" ? 0 : 1);
  const out = list.slice().sort((a, b) => weight(a) - weight(b) || a.walkMin - b.walkMin);
  out.slice(0, 3).forEach((p) => {
    if (p.open?.open) p.tip = p.walkMin <= 10 ? "рядом и открыто" : "открыто сейчас";
    else if (!p.open && p.group === "green" && p.walkMin <= 15) p.tip = "рядом";
  });
  return out;
}

export function overpassQuery(cat: Category, lat: number, lon: number, radiusM: number, limit = 80): string {
  // About 100 m precision is plenty for a circle of a kilometre — and says less about where you are.
  const area = `around:${Math.round(radiusM)},${lat.toFixed(3)},${lon.toFixed(3)}`;
  return `[out:json][timeout:20];(${cat.select.split("{a}").join(area)});out center tags ${limit};`;
}

/** The details for a place tapped on the base map: the OSM object of that name right there. */
export function detailsQuery(name: string, lat: number, lon: number): string {
  const safe = name.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return `[out:json][timeout:15];nwr["name"="${safe}"](around:60,${lat.toFixed(5)},${lon.toFixed(5)});out center tags 1;`;
}

export type Fetcher = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ ok: boolean; status: number; json(): Promise<any> }>;

export class PlaceSearch {
  private cache = new Map<string, { at: number; els: OverpassElement[] }>();

  constructor(
    private ua: string,
    private fetcher: Fetcher = (u, i) => fetch(u, i) as any,
    private now: () => number = () => Date.now(),
  ) {}

  async run(query: string): Promise<OverpassElement[]> {
    const hit = this.cache.get(query);
    if (hit && this.now() - hit.at < CACHE_MS) return hit.els;
    const els = await this.fetchFresh(query);
    this.cache.set(query, { at: this.now(), els });
    if (this.cache.size > 60) this.cache.delete(this.cache.keys().next().value!);
    return els;
  }

  private async fetchFresh(query: string): Promise<OverpassElement[]> {
    let last: unknown;
    for (const [i, ep] of OVERPASS.entries()) {
      try {
        const res = await withTimeout(this.fetcher(ep, { method: "POST", headers: { "User-Agent": this.ua, "Content-Type": "application/x-www-form-urlencoded" }, body: `data=${encodeURIComponent(query)}` }), TIMEOUT_MS[i] ?? 25_000);
        if (!res.ok) {
          last = new Error(`Overpass ${res.status}`);
          continue;
        }
        const j = await res.json();
        return (j.elements ?? []) as OverpassElement[];
      } catch (e) {
        last = e;
      }
    }
    throw last instanceof Error ? last : new Error("Overpass не ответил");
  }

  /** Places of one kind around a point; widens the circle once if there are too few. */
  async near(cat: Category, at: { lat: number; lon: number }, now: Date, walkKmh = 5): Promise<{ places: Place[]; radiusM: number }> {
    let radiusM = 1200;
    let els = await this.run(overpassQuery(cat, at.lat, at.lon, radiusM));
    if (els.length < 5) {
      radiusM = 3500;
      els = await this.run(overpassQuery(cat, at.lat, at.lon, radiusM));
    }
    const seen = new Set<string>();
    const places = els
      .map((e) => toPlace(e, at, now, walkKmh, cat))
      .filter((p): p is Place => !!p)
      .filter((p) => {
        const k = `${p.name}|${Math.round(p.lat * 2000)}|${Math.round(p.lon * 2000)}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
    return { places: rankPlaces(places).slice(0, 40), radiusM };
  }

  async details(name: string, lat: number, lon: number, from: { lat: number; lon: number }, now: Date): Promise<Place | undefined> {
    const els = await this.run(detailsQuery(name, lat, lon));
    return els[0] ? toPlace(els[0], from, now) : undefined;
  }
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  // A JS timer may not fire with the screen off; place search only runs on screen, so this is fine.
  return Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error("Overpass: нет ответа")), ms))]);
}

/** A dot of the base map (OpenMapTiles `poi`), as the map itself rendered it. */
export interface TileFeature {
  name?: string;
  subclass?: string;
  lat: number;
  lon: number;
}

/**
 * Instant results from what the map already shows: names and kinds, no hours yet (OpenStreetMap
 * fills those in a moment later).
 */
export function fromTiles(features: TileFeature[], cat: Category, from: { lat: number; lon: number }, walkKmh = 5): Place[] {
  const seen = new Set<string>();
  const out: Place[] = [];
  for (const f of features) {
    if (!f.name || !f.subclass || !cat.tile.includes(f.subclass)) continue;
    if (cat.tileName && !cat.tileName.test(f.name)) continue;
    const key = `${f.name}|${Math.round(f.lat * 2000)}|${Math.round(f.lon * 2000)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const distM = Math.round(distanceM(from, f));
    out.push({
      id: `tile/${key}`,
      name: f.name,
      lat: f.lat,
      lon: f.lon,
      group: groupOf(f.subclass) ?? cat.group,
      kind: KIND[f.subclass] ?? f.subclass.replace(/_/g, " "),
      distM,
      walkMin: Math.max(1, Math.round((distM * 1.3) / ((walkKmh * 1000) / 60))),
    });
  }
  return rankPlaces(out).slice(0, 40);
}

export function distText(m: number): string {
  return m >= 1000 ? `${(m / 1000).toFixed(1).replace(".", ",")} км` : `${Math.max(10, Math.round(m / 10) * 10)} м`;
}
