// Alerts as the phone delivers them: a short sentence to say aloud, a vibration you can tell apart
// in a pocket, and whether music should pause for it. Pure — tested in node.

import type { Alert, Watch } from "../../cloud/src/watch.js";
import { vehicle } from "../../cloud/src/watch.js";
import { short } from "../../cloud/src/format.js";
import { clock } from "../../core/src/time.js";
import { plain } from "../../desktop/src/trip.js";

export type Kind = "leave" | "soon" | "alight" | "warn" | "good" | "info";

/** off, on, off, on… ms. Long triple = go now; very long quadruple = get off; quick burst = trouble. */
export const PATTERNS: Record<Kind, number[]> = {
  leave: [0, 600, 200, 600, 200, 600],
  soon: [0, 300, 200, 300],
  alight: [0, 900, 250, 900, 250, 900, 250, 900],
  warn: [0, 150, 100, 150, 100, 150, 300, 700],
  good: [0, 120, 120, 120],
  info: [0, 200],
};

/** Moments worth stopping the music for. */
export const PAUSES_MUSIC: Record<Kind, boolean> = { leave: true, soon: true, alight: true, warn: true, good: false, info: false };

// Emoji and pictographs (surrogate pairs, dingbats, arrows we drop) — no \p{} so any JS engine reads it.
const EMOJI = /(?:[\uD83C-\uD83E][\uDC00-\uDFFF]|[⌀-⏿①-⓿■-➿⬀-⯿☀-⛿〰〽㊗㊙]|️|‍|⃣)/g;

export function classify(a: Alert): Kind {
  if (a.kind === "leave") return "leave";
  const t = plain(a.html).trimStart();
  if (t.startsWith("⏰")) return "soon";
  if (t.startsWith("🔔")) return "alight";
  if (/^(❌|⚠|🔴|🤔|🔀)/.test(t)) return "warn";
  if (t.startsWith("🟡")) return /раньше/.test(t.split("\n")[0]) ? "warn" : "info";
  if (/^(🟢|✅)/.test(t)) return "good";
  return "info";
}

/** "3 мин" → "3 минуты" (accusative: «через 3 минуты», «на 5 минут»). */
export function minutesWord(n: number): string {
  const a = Math.abs(n) % 100;
  const b = a % 10;
  if (a >= 11 && a <= 14) return "минут";
  if (b === 1) return "минуту";
  if (b >= 2 && b <= 4) return "минуты";
  return "минут";
}

export function hoursWord(n: number): string {
  const w = minutesWord(n);
  return w === "минуту" ? "час" : w === "минуты" ? "часа" : "часов";
}

/** Makes a line easy to listen to: no emoji, whole words for units and German abbreviations. */
export function speakable(s: string): string {
  return s
    .replace(/\s*→\s*/g, ", в сторону ")
    .replace(/\s*·\s*/g, ", ")
    .replace(EMOJI, "")
    .replace(/(\d+)\s*мин(?![а-яё])\.?/g, (_m, n) => `${n} ${minutesWord(+n)}`)
    .replace(/(\d+)\s*ч(?![а-яё])\.?/g, (_m, n) => `${n} ${hoursWord(+n)}`)
    .replace(/\bHbf\b\.?/g, "Hauptbahnhof")
    .replace(/\bBf\b\.?/g, "Bahnhof")
    .replace(/str\.(?=[\s,]|$)/g, "straße")
    .replace(/Str\.(?=[\s,]|$)/g, "Straße")
    .replace(/\bPl\.(?=[\s,]|$)/g, "Platz")
    .replace(/\s*\.\s*\./g, ".")
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([.,:;!?])/g, "$1")
    .trim();
}

const end = (s: string) => (/[.!?]$/.test(s) ? s : `${s}.`);

/** The sentence to say for an alert — the headline, then what to do. */
export function speechFor(a: Alert, w?: Watch): string {
  const raw = plain(a.html).split("\n").map((l) => l.trim()).filter(Boolean);
  const kind = classify(a);
  const first = w?.legs[0];
  if (kind === "leave" && first) {
    return speakable(`Пора идти на остановку. ${vehicle(first)} уходит в ${clock(first.dep)}${first.track ? `, путь ${first.track}` : ""}.`);
  }
  const head = end(speakable(raw[0] ?? ""));
  if (kind === "alight") {
    const parts = [head];
    const second = raw[1] && !raw[1].startsWith("Дальше") ? end(speakable(raw[1])) : undefined;
    if (second) parts.push(second);
    // Who you change to — from the watch, so the line number is said with its vehicle.
    const name = /:\s*(.+?)\.?$/.exec(speakable(raw[0] ?? ""))?.[1];
    const i = w?.legs.findIndex((l) => short(l.toName) === name) ?? -1;
    const next = i >= 0 ? w!.legs[i + 1] : undefined;
    if (next) parts.push(`Дальше ${vehicle(next, { lower: true })} в ${clock(next.dep)}.`);
    else if (raw.some((l) => l.startsWith("Дальше пешком"))) parts.push(end(speakable(raw.find((l) => l.startsWith("Дальше пешком"))!)));
    return parts.join(" ");
  }
  const action = raw.find((l) => l.startsWith("👉"));
  return [head, action ? end(speakable(action)) : undefined].filter(Boolean).join(" ");
}

/** Notification title and body: the headline in bold place, the rest below. */
export function noteFor(a: Alert): { title: string; text: string } {
  const raw = plain(a.html).split("\n").map((l) => l.trim()).filter(Boolean);
  return { title: (raw[0] ?? "Lotse").replace(EMOJI, "").trim(), text: raw.slice(1).join("\n") };
}
