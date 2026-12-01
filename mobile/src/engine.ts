// The phone's trip engine. The Android service wakes it every 15 s and with each precise position;
// it refreshes live data, runs the same watch rules as the bot and Lotse Desktop, and delivers
// what matters: voice (music pauses), vibration, a notification. Event-driven, no JS timers — they
// sleep when the screen is off.

import { backOnPlan, createWatch, evaluateLocation, forgetPosition, mapLegs, updatePosition, vehicle, type Alert } from "../../cloud/src/watch.js";
import { short } from "../../cloud/src/format.js";
import { decodePolyline, thin, type Shape } from "../../cloud/src/geo.js";
import type { MapData, MapPlace } from "../../cloud/app/mapdata.js";
import { lineName, TRANSITOUS_ATTRIBUTION, type MotisItinerary } from "../../core/src/transitous.js";
import { clock } from "../../core/src/time.js";
import { DEFAULT_PROFILE, effectiveKmh, type Profile } from "../../desktop/src/store.js";
import type { SavedPlace } from "../../desktop/src/query.js";
import { alerts, due, findPlanB, journalEntry, newTrip, phase, refresh, switchTo, type FeedItem, type JournalEntry, type PlanBOffer, type Trip, type TripMeta } from "../../desktop/src/trip.js";
import type { PlanInput } from "../../desktop/src/lotse.js";
import type { PhoneData, Plan } from "./data.js";
import type { NativeFix, NativeLike } from "./native.js";
import { classify, noteFor, partsFor, PATTERNS, PAUSES_MUSIC, speakable, speechFor, type Kind } from "./speech.js";
import { tripNow } from "./status.js";
import { CATEGORIES, PlaceSearch, type Category, type Place } from "./places.js";

/** «Куда сходить»: the last place search, shown on the map. */
export interface FoundState {
  cat: Category;
  busy?: boolean;
  error?: string;
  places: Place[];
  /** Around you, or around the point the map shows. */
  aroundMe: boolean;
  at: { lat: number; lon: number };
  radiusM?: number;
  /** Only the map's own dots so far (no hours yet). */
  quick?: boolean;
}

const MIN = 60_000;
/** How often live times are fetched while a trip is watched (Transitous is free: be gentle). */
export const POLL_MS = 45_000;
const BUSY_LIMIT_MS = 90_000;

export interface Settings extends Profile {
  /** During announcements: pause the music, or only make it quieter. */
  music: "pause" | "duck";
  vibrate: boolean;
}

export const DEFAULT_SETTINGS: Settings = { ...DEFAULT_PROFILE, speak: true, music: "pause", vibrate: true };

export type Feed = FeedItem & { guess?: boolean; kindOf?: Kind };

/** The phone's trip also keeps its walking parts, to draw them dotted on the map. */
export type PhoneTrip = Trip & { walks?: Shape[] };

export function walksOf(it: MotisItinerary): Shape[] {
  const out: Shape[] = [];
  for (const l of it.legs) {
    const g = l.legGeometry;
    if (l.mode !== "WALK" || !g?.points) continue;
    try {
      const s = thin(decodePolyline(g.points, g.precision ?? 6), 120);
      if (s.length >= 2) out.push(s);
    } catch {
      /* no walking line */
    }
  }
  return out;
}

export interface Fix {
  lat: number;
  lon: number;
  acc?: number;
  at: number;
  speed?: number;
  heading?: number;
}

/** The last search, kept while you switch screens. */
export interface Search {
  text: string;
  busy?: boolean;
  error?: string;
  plan?: Plan;
  meta?: TripMeta;
  at: number;
}

export interface EngineDeps {
  native: NativeLike;
  data: PhoneData;
  now?: () => number;
  /** The app is on screen: the trip screen shows the alert, so no pop-up over it. */
  isForeground?: () => boolean;
}

const KEYS = { settings: "settings", trip: "trip", journal: "journal" };

/** The stored trip drops the route geometry: the watch keeps its own thinned lines. */
function slim(t: Trip): Trip {
  return { ...t, it: { ...t.it, legs: t.it.legs.map(({ legGeometry: _g, ...l }) => l) } };
}

export class Engine {
  trip: Trip | null = null;
  settings: Settings;
  /** Last precise position (memory only, for «откуда: здесь» and the map). */
  fix?: Fix;
  error?: string;
  search?: Search;
  /** A route shown on the map before you choose it. */
  preview?: MotisItinerary;
  found?: FoundState;
  /** A place search the map should start when it opens (from the trip screen chips). */
  pendingCategory?: string;
  /** Open the first result's card when the search is done (links, CI). */
  pickFirst = false;
  readonly placeSearch: PlaceSearch;
  version = 0;
  private busy = false;
  private busySince = 0;
  private noteSeq = 0;
  private subs = new Set<() => void>();
  private attached = false;

