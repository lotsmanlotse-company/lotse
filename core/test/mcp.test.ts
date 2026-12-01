// End-to-end through the MCP protocol with the network replaced by recorded answers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { loadConfig } from "../src/config.js";
import { setFetch } from "../src/http.js";
import { createServer } from "../src/tools.js";

const mapHits: string[] = [];
const fx = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

async function connect(env: Record<string, string> = {}) {
  const server = createServer(loadConfig(env));
  const client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

const calls: { url: string; init?: RequestInit }[] = [];
setFetch(async (url, init) => {
  calls.push({ url, init });
  const u = new URL(url);
  if (u.pathname === "/api/v1/geocode") return new Response(fx("geocode-hbf.json"), { status: 200 });
  if (u.pathname === "/api/v6/plan") return new Response(fx("plan-two-changes.json"), { status: 200 });
  if (u.pathname === "/api/v6/stoptimes") return new Response(fx("stoptimes-hbf.json"), { status: 200 });
  if (u.pathname === "/api/v1/reverse-geocode") return new Response(JSON.stringify([{ type: "ADDRESS", name: "Brühl 1", id: "a", lat: 51.343, lon: 12.377, areas: [{ name: "Leipzig", adminLevel: 8, default: true }] }]), { status: 200 });
  if (u.hostname === "tiles.openfreemap.org") {
    mapHits.push(u.pathname);
    if (u.pathname.startsWith("/styles/")) return new Response(JSON.stringify({ version: 8, sources: {}, layers: [] }), { status: 200, headers: { "content-type": "application/json" } });
    return new Response(new Uint8Array([1, 2, 3, 250]), { status: 200, headers: { "content-type": "application/x-protobuf" } });
  }
  if (u.pathname === "/api/v6/trip") {
    // A /trip answer built from the recorded plan: tram 1, 3 minutes late.
    const leg = JSON.parse(fx("plan-two-changes.json")).itineraries[0].legs.find((l: any) => l.routeShortName === "1");
    const late = (iso: string) => new Date(new Date(iso).getTime() + 3 * 60000).toISOString();
    leg.from.departure = late(leg.startTime);
    leg.to.arrival = late(leg.endTime);
    leg.legGeometry = { points: "xxxx", precision: 6, length: 2 };
    return new Response(JSON.stringify({ duration: leg.duration, startTime: leg.startTime, endTime: leg.endTime, transfers: 0, legs: [leg] }), { status: 200 });
  }
  if (u.pathname.endsWith("/open-boards/v1/departures")) return new Response(fx("openboards-synthetic.json"), { status: 200 });
  if (u.pathname.endsWith("/fasta/v2/facilities")) return new Response("[]", { status: 200 });
  return new Response("not found", { status: 404 });
});

test("lists the six tools with read-only hints", async () => {
  const client = await connect();
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), ["departures", "elevators", "find_place", "lotse_about", "map_fetch", "plan_trip", "reverse_geocode", "station_board", "trip_status"]);
  assert.ok(tools.every((t) => t.annotations?.readOnlyHint === true));
  assert.match(client.getInstructions() ?? "", /только из инструментов Lotse/);
});

test("plan_trip resolves places, sends User-Agent, returns slack and source", async () => {
  calls.length = 0;
  const client = await connect({ LOTSE_WALKING_SPEED_KMH: "6" });
  const r: any = await client.callTool({ name: "plan_trip", arguments: { from: "51.3017,12.3048", to: "Leipzig Hbf", time: "2026-11-30T21:14:00+01:00" } });
  assert.ok(!r.isError, r.content?.[0]?.text);
  const out = JSON.parse(r.content[0].text);
  assert.equal(out.to.understood_as, "Leipzig Hbf");
  assert.equal(out.options[0].tightest_transfer_min, 6);
  assert.equal(out.walking_speed_kmh, 6);
  assert.match(out.source, /Transitous/);
  const plan = calls.find((c) => c.url.includes("/api/v6/plan"))!;
  const pu = new URL(plan.url);
  assert.equal(pu.searchParams.get("toPlace"), "at-Railway-Current-Reference-Data-2026_de:14713:8010205:4:13");
  assert.equal(pu.searchParams.get("pedestrianSpeed"), "1.67");
  assert.match((plan.init?.headers as Record<string, string>)["User-Agent"], /^Lotse\//);
});

test("plan_trip raw: MOTIS itineraries without geometry, place coordinates", async () => {
  const client = await connect();
  const r: any = await client.callTool({ name: "plan_trip", arguments: { from: "51.3017,12.3048", to: "Leipzig Hbf", raw: true } });
  const out = JSON.parse(r.content[0].text);
  assert.equal(out.raw_itineraries.length, out.options.length);
  const legs = out.raw_itineraries[0].legs;
  assert.ok(legs.some((l: any) => l.mode === "BUS" && l.from.lat > 51));
  assert.ok(legs.every((l: any) => !("steps" in l)), "walking steps dropped");
  assert.equal(out.from.lat, 51.3017);
  const plain: any = await client.callTool({ name: "plan_trip", arguments: { from: "51.3017,12.3048", to: "Leipzig Hbf" } });
  assert.equal(JSON.parse(plain.content[0].text).raw_itineraries, undefined);
});

test("trip_status: live times per stop and the raw trip", async () => {
  const client = await connect();
  const r: any = await client.callTool({ name: "trip_status", arguments: { trip_id: "20261130_21:38_tram1" } });
  assert.ok(!r.isError, r.content?.[0]?.text);
  const out = JSON.parse(r.content[0].text);
  assert.equal(out.line, "1");
  assert.equal(out.stops[0].delay_min, 3);
  assert.equal(out.stops.at(-1).name, "Leipzig, Hauptbahnhof (Tram/Bus)");
  assert.equal(out.raw_trip.legs[0].legGeometry.points, "xxxx", "the line stays for the map");
  assert.match(out.source, /Transitous/);
});

test("map_fetch: OpenFreeMap only, JSON or bytes, cached; reverse_geocode names a point", async () => {
  const client = await connect();
  const call = async (args: any, name = "map_fetch") => client.callTool({ name, arguments: args }) as any;
  let r = await call({ url: "https://tiles.openfreemap.org/styles/positron" });
  assert.deepEqual(JSON.parse(r.content[0].text), { json: { version: 8, sources: {}, layers: [] } });
  r = await call({ url: "https://tiles.openfreemap.org/planet/20261126/14/8800/5400.pbf" });
  assert.deepEqual(JSON.parse(r.content[0].text), { base64: "AQID+g==", content_type: "application/x-protobuf" });
  const before = mapHits.length;
  await call({ url: "https://tiles.openfreemap.org/planet/20261126/14/8800/5400.pbf" });
  assert.equal(mapHits.length, before, "second time from the cache");
  r = await call({ url: "https://evil.example/x.pbf" });
  assert.ok(r.isError);
  assert.match(r.content[0].text, /tiles\.openfreemap\.org/);
  r = await call({ lat: 51.343, lon: 12.377 }, "reverse_geocode");
  assert.equal(JSON.parse(r.content[0].text).results[0].name, "Brühl 1");
});

test("station_board without keys explains how to add them", async () => {
  const client = await connect();
  const r: any = await client.callTool({ name: "station_board", arguments: { station: "Leipzig Hbf" } });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /Ключи DB API не заданы/);
});

