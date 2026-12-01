// One watched trip: the same watch logic as the Telegram bot (cloud/src/watch.ts), fed once a
// minute by Lotse Core (computer) or by Transitous directly (phone app). Pure functions plus one
// async refresh — easy to test.

import { activeLegs, applyTrip, createWatch, evaluate, isOver, LEAD_MS, type Alert, type Watch } from "../../cloud/src/watch.js";
import { formatPlanB, icon, short } from "../../cloud/src/format.js";
import { esc } from "../../cloud/src/telegram.js";
import { clock } from "../../core/src/time.js";
import type { MotisItinerary } from "../../core/src/transitous.js";
import type { PlanInput, PlanResult, TripStatus } from "./lotse.js";

/** Where live data comes from: Lotse Core on the computer, Transitous directly on the phone. */
export interface TripData {
  trip(tripId: string): Promise<TripStatus>;
  plan(p: PlanInput): Promise<PlanResult & { raw_itineraries: MotisItinerary[] }>;
}

const MIN = 60_000;

export interface TripMeta {
  title: string;
  fromValue: string;
  fromLabel: string;
  toValue: string;
  toLabel: string;
  fromLat?: number;
  fromLon?: number;
  toLat?: number;
  toLon?: number;
}

export interface PlanBOffer {
  itinerary: MotisItinerary;
  html: string;
}

export interface FeedItem {
  at: number;
  html: string;
  kind: "alert" | "info";
  /** Leg index for «🔁 Другие варианты». */
  altFromLeg?: number;
  planB?: PlanBOffer;
}

export interface Trip {
  id: string;
  meta: TripMeta;
  it: MotisItinerary;
  watch: Watch;
  startedAt: number;
  /** Scheduled arrival when the trip was chosen: the promise we check against. */
  promisedArr: string;
  leaveSoonSent?: boolean;
  checkedAt?: number;
  source?: string;
  stale?: string;
  feed: FeedItem[];
  ended?: boolean;
}

export type Phase = "before" | "go" | "riding" | "arrived" | "over";

export function newTrip(it: MotisItinerary, meta: TripMeta, id: string, now: number, alightLead = 3): Trip {
  const watch = createWatch(it, 0, id, meta.title, meta.toValue, alightLead);
  const last = watch.legs[watch.legs.length - 1];
  return { id, meta, it, watch, startedAt: now, promisedArr: last?.schedArr ?? it.endTime, feed: [] };
}

/** When to leave the house, following live delays: first departure − walk − 2 min. */
export function leaveAt(t: Trip): number {
  const first = t.watch.legs[0];
  if (!first) return new Date(t.it.startTime).getTime();
  return new Date(first.dep).getTime() - ((t.watch.walkBefore[0] ?? 0) + 2) * MIN;
}

export function arrival(t: Trip): number {
  const last = t.watch.legs[t.watch.legs.length - 1];
  return last ? new Date(last.arr).getTime() + (t.watch.walkAfter ?? 0) * MIN : new Date(t.it.endTime).getTime();
}

export function phase(t: Trip, now: number): Phase {
  if (t.ended || isOver(t.watch, now)) return "over";
  const first = t.watch.legs[0];
  if (now < leaveAt(t)) return "before";
  if (first && now < new Date(first.dep).getTime()) return "go";
  if (now < arrival(t)) return "riding";
  return "arrived";
}

/** Poll the vehicles from 45 minutes before the trip until it is over. */
export function due(t: Trip, now: number): boolean {
  return !t.ended && !isOver(t.watch, now) && now >= new Date(t.watch.start).getTime() - LEAD_MS;
}

/** Fresh live times for every leg still ahead. Keeps old data (marked stale) if a call fails. */
export async function refresh(t: Trip, lotse: TripData, now: number): Promise<void> {
  let failed: string | undefined;
  for (const i of activeLegs(t.watch, now)) {
    try {
      const s = await lotse.trip(t.watch.legs[i].tripId);
      applyTrip(t.watch, i, s.raw_trip);
      t.source = s.source;
    } catch (e) {
      failed = (e as Error).message;
    }
  }
  t.checkedAt = now;
  t.stale = failed;
}

