// Watching one chosen trip: what we know, what we already told the user, and what changed.
// Pure logic — the Durable Object feeds it fresh trip data once a minute.

import type { MotisItinerary, MotisLeg, MotisPlace } from "../../core/src/transitous.js";
import { lineName } from "../../core/src/transitous.js";
import { clock } from "../../core/src/time.js";
import { esc } from "./telegram.js";
import { icon, short } from "./format.js";

export interface WatchLeg {
  tripId: string;
  mode: string;
  line: string;
  headsign?: string;
  fromStopId: string;
  fromName: string;
  toStopId: string;
  toName: string;
  schedDep: string;
  schedArr: string;
  dep: string;
  arr: string;
  track?: string;
  cancelled: boolean;
  notifiedDep: string;
  notifiedTrack?: string;
  notifiedCancel: boolean;
}

export interface Watch {
  id: string;
  chatId: number;
  title: string;
  toPlace: string;
  /** Walking minutes before each transit leg (index 0 = from the start to the first stop). */
  walkBefore: number[];
  legs: WatchLeg[];
  start: string;
  end: string;
  leaveSent: boolean;
  slackWarned: boolean[];
  finished: boolean;
}

export interface Alert {
  html: string;
  /** Offer a "find alternative" button starting at this leg. */
  altFromLeg?: number;
}

const MIN = 60_000;
export const POLL_MS = 60_000;
export const LEAD_MS = 45 * MIN;

const shortName = short;

export function createWatch(it: MotisItinerary, chatId: number, id: string, title: string, toPlace: string): Watch {
  const legs: WatchLeg[] = [];
  const walkBefore: number[] = [];
  let walk = 0;
  for (const l of it.legs) {
    if (!l.tripId || l.mode === "WALK" || l.mode === "BIKE" || l.mode === "CAR") {
      walk += l.duration;
      continue;
    }
    walkBefore.push(Math.round(walk / 60));
    walk = 0;
    legs.push({
      tripId: l.tripId,
      mode: l.mode,
      line: lineName(l) ?? l.mode,
      headsign: l.headsign,
      fromStopId: l.from.stopId ?? "",
      fromName: l.from.name,
      toStopId: l.to.stopId ?? "",
      toName: l.to.name,
      schedDep: l.scheduledStartTime,
      schedArr: l.scheduledEndTime,
      dep: l.startTime,
      arr: l.endTime,
      track: l.from.track,
      cancelled: !!(l.cancelled || l.from.cancelled),
      notifiedDep: l.startTime,
      notifiedTrack: l.from.track,
      notifiedCancel: false,
    });
  }
  return {
    id,
    chatId,
    title,
    toPlace,
    walkBefore,
    legs,
    start: it.startTime,
    end: it.endTime,
    leaveSent: false,
    slackWarned: legs.map(() => false),
    finished: false,
  };
}

/** When the Durable Object should look at this watch again (undefined = never). */
export function nextCheck(w: Watch, now: number): number | undefined {
  if (w.finished) return undefined;
  const begin = new Date(w.start).getTime() - LEAD_MS;
  if (now < begin) return begin;
  return now + POLL_MS;
}

export function isOver(w: Watch, now: number): boolean {
  const lastArr = w.legs.length ? new Date(w.legs[w.legs.length - 1].arr).getTime() : new Date(w.end).getTime();
  return now > Math.max(lastArr, new Date(w.end).getTime()) + 5 * MIN;
}

/** Legs still worth polling: not arrived yet (2 min grace). */
export function activeLegs(w: Watch, now: number): number[] {
  return w.legs.map((l, i) => ({ l, i })).filter(({ l }) => new Date(l.arr).getTime() + 2 * MIN > now).map(({ i }) => i);
}

function findStop(trip: MotisLeg, stopId: string, name: string): MotisPlace | undefined {
  const all = [trip.from, ...(trip.intermediateStops ?? []), trip.to];
  return all.find((s) => s.stopId === stopId) ?? all.find((s) => s.name === name);
}

/** Merge a fresh /trip answer into one watched leg. */
export function applyTrip(w: Watch, legIdx: number, trip: MotisItinerary): void {
  const leg = w.legs[legIdx];
  const t = trip.legs?.[0];
  if (!leg || !t) return;
  const board = findStop(t, leg.fromStopId, leg.fromName);
  const alight = findStop(t, leg.toStopId, leg.toName);
  if (board?.departure) leg.dep = board.departure;
  if (alight?.arrival) leg.arr = alight.arrival;
  if (board?.track) leg.track = board.track;
  leg.cancelled = !!(t.cancelled || board?.cancelled || alight?.cancelled);
}

const mins = (a: string, b: string) => Math.round((new Date(b).getTime() - new Date(a).getTime()) / MIN);

