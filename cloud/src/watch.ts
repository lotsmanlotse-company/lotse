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
  /** Stops the vehicle passes after boarding, before the stop where you get off (live times). */
  between?: { name: string; time: string }[];
  alightNotified?: boolean;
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
  /** Minutes before arrival at each stop where you get off to say "скоро выходить". */
  alightLeadMin?: number;
  /** Walking minutes after the last vehicle to the destination. */
  walkAfter?: number;
}

export interface Alert {
  html: string;
  /** Offer a "find alternative" button starting at this leg. */
  altFromLeg?: number;
  /** Ask the bot to look for a plan B from this stop at this time and add it to the message. */
  planB?: { fromStopId: string; fromName: string; at: string; legIdx: number };
}

const MIN = 60_000;
export const POLL_MS = 60_000;
export const LEAD_MS = 45 * MIN;

const shortName = short;

export const DEFAULT_ALIGHT_LEAD = 3;

function stopTime(p: MotisPlace): string | undefined {
  return p.departure ?? p.arrival ?? p.scheduledDeparture ?? p.scheduledArrival;
}

export function createWatch(it: MotisItinerary, chatId: number, id: string, title: string, toPlace: string, alightLeadMin = DEFAULT_ALIGHT_LEAD): Watch {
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
      between: (l.intermediateStops ?? []).map((p) => ({ name: p.name, time: stopTime(p) ?? "" })).filter((x) => x.time),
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
    alightLeadMin,
    walkAfter: Math.round(walk / 60),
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
  const all = [t.from, ...(t.intermediateStops ?? []), t.to];
  const bi = board ? all.indexOf(board) : -1;
  const ai = alight ? all.indexOf(alight) : -1;
  if (bi >= 0 && ai > bi) leg.between = all.slice(bi + 1, ai).map((p) => ({ name: p.name, time: stopTime(p) ?? "" })).filter((x) => x.time);
}

const mins = (a: string, b: string) => Math.round((new Date(b).getTime() - new Date(a).getTime()) / MIN);

function legTitle(l: WatchLeg): string {
  return `${icon(l.mode)} <b>${esc(l.line)}</b>${l.headsign ? ` → ${esc(l.headsign)}` : ""}`;
}

const NOUNS: Record<string, [string, string]> = {
  TRAM: ["трамвай", "трамваю"],
  BUS: ["автобус", "автобусу"],
  COACH: ["автобус", "автобусу"],
  SUBWAY: ["поезд U-Bahn", "поезду U-Bahn"],
};

/** "Трамвай 11" / "трамваю 11" / "поезд S3" — so sentences read naturally. */
export function vehicle(l: { mode: string; line: string }, opts: { dative?: boolean; lower?: boolean } = {}): string {
  const [nom, dat] = NOUNS[l.mode] ?? ["поезд", "поезду"];
  const noun = opts.dative ? dat : nom;
  const word = opts.lower ? noun : noun[0].toUpperCase() + noun.slice(1);
  return `${word} ${l.line}`;
}

/** Ends a sentence without doubling a dot that is already part of a name ("Ratzelstr."). */
const sentence = (s: string) => (/[.!?]$/.test(s) ? s : `${s}.`);

function arrivalLine(w: Watch, now: number): string {
  const last = w.legs[w.legs.length - 1];
  if (!last) return "";
  if (slacks(w, now).some((x) => x.slack < 1)) return `🏁 Если пересадка получится — приедете в <b>${esc(clock(last.arr))}</b>.`;
  const shift = mins(last.schedArr, last.arr);
  return `🏁 Приедете примерно в <b>${esc(clock(last.arr))}</b>${shift > 0 ? ` (по плану было ${esc(clock(last.schedArr))})` : ""}.`;
}

/** Margin at every change still ahead: [{i, slack}]. */
function slacks(w: Watch, now: number): { i: number; slack: number }[] {
  const out: { i: number; slack: number }[] = [];
  for (let i = 1; i < w.legs.length; i++) {
    const prev = w.legs[i - 1];
    const next = w.legs[i];
    if (prev.cancelled || next.cancelled || new Date(next.dep).getTime() < now) continue;
    out.push({ i, slack: mins(prev.arr, next.dep) - (w.walkBefore[i] ?? 0) });
  }
  return out;
}

function transferLine(w: Watch, now: number): string | undefined {
  const s = slacks(w, now);
  if (!s.length) return undefined;
  const worst = s.reduce((a, b) => (b.slack < a.slack ? b : a));
  const where = shortName(w.legs[worst.i].fromName);
  if (worst.slack < 1) return `⚠️ Под угрозой пересадка в ${esc(where)}: запас ${Math.max(worst.slack, 0)} мин.`;
  return worst.slack >= 3
    ? sentence(`🔁 Пересадку успеваете: запас ${worst.slack} мин в ${esc(where)}`)
    : `🔁 Пересадка в ${esc(where)} впритык: запас ${worst.slack} мин — идите без остановок.`;
}

