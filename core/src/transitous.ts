// Transitous (MOTIS 2) client and mappers. API docs: https://transitous.org/api/
// Usage rules we follow: non-commercial, User-Agent with contact, attribution link,
// and well below 720 /plan requests per day.

import type { Config } from "./config.js";
import { requestJson, TtlCache } from "./http.js";
import { clock, clockWithDay, delayMinutes, minutesBetween } from "./time.js";

export const TRANSITOUS_ATTRIBUTION = "Transitous (https://transitous.org/sources/)";

// ---------- raw API shapes (only the fields we use) ----------

export interface MotisAlert {
  headerText?: string;
  descriptionText?: string;
  effect?: string;
  cause?: string;
}

export interface MotisPlace {
  name: string;
  stopId?: string;
  lat: number;
  lon: number;
  arrival?: string;
  departure?: string;
  scheduledArrival?: string;
  scheduledDeparture?: string;
  track?: string;
  scheduledTrack?: string;
  description?: string;
  cancelled?: boolean;
  alerts?: MotisAlert[];
}

export interface MotisLeg {
  mode: string;
  tripId?: string;
  from: MotisPlace;
  to: MotisPlace;
  duration: number;
  startTime: string;
  endTime: string;
  scheduledStartTime: string;
  scheduledEndTime: string;
  realTime: boolean;
  distance?: number;
  headsign?: string;
  displayName?: string;
  routeShortName?: string;
  tripShortName?: string;
  agencyName?: string;
  cancelled?: boolean;
  intermediateStops?: MotisPlace[];
  /** Encoded polyline of the line the vehicle runs (MOTIS); `precision` decimals, usually 6. */
  legGeometry?: { points: string; precision?: number; length?: number };
  alerts?: MotisAlert[];
  wheelchairAccessible?: string;
}

export interface MotisItinerary {
  duration: number;
  startTime: string;
  endTime: string;
  transfers: number;
  legs: MotisLeg[];
}

export interface MotisPlanResponse {
  itineraries: MotisItinerary[];
  direct?: MotisItinerary[];
  nextPageCursor?: string;
}

export interface MotisStopTime {
  place: MotisPlace;
  mode: string;
  tripId?: string;
  realTime: boolean;
  headsign?: string;
  displayName?: string;
  routeShortName?: string;
  tripShortName?: string;
  agencyName?: string;
  cancelled?: boolean;
  tripCancelled?: boolean;
}

export interface MotisStopTimesResponse {
  stopTimes: MotisStopTime[];
  place?: MotisPlace;
}

export interface MotisMatch {
  type: "STOP" | "ADDRESS" | "PLACE";
  name: string;
  id: string;
  lat: number;
  lon: number;
  modes?: string[];
  street?: string;
  houseNumber?: string;
  zip?: string;
  areas?: { name: string; adminLevel: number; default?: boolean }[];
  category?: string;
}

// ---------- client ----------

const geocodeCache = new TtlCache<MotisMatch[]>(60 * 60 * 1000);

export class Transitous {
  private planCalls = { day: "", count: 0 };

  constructor(private readonly cfg: Config) {}

  private url(path: string, params: Record<string, string | number | boolean | undefined>): string {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") q.set(k, String(v));
    return `${this.cfg.transitousBase}${path}?${q.toString()}`;
  }

  /** Closest addresses, places and stops to a point (MOTIS /api/v1/reverse-geocode). */
  async reverseGeocode(lat: number, lon: number): Promise<MotisMatch[]> {
    const url = this.url("/api/v1/reverse-geocode", { place: `${lat.toFixed(6)},${lon.toFixed(6)}` });
    return requestJson<MotisMatch[]>(url, this.cfg.userAgent);
  }

  async geocode(text: string, opts: { stopsOnly?: boolean; limit?: number } = {}): Promise<MotisMatch[]> {
    const key = `${text.toLowerCase()}|${opts.stopsOnly ? "s" : "a"}`;
    const cached = geocodeCache.get(key);
    if (cached) return cached;
    const url = this.url("/api/v1/geocode", {
      text,
      language: "de",
      place: `${this.cfg.homeBias.lat},${this.cfg.homeBias.lon}`,
      placeBias: 2,
      type: opts.stopsOnly ? "STOP" : undefined,
      numResults: opts.limit ?? 5,
    });
    const res = await requestJson<MotisMatch[]>(url, this.cfg.userAgent);
    geocodeCache.set(key, res);
    return res;
  }

