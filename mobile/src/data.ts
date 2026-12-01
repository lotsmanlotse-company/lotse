// Live data on the phone: Transitous directly (same client and answers as Lotse Core), so the app
// needs no server and no keys. Every time, line and platform comes from these answers.

import { loadConfig, REPO_URL } from "../../core/src/config.js";
import { planTrip, tripStatus } from "../../core/src/api.js";
import { describeMatch, Transitous, TRANSITOUS_ATTRIBUTION, type MotisItinerary } from "../../core/src/transitous.js";
import { clock } from "../../core/src/time.js";
import type { TripData } from "../../desktop/src/trip.js";
import type { PlanInput, PlanResult, TripStatus } from "../../desktop/src/lotse.js";

export const APP_VERSION = "0.1.3";

export const cfg = { ...loadConfig({}), userAgent: `Lotse/${APP_VERSION}-android (+${REPO_URL})` };

export type Found = ReturnType<typeof describeMatch>;
export type Plan = PlanResult & { raw_itineraries: MotisItinerary[] };

export interface PhoneData extends TripData {
  find(query: string): Promise<Found[]>;
  whatIsHere(lat: number, lon: number): Promise<Found | undefined>;
}

export function makeData(tr = new Transitous(cfg)): PhoneData {
  return {
    async plan(p: PlanInput): Promise<Plan> {
      const r = await planTrip(tr, cfg, {
        from: p.from,
        to: p.to,
        time: p.time,
        arrive_by: p.arrive_by,
        walking_speed_kmh: p.walking_speed_kmh,
        transfer_buffer_min: p.transfer_buffer_min,
        step_free: p.step_free,
        only: p.only,
        except: p.except,
        max_results: 4,
        raw: true,
        refine: true,
      });
      return { ...(r as unknown as PlanResult), source: TRANSITOUS_ATTRIBUTION, fetched_at: clock(new Date().toISOString()) ?? "", raw_itineraries: r.raw_itineraries ?? [] };
    },
    async trip(tripId: string): Promise<TripStatus> {
      const r = await tripStatus(tr, tripId);
      return { ...r, checked_at: r.checked_at ?? "", source: TRANSITOUS_ATTRIBUTION };
    },
    async find(query: string) {
      return (await tr.geocode(query, { limit: 6 })).map(describeMatch);
    },
    async whatIsHere(lat: number, lon: number) {
      const m = await tr.reverseGeocode(lat, lon);
      return m[0] ? describeMatch(m[0]) : undefined;
    },
  };
}
