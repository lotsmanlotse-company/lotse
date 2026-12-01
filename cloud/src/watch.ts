// Watching one chosen trip: what we know, what we already told the user, and what changed.
// Pure logic — the Durable Object feeds it fresh trip data once a minute.

import type { MotisItinerary, MotisLeg, MotisPlace } from "../../core/src/transitous.js";
import { lineName } from "../../core/src/transitous.js";
import { clock } from "../../core/src/time.js";
import { esc } from "./telegram.js";
import { distanceM } from "../../core/src/places.js";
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
  between?: { name: string; time: string; lat?: number; lon?: number }[];
  alightNotified?: boolean;
  fromLat?: number;
  fromLon?: number;
  toLat?: number;
  toLon?: number;
  notBoarded?: boolean;
  missedStop?: boolean;
}

/** One live-location sample. Kept only inside an active watch and dropped with it. */
export interface Pos {
  lat: number;
  lon: number;
  at: number;
  acc?: number;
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
  /** Latest live position and the one before it (for speed and direction). */
  pos?: Pos;
  prevPos?: Pos;
  /** Live location is on for this trip (the "I can see you" note was sent). */
  live?: boolean;
  /** GPS says you left the plan (did not board / rode past): old-plan alerts pause until Plan B or "всё в порядке". */
  offPlan?: boolean;
}

