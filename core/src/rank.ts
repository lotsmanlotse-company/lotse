// Which route to recommend. The router answers with a Pareto set sorted by departure: an option
// that leaves 5 minutes earlier but arrives 20 minutes later (with an hour's wait in between)
// comes first. People want the earliest arrival, few changes, and no pointless waiting.

import type { MotisItinerary, MotisLeg } from "./transitous.js";

const MIN = 60_000;
const t = (iso: string) => new Date(iso).getTime();

export const isTransit = (l: MotisLeg) => l.mode !== "WALK" && l.mode !== "BIKE" && l.mode !== "CAR";

/** Longest wait between two vehicles (minutes), walking between them not counted. */
export function longestWait(it: MotisItinerary): { min: number; at?: string } {
  let best = { min: 0, at: undefined as string | undefined };
  let lastArr: number | undefined;
  let walk = 0;
  let where: string | undefined;
  for (const l of it.legs) {
    if (!isTransit(l)) {
      walk += l.duration * 1000;
      continue;
    }
    if (lastArr !== undefined) {
      const wait = Math.round((t(l.startTime) - lastArr - walk) / MIN);
      if (wait > best.min) best = { min: wait, at: l.from.name ?? where };
    }
    lastArr = t(l.endTime);
    where = l.to.name;
    walk = 0;
  }
  return best;
}

/** Earlier arrival wins; each change costs 5 minutes; a wait over 20 minutes costs a little more. */
export function score(it: MotisItinerary): number {
  const w = longestWait(it).min;
  return t(it.endTime) + it.transfers * 5 * MIN + Math.max(0, w - 20) * 0.25 * MIN;
}

/** Best first; options arriving more than 2 hours after the best are dropped. */
export function rankItineraries(its: MotisItinerary[]): MotisItinerary[] {
  if (its.length <= 1) return its.slice();
  const sorted = its.slice().sort((a, b) => score(a) - score(b) || t(a.startTime) - t(b.startTime));
  const bestArr = t(sorted[0].endTime);
  return sorted.filter((x, i) => i === 0 || t(x.endTime) - bestArr <= 120 * MIN);
}

/**
 * From an «arrive by» search for the best option's arrival: the option that leaves latest and still
 * arrives no later, without more changes — so nobody waits an hour at a platform for nothing.
 */
export function laterStart(best: MotisItinerary, candidates: MotisItinerary[]): MotisItinerary | undefined {
  const pick = candidates
    .filter((x) => t(x.endTime) <= t(best.endTime) && t(x.startTime) >= t(best.startTime) + 10 * MIN && x.transfers <= best.transfers)
    .sort((a, b) => t(b.startTime) - t(a.startTime))[0];
  return pick;
}
