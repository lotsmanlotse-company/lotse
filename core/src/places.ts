// Turns what a person (or Claude) writes — "Leipzig Hbf", "Karl-Liebknecht-Str. 12", "51.34,12.38",
// or a Transitous stop id — into something the router understands.

import { describeMatch, evaFromStopId, type MotisMatch, type Transitous } from "./transitous.js";

export interface ResolvedPlace {
  /** Value for MOTIS fromPlace/toPlace/stopId. */
  routerValue: string;
  label: string;
  lat?: number;
  lon?: number;
  stopId?: string;
  eva?: string;
  /** Other candidates when the text was ambiguous. */
  alternatives?: string[];
}

const COORDS = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*$/;
const STOP_ID = /^[a-z]{2}-[A-Za-z0-9-]+_[^\s]+$/;

export function parseCoords(text: string): { lat: number; lon: number } | undefined {
  const m = COORDS.exec(text);
  if (!m) return undefined;
  const lat = Number(m[1]);
  const lon = Number(m[2]);
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return undefined;
  return { lat, lon };
}

export function distanceM(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const R = 6_371_000;
  const toRad = (x: number) => (x * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function looksLikeStopId(text: string): boolean {
  return STOP_ID.test(text.trim());
}

function label(m: MotisMatch): string {
  const d = describeMatch(m);
  const extra = [d.address && d.address !== d.name ? d.address : undefined, d.city && !d.name.includes(d.city) ? d.city : undefined]
    .filter(Boolean)
    .join(", ");
  return extra ? `${d.name} (${extra})` : d.name;
}

export async function resolvePlace(t: Transitous, text: string, opts: { stopsOnly?: boolean } = {}): Promise<ResolvedPlace> {
  const raw = text.trim();
  if (!raw) throw new Error("Пустое место: укажите адрес, остановку или координаты.");
  const c = parseCoords(raw);
  if (c && !opts.stopsOnly) return { routerValue: `${c.lat},${c.lon}`, label: `${c.lat.toFixed(5)}, ${c.lon.toFixed(5)}`, ...c };
  if (looksLikeStopId(raw)) return { routerValue: raw, label: raw, stopId: raw, eva: evaFromStopId(raw) };

  const matches = await t.geocode(raw, { stopsOnly: opts.stopsOnly, limit: 5 });
  if (!matches.length) throw new Error(`Не нашёл «${raw}». Уточните: улица с номером дома, название остановки или город.`);
  const best = matches[0];
  const alternatives = [...new Set(matches.slice(1).map(label))].filter((l) => l !== label(best)).slice(0, 3);
  const isStop = best.type === "STOP";
  return {
    routerValue: isStop ? best.id : `${best.lat},${best.lon}`,
    label: label(best),
    lat: best.lat,
    lon: best.lon,
    stopId: isStop ? best.id : undefined,
    // A tram stop next to a station has no EVA; borrow it only from a candidate within ~800 m.
    eva: isStop
      ? (evaFromStopId(best.id) ?? matches.filter((x) => distanceM(best, x) < 800).map((x) => evaFromStopId(x.id)).find(Boolean))
      : undefined,
    alternatives: alternatives.length ? alternatives : undefined,
  };
}
