// Small formatting helpers for the screen (pure, tested).

import { clockWithDay } from "../../core/src/time.js";

/** «18 мин»; under 2 minutes «1:45»; «1 ч 05» under three hours; otherwise the clock time («ср 02.12 07:38»).
 *  Minutes round up, so «1 мин» is never shown while more than a minute is left. */
export function countdown(ms: number, target: number, now: number): { text: string; unit: string; far: boolean } {
  if (ms <= 0) return { text: "0:00", unit: "", far: false };
  const s = Math.ceil(ms / 1000);
  if (s < 120) return { text: `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`, unit: "", far: false };
  if (s < 3600) return { text: String(Math.ceil(s / 60)), unit: "мин", far: false };
  if (s < 3 * 3600) return { text: `${Math.floor(s / 3600)} ч ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}`, unit: "", far: false };
  return { text: clockWithDay(new Date(target).toISOString(), new Date(now)) ?? "", unit: "", far: true };
}

/** 🟢 on time · 🟡 +1–2 · 🔴 +3 · grey no live data · red square cancelled — as in the bot. */
export function delayClass(delay: number | undefined, cancelled?: boolean): "ok" | "warn" | "bad" | "x" | "" {
  if (cancelled) return "x";
  if (delay === undefined) return "";
  if (delay <= 0) return "ok";
  if (delay <= 2) return "warn";
  return "bad";
}

export function delayText(delay: number | undefined, cancelled?: boolean): string {
  if (cancelled) return "отменён";
  if (delay === undefined) return "по расписанию";
  if (delay === 0) return "вовремя";
  return delay > 0 ? `+${delay} мин` : `на ${-delay} мин раньше`;
}

export function minutesUntil(iso: string, now: number): number {
  return Math.round((new Date(iso).getTime() - now) / 60_000);
}

export function ago(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} с назад`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} мин назад`;
  return "больше часа назад";
}
