// The map inside Telegram (a Mini App). The page is served by the Worker at /app; it talks to
// /app/api with Telegram's signed initData, which the Worker checks with the bot token. Only the
// owner gets data; for friends later this becomes a map without saved places (no storage).

import type { Deps, SavedPlace } from "./bot.js";
import { mapLegs, isOver, type MapLeg, type Watch } from "./watch.js";

const enc = new TextEncoder();

async function hmac(key: ArrayBuffer | Uint8Array, data: string): Promise<ArrayBuffer> {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", k, enc.encode(data));
}

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

/**
 * Telegram Mini App initData check: secret = HMAC_SHA256(key "WebAppData", bot token); the hash is
 * HMAC_SHA256(key secret, all other fields "k=v" sorted and joined by "\n"). Returns the Telegram
 * user id, or undefined when the signature is wrong or older than `maxAgeSec`.
 */
export async function checkInitData(initData: string, botToken: string, nowMs: number, maxAgeSec = 24 * 3600): Promise<number | undefined> {
  if (!initData || !botToken) return undefined;
  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash) return undefined;
  const pairs = [...params.entries()].filter(([k]) => k !== "hash").map(([k, v]) => `${k}=${v}`).sort();
  const secret = await hmac(enc.encode("WebAppData"), botToken);
  const want = hex(await hmac(secret, pairs.join("\n")));
  if (want.length !== hash.length) return undefined;
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ hash.charCodeAt(i);
  if (diff) return undefined;
  const authDate = Number(params.get("auth_date"));
  if (!Number.isFinite(authDate) || nowMs / 1000 - authDate > maxAgeSec) return undefined;
  try {
    const id = JSON.parse(params.get("user") ?? "{}").id;
    return typeof id === "number" ? id : undefined;
  } catch {
    return undefined;
  }
}

export interface AppPlace {
  key: string;
  label: string;
  lat: number;
  lon: number;
}

export interface AppTrip {
  id: string;
  title: string;
  leaveAt: string;
  legs: MapLeg[];
  me?: { lat: number; lon: number; acc?: number; at: string };
}

export interface AppState {
  places: AppPlace[];
  trips: AppTrip[];
  now: string;
}

export type AppRequest =
  | { op: "state" }
  | { op: "near"; lat: number; lon: number }
  | { op: "find"; q: string }
  | { op: "plan"; to: { lat: number; lon: number; label?: string }; from?: { lat: number; lon: number; label?: string } | { key: string } }
  | { op: "save"; key: string; lat: number; lon: number; label?: string }
  | { op: "delete"; key: string };

export interface AppHooks {
  routeAndSend(chatId: number, d: Deps, from: { value: string; label: string }, to: { value: string; label: string }): Promise<void>;
}

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const okLL = (lat: unknown, lon: unknown) => isNum(lat) && isNum(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
const ll = (lat: number, lon: number) => `${lat.toFixed(6)},${lon.toFixed(6)}`;

/** Answers one request from the map. Returns [HTTP status, JSON body]. */
export async function handleApp(userId: number, req: AppRequest, d: Deps, hooks: AppHooks): Promise<[number, unknown]> {
  const owner = d.ownerOverride ?? (await d.store.get<number>("owner"));
  if (!owner || userId !== owner) return [403, { error: "Карта пока доступна только владельцу Lotse." }];
  const now = d.now();
  const places = (await d.store.get<Record<string, SavedPlace>>("places")) ?? {};

  switch (req?.op) {
    case "state": {
      const trips: AppTrip[] = [];
      for (const w of (await d.store.list<Watch>("watch:")).values()) {
        if (w.finished || isOver(w, now)) continue;
        const first = w.legs[0];
        const leave = first ? new Date(new Date(first.dep).getTime() - ((w.walkBefore[0] ?? 0) + 2) * 60_000).toISOString() : w.start;
        const fresh = w.pos && now - w.pos.at < 10 * 60_000 ? w.pos : undefined;
        trips.push({ id: w.id, title: w.title, leaveAt: leave, legs: mapLegs(w, now), me: fresh ? { lat: fresh.lat, lon: fresh.lon, acc: fresh.acc, at: new Date(fresh.at).toISOString() } : undefined });
      }
      const ps = Object.values(places)
        .filter((p) => okLL(p.lat, p.lon))
        .map((p) => ({ key: p.key, label: p.label, lat: p.lat!, lon: p.lon! }));
      return [200, { places: ps, trips, now: new Date(now).toISOString() } satisfies AppState];
    }

    case "near": {
      if (!okLL(req.lat, req.lon)) return [400, { error: "bad point" }];
      try {
        const m = await d.tr.reverseGeocode(req.lat, req.lon);
        const best = m[0]; // closest first
        const stop = m.find((x) => x.type === "STOP");
        return [200, { name: best?.name, stop: stop ? { name: stop.name, lat: stop.lat, lon: stop.lon } : undefined }];
      } catch {
        return [200, {}];
      }
    }

    case "find": {
      const q = String(req.q ?? "").trim().slice(0, 120);
      if (q.length < 2) return [200, { results: [] }];
      const m = await d.tr.geocode(q, { limit: 6 });
      return [200, { results: m.map((x) => ({ name: x.name, type: x.type, area: x.areas?.find((a) => a.default)?.name ?? x.areas?.[0]?.name, lat: x.lat, lon: x.lon })) }];
    }

    case "plan": {
      if (!okLL(req.to?.lat, req.to?.lon)) return [400, { error: "bad destination" }];
      let from: { value: string; label: string } | undefined;
      if (req.from && "key" in req.from) {
        const p = places[req.from.key];
        if (p) from = { value: p.value, label: p.key };
      } else if (req.from && okLL(req.from.lat, req.from.lon)) {
        from = { value: ll(req.from.lat, req.from.lon), label: req.from.label?.slice(0, 60) || "📍 вы здесь" };
      }
      if (!from) return [400, { error: "Откуда едем? Разрешите геопозицию или сохраните «дом»." }];
      const to = { value: ll(req.to.lat, req.to.lon), label: req.to.label?.slice(0, 60) || "📍 точка на карте" };
      await hooks.routeAndSend(owner, d, from, to);
      return [200, { ok: true }];
    }

    case "save": {
      const key = String(req.key ?? "").trim().toLowerCase().replace(/\s+/g, " ").slice(0, 30);
      if (!key || !okLL(req.lat, req.lon)) return [400, { error: "Нужно название и точка." }];
      places[key] = { key, label: req.label?.slice(0, 80) || ll(req.lat, req.lon), value: ll(req.lat, req.lon), lat: req.lat, lon: req.lon };
      await d.store.put("places", places);
      await d.tg.send(owner, `⭐ Сохранил «<b>${escText(key)}</b>» с карты. Теперь можно писать, например, <code>${escText(key)}</code> или <code>домой → ${escText(key)}</code>.`);
      return [200, { ok: true }];
    }

    case "delete": {
      const key = String(req.key ?? "");
      if (!places[key]) return [404, { error: "Нет такого места." }];
      delete places[key];
      await d.store.put("places", places);
      return [200, { ok: true }];
    }
  }
  return [400, { error: "unknown op" }];
}

function escText(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