/** Everything worth telling right now: the bot's alerts plus a heads-up before leaving. */
export function alerts(t: Trip, now: number, notifyLeadMin: number): Alert[] {
  const out: Alert[] = [];
  const first = t.watch.legs[0];
  const leave = leaveAt(t);
  if (first && !t.leaveSoonSent && !t.watch.leaveSent && notifyLeadMin > 0 && now >= leave - notifyLeadMin * MIN && now < leave) {
    t.leaveSoonSent = true;
    const m = Math.max(1, Math.round((leave - now) / MIN));
    out.push({
      html: [
        `⏰ <b>Через ${m} мин выходить</b> — в <b>${esc(clock(new Date(leave).toISOString()))}</b>`,
        `${icon(first.mode)} <b>${esc(first.line)}</b>${first.headsign ? ` → ${esc(first.headsign)}` : ""} уходит в <b>${esc(clock(first.dep))}</b> с ${esc(short(first.fromName))}${first.track ? `, путь ${esc(first.track)}` : ""}.`,
        "Одевайтесь — я скажу, когда пора идти.",
      ].join("\n"),
    });
  }
  return [...out, ...evaluate(t.watch, now)];
}

/** Finds a way on from the stop where the plan broke, worded like the bot's «План Б». */
export async function findPlanB(t: Trip, req: NonNullable<Alert["planB"]>, lotse: TripData, opts: Omit<PlanInput, "from" | "to" | "time">, now: number): Promise<PlanBOffer | undefined> {
  const res = await lotse.plan({ ...opts, from: req.fromStopId || req.fromName, to: t.meta.toValue, time: req.at });
  const at = new Date(req.at).getTime();
  const its = res.raw_itineraries;
  const it = its.find((x) => new Date(x.startTime).getTime() >= at - MIN) ?? its[0];
  if (!it) return undefined;
  return { itinerary: it, html: formatPlanB(it, t.promisedArr, now).html };
}

/** Follow Plan B from now on: a new watch, same destination, the old promise kept for the journal. */
export function switchTo(t: Trip, it: MotisItinerary, now: number, alightLead = 3): Trip {
  const next = newTrip(it, t.meta, t.id, now, alightLead);
  next.promisedArr = t.promisedArr;
  next.startedAt = t.startedAt;
  next.feed = [{ at: now, kind: "info", html: "👁 <b>Веду по Плану Б.</b> Старый маршрут больше не отслеживаю." }, ...t.feed];
  return next;
}

export interface JournalEntry {
  id: string;
  at: number;
  title: string;
  from: string;
  to: string;
  plannedLeave: string;
  promisedArr: string;
  actualArr: string;
  arrDelayMin: number;
  changes: number;
  lines: string[];
  alerts: number;
  outcome?: "ok" | "miss";
}

export function journalEntry(t: Trip): JournalEntry {
  const last = t.watch.legs[t.watch.legs.length - 1];
  const actualArr = last?.arr ?? t.it.endTime;
  return {
    id: t.id,
    at: t.startedAt,
    title: t.meta.title,
    from: t.meta.fromLabel,
    to: t.meta.toLabel,
    plannedLeave: new Date(leaveAt(t)).toISOString(),
    promisedArr: t.promisedArr,
    actualArr,
    arrDelayMin: Math.round((new Date(actualArr).getTime() - new Date(t.promisedArr).getTime()) / MIN),
    changes: Math.max(0, t.watch.legs.length - 1),
    lines: t.watch.legs.map((l) => l.line),
    alerts: t.feed.filter((f) => f.kind === "alert").length,
  };
}

/** Telegram start parameter (A–Z a–z 0–9 _ -, up to 64): the bot re-plans the same trip and watches it. */
export function handoffPayload(t: Trip): string | undefined {
  const { fromLat, fromLon, toLat, toLon } = t.meta;
  if ([fromLat, fromLon, toLat, toLon].some((x) => x === undefined || !Number.isFinite(x) || x! <= 0)) return undefined;
  const c = (x: number) => Math.round(x * 1e5);
  const minute = Math.round(new Date(t.it.startTime).getTime() / MIN);
  return `w${c(fromLat!)}_${c(fromLon!)}_${c(toLat!)}_${c(toLon!)}_${minute}`;
}

export const BOT = "lotse_lotsman_bot";

export function handoffLink(t: Trip): string | undefined {
  const p = handoffPayload(t);
  return p ? `https://t.me/${BOT}?start=${p}` : undefined;
}

/** Plain text for a system notification or for reading aloud. */
export function plain(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+\n/g, "\n")
    .trim();
}
