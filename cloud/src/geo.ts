// Geometry for live location: the line a vehicle runs along, where a phone is on it, and where
// the vehicle itself should be right now. Pure functions, metres in a local flat projection
// (good to a few metres across a city).

export interface LL {
  lat: number;
  lon: number;
}

/** Compact line: [lat, lon] pairs rounded to 5 decimals (~1 m). */
export type Shape = [number, number][];

const R = 6_371_000;
const rad = (d: number) => (d * Math.PI) / 180;

/** Google encoded polyline (MOTIS legGeometry) with the given precision (5, 6 or 7 decimals). */
export function decodePolyline(str: string, precision = 6): LL[] {
  const factor = 10 ** precision;
  const out: LL[] = [];
  let i = 0;
  let lat = 0;
  let lon = 0;
  const next = () => {
    let result = 0;
    let shift = 0;
    let b: number;
    do {
      b = str.charCodeAt(i++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  while (i < str.length) {
    lat += next();
    lon += next();
    out.push({ lat: lat / factor, lon: lon / factor });
  }
  return out;
}

export function encodeForTest(points: LL[], precision = 6): string {
  const factor = 10 ** precision;
  let plat = 0;
  let plon = 0;
  let s = "";
  const enc = (v: number) => {
    let x = v < 0 ? ~(v << 1) : v << 1;
    while (x >= 0x20) {
      s += String.fromCharCode((0x20 | (x & 0x1f)) + 63);
      x >>= 5;
    }
    s += String.fromCharCode(x + 63);
  };
  for (const p of points) {
    const lat = Math.round(p.lat * factor);
    const lon = Math.round(p.lon * factor);
    enc(lat - plat);
    enc(lon - plon);
    plat = lat;
    plon = lon;
  }
  return s;
}

/** Douglas–Peucker: drops points closer than `tolM` metres to the line through their neighbours. */
export function simplify(points: LL[], tolM: number): LL[] {
  if (points.length <= 2) return points.slice();
  const lat0 = points[0].lat;
  const p = points.map((x) => xy(x, lat0));
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const [ax, ay] = p[a];
    const [bx, by] = p[b];
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let worst = -1;
    let at = -1;
    for (let k = a + 1; k < b; k++) {
      const [px, py] = p[k];
      const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
      const d = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
      if (d > worst) {
        worst = d;
        at = k;
      }
    }
    if (at >= 0 && worst > tolM) {
      keep[at] = 1;
      stack.push([a, at], [at, b]);
    }
  }
  return points.filter((_, k) => keep[k]);
}

/**
 * At most `max` points, keeping the shape: points on straight stretches go first (curves keep
 * theirs), always the ends.
 */
export function thin(points: LL[], max = 150): Shape {
  let pick = points;
  for (let tol = 2; pick.length > max && tol <= 200; tol *= 2) pick = simplify(points, tol);
  if (pick.length > max) pick = Array.from({ length: max }, (_, k) => pick[Math.round((k * (pick.length - 1)) / (max - 1))]);
  return pick.map((p) => [Math.round(p.lat * 1e5) / 1e5, Math.round(p.lon * 1e5) / 1e5]);
}

function xy(p: LL, lat0: number): [number, number] {
  return [rad(p.lon) * R * Math.cos(rad(lat0)), rad(p.lat) * R];
}

export interface Track {
  pts: LL[];
  /** Distance from the start to each point, metres. */
  cum: number[];
  lat0: number;
}

export function makeTrack(shape: Shape): Track {
  const pts = shape.map(([lat, lon]) => ({ lat, lon }));
  const lat0 = pts.length ? pts[0].lat : 51;
  const cum = [0];
  for (let k = 1; k < pts.length; k++) {
    const [ax, ay] = xy(pts[k - 1], lat0);
    const [bx, by] = xy(pts[k], lat0);
    cum.push(cum[k - 1] + Math.hypot(bx - ax, by - ay));
  }
  return { pts, cum, lat0 };
}

export function length(t: Track): number {
  return t.cum[t.cum.length - 1] ?? 0;
}

/**
 * Where a point lies on the line: `along` (metres from the start) and `off` (metres to the side).
 * With `hint`, among segments about as near as the nearest one, the one closest to `hint` wins —
 * so a line that comes back near itself (a loop) does not make the position jump.
 */
export function project(t: Track, p: LL, hint?: number): { along: number; off: number } {
  if (t.pts.length === 0) return { along: 0, off: Infinity };
  if (t.pts.length === 1) {
    const [ax, ay] = xy(t.pts[0], t.lat0);
    const [px, py] = xy(p, t.lat0);
    return { along: 0, off: Math.hypot(px - ax, py - ay) };
  }
  const [px, py] = xy(p, t.lat0);
  const cands: { along: number; off: number }[] = [];
  for (let k = 1; k < t.pts.length; k++) {
    const [ax, ay] = xy(t.pts[k - 1], t.lat0);
    const [bx, by] = xy(t.pts[k], t.lat0);
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const u = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
    const off = Math.hypot(px - (ax + u * dx), py - (ay + u * dy));
    cands.push({ along: t.cum[k - 1] + u * Math.sqrt(len2), off });
  }
  const best = Math.min(...cands.map((c) => c.off));
  const near = cands.filter((c) => c.off <= best + 30);
  if (hint === undefined || near.length === 1) return cands.find((c) => c.off === best)!;
  return near.reduce((a, b) => (Math.abs(b.along - hint) < Math.abs(a.along - hint) ? b : a));
}

/** The point `along` metres from the start of the line. */
export function pointAt(t: Track, along: number): LL {
  if (!t.pts.length) return { lat: 0, lon: 0 };
  if (along <= 0) return t.pts[0];
  for (let k = 1; k < t.pts.length; k++) {
    if (along <= t.cum[k]) {
      const f = (along - t.cum[k - 1]) / Math.max(1e-9, t.cum[k] - t.cum[k - 1]);
      return { lat: t.pts[k - 1].lat + f * (t.pts[k].lat - t.pts[k - 1].lat), lon: t.pts[k - 1].lon + f * (t.pts[k].lon - t.pts[k - 1].lon) };
    }
  }
  return t.pts[t.pts.length - 1];
}

/** Straight-line distance, metres. */
export function dist(a: LL, b: LL): number {
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Where the vehicle should be (metres along) at `now`, from live times at stops placed on the line. */
export function vehicleAlong(stops: { along: number; at: number }[], now: number): number | undefined {
  const s = stops.filter((x) => Number.isFinite(x.at)).sort((a, b) => a.at - b.at);
  if (!s.length) return undefined;
  if (now <= s[0].at) return s[0].along;
  for (let k = 1; k < s.length; k++) {
    if (now <= s[k].at) {
      const f = (now - s[k - 1].at) / Math.max(1, s[k].at - s[k - 1].at);
      return s[k - 1].along + f * (s[k].along - s[k - 1].along);
    }
  }
  return s[s.length - 1].along;
}

/** Top speed we believe between two points, km/h, by mode — faster means a GPS jump. */
export function maxKmh(mode?: string): number {
  if (!mode) return 160;
  if (/HIGHSPEED|LONG_DISTANCE|NIGHT_RAIL/.test(mode)) return 320;
  if (/RAIL|SUBURBAN/.test(mode)) return 200;
  return 120;
}
