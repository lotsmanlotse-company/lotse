// Map data for Lotse Desktop: the app's page cannot reach the internet, so Lotse Core fetches
// OpenFreeMap styles, tiles, fonts and sprites for it — only from tiles.openfreemap.org, cached
// in memory, with Lotse's User-Agent.

import { requestBytes } from "./http.js";

export const MAP_HOST = "tiles.openfreemap.org";
const MAX_BYTES = 80 * 1024 * 1024;
const DAY = 86_400_000;

interface Entry {
  value: MapResource;
  size: number;
  expires: number;
}

export type MapResource = { json: unknown } | { base64: string; content_type: string };

const cache = new Map<string, Entry>();
let cachedBytes = 0;
let active = 0;
const waiting: (() => void)[] = [];

/** At most 6 downloads at once — gentle with a free service. */
async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (active >= 6) await new Promise<void>((r) => waiting.push(r));
  active++;
  try {
    return await fn();
  } finally {
    active--;
    waiting.shift()?.();
  }
}

export function checkMapUrl(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error("Неверный адрес карты.");
  }
  if (u.protocol !== "https:" || u.hostname !== MAP_HOST) throw new Error(`Карта берётся только с ${MAP_HOST}.`);
  return u;
}

export async function fetchMapResource(raw: string, userAgent: string, now = Date.now()): Promise<MapResource> {
  const u = checkMapUrl(raw);
  const key = u.toString();
  const hit = cache.get(key);
  if (hit && hit.expires > now) {
    cache.delete(key);
    cache.set(key, hit); // most recently used last
    return hit.value;
  }
  const { bytes, contentType } = await slot(() => requestBytes(key, userAgent));
  const isJson = /json/i.test(contentType) || (/\/styles\/|\/planet|\.json$/.test(u.pathname) && bytes[0] === 0x7b);
  const value: MapResource = isJson ? { json: JSON.parse(new TextDecoder().decode(bytes)) } : { base64: Buffer.from(bytes).toString("base64"), content_type: contentType };
  const ttl = /\.(pbf|png|webp|jpg)$/.test(u.pathname) || !isJson ? 7 * DAY : DAY;
  if (hit) cachedBytes -= hit.size;
  cache.delete(key);
  cache.set(key, { value, size: bytes.length, expires: now + ttl });
  cachedBytes += bytes.length;
  for (const [k, e] of cache) {
    if (cachedBytes <= MAX_BYTES) break;
    cache.delete(k);
    cachedBytes -= e.size;
  }
  return value;
}

export function mapCacheSize(): { entries: number; bytes: number } {
  return { entries: cache.size, bytes: cachedBytes };
}