  planUrl(p: PlanParams): string {
    return this.url("/api/v6/plan", {
      fromPlace: p.from,
      toPlace: p.to,
      time: p.time?.toISOString(),
      arriveBy: p.arriveBy || undefined,
      pedestrianSpeed: (p.walkingSpeedKmh / 3.6).toFixed(2),
      additionalTransferTime: p.transferBufferMin || undefined,
      pedestrianProfile: p.stepFree ? "WHEELCHAIR" : undefined,
      transitModes: p.modes?.length ? p.modes.join(",") : undefined,
      numItineraries: p.maxResults,
      maxItineraries: p.maxResults,
      detailedTransfers: false,
      // The real line shape (rails, roads) for every leg — without it maps draw straight lines between stops.
      detailedLegs: true,
      language: "de",
    });
  }

  async plan(p: PlanParams): Promise<MotisPlanResponse> {
    const today = new Date().toISOString().slice(0, 10);
    if (this.planCalls.day !== today) this.planCalls = { day: today, count: 0 };
    if (this.planCalls.count >= 600) {
      throw new Error("Достигнут дневной лимит Lotse для поиска маршрутов (600). Это защита правил Transitous; попробуйте завтра.");
    }
    this.planCalls.count++;
    return requestJson<MotisPlanResponse>(this.planUrl(p), this.cfg.userAgent, { timeoutMs: 25000 });
  }

  tripUrl(tripId: string): string {
    return this.url("/api/v6/trip", { tripId, detailedLegs: true, language: "de" });
  }

  /** Whole trip of one vehicle with live times at every stop — used to watch a booked leg. */
  async trip(tripId: string): Promise<MotisItinerary> {
    return requestJson<MotisItinerary>(this.tripUrl(tripId), this.cfg.userAgent);
  }

  stopTimesUrl(p: StopTimesParams): string {
    return this.url("/api/v6/stoptimes", {
      stopId: p.stopId,
      mode: p.modes?.length ? p.modes.join(",") : undefined,
      center: p.center,
      time: p.time?.toISOString(),
      arriveBy: p.arriveBy || undefined,
      n: p.n,
      language: "de",
    });
  }

  async stopTimes(p: StopTimesParams): Promise<MotisStopTimesResponse> {
    return requestJson<MotisStopTimesResponse>(this.stopTimesUrl(p), this.cfg.userAgent);
  }
}

export interface StopTimesParams {
  stopId?: string;
  center?: string;
  time?: Date;
  n: number;
  arriveBy?: boolean;
  modes?: string[];
}

export interface PlanParams {
  from: string;
  to: string;
  time?: Date;
  arriveBy?: boolean;
  walkingSpeedKmh: number;
  transferBufferMin: number;
  stepFree?: boolean;
  maxResults: number;
  /** MOTIS transit modes to allow (see modes.ts); empty = all. */
  modes?: string[];
}

// ---------- mappers: raw API → compact answer for Claude ----------

export interface TimeInfo {
  planned?: string;
  expected?: string;
  delay_min?: number;
}

function timeInfo(actual: string | undefined, scheduled: string | undefined, realTime: boolean, now: Date): TimeInfo {
  const planned = clockWithDay(scheduled ?? actual, now);
  if (!realTime) return { planned };
  return { planned, expected: clockWithDay(actual, now), delay_min: delayMinutes(actual, scheduled) };
}

function platform(p: MotisPlace): string | undefined {
  if (p.track) return p.track === p.scheduledTrack || !p.scheduledTrack ? p.track : `${p.track} (вместо ${p.scheduledTrack})`;
  return p.description?.replace(/^Steig\s+/i, "Steig ") || undefined;
}

function alertTexts(...lists: (MotisAlert[] | undefined)[]): string[] | undefined {
  const out = new Set<string>();
  for (const list of lists) for (const a of list ?? []) {
    const t = (a.headerText || a.descriptionText || "").trim();
    if (t) out.add(t.length > 220 ? `${t.slice(0, 217)}…` : t);
  }
  return out.size ? [...out].slice(0, 4) : undefined;
}

export function lineName(x: { displayName?: string; routeShortName?: string; tripShortName?: string }): string | undefined {
  return x.displayName || x.routeShortName || x.tripShortName || undefined;
}