  constructor(private d: EngineDeps & { placeSearch?: PlaceSearch; userAgent?: string }) {
    this.placeSearch = d.placeSearch ?? new PlaceSearch(d.userAgent ?? "Lotse");
    this.settings = this.read<Settings>(KEYS.settings) ? { ...DEFAULT_SETTINGS, ...this.read<Settings>(KEYS.settings) } : { ...DEFAULT_SETTINGS };
    this.trip = this.read<Trip>(KEYS.trip) ?? null;
  }

  now(): number {
    return this.d.now ? this.d.now() : Date.now();
  }

  get native(): NativeLike {
    return this.d.native;
  }

  get data(): PhoneData {
    return this.d.data;
  }

  // ---------- store ----------

  private read<T>(key: string): T | undefined {
    try {
      const v = this.d.native.getItem(key);
      return v ? (JSON.parse(v) as T) : undefined;
    } catch {
      return undefined;
    }
  }

  private write(key: string, v: unknown) {
    try {
      this.d.native.setItem(key, v === null || v === undefined ? null : JSON.stringify(v));
    } catch {
      /* storage full or gone: the trip still runs in memory */
    }
  }

  saveSettings(patch: Partial<Settings>) {
    this.settings = { ...this.settings, ...patch };
    this.write(KEYS.settings, this.settings);
    this.changed();
  }

  savePlace(p: SavedPlace) {
    const places = [...this.settings.places.filter((x) => x.key !== p.key), p];
    this.saveSettings({ places });
  }

  removePlace(key: string) {
    this.saveSettings({ places: this.settings.places.filter((x) => x.key !== key) });
  }

  journal(): JournalEntry[] {
    return this.read<JournalEntry[]>(KEYS.journal) ?? [];
  }

  private saveTrip() {
    this.write(KEYS.trip, this.trip ? slim(this.trip) : null);
  }

  // ---------- listeners ----------

  subscribe(fn: () => void): () => void {
    this.subs.add(fn);
    return () => {
      this.subs.delete(fn);
    };
  }

  private changed() {
    this.version++;
    for (const f of this.subs) {
      try {
        f();
      } catch {
        /* a screen that went away */
      }
    }
  }

  /** Hook up the Android service's heartbeat and positions (once, at app start). */
  attach() {
    if (this.attached) return;
    this.attached = true;
    this.d.native.addListener("onTick", (e) => void this.tick(e.at));
    this.d.native.addListener("onLocation", (f) => this.onLocation(f));
    this.d.native.addListener("onTripError", (e) => {
      this.error = /permission|location/i.test(e.message)
        ? "Нет доступа к геопозиции. Разрешите Lotse «Точное местоположение» — без него я не могу вести поездку с выключенным экраном."
        : `Служба поездки не запустилась: ${e.message}`;
      this.changed();
    });
  }

  /** App opened: a saved trip continues (the service is restarted if the system stopped it). */
  resume() {
    const t = this.trip;
    const now = this.now();
    if (!t) {
      if (this.d.native.isTripRunning()) this.d.native.stopTrip();
      return;
    }
    if (phase(t, now) === "over") {
      this.finish();
      return;
    }
    if (!this.d.native.isTripRunning()) {
      const s = tripNow(t, now);
      this.d.native.startTrip(s.title, s.text, s.precise);
    }
    void this.tick(now);
  }

  // ---------- trip ----------

  planOpts(): Omit<PlanInput, "from" | "to" | "time"> {
    return { walking_speed_kmh: effectiveKmh(this.settings), transfer_buffer_min: this.settings.transferBuffer || undefined, step_free: this.settings.stepFree || undefined };
  }

  async start(it: MotisItinerary, meta: TripMeta) {
    if (this.trip) this.finish();
    const now = this.now();
    const t: PhoneTrip = newTrip(it, meta, `t${now}`, now, this.settings.alightLead);
    t.walks = walksOf(it);
    t.checkedAt = now;
    t.source = TRANSITOUS_ATTRIBUTION;
    t.feed = [{ at: now, kind: "info", html: "👁 <b>Веду поездку.</b> Скажу, когда выходить, и предупрежу, если что-то изменится." }];
    this.trip = t;
    this.preview = undefined;
    this.error = undefined;
    this.saveTrip();
    const s = tripNow(t, now);
    this.d.native.startTrip(s.title, s.text, s.precise);
    this.changed();
    await this.tick(now);
  }