export interface Alert {
  /** Location-based guess: offer "✅ Я еду, всё в порядке" in case it is wrong. */
  guess?: boolean;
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
      between: (l.intermediateStops ?? []).map((p) => ({ name: p.name, time: stopTime(p) ?? "", lat: p.lat, lon: p.lon })).filter((x) => x.time),
      fromLat: l.from.lat,
      fromLon: l.from.lon,
      toLat: l.to.lat,
      toLon: l.to.lon,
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
  if (bi >= 0 && ai > bi) leg.between = all.slice(bi + 1, ai).map((p) => ({ name: p.name, time: stopTime(p) ?? "", lat: p.lat, lon: p.lon })).filter((x) => x.time);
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
  if (w.offPlan) return out;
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
  // Without GPS we follow your vehicle's live position in the timetable.
  const lead = w.alightLeadMin ?? DEFAULT_ALIGHT_LEAD;
  w.legs.forEach((l, i) => {
    if (l.cancelled || l.alightNotified) return;
    const dep = new Date(l.dep).getTime();
    const arr = new Date(l.arr).getTime();
    if (now < dep || now >= arr + MIN || now < arr - lead * MIN) return;
    if (gpsSaysFar(w, l, now, lead)) return; // live location knows better: the stop is still far
    l.alightNotified = true;
    out.push({ html: alightMessage(w, i, now) });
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

/** "🔔 Через 3 мин выходить: …" with stops left and what comes next. */
function alightMessage(w: Watch, i: number, now: number, gps?: { distM: number; leftMin: number; stopsLeft?: number }): string {
  const l = w.legs[i];
  const arr = new Date(l.arr).getTime();
  const left = gps ? gps.leftMin : Math.max(0, Math.round((arr - now) / MIN));
  const stopsLeft = gps?.stopsLeft ?? (l.between ?? []).filter((x) => new Date(x.time).getTime() > now).length + 1;
  const distM = gps?.distM;
  const where = esc(shortName(l.toName));
  const last = i === w.legs.length - 1;
  const lines = [left <= 1 ? `🔔 <b>Выходите на этой остановке: ${where}</b>` : `🔔 <b>Через ${left} мин выходить: ${where}</b>`];
  const near = distM !== undefined ? ` До неё около ${distM >= 1000 ? `${(distM / 1000).toFixed(1).replace(".", ",")} км` : `${Math.round(distM / 50) * 50} м`}.` : "";
  if (left > 1) lines.push((stopsLeft === 1 ? "Следующая остановка — ваша." : `Осталось остановок: ${stopsLeft}.`) + near);
  else if (near) lines.push(near.trim());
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
  return lines.join("\n");
}

// ---------- live location ----------

/** Rough travel speed by mode, metres per minute — turns "3 minutes before" into a distance. */
const M_PER_MIN: Record<string, number> = { TRAM: 330, BUS: 330, COACH: 900, SUBWAY: 550, SUBURBAN: 800, REGIONAL_RAIL: 1000, REGIONAL_FAST_RAIL: 1200, LONG_DISTANCE: 1500, HIGHSPEED_RAIL: 2000 };

function gpsSaysFar(w: Watch, l: WatchLeg, now: number, lead: number): boolean {
  const p = w.pos;
  if (!p || now - p.at > 2 * MIN || (p.acc !== undefined && p.acc > 150) || l.toLat === undefined || l.toLon === undefined) return false;
  return distanceM(p, { lat: l.toLat, lon: l.toLon }) > lead * (M_PER_MIN[l.mode] ?? 500) * 1.5;
}

export function updatePosition(w: Watch, p: Pos): void {
  if (w.pos && p.at <= w.pos.at) return;
  w.prevPos = w.pos;
  w.pos = p;
}

function speedKmh(a: Pos | undefined, b: Pos | undefined): number | undefined {
  if (!a || !b) return undefined;
  const dt = (b.at - a.at) / 3_600_000;
  if (dt < 5 / 3600) return undefined;
  return distanceM(a, b) / 1000 / dt;
}

/** What the live position tells us: time to get off, did not board, rode past the stop. */
export function evaluateLocation(w: Watch, now: number): Alert[] {
  const p = w.pos;
  if (!p || w.offPlan || now - p.at > 10 * MIN || (p.acc !== undefined && p.acc > 150)) return [];
  // Telegram sends a new point only when you move, so a quiet phone means "standing still";
  // the movement-based checks below still want a fresh point.
  const fresh = now - p.at <= 3 * MIN;
  const out: Alert[] = [];
  const speed = speedKmh(w.prevPos, p);
  const here = `${p.lat.toFixed(5)},${p.lon.toFixed(5)}`;
  const lead = w.alightLeadMin ?? DEFAULT_ALIGHT_LEAD;

  w.legs.forEach((l, i) => {
    if (l.cancelled) return;
    const dep = new Date(l.dep).getTime();
    const arr = new Date(l.arr).getTime();
    const dFrom = l.fromLat !== undefined && l.fromLon !== undefined ? distanceM(p, { lat: l.fromLat, lon: l.fromLon }) : undefined;
    const to = l.toLat !== undefined && l.toLon !== undefined ? { lat: l.toLat, lon: l.toLon } : undefined;
    const dTo = to ? distanceM(p, to) : undefined;

    // Still at the stop well after the vehicle left → probably not on board.
    if (!w.offPlan && !l.notBoarded && now >= dep + 2 * MIN && now < arr && dFrom !== undefined && dFrom < 250 && (speed === undefined || speed < 8) && (fresh || now >= dep + 3 * MIN)) {
      l.notBoarded = true;
      l.alightNotified = true;
      w.offPlan = true;
      out.push({
        guess: true,
        html: [
          `🤔 <b>Похоже, вы не сели: ${esc(vehicle(l, { lower: true }))}</b>`,
          `Он ушёл в ${esc(clock(l.dep))}, а вы всё ещё у остановки ${esc(shortName(l.fromName))}.`,
          "Ничего страшного — ищу, как доехать отсюда:",
        ].join("\n"),
        altFromLeg: i,
        planB: { fromStopId: here, fromName: "📍 вы здесь", at: new Date(now).toISOString(), legIdx: i },
      });
      return;
    }

    // Close to the stop where you get off → time to get ready (whichever comes first: distance or time).
    if (fresh && !w.offPlan && !l.alightNotified && now >= dep - MIN && now < arr + 2 * MIN && dTo !== undefined && to) {
      const threshold = lead * (M_PER_MIN[l.mode] ?? 500);
      const approaching = !w.prevPos || distanceM(w.prevPos, to) >= dTo;
      if (dTo <= threshold && approaching && (dFrom === undefined || dFrom > 150)) {
        l.alightNotified = true;
        const speedM = M_PER_MIN[l.mode] ?? 500;
        // Stops still ahead: those closer to your stop than you are (good enough for city lines).
        const ahead = (l.between ?? []).filter((x) => x.lat !== undefined && x.lon !== undefined && distanceM({ lat: x.lat, lon: x.lon }, to) < dTo - 50);
        const known = (l.between ?? []).every((x) => x.lat !== undefined);
        out.push({ html: alightMessage(w, i, now, { distM: dTo, leftMin: Math.max(1, Math.round(dTo / speedM)), stopsLeft: known ? ahead.length + 1 : undefined }) });
      }
    }

    // After the arrival time, moving fast and away from the stop → rode past it.
    // Window: from a minute after arrival until the next vehicle leaves (then moving away is expected), max 10 min.
    const next = w.legs[i + 1];
    const windowEnd = Math.min(arr + 10 * MIN, next ? new Date(next.dep).getTime() : Infinity);
    if (fresh && !w.offPlan && !l.missedStop && !l.notBoarded && now >= arr + MIN && now < windowEnd && dTo !== undefined && to && dTo > 700 && speed !== undefined && speed > 12 && w.prevPos && distanceM(w.prevPos, to) < dTo) {
      l.missedStop = true;
      w.offPlan = true;
      out.push({
        guess: true,
        html: [
          `⚠️ <b>Похоже, вы проехали свою остановку: ${esc(shortName(l.toName))}</b>`,
          `Вы уже примерно в ${dTo >= 1000 ? `${(dTo / 1000).toFixed(1).replace(".", ",")} км` : `${Math.round(dTo / 50) * 50} м`} от неё и едете дальше.`,
          "👉 Выйдите на ближайшей остановке — вот как доехать оттуда:",
        ].join("\n"),
        altFromLeg: i,
        planB: { fromStopId: here, fromName: "📍 вы здесь", at: new Date(now + 2 * MIN).toISOString(), legIdx: i },
      });
    }
  });
  return out;
}

/** "✅ Я еду, всё в порядке": the GPS guess was wrong — resume the original plan. */
export function backOnPlan(w: Watch, now: number): void {
  w.offPlan = false;
  for (const l of w.legs) if (l.notBoarded && now < new Date(l.arr).getTime()) l.alightNotified = false;
}

/** Forget every coordinate kept for this trip. */
export function forgetPosition(w: Watch): void {
  delete w.pos;
  delete w.prevPos;
  w.live = false;
}

export function describeWatch(w: Watch): string {
  const first = w.legs[0];
  const last = w.legs[w.legs.length - 1];
  if (!first || !last) return esc(w.title);
  return `${esc(w.title)}: ${legTitle(first)} в ${esc(clock(first.dep))} → прибытие ${esc(clock(last.arr))}`;
}