export function mapItinerary(it: MotisItinerary, now: Date = new Date()) {
  const legs = it.legs.map((leg) => {
    if (leg.mode === "WALK" || leg.mode === "BIKE" || leg.mode === "CAR") {
      return {
        mode: leg.mode,
        from: leg.from.name === "START" ? "старт" : leg.from.name,
        to: leg.to.name === "END" ? "цель" : leg.to.name,
        minutes: Math.round(leg.duration / 60),
        meters: leg.distance !== undefined ? Math.round(leg.distance) : undefined,
      };
    }
    return {
      mode: leg.mode,
      line: lineName(leg),
      headsign: leg.headsign,
      operator: leg.agencyName || undefined,
      from: leg.from.name,
      from_platform: platform(leg.from),
      to: leg.to.name,
      to_platform: platform(leg.to),
      departure: timeInfo(leg.startTime, leg.scheduledStartTime, leg.realTime, now),
      arrival: timeInfo(leg.endTime, leg.scheduledEndTime, leg.realTime, now),
      realtime: leg.realTime,
      cancelled: leg.cancelled || leg.from.cancelled || leg.to.cancelled || undefined,
      stops_between: leg.intermediateStops?.length,
      alerts: alertTexts(leg.alerts, leg.from.alerts, leg.to.alerts),
    };
  });

  // Slack at each change: time between arriving with one vehicle and the next departure,
  // minus the walking that the router put in between. This is the margin a delay can eat.
  const transfers: { at: string; slack_min: number }[] = [];
  let lastTransit: MotisLeg | undefined;
  let walkSec = 0;
  for (const leg of it.legs) {
    if (leg.mode === "WALK") {
      walkSec += leg.duration;
      continue;
    }
    if (lastTransit) {
      const gap = minutesBetween(lastTransit.endTime, leg.startTime);
      if (gap !== undefined) transfers.push({ at: `${lastTransit.to.name} → ${leg.from.name}`.replace(/^(.+) → \1$/, "$1"), slack_min: gap - Math.round(walkSec / 60) });
    }
    lastTransit = leg;
    walkSec = 0;
  }

  const transit = it.legs.filter((l) => l.mode !== "WALK");
  return {
    depart: clockWithDay(it.startTime, now),
    arrive: clockWithDay(it.endTime, now),
    duration_min: Math.round(it.duration / 60),
    changes: it.transfers,
    realtime_coverage: transit.length === 0 ? "n/a" : transit.every((l) => l.realTime) ? "full" : transit.some((l) => l.realTime) ? "partial" : "schedule_only",
    tightest_transfer_min: transfers.length ? Math.min(...transfers.map((t) => t.slack_min)) : undefined,
    transfers: transfers.length ? transfers : undefined,
    legs,
  };
}

export function mapStopTime(st: MotisStopTime, now: Date = new Date()) {
  const p = st.place;
  const actual = p.departure ?? p.arrival;
  const scheduled = p.scheduledDeparture ?? p.scheduledArrival;
  return {
    time: timeInfo(actual, scheduled, st.realTime, now),
    line: lineName(st),
    mode: st.mode,
    direction: st.headsign,
    stop: p.name,
    platform: platform(p),
    cancelled: st.cancelled || st.tripCancelled || p.cancelled || undefined,
    realtime: st.realTime,
    alerts: alertTexts(p.alerts),
  };
}

export function describeMatch(m: MotisMatch) {
  const city = m.areas?.find((a) => a.default)?.name ?? m.areas?.find((a) => a.adminLevel === 6 || a.adminLevel === 8)?.name;
  const addr = m.type === "ADDRESS" ? [m.street, m.houseNumber].filter(Boolean).join(" ") : undefined;
  return {
    name: m.name,
    type: m.type,
    city,
    address: addr || undefined,
    id: m.id,
    lat: Number(m.lat.toFixed(6)),
    lon: Number(m.lon.toFixed(6)),
    modes: m.modes?.length ? m.modes : undefined,
    eva: evaFromStopId(m.id),
  };
}

/** German rail stations carry their 7-digit EVA number (80xxxxx) inside DHID-style stop ids. */
export function evaFromStopId(id: string | undefined): string | undefined {
  if (!id) return undefined;
  const m = /de:\d{5}:(80\d{5})(?!\d)/.exec(id);
  return m ? m[1] : undefined;
}

export { clock };
