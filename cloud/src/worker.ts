// Lotse Cloud entry point.
//  - POST /telegram: Telegram webhook (checked with a secret header), handed to the bot's Durable Object.
//  - GET /app, POST /app/api: the map inside Telegram (Mini App), checked with Telegram's signature.
//  - POST /owntracks/<token>: live points from the OwnTracks app (owner's token), used only during a watched trip.
//  - The Durable Object keeps state in SQLite storage and wakes itself with alarms while a trip is watched.

import { DurableObject } from "cloudflare:workers";
import { loadConfig } from "../../core/src/config.js";
import { Transitous } from "../../core/src/transitous.js";
import { handleOwnTracks, handleUpdate, routeFromMap, tick, type Deps, type Store } from "./bot.js";
import { checkInitData, handleApp, type AppRequest } from "./miniapp.js";
import { APP_HTML } from "./app.gen.js";
import type { Obs, ObsStore } from "./obs.js";
import { Telegram, type TgUpdate } from "./telegram.js";

export interface Env {
  BOT: DurableObjectNamespace<LotseBot>;
  TELEGRAM_BOT_TOKEN: string;
  TELEGRAM_WEBHOOK_SECRET: string;
  TELEGRAM_API_BASE?: string;
  OWNER_CHAT_ID?: string;
  LOTSE_DB_CLIENT_ID?: string;
  LOTSE_DB_API_KEY?: string;
  LOTSE_WALKING_SPEED_KMH?: string;
  LOTSE_TRANSFER_BUFFER_MIN?: string;
  LOTSE_TRANSITOUS_BASE?: string;
  LOTSE_DB_BASE?: string;
}