function legTitle(l: WatchLeg): string {
  return `${icon(l.mode)} <b>${esc(l.line)}</b>${l.headsign ? ` → ${esc(l.headsign)}` : ""}`;
}

/** Compare what we know now with what the user was told; return messages to send (style B: one bold line). */
export function evaluate(w: Watch, now: number): Alert[] {
  const out: Alert[] = [];
  const walk0 = w.walkBefore[0] ?? 0;
  const leaveAtOf = (dep: string) => new Date(new Date(dep).getTime() - (walk0 + 2) * MIN).toISOString();
  w.legs.forEach((l, i) => {
    const depT = new Date(l.dep).getTime();
    if (depT + MIN < now) return; // already gone
    if (l.cancelled && !l.notifiedCancel) {
      l.notifiedCancel = true;
      out.push({ html: `❌ <b>${esc(l.line)} отменён</b> — ${esc(clock(l.schedDep))}, ${esc(shortName(l.fromName))}. Запасной вариант ↓`, altFromLeg: i });
      return;
    }
    if (l.cancelled) return;
    const shift = mins(l.notifiedDep, l.dep);
    if (Math.abs(shift) >= 2) {
      const delay = mins(l.schedDep, l.dep);
      const d = delay > 0 ? `+${delay} мин` : delay < 0 ? `${delay} мин` : "по расписанию";
      const colour = delay >= 3 ? "🔴" : delay > 0 ? "🟡" : "🟢";
      // Before leaving home the useful part is the new time to leave.
      const action =
        i === 0 && !w.leaveSent
          ? `выходите в <b>${esc(clock(leaveAtOf(l.dep)))}</b>, а не в ${esc(clock(leaveAtOf(l.notifiedDep)))}`
          : `теперь в <b>${esc(clock(l.dep))}</b> с ${esc(shortName(l.fromName))}`;
      out.push({ html: `${colour} <b>${esc(l.line)} ${d}</b> — ${action}` });
      l.notifiedDep = l.dep;
    }
    if (l.track && l.notifiedTrack && l.track !== l.notifiedTrack) {
      out.push({ html: `🔀 <b>${esc(l.line)}: путь ${esc(l.track)}</b> (был ${esc(l.notifiedTrack)}) · ${esc(clock(l.dep))}, ${esc(shortName(l.fromName))}` });
      l.notifiedTrack = l.track;
    } else if (l.track && !l.notifiedTrack) {
      l.notifiedTrack = l.track;
    }
  });

  // Transfers: margin = next departure − previous arrival − walking in between.
  for (let i = 1; i < w.legs.length; i++) {
    const prev = w.legs[i - 1];
    const next = w.legs[i];
    if (prev.cancelled || next.cancelled) continue;
    if (new Date(next.dep).getTime() < now) continue;
    const slack = mins(prev.arr, next.dep) - (w.walkBefore[i] ?? 0);
    if (slack < 1 && !w.slackWarned[i]) {
      w.slackWarned[i] = true;
      out.push({
        html: `🔴 <b>Пересадка не успевает</b> — запас ${slack} мин в ${esc(shortName(next.fromName))}: ${esc(prev.line)} прибывает в ${esc(clock(prev.arr))}, ${esc(next.line)} уходит в ${esc(clock(next.dep))}, идти ${w.walkBefore[i] ?? 0} мин`,
        altFromLeg: i,
      });
    } else if (slack >= 2 && w.slackWarned[i]) {
      w.slackWarned[i] = false;
      out.push({ html: `🟢 <b>Пересадка снова успевает</b> — запас ${slack} мин в ${esc(shortName(next.fromName))}` });
    }
  }

  // Time to leave: first departure − walk to the stop − 2 min.
  const first = w.legs[0];
  if (first && !w.leaveSent && !first.cancelled) {
    const leaveAt = new Date(first.dep).getTime() - (walk0 + 2) * MIN;
    if (now >= leaveAt && now < new Date(first.dep).getTime()) {
      w.leaveSent = true;
      out.push({
        html: `🚶 <b>Пора выходить</b> — ${legTitle(first)} в <b>${esc(clock(first.dep))}</b>, ${esc(shortName(first.fromName))}${first.track ? `, путь ${esc(first.track)}` : ""}${walk0 ? ` · идти ${walk0} мин` : ""}`,
      });
    }
  }
  return out;
}

export function describeWatch(w: Watch): string {
  const first = w.legs[0];
  const last = w.legs[w.legs.length - 1];
  if (!first || !last) return esc(w.title);
  return `${esc(w.title)}: ${legTitle(first)} в ${esc(clock(first.dep))} → прибытие ${esc(clock(last.arr))}`;
}
