// What the trip screen and the trip notification say right now, style «B — главное сверху»:
// first the action and when, then the vehicle with its status dot, then the arrival.

import { dot, short } from "../../cloud/src/format.js";
import { vehicle, type WatchLeg } from "../../cloud/src/watch.js";
import { clock } from "../../core/src/time.js";
import { arrival, leaveAt, phase, type Phase, type Trip } from "../../desktop/src/trip.js";

const MIN = 60_000;

export interface Now {
  phase: Phase;
  /** Big line: «Выходите через 7 мин», «Выход через 3 мин: Connewitz». */
  title: string;
  /** Moment the big countdown counts to (ms), if any. */
  target?: number;
  /** What the countdown means: «до выхода», «до отправления», «до вашей остановки». */
  targetLabel?: string;
  /** The leg in focus (the next vehicle to take or the one you are on). */
  leg?: WatchLeg;
  legIndex?: number;
  /** One line for the notification body. */
  text: string;
  /** GPS precise from 10 minutes before leaving; coarse while waiting at home. */
  precise: boolean;
}

export function delayOf(l: WatchLeg): number {
  return Math.round((new Date(l.dep).getTime() - new Date(l.schedDep).getTime()) / MIN);
}

export function legStatus(l: WatchLeg): string {
  return `${dot(l.cancelled ? undefined : delayOf(l), l.cancelled)} ${clock(l.dep)}${l.cancelled ? " отменён" : delayOf(l) > 0 ? ` (+${delayOf(l)})` : ""}`;
}

export function minutesLeft(target: number, now: number): number {
  return Math.max(0, Math.ceil((target - now) / MIN - 0.01));
}

function inMin(target: number, now: number): string {
  const m = minutesLeft(target, now);
  if (m <= 0) return "сейчас";
  if (m < 60) return `через ${m} мин`;
  return `в ${clock(new Date(target).toISOString())}`;
}

export function tripNow(t: Trip, now: number): Now {
  const p = phase(t, now);
  const legs = t.watch.legs;
  const first = legs[0];
  const leave = leaveAt(t);
  const arr = arrival(t);
  const arrText = `приезд ${clock(new Date(arr).toISOString())}`;
  const precise = now >= leave - 10 * MIN;

  if (!first) return { phase: p, title: "Пешком", text: arrText, precise };

  if (p === "before") {
    return {
      phase: p,
      title: now >= leave - 60 * MIN ? `Выходите ${inMin(leave, now)}` : `Выход в ${clock(new Date(leave).toISOString())}`,
      target: leave,
      targetLabel: "до выхода",
      leg: first,
      legIndex: 0,
      text: `${vehicle(first)} в ${legStatus(first)} с ${short(first.fromName)} · ${arrText}`,
      precise,
    };
  }
  if (p === "go") {
    const dep = new Date(first.dep).getTime();
    return {
      phase: p,
      title: first.cancelled ? `${vehicle(first)} отменён` : "Пора идти на остановку",
      target: dep,
      targetLabel: "до отправления",
      leg: first,
      legIndex: 0,
      text: `${vehicle(first)} ${legStatus(first)} с ${short(first.fromName)}${first.track ? `, путь ${first.track}` : ""} · ${arrText}`,
      precise,
    };
  }
  if (p === "riding") {
    const i = legs.findIndex((l) => new Date(l.arr).getTime() > now);
    if (i < 0) return { phase: p, title: "Дальше пешком", target: arr, targetLabel: "до места", text: arrText, precise };
    const l = legs[i];
    const dep = new Date(l.dep).getTime();
    if (now < dep) {
      return {
        phase: p,
        title: `Пересадка: ${vehicle(l, { lower: true })} ${inMin(dep, now)}`,
        target: dep,
        targetLabel: "до отправления",
        leg: l,
        legIndex: i,
        text: `${vehicle(l)} ${legStatus(l)} с ${short(l.fromName)}${l.track ? `, путь ${l.track}` : ""} · ${arrText}`,
        precise,
      };
    }
    const a = new Date(l.arr).getTime();
    return {
      phase: p,
      title: `Выход ${inMin(a, now)}: ${short(l.toName)}`,
      target: a,
      targetLabel: "до вашей остановки",
      leg: l,
      legIndex: i,
      text: `${vehicle(l)}${l.headsign ? ` → ${short(l.headsign)}` : ""} · ${arrText}`,
      precise,
    };
  }
  if (p === "arrived") return { phase: p, title: "Вы почти на месте", text: arrText, precise };
  return { phase: p, title: "Поездка закончилась", text: arrText, precise: false };
}