  /** «Закончить»: into the journal, positions forgotten, service off. */
  stop() {
    this.finish();
  }

  private finish() {
    const t = this.trip;
    if (t) {
      const list = [journalEntry(t), ...this.journal()].slice(0, 100);
      this.write(KEYS.journal, list);
      forgetPosition(t.watch);
    }
    this.trip = null;
    this.saveTrip();
    this.d.native.stopTrip();
    this.changed();
  }

  onLocation(f: NativeFix) {
    this.fix = { lat: f.lat, lon: f.lon, acc: f.acc ?? undefined, at: f.at, speed: f.speed ?? undefined, heading: f.heading ?? undefined };
    const t = this.trip;
    if (!t) {
      this.changed();
      return;
    }
    const taken = updatePosition(t.watch, { lat: f.lat, lon: f.lon, at: f.at, acc: f.acc ?? undefined, kmh: f.speed !== null && f.speed !== undefined ? f.speed * 3.6 : undefined });
    if (taken) {
      t.watch.live = true;
      const out = evaluateLocation(t.watch, this.now());
      if (out.length) void this.deliver(out);
    }
    this.changed();
  }

  async tick(at?: number) {
    const t = this.trip;
    if (!t) {
      if (this.d.native.isTripRunning()) this.d.native.stopTrip();
      return;
    }
    const now = this.now();
    // A request can hang with the screen off (no JS timers to abort it): never wait forever.
    if (this.busy && now - this.busySince < BUSY_LIMIT_MS) return;
    this.busy = true;
    this.busySince = now;
    try {
      if (due(t, now) && (!t.checkedAt || now - t.checkedAt >= POLL_MS)) await refresh(t, this.d.data, now);
      if (this.trip !== t) return;
      const out = alerts(t, now, this.settings.notifyLeadMin);
      if (out.length) await this.deliver(out, now);
      if (this.trip !== t) return;
      if (phase(t, now) === "over") {
        this.finish();
        return;
      }
      const s = tripNow(t, now);
      this.d.native.updateTrip(s.title, s.text, s.precise);
      this.saveTrip();
    } catch (e) {
      this.error = (e as Error).message;
    } finally {
      this.busy = false;
      void at;
      this.changed();
    }
  }

  private announce(a: { title: string; text: string; speech: string }, kind: Kind) {
    const s = this.settings;
    if (!this.d.isForeground?.()) this.d.native.notify(5000 + (this.noteSeq++ % 40), a.title, a.text);
    if (s.vibrate) this.d.native.vibrate(PATTERNS[kind]);
    if (s.speak) void this.say(a.speech, s.music === "pause" && PAUSES_MUSIC[kind]);
  }

  private async deliver(out: Alert[], now = this.now()) {
    const t = this.trip;
    if (!t) return;
    for (const a of out) {
      const kind = classify(a);
      const item: Feed = { at: now, kind: "alert", html: a.html, altFromLeg: a.altFromLeg, guess: a.guess, kindOf: kind };
      t.feed.unshift(item);
      this.announce({ ...noteFor(a), speech: speechFor(a, t.watch) }, kind);
      this.changed();
      if (a.planB) {
        try {
          const offer = await findPlanB(t, a.planB, this.d.data, this.planOpts(), now);
          if (offer && this.trip === t) {
            item.planB = offer;
            this.announce({ title: "План Б", text: offer.html.replace(/<[^>]+>/g, ""), speech: planBSpeech(offer) }, "info");
          } else if (!offer) item.html += "\nДругих вариантов сейчас не нашёл — подскажу, если появятся.";
        } catch {
          item.html += "\nНе смог найти План Б: нет связи с источником данных.";
        }
      }
    }
    t.feed = t.feed.slice(0, 30);
    this.saveTrip();
    this.changed();
  }

  /** Says a sentence: Russian words, German stop names in a German voice. */
  say(text: string, pause: boolean): Promise<boolean> {
    return this.d.native.speakParts(partsFor(text), pause).catch(() => false);
  }

