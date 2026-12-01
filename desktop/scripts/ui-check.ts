// Opens the built app in headless Chrome with a stand-in for the Claude runtime (window.claude):
// Lotse Core answers from recorded data shifted to "now". Saves screenshots to dist/shots/.
// Run: npm run build && npx tsx scripts/ui-check.ts

import { createRequire } from "node:module";
import { createServer } from "node:http";
import { mkdirSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { mapItinerary, type MotisItinerary, type MotisPlanResponse } from "../../core/src/transitous.js";

const require = createRequire(import.meta.url);
const { chromium } = require("/opt/npm-tools/node_modules/playwright");

const dist = new URL("../dist/", import.meta.url).pathname;
mkdirSync(join(dist, "shots"), { recursive: true });

// Recorded trip (bus 65 → tram 1 → tram 16), moved so that the walk starts 20 minutes from now.
const plan = JSON.parse(readFileSync(new URL("../../core/test/fixtures/plan-two-changes.json", import.meta.url), "utf8")) as MotisPlanResponse;
const it0 = plan.itineraries[0];
const delta = Date.now() + 20 * 60_000 - new Date(it0.startTime).getTime();
const shift = (x: any): any => {
  if (typeof x === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(x)) return new Date(new Date(x).getTime() + delta).toISOString();
  if (Array.isArray(x)) return x.map(shift);
  if (x && typeof x === "object") return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, shift(v)]));
  return x;
};
const its: MotisItinerary[] = shift(plan.itineraries);
let n = 0;
for (const it of its) for (const l of it.legs) if (l.mode !== "WALK") l.tripId = `trip-${++n}`;
const payloadPlan = {
  from: { understood_as: "51.30170, 12.30480", lat: 51.3017, lon: 12.3048 },
  to: { understood_as: "Leipzig Hbf", lat: 51.3446, lon: 12.3811 },
  searched_for: "сейчас",
  options: its.map((it) => mapItinerary(it)),
  raw_itineraries: its,
  source: "Transitous — данные: transitous.org/sources",
  fetched_at: "сейчас",
};

const server = createServer((req, res) => {
  const path = join(dist, (req.url ?? "/").split("?")[0] === "/" ? "index.html" : (req.url ?? "").split("?")[0]);
  try {
    const body = readFileSync(path);
    res.writeHead(200, { "content-type": extname(path) === ".js" ? "text/javascript" : extname(path) === ".css" ? "text/css" : "text/html; charset=utf-8" });
    res.end(body);
  } catch {
    res.writeHead(404).end();
  }
}).listen(0);
const port = (server.address() as any).port;

const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });

async function run(name: string, installed: boolean, width: number, height: number, mini = false, core?: string) {
  const page = await browser.newPage({ viewport: { width, height } });
  const errors: string[] = [];
  page.on("pageerror", (e: Error) => errors.push(e.message));
  page.on("console", (m: any) => m.type() === "error" && errors.push(m.text()));
  await page.exposeFunction("__plan", () => payloadPlan);
  await page.addInitScript({ content: `window.__cfg = ${JSON.stringify({ installed, mini, core })};` });
  await page.addInitScript({ content: readFileSync(new URL("./mock-claude.js", import.meta.url), "utf8") });
  await page.route("https://unpkg.com/**", (route: any) => route.fulfill({ contentType: "text/javascript", body: readFileSync("/tmp/ml/node_modules/maplibre-gl/dist/maplibre-gl.js") }));
  await page.goto(`http://localhost:${port}/`);
  await page.waitForTimeout(400);
  return { page, errors };
}

const shot = (page: any, name: string) => page.screenshot({ path: join(dist, "shots", `${name}.png`), fullPage: true });