export class LotseBot extends DurableObject<Env> {
  private deps(origin?: string): Deps {
    const storage = this.ctx.storage;
    const store: Store = {
      get: (k) => storage.get(k),
      put: (k, v) => storage.put(k, v),
      delete: (k) => storage.delete(k),
      list: (prefix) => storage.list({ prefix }),
    };
    const sql = storage.sql;
    sql.exec(`CREATE TABLE IF NOT EXISTS obs (
      trip_id TEXT NOT NULL, stop_id TEXT NOT NULL, stop TEXT, line TEXT, mode TEXT, headsign TEXT,
      sched TEXT, delay_s INTEGER, cancelled INTEGER, realtime INTEGER, seen TEXT,
      PRIMARY KEY (trip_id, stop_id))`);
    sql.exec("CREATE INDEX IF NOT EXISTS obs_sched ON obs (sched)");
    const obs: ObsStore = {
      upsert: async (rows: Obs[]) => {
        for (const r of rows) {
          sql.exec(
            `INSERT INTO obs (trip_id, stop_id, stop, line, mode, headsign, sched, delay_s, cancelled, realtime, seen)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (trip_id, stop_id) DO UPDATE SET
               delay_s = excluded.delay_s, cancelled = excluded.cancelled, realtime = excluded.realtime, seen = excluded.seen`,
            r.tripId, r.stopId, r.stop, r.line, r.mode, r.headsign, r.sched, r.delayS, r.cancelled ? 1 : 0, r.realtime ? 1 : 0, r.seen,
          );
        }
      },
      since: async (fromIso: string) =>
        sql
          .exec("SELECT * FROM obs WHERE sched >= ? ORDER BY sched", fromIso)
          .toArray()
          .map((x) => ({
            tripId: String(x.trip_id),
            stopId: String(x.stop_id),
            stop: String(x.stop ?? ""),
            line: String(x.line ?? ""),
            mode: String(x.mode ?? ""),
            headsign: String(x.headsign ?? ""),
            sched: String(x.sched),
            delayS: x.delay_s === null ? null : Number(x.delay_s),
            cancelled: x.cancelled === 1,
            realtime: x.realtime === 1,
            seen: String(x.seen ?? ""),
          })),
    };
    const cfg = loadConfig(this.env as unknown as Record<string, string | undefined>);
    cfg.userAgent = cfg.userAgent.replace(/^Lotse\//, "Lotse-Cloud/");
    const owner = Number(this.env.OWNER_CHAT_ID);
    return {
      tg: new Telegram(this.env.TELEGRAM_BOT_TOKEN, this.env.TELEGRAM_API_BASE || undefined),
      tr: new Transitous(cfg),
      cfg,
      store,
      obs,
      now: () => Date.now(),
      newId: () => crypto.randomUUID().replace(/-/g, "").slice(0, 10),
      setAlarm: async (at) => {
        const current = await storage.getAlarm();
        if (current === null || at < current) await storage.setAlarm(at);
      },
      ownerOverride: Number.isFinite(owner) && owner !== 0 ? owner : undefined,
      origin,
    };
  }

  async fetch(request: Request): Promise<Response> {
    const origin = request.headers.get("X-Lotse-Origin") ?? undefined;
    if (new URL(request.url).pathname === "/app") {
      const user = Number(request.headers.get("X-Lotse-User"));
      const body = (await request.json().catch(() => ({}))) as AppRequest;
      try {
        const [status, json] = await handleApp(user, body, this.deps(origin), { routeAndSend: routeFromMap });
        return Response.json(json, { status });
      } catch (e) {
        return Response.json({ error: `Не получилось: ${(e as Error).message}` }, { status: 502 });
      }
    }
    if (new URL(request.url).pathname === "/owntracks") {
      const status = await handleOwnTracks(request.headers.get("X-Lotse-Token") ?? "", await request.text(), this.deps(origin));
      return new Response(status === 200 ? "[]" : "unauthorized", { status, headers: { "content-type": "application/json" } });
    }
    const update = (await request.json()) as TgUpdate;
    await handleUpdate(update, this.deps(origin));
    return new Response("ok");
  }

  async alarm(): Promise<void> {
    await tick(this.deps());
  }
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/") return new Response("Lotse Cloud is running.");
    if (request.method === "POST" && url.pathname === "/telegram") {
      if (!env.TELEGRAM_WEBHOOK_SECRET || request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== env.TELEGRAM_WEBHOOK_SECRET) {
        return new Response("forbidden", { status: 403 });
      }
      const body = await request.text();
      const stub = env.BOT.get(env.BOT.idFromName("owner"));
      // Answer Telegram at once; the bot keeps working in the background.
      ctx.waitUntil(stub.fetch("https://lotse.internal/update", { method: "POST", body, headers: { "X-Lotse-Origin": url.origin } }).then((r) => r.text()));
      return new Response("ok");
    }
    // The map inside Telegram: the page, and its API signed with Telegram's initData.
    if (request.method === "GET" && url.pathname === "/app") {
      return new Response(APP_HTML, {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-cache",
          "content-security-policy":
            "default-src 'self'; script-src 'self' 'unsafe-inline' https://telegram.org https://unpkg.com; style-src 'self' 'unsafe-inline' https://unpkg.com; img-src 'self' data: blob: https://tiles.openfreemap.org; connect-src 'self' https://tiles.openfreemap.org; worker-src blob:; child-src blob:; font-src 'self' data:",
        },
      });
    }
    if (request.method === "POST" && url.pathname === "/app/api") {
      const user = await checkInitData(request.headers.get("X-Init-Data") ?? "", env.TELEGRAM_BOT_TOKEN, Date.now());
      if (!user) return Response.json({ error: "Откройте карту из Telegram — кнопкой «🗺 Карта» в боте." }, { status: 401 });
      const stub = env.BOT.get(env.BOT.idFromName("owner"));
      return stub.fetch("https://lotse.internal/app", { method: "POST", body: await request.text(), headers: { "X-Lotse-User": String(user), "X-Lotse-Origin": url.origin } });
    }
    // OwnTracks (HTTP mode): the token is the last part of the address, or the Basic-auth password.
    if (request.method === "POST" && (url.pathname === "/owntracks" || url.pathname.startsWith("/owntracks/"))) {
      let token = decodeURIComponent(url.pathname.slice("/owntracks/".length));
      const auth = request.headers.get("Authorization");
      if (!token && auth?.startsWith("Basic ")) token = atob(auth.slice(6)).split(":").slice(1).join(":");
      if (!token || token.length > 100) return new Response("unauthorized", { status: 401 });
      const stub = env.BOT.get(env.BOT.idFromName("owner"));
      return stub.fetch("https://lotse.internal/owntracks", { method: "POST", body: await request.text(), headers: { "X-Lotse-Token": token, "X-Lotse-Origin": url.origin } });
    }
    return new Response("not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
