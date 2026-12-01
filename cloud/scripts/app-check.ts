// Opens the Telegram map page in headless Chrome with stand-ins for Telegram, the map library
// host and the bot API (the sandbox has no internet). Screenshots go to dist/app-shots/.
// Run: node scripts/build-app.mjs && npx tsx scripts/app-check.ts

import { createRequire } from "node:module";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { APP_HTML } from "../src/app.gen.js";
import { createWatch, mapLegs } from "../src/watch.js";
import type { MotisPlanResponse } from "../../core/src/transitous.js";

const require = createRequire(import.meta.url);
const { chromium } = require("/opt/npm-tools/node_modules/playwright");
const ML = "/tmp/ml/node_modules/maplibre-gl/dist";
const out = new URL("../dist/app-shots/", import.meta.url).pathname;
mkdirSync(out, { recursive: true });

// A watched trip from the recorded plan, moved so that bus 65 is on its way now.
const plan = JSON.parse(readFileSync(new URL("../../core/test/fixtures/plan-two-changes.json", import.meta.url), "utf8")) as MotisPlanResponse;
const it = plan.itineraries[0];
let n = 0;
for (const l of it.legs) if (l.mode !== "WALK") l.tripId = `trip-${++n}`;
const w = createWatch(it, 42, "w1", "дом → Leipzig Hbf", "x");
const now = new Date(w.legs[0].dep).getTime() + 2 * 60_000;
const state = {
  places: [
    { key: "дом", label: "Schönauer Ring", lat: 51.3017, lon: 12.3048 },
    { key: "работа", label: "Messe", lat: 51.397, lon: 12.395 },
  ],
  trips: [{ id: "w1", title: w.title, leaveAt: new Date(now - 10 * 60_000).toISOString(), legs: mapLegs(w, now), me: { lat: 51.3042, lon: 12.3135, acc: 25 } }],
};

const style = { version: 8, sources: {}, layers: [{ id: "bg", type: "background", paint: { "background-color": "#eceee9" } }], glyphs: "http://fake/fonts/{fontstack}/{range}.pbf" };
const tgStub = `window.Telegram={WebApp:{initData:"query_id=1&user=%7B%22id%22%3A42%7D&auth_date=1&hash=x",colorScheme:window.__dark?"dark":"light",ready(){},expand(){},close(){window.__closed=1},HapticFeedback:{notificationOccurred(){}},
LocationManager:{isInited:true,isLocationAvailable:true,isAccessRequested:true,isAccessGranted:true,init(cb){cb&&cb()},getLocation(cb){cb({latitude:51.3042,longitude:12.3135,horizontal_accuracy:25})},openSettings(){}}}};`;

const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
async function open(dark: boolean, width: number, height: number) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 2 });
  const errors: string[] = [];
  const calls: any[] = [];
  page.on("pageerror", (e: Error) => errors.push(e.message));
  await page.addInitScript({ content: `window.__dark=${dark};` });
  await page.route("**/*", async (route: any) => {
    const url = route.request().url();
    if (url.endsWith("/app")) return route.fulfill({ contentType: "text/html", body: APP_HTML });
    if (url.includes("telegram-web-app.js")) return route.fulfill({ contentType: "text/javascript", body: tgStub });
    if (url.includes("maplibre-gl.js")) return route.fulfill({ contentType: "text/javascript", body: readFileSync(join(ML, "maplibre-gl.js")) });
    if (url.includes("maplibre-gl.css")) return route.fulfill({ contentType: "text/css", body: readFileSync(join(ML, "maplibre-gl.css")) });
    if (url.includes("tiles.openfreemap.org/styles")) return route.fulfill({ contentType: "application/json", body: JSON.stringify(style) });
    if (url.endsWith("/app/api")) {
      const body = JSON.parse(route.request().postData() ?? "{}");
      calls.push(body);
      if (body.op === "state") return route.fulfill({ contentType: "application/json", body: JSON.stringify(state) });
      if (body.op === "near") return route.fulfill({ contentType: "application/json", body: JSON.stringify({ name: "Lützner Straße 90", stop: { name: "Leipzig, Lindenauer Markt" } }) });
      if (body.op === "find") return route.fulfill({ contentType: "application/json", body: JSON.stringify({ results: [{ name: "Leipzig Messe", type: "STOP", area: "Leipzig", lat: 51.396, lon: 12.389 }, { name: "Messe-Allee 1", type: "ADDRESS", area: "Leipzig", lat: 51.397, lon: 12.401 }] }) });
      return route.fulfill({ contentType: "application/json", body: JSON.stringify({ ok: true }) });
    }
    return route.fulfill({ status: 404, body: "" });
  });
  await page.goto("http://lotse.test/app");
  await page.waitForTimeout(2500);
  return { page, errors, calls };
}

const a = await open(false, 390, 780);
await a.page.screenshot({ path: join(out, "1-trip.png") });
await a.page.mouse.click(250, 260);
await a.page.waitForTimeout(800);
await a.page.screenshot({ path: join(out, "2-picked.png") });
await a.page.click("text=⭐ Сохранить место");
await a.page.fill("#saveKey", "спорт");
await a.page.screenshot({ path: join(out, "3-save.png") });
await a.page.click("text=Сохранить");
await a.page.waitForTimeout(400);
await a.page.mouse.click(250, 260);
await a.page.waitForTimeout(400);
await a.page.click("text=🧭 Маршрут сюда");
await a.page.waitForTimeout(1200);
console.log("calls:", JSON.stringify(a.calls.filter((c) => c.op !== "state")));
console.log("closed:", await a.page.evaluate(() => (window as any).__closed));
const b = await open(true, 390, 780);
await b.page.fill("#q", "Messe");
await b.page.press("#q", "Enter");
await b.page.waitForTimeout(500);
await b.page.screenshot({ path: join(out, "4-search-dark.png") });
console.log("errors:", a.errors, b.errors);
await browser.close();