// 1. Plain page (not installed): search, options, AI check, start the trip.
{
  const { page, errors } = await run("page", false, 1000, 900);
  await shot(page, "1-start");
  await page.fill("#q", "51.3017,12.3048 → Leipzig Hbf");
  await page.click("form#search button[type=submit]");
  await page.waitForSelector(".row");
  await page.click(".row .acts button:has-text('Проверить ИИ')");
  await page.waitForSelector(".ai");
  await shot(page, "2-options");
  await page.click(".row .acts button:has-text('Еду')");
  await page.waitForSelector(".sign");
  await page.waitForTimeout(1500);
  await shot(page, "3-trip");
  const trip = await page.evaluate(() => localStorage.getItem("lotse.trip"));
  console.log("page errors:", errors);
  console.log("calls:", (await page.evaluate(() => (window as any).__log.map((x: any) => x[0]))).join(","));
  // 2. Installed app: banner, permissions, tray, mini window, narrow layout.
  const inst = await run("app", true, 1000, 900);
  await inst.page.evaluate((t: string) => localStorage.setItem("lotse.trip", t), trip);
  await inst.page.reload();
  await inst.page.waitForTimeout(800);
  await shot(inst.page, "4-installed");
  await inst.page.click("button:has-text('Разрешить')");
  await inst.page.waitForTimeout(1300);
  console.log("installed log:", JSON.stringify((await inst.page.evaluate(() => (window as any).__log)).filter((x: any) => x[0] !== "trip_status").slice(-4)));
  console.log("installed errors:", inst.errors);
  const narrow = await run("narrow", true, 390, 844);
  await narrow.page.evaluate((t: string) => localStorage.setItem("lotse.trip", t), trip);
  await narrow.page.reload();
  await narrow.page.waitForTimeout(800);
  await shot(narrow.page, "5-phone-width");
  await narrow.page.goto(`http://localhost:${port}/#now`);
  await narrow.page.fill("#q", "51.3017,12.3048 → Leipzig Hbf");
  await narrow.page.click("form#search button[type=submit]");
  await narrow.page.waitForSelector(".row");
  await shot(narrow.page, "6-phone-options");
  const mini = await run("mini", true, 360, 128, true);
  await mini.page.evaluate((t: string) => localStorage.setItem("lotse.trip", t), trip);
  await mini.page.reload();
  await mini.page.waitForTimeout(800);
  await mini.page.screenshot({ path: join(dist, "shots", "7-mini.png") });
  const dark = await run("dark", false, 1000, 900);
  await dark.page.evaluate((t: string) => localStorage.setItem("lotse.trip", t), trip);
  await dark.page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
  await dark.page.waitForTimeout(600);
  await shot(dark.page, "8-dark");
  await dark.page.reload();
  await dark.page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
  await dark.page.waitForTimeout(600);
  await shot(dark.page, "8-dark");
  await dark.page.goto(`http://localhost:${port}/#profile`);
  await dark.page.waitForTimeout(400);
  await dark.page.evaluate(() => document.documentElement.setAttribute("data-theme", "light"));
  await dark.page.fill("form.addplace input[name=key]", "дом");
  await dark.page.fill("form.addplace input[name=addr]", "Karl-Liebknecht-Str. 12");
  await dark.page.click("form.addplace button[type=submit]");
  await dark.page.waitForSelector(".found button");
  await dark.page.click(".found button");
  await dark.page.waitForTimeout(700);
  await shot(dark.page, "9-profile");
  // A bare destination now plans from home.
  await dark.page.goto(`http://localhost:${port}/#now`);
  await dark.page.waitForTimeout(300);
  await dark.page.fill("#q", "Messe");
  await dark.page.click("form#search button[type=submit]");
  await dark.page.waitForTimeout(500);
  console.log("plan from home:", JSON.stringify((await dark.page.evaluate(() => (window as any).__log.filter((x: any) => x[0] === "plan_trip").at(-1)))[1]));
  await dark.page.goto(`http://localhost:${port}/#ask`);
  await dark.page.fill("#askQ", "Что с моей поездкой?");
  await dark.page.click("#askForm button[type=submit]");
  await dark.page.waitForTimeout(500);
  await shot(dark.page, "11-ask");
  await dark.page.goto(`http://localhost:${port}/#journal`);
  await dark.page.waitForTimeout(400);
  await shot(dark.page, "10-journal");
  // Map: the trip, then a picked point.
  const m = await run("map", false, 1100, 800);
  await m.page.evaluate((t: string) => localStorage.setItem("lotse.trip", t), trip);
  await m.page.goto(`http://localhost:${port}/#map`);
  await m.page.reload();
  await m.page.waitForTimeout(3000);
  await shot(m.page, "12-map-trip");
  await m.page.mouse.click(420, 380);
  await m.page.waitForTimeout(800);
  await shot(m.page, "13-map-pick");
  console.log("map calls:", JSON.stringify((await m.page.evaluate(() => (window as any).__log.map((x: any) => x[0]))).filter((x: string) => x !== "trip_status").slice(-6)));
  const old = await run("oldcore", false, 1100, 700, false, "0.3.0");
  await old.page.goto(`http://localhost:${port}/#map`);
  await old.page.reload();
  await old.page.waitForTimeout(1200);
  await shot(old.page, "14-map-old-core");
  console.log("old core message:", await old.page.textContent(".mapmsg").catch(() => "none"));
  console.log("other errors:", narrow.errors, mini.errors, dark.errors, m.errors, old.errors);
}
await browser.close();
server.close();