test("station_board with keys posts to OpenBoards with DB headers", async () => {
  calls.length = 0;
  const client = await connect({ LOTSE_DB_CLIENT_ID: "cid", LOTSE_DB_API_KEY: "secret" });
  const r: any = await client.callTool({ name: "station_board", arguments: { station: "8010205", minutes: 30 } });
  assert.ok(!r.isError, r.content?.[0]?.text);
  const out = JSON.parse(r.content[0].text);
  assert.equal(out.eva, "8010205");
  assert.equal(out.departures.length, 3);
  const call = calls.find((c) => c.url.endsWith("/open-boards/v1/departures"))!;
  const h = call.init?.headers as Record<string, string>;
  assert.equal(call.init?.method, "POST");
  assert.equal(h["DB-Client-ID"], "cid");
  assert.equal(h["DB-Api-Key"], "secret");
  assert.ok(!out.source.includes("secret") && !JSON.stringify(out).includes("secret"));
});

test("departures and elevators answer through the same pipeline", async () => {
  const client = await connect({ LOTSE_DB_CLIENT_ID: "cid", LOTSE_DB_API_KEY: "secret" });
  const d: any = await client.callTool({ name: "departures", arguments: { stop: "Leipzig Hbf", count: 3 } });
  assert.equal(JSON.parse(d.content[0].text).departures.length, 3);
  const e: any = await client.callTool({ name: "elevators", arguments: { station: "Leipzig Hbf" } });
  const eo = JSON.parse(e.content[0].text);
  assert.equal(eo.summary.elevators_total, 0);
  assert.match(eo.note, /нет лифтов/);
  const fa = calls.filter((c) => c.url.includes("/fasta/v2/facilities")).pop()!;
  assert.match(fa.url, /area=12\.3\d+,51\.34\d+,12\.38\d+,51\.34\d+/);
});

test("bundled server speaks MCP over stdio", { skip: !process.env.LOTSE_TEST_BUNDLE }, async () => {
  const child = spawn(process.execPath, ["server/index.mjs"], { stdio: ["pipe", "pipe", "pipe"] });
  const send = (msg: object) => child.stdin.write(JSON.stringify(msg) + "\n");
  const lines: any[] = [];
  child.stdout.on("data", (b) => b.toString().split("\n").filter(Boolean).forEach((l: string) => lines.push(JSON.parse(l))));
  send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } });
  send({ jsonrpc: "2.0", method: "notifications/initialized" });
  send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  for (let i = 0; i < 50 && lines.length < 2; i++) await new Promise((r) => setTimeout(r, 50));
  child.kill();
  assert.equal(lines[0].result.serverInfo.name, "lotse");
  assert.equal(lines[1].result.tools.length, 9);
});

test("elevators without keys fails fast, before any network call", async () => {
  calls.length = 0;
  const client = await connect();
  const r: any = await client.callTool({ name: "elevators", arguments: { station: "Leipzig Hbf" } });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /Ключи DB API не заданы/);
  assert.equal(calls.length, 0);
});

test("plan_trip and departures pass transport filters", async () => {
  calls.length = 0;
  const client = await connect();
  await client.callTool({ name: "plan_trip", arguments: { from: "51.3,12.3", to: "Leipzig Hbf", only: ["tram"] } });
  const r: any = await client.callTool({ name: "departures", arguments: { stop: "Leipzig Hbf", except: ["bus"] } });
  assert.equal(JSON.parse(r.content[0].text).transport_filter, "без: автобусы");
  const plan = new URL(calls.find((c) => c.url.includes("/api/v6/plan"))!.url);
  assert.equal(plan.searchParams.get("transitModes"), "TRAM");
  const st = new URL(calls.find((c) => c.url.includes("/api/v6/stoptimes"))!.url);
  assert.ok(!st.searchParams.get("mode")!.split(",").includes("BUS"));
});