const CALM = "Я слежу дальше и напишу, если что-то изменится.";

/** Compare what we know now with what the person was told. Each alert says what happened,
 *  what it means for this trip and what to do — calmly, so nobody has to guess. */
export function evaluate(w: Watch, now: number): Alert[] {
  const out: Alert[] = [];
  const walk0 = w.walkBefore[0] ?? 0;
  const leaveAtOf = (dep: string) => new Date(new Date(dep).getTime() - (walk0 + 2) * MIN).toISOString();

  w.legs.forEach((l, i) => {
    const depT = new Date(l.dep).getTime();
    if (depT + MIN < now) return; // already gone
    const v = vehicle(l);
    const stop = esc(shortName(l.fromName));

    if (l.cancelled && !l.notifiedCancel) {
      l.notifiedCancel = true;
      out.push({
        html: [`❌ <b>${esc(v)} в ${esc(clock(l.schedDep))} отменён</b>`, sentence(`Остановка: ${stop}`), "Не переживайте — ищу, как доехать иначе."].join("\n"),
        altFromLeg: i,
        planB: { fromStopId: l.fromStopId, fromName: l.fromName, at: new Date(Math.max(now, new Date(l.schedDep).getTime() - 2 * MIN)).toISOString(), legIdx: i },
      });
      return;
    }
    if (l.cancelled) return;

    const shift = mins(l.notifiedDep, l.dep);
    if (Math.abs(shift) >= 2) {
      const delay = mins(l.schedDep, l.dep);
      const was = mins(l.schedDep, l.notifiedDep);
      const beforeLeaving = i === 0 && !w.leaveSent;
      let head: string;
      if (delay > 0 && shift > 0) head = `${delay >= 3 ? "🔴" : "🟡"} <b>${esc(v)} опаздывает на ${delay} мин</b>`;
      else if (delay > 0) head = `🟡 <b>${esc(v)} нагоняет: опоздание ${delay} мин</b> (было ${was})`;
      else if (delay === 0) head = `🟢 <b>${esc(v)} снова по расписанию</b>`;
      else head = `🟡 <b>${esc(v)} уходит на ${-delay} мин раньше</b>`;

      const lines = [head, `Отправление с ${stop}: <b>${esc(clock(l.dep))}</b>${delay !== 0 ? ` вместо ${esc(clock(l.schedDep))}` : ""}.`];
      if (beforeLeaving) {
        const tail = shift > 0 ? ` вместо ${esc(clock(leaveAtOf(l.notifiedDep)))} — можно не спешить` : ` — на ${-shift} мин раньше, чем собирались`;
        lines.push(`👉 <b>Выходите в ${esc(clock(leaveAtOf(l.dep)))}</b>${tail}.`);
      } else if (i === 0 || new Date(w.legs[i - 1].arr).getTime() <= now) {
        lines.push(shift > 0 ? "👉 Ничего делать не нужно — подождите на остановке." : `👉 Будьте на остановке к <b>${esc(clock(l.dep))}</b>.`);
      } else {
        lines.push(shift > 0 ? "👉 Это ваша пересадка — времени на неё стало больше." : "👉 Это ваша пересадка — времени на неё стало меньше, запас ниже.");
      }
      lines.push(arrivalLine(w, now));
      const t = transferLine(w, now);
      if (t) lines.push(t);
      lines.push(CALM);
      out.push({ html: lines.join("\n") });
      l.notifiedDep = l.dep;
    }

    if (l.track && l.notifiedTrack && l.track !== l.notifiedTrack) {
      out.push({
        html: [
          `🔀 <b>${esc(v)}: другой путь — ${esc(l.track)} вместо ${esc(l.notifiedTrack)}</b>`,
          `Отправление с ${stop} в <b>${esc(clock(l.dep))}</b>${mins(l.schedDep, l.dep) > 0 ? ` (опоздание ${mins(l.schedDep, l.dep)} мин)` : ""}.`,
          `👉 Идите сразу к пути <b>${esc(l.track)}</b> — смотрите на табло, номер пути крупно над платформой.`,
          CALM,
        ].join("\n"),
      });
      l.notifiedTrack = l.track;
    } else if (l.track && !l.notifiedTrack) {
      l.notifiedTrack = l.track;
    }
  });

  // Transfers: margin = next departure − previous arrival − walking in between.
  for (const { i, slack } of slacks(w, now)) {
    const prev = w.legs[i - 1];
    const next = w.legs[i];
    const walk = w.walkBefore[i] ?? 0;
    const where = esc(shortName(next.fromName));
    if (slack < 1 && !w.slackWarned[i]) {
      w.slackWarned[i] = true;
      const lines = [
        `⚠️ <b>Пересадка в ${where} под угрозой</b>`,
        `${esc(vehicle(prev))} прибудет в <b>${esc(clock(prev.arr))}</b>, ${esc(vehicle(next, { lower: true }))} уходит в <b>${esc(clock(next.dep))}</b>, идти ${walk} мин — ${slack <= 0 ? "запаса нет" : `запас ${slack} мин`}.`,
      ];
      if (slack >= -1) lines.push(`👉 <b>План А:</b> выходите первым и сразу идите к ${esc(vehicle(next, { dative: true, lower: true }))} — шанс успеть есть.`);
      else lines.push(`Скорее всего, на ${esc(vehicle(next, { lower: true }))} не успеть.`);
      lines.push(slack >= -1 ? "Если не получится — ищу План Б:" : "Ищу План Б:");
      out.push({
        html: lines.join("\n"),
        altFromLeg: i,
        planB: { fromStopId: prev.toStopId, fromName: prev.toName, at: prev.arr, legIdx: i },
      });
    } else if (slack >= 2 && w.slackWarned[i]) {
      w.slackWarned[i] = false;
      out.push({
        html: [`🟢 <b>Пересадка в ${where} снова успевает</b>`, `Запас ${slack} мин. План прежний: ${esc(vehicle(next, { lower: true }))} в <b>${esc(clock(next.dep))}</b>.`, CALM].join("\n"),
      });
    }
  }

  // "Скоро выходить": a few minutes before the vehicle reaches the stop where you get off.
  // No GPS needed — we follow your vehicle's live position in the timetable.
  const lead = w.alightLeadMin ?? DEFAULT_ALIGHT_LEAD;
  w.legs.forEach((l, i) => {
    if (l.cancelled || l.alightNotified) return;
    const dep = new Date(l.dep).getTime();
    const arr = new Date(l.arr).getTime();
    if (now < dep || now >= arr + MIN || now < arr - lead * MIN) return;
    l.alightNotified = true;
    const left = Math.max(0, Math.round((arr - now) / MIN));
    const stopsLeft = (l.between ?? []).filter((x) => new Date(x.time).getTime() > now).length + 1;
    const where = esc(shortName(l.toName));
    const last = i === w.legs.length - 1;
    const head = left <= 1 ? `🔔 <b>Выходите на этой остановке: ${where}</b>` : `🔔 <b>Через ${left} мин выходить: ${where}</b>`;
    const lines = [head];
    if (left > 1) lines.push(stopsLeft === 1 ? "Следующая остановка — ваша." : `Осталось остановок: ${stopsLeft}.`);
    if (!last) {
      const next = w.legs[i + 1];
      const walk = w.walkBefore[i + 1] ?? 0;
      const slack = mins(l.arr, next.dep) - walk;
      lines.push(
        `Дальше пересадка: ${legTitle(next)} в <b>${esc(clock(next.dep))}</b>${next.fromName !== l.toName ? ` с ${esc(shortName(next.fromName))}` : ""}${walk ? ` — идти ${walk} мин` : ""}, запас ${Math.max(slack, 0)} мин.`,
      );
      if (slack < 1) lines.push("👉 Выходите первым и сразу идите на пересадку.");
    } else {
      const walkEnd = w.walkAfter ?? 0;
      lines.push(walkEnd ? `Дальше пешком ${walkEnd} мин — и вы на месте.` : "Это конечная точка поездки.");
    }
    out.push({ html: lines.join("\n") });
  });

  // Time to leave: first departure − walk to the stop − 2 min.
  const first = w.legs[0];
  if (first && !w.leaveSent && !first.cancelled) {
    const leaveAt = new Date(first.dep).getTime() - (walk0 + 2) * MIN;
    if (now >= leaveAt && now < new Date(first.dep).getTime()) {
      w.leaveSent = true;
      const delay = mins(first.schedDep, first.dep);
      const lines = [
        `🚶 <b>Пора идти на остановку</b>`,
        sentence(`${legTitle(first)} уходит в <b>${esc(clock(first.dep))}</b> с ${esc(shortName(first.fromName))}${first.track ? `, путь ${esc(first.track)}` : ""}`),
      ];
      if (walk0) lines.push(`Идти ${walk0} мин — с запасом 2 мин.`);
      lines.push(delay > 0 ? `Опоздание ${delay} мин уже учтено.` : "Идёт по расписанию.");
      lines.push(arrivalLine(w, now));
      const t = transferLine(w, now);
      if (t) lines.push(t);
      out.push({ html: lines.join("\n") });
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