  /** «👁 Следить за Планом Б». */
  followPlanB(offer: PlanBOffer) {
    const t = this.trip;
    if (!t) return;
    const now = this.now();
    this.trip = switchTo(t, offer.itinerary, now, this.settings.alightLead);
    (this.trip as PhoneTrip).walks = walksOf(offer.itinerary);
    // Already on the way: no second «пора идти на остановку» for the new plan.
    if (t.watch.leaveSent) {
      this.trip.watch.leaveSent = true;
      this.trip.leaveSoonSent = true;
    }
    this.trip.checkedAt = now;
    this.trip.source = TRANSITOUS_ATTRIBUTION;
    this.saveTrip();
    const s = tripNow(this.trip, now);
    this.d.native.updateTrip(s.title, s.text, s.precise);
    if (this.settings.speak) void this.say("Хорошо. Веду по Плану Б.", false);
    this.changed();
    void this.tick(now);
  }

  /** «✅ Я еду, всё в порядке»: the GPS guess was wrong. */
  allGood() {
    const t = this.trip;
    if (!t) return;
    const now = this.now();
    backOnPlan(t.watch, now);
    t.feed.unshift({ at: now, kind: "info", html: "👍 <b>Понял, едем по плану.</b> Слежу дальше." });
    this.saveTrip();
    this.changed();
  }

  /** Settings → «Проверить голос»: says a real-looking announcement the way a trip would. */
  async testVoice(): Promise<boolean> {
    if (this.settings.vibrate) this.d.native.vibrate(PATTERNS.alight);
    return this.say("Через 3 мин выходить: Connewitzer Kreuz. Следующая остановка — ваша. Дальше трамвай 11 в 19:38.", this.settings.music === "pause");
  }

  /** Finds places of one kind around a point (yours or the map's) and keeps them for the map. */
  async findPlaces(catKey: string, at: { lat: number; lon: number }, aroundMe: boolean, quick: Place[] = []) {
    const cat = CATEGORIES.find((c) => c.key === catKey);
    if (!cat) return;
    const run = (this.placeRun = (this.placeRun ?? 0) + 1);
    // What the map already shows comes first; OpenStreetMap adds hours and the rest.
    this.found = { cat, busy: true, places: quick, aroundMe, at, quick: quick.length > 0 };
    this.changed();
    try {
      const r = await this.placeSearch.near(cat, at, new Date(this.now()), this.settings.walkKmh);
      if (this.placeRun !== run) return;
      this.found = { cat, places: r.places, aroundMe, at, radiusM: r.radiusM, error: r.places.length ? undefined : "Ничего не нашёл поблизости." };
    } catch {
      if (this.placeRun !== run) return;
      this.found = quick.length
        ? { cat, places: quick, aroundMe, at, quick: true, error: "Часы работы не загрузились: OpenStreetMap сейчас не отвечает." }
        : { cat, places: [], aroundMe, at, error: "Не получилось спросить OpenStreetMap. Проверьте интернет и попробуйте ещё раз." };
    }
    this.changed();
  }

  private placeRun?: number;

  clearPlaces() {
    this.found = undefined;
    this.changed();
  }

  setPendingCategory(key: string | undefined) {
    this.pendingCategory = key;
    this.changed();
  }

  setSearch(s: Search | undefined) {
    this.search = s;
    this.changed();
  }

  /** The map opens following you (a link asked for it). */
  followOnOpen = false;

  setFollowOnOpen(v: boolean) {
    this.followOnOpen = v;
    this.changed();
  }

  setPreview(it: MotisItinerary | undefined) {
    this.preview = it;
    this.changed();
  }

  mapData(now = this.now()): MapData {
    const places: MapPlace[] = this.settings.places.map((p) => ({ key: p.key, label: p.label, lat: p.lat, lon: p.lon }));
    if (this.trip) return { places, legs: mapLegs(this.trip.watch, now), walks: (this.trip as PhoneTrip).walks ?? [] };
    if (this.preview) return { places, legs: mapLegs(createWatch(this.preview, 0, "preview", "", ""), now), walks: walksOf(this.preview) };
    return { places, legs: [] };
  }
}

/** «План Б: трамвай 16 в 08:20 с Hauptbahnhof. На месте будете в 08:45.» */
export function planBSpeech(offer: PlanBOffer): string {
  const legs = offer.itinerary.legs;
  const first = legs.find((l) => l.mode !== "WALK" && l.mode !== "BIKE" && l.mode !== "CAR");
  const arrive = clock(offer.itinerary.endTime);
  if (!first) return speakable(`План Б: пешком. На месте будете в ${arrive}.`);
  const v = vehicle({ mode: first.mode, line: lineName(first) ?? "" }, { lower: true });
  return speakable(`План Б: ${v} в ${clock(first.startTime)} с ${short(first.from.name)}. На месте будете в ${arrive}.`);
}

export const MINUTE = MIN;
