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

// ---------- reliability ----------

/** How much later than predicted a vehicle of this kind may still arrive (scale of the tail, min). */
const SPREAD: Record<string, number> = { TRAM: 1.5, SUBWAY: 1, BUS: 2.5, COACH: 4, SUBURBAN: 2.5, REGIONAL_RAIL: 3.5, REGIONAL_FAST_RAIL: 3.5, RAIL: 4, LONG_DISTANCE: 6, HIGHSPEED_RAIL: 6, NIGHT_RAIL: 6 };
/** Roughly how long until the next one if a change is missed (min). */
const HEADWAY: Record<string, number> = { TRAM: 10, SUBWAY: 5, BUS: 20, COACH: 60, SUBURBAN: 30, REGIONAL_RAIL: 60, REGIONAL_FAST_RAIL: 60, RAIL: 60, LONG_DISTANCE: 60, HIGHSPEED_RAIL: 60, NIGHT_RAIL: 60 };
const NOUN: Record<string, string> = { TRAM: "трамвай", SUBWAY: "U-Bahn", BUS: "автобус", COACH: "автобус", SUBURBAN: "S-Bahn", REGIONAL_RAIL: "поезд", REGIONAL_FAST_RAIL: "поезд", LONG_DISTANCE: "поезд", HIGHSPEED_RAIL: "поезд" };

export interface Reliability {
  level: "high" | "medium" | "low";
  /** Chance to make every change as planned (0–1). */
  p_all: number;
  /** Minutes the missed changes would cost on average (chance × wait for the next one). */
  risk_min: number;
  /** Why, most important first: «пересадка 2 мин в Thekla — S-Bahn часто опаздывает». */
  reasons: string[];
}

const short = (s: string | undefined) => (s ?? "").replace(/^Leipzig,\s*/i, "").replace(/\s*\((Tram\/Bus|Tram|Bus)\)$/i, "");
const lineOf = (l: MotisLeg) => l.displayName || l.routeShortName || l.tripShortName || "";

/** Chance to miss a change with `slack` minutes when the arriving vehicle is a `mode`. */
export function missChance(slackMin: number, mode: string, live: boolean): number {
  if (slackMin < 0) return 0.95;
  const spread = (SPREAD[mode] ?? 3) * (live ? 1 : 1.5);
  return Math.min(0.95, Math.exp(-(slackMin + 0.5) / spread));
}

/**
 * How likely the plan works out, from what is known now: the margin at each change against how
 * late that kind of vehicle tends to run, live delays, cancellations, replacement buses, missing
 * live data. Stage 2 will replace the spreads with Lotse's own delay statistics.
 */
export function reliability(it: MotisItinerary): Reliability {
  const reasons: { w: number; text: string }[] = [];
  let pAll = 1;
  let risk = 0;
  let prev: MotisLeg | undefined;
  let walk = 0;
  let cancelled = false;
  for (const l of it.legs) {
    if (!isTransit(l)) {
      walk += l.duration / 60;
      continue;
    }
    const line = lineOf(l);
    if (l.cancelled || l.from.cancelled || l.to.cancelled) {
      cancelled = true;
      reasons.push({ w: 100, text: `${line} отменён` });
    }
    if (l.mode === "BUS" && /^(S\s?\d|RE\s?\d|RB\s?\d|S$)/.test(line)) reasons.push({ w: 30, text: `${line}: автобус вместо поезда` });
    const delay = Math.round((t(l.startTime) - t(l.scheduledStartTime)) / MIN);
    if (delay >= 5) reasons.push({ w: 20 + delay, text: `${line} уже опаздывает на ${delay} мин` });
    if (!l.realTime && (l.mode === "SUBURBAN" || l.mode.includes("RAIL"))) reasons.push({ w: 5, text: `${line}: нет живых данных` });
    if (prev) {
      const slack = Math.round((t(l.startTime) - t(prev.endTime)) / MIN - walk);
      const p = missChance(slack, prev.mode, prev.realTime);
      pAll *= 1 - p;
      risk += p * (HEADWAY[l.mode] ?? 30);
      if (p >= 0.15) {
        const where = short(l.from.name);
        reasons.push({ w: 50 * p + 10, text: `пересадка ${Math.max(slack, 0)} мин в ${where}${p >= 0.3 ? ` — ${NOUN[prev.mode] ?? "транспорт"} может опоздать` : ""}` });
      }
    }
    prev = l;
    walk = 0;
  }
  if (cancelled) pAll = Math.min(pAll, 0.1);
  const level: Reliability["level"] = cancelled || pAll < 0.7 ? "low" : pAll < 0.9 || reasons.some((r) => r.w >= 30) ? "medium" : "high";
  return { level, p_all: Math.round(pAll * 100) / 100, risk_min: Math.round(risk * 10) / 10, reasons: reasons.sort((a, b) => b.w - a.w).map((r) => r.text).slice(0, 3) };
}

/**
 * The time you can count on: arrival + what missed changes would cost on average + a little for
 * each change and for long waits. The smallest wins.
 */
export function score(it: MotisItinerary): number {
  const w = longestWait(it).min;
  const r = reliability(it);
  return t(it.endTime) + (r.risk_min + it.transfers * 3) * MIN + Math.max(0, w - 20) * 0.25 * MIN + (r.level === "low" && r.p_all <= 0.1 ? 120 * MIN : 0);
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
