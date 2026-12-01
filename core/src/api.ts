// The two answers every Lotse app needs — a route and the live state of one vehicle — without the
// MCP layer, so Lotse Core (tools.ts) and the phone app (mobile/) build them the same way.

import type { Config } from "./config.js";
import { resolvePlace } from "./places.js";
import { clock, delayMinutes, parseUserTime } from "./time.js";
import { lineName, mapItinerary, type MotisItinerary, type MotisLeg, type Transitous } from "./transitous.js";
import { describeFilter, modesFor, type Category } from "./modes.js";
import { laterStart, longestWait, rankItineraries, reliability } from "./rank.js";

export interface PlanArgs {
  from: string;
  to: string;
  time?: string;
  arrive_by?: boolean;
  walking_speed_kmh?: number;
  transfer_buffer_min?: number;
  step_free?: boolean;
  max_results?: number;
  only?: Category[];
  except?: Category[];
  /** Add the MOTIS itineraries themselves (for watching a trip and drawing it). */
  raw?: boolean;
  /**
   * If the best option waits long somewhere, ask once more («arrive by» its arrival) for the one
   * that leaves later and arrives as early. Costs one more router call.
   */
  refine?: boolean;
}

/** MOTIS itinerary for the apps: the line geometry stays (the map draws it), walking steps go. */
export function slimItinerary(it: MotisItinerary): MotisItinerary {
  return { ...it, legs: it.legs.map(({ steps: _s, ...l }: MotisLeg & { steps?: unknown }) => l) };
}

export async function planTrip(tr: Transitous, cfg: Config, a: PlanArgs, now: Date = new Date()) {
  const [from, to] = await Promise.all([resolvePlace(tr, a.from), resolvePlace(tr, a.to)]);
  const time = parseUserTime(a.time, now);
  const base = {
    from: from.routerValue,
    to: to.routerValue,
    walkingSpeedKmh: a.walking_speed_kmh ?? cfg.walkingSpeedKmh,
    transferBufferMin: a.transfer_buffer_min ?? cfg.transferBufferMin,
    stepFree: a.step_free,
    modes: modesFor(a.only, a.except),
  };
  const res = await tr.plan({ ...base, time, arriveBy: a.arrive_by, maxResults: a.max_results ?? 3 });
  let its = rankItineraries(res.itineraries);
  let refined = false;
  if (a.refine && !a.arrive_by && its[0] && longestWait(its[0]).min >= 20) {
    try {
      const again = await tr.plan({ ...base, time: new Date(its[0].endTime), arriveBy: true, maxResults: 3 });
      const later = laterStart(its[0], again.itineraries);
      if (later) {
        its = [later, ...its];
        refined = true;
      }
    } catch {
      /* keep the first answer */
    }
  }
  const options = its.map((it) => ({ ...mapItinerary(it, now), reliability: reliability(it) }));
  // The fastest on paper lost to a surer one: say so, so the order is not a mystery.
  const fastest = its.reduce<MotisItinerary | undefined>((a, b) => (!a || new Date(b.endTime) < new Date(a.endTime) ? b : a), undefined);
  const saferNote =
    its[0] && fastest && fastest !== its[0] && reliability(fastest).level !== "high"
      ? `Самый быстрый на бумаге вариант (${clock(fastest.endTime)}) рискованный: ${reliability(fastest).reasons[0] ?? "ненадёжные пересадки"}. Первым — надёжнее.`
      : undefined;
  const walkOnly = (res.direct ?? []).find((d) => d.legs.every((l) => l.mode === "WALK"));
  return {
    from: { understood_as: from.label, alternatives: from.alternatives, lat: from.lat, lon: from.lon },
    to: { understood_as: to.label, alternatives: to.alternatives, lat: to.lat, lon: to.lon },
    searched_for: time ? `${a.arrive_by ? "прибытие к" : "отправление с"} ${clock(time.toISOString())}` : "сейчас",
    transport_filter: describeFilter(a.only, a.except),
    walking_speed_kmh: a.walking_speed_kmh ?? cfg.walkingSpeedKmh,
    walk_only_min: walkOnly ? Math.round(walkOnly.duration / 60) : undefined,
    options,
    note: options.length
      ? undefined
      : a.only?.length || a.except?.length
        ? "Маршрутов с таким транспортом нет. Попробуйте без фильтра или с другим видом транспорта."
        : "Маршрутов не найдено. Попробуйте другое время или уточните места.",
    /** The first option leaves later than the router first offered and arrives just as early. */
    later_start: refined || undefined,
    safer_note: saferNote,
    raw_itineraries: a.raw ? its.map(slimItinerary) : undefined,
  };
}

export async function tripStatus(tr: Transitous, tripId: string, now: Date = new Date()) {
  const trip = await tr.trip(tripId);
  const leg = trip.legs.find((l) => l.mode !== "WALK");
  if (!leg) throw new Error("Рейс не найден или уже закончился.");
  const stops = [leg.from, ...(leg.intermediateStops ?? []), leg.to].map((p) => ({
    name: p.name,
    arrival: p.arrival ? clock(p.arrival) : undefined,
    departure: p.departure ? clock(p.departure) : undefined,
    delay_min: delayMinutes(p.departure ?? p.arrival, p.scheduledDeparture ?? p.scheduledArrival),
    platform: p.track ?? p.scheduledTrack,
    cancelled: p.cancelled || undefined,
  }));
  return {
    line: lineName(leg),
    headsign: leg.headsign,
    realtime: leg.realTime,
    cancelled: leg.cancelled || undefined,
    stops,
    checked_at: clock(now.toISOString()),
    raw_trip: slimItinerary(trip),
  };
}
