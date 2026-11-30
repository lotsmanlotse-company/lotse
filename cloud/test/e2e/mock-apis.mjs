// Local stand-ins for Telegram and Transitous, so the real Worker can run end to end in workerd.
// Usage: node test/e2e/mock-apis.mjs 8788
import { createServer } from "node:http";
import { readFileSync } from "node:fs";

const port = Number(process.argv[2] ?? 8788);
const fx = (n) => readFileSync(new URL(`../../../core/test/fixtures/${n}`, import.meta.url), "utf8");
const plan = JSON.parse(fx("plan-two-changes.json"));
let n = 0;
for (const l of plan.itineraries[0].legs) if (l.mode !== "WALK") l.tripId = `trip-${++n}`;
const shift = { "trip-2": 9 };
const cancelled = new Set((process.env.MOCK_CANCEL ?? "").split(",").filter(Boolean));
const sent = [];

function trip(id) {
  const leg = structuredClone(plan.itineraries[0].legs.find((l) => l.tripId === id));
  const s = (iso) => new Date(new Date(iso).getTime() + (shift[id] ?? 0) * 60000).toISOString();
  leg.from.departure = s(leg.from.departure ?? leg.startTime);
  leg.to.arrival = s(leg.to.arrival ?? leg.endTime);
  if (cancelled.has(id)) leg.cancelled = true;
  return { duration: leg.duration, startTime: leg.startTime, endTime: leg.endTime, transfers: 0, legs: [leg] };
}

createServer(async (req, res) => {
  const u = new URL(req.url, `http://127.0.0.1:${port}`);
  let body = "";
  for await (const c of req) body += c;
  const json = (o, status = 200) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(typeof o === "string" ? o : JSON.stringify(o));
  };
  if (u.pathname.startsWith("/bot")) {
    const method = u.pathname.split("/").pop();
    sent.push({ method, ua: req.headers["user-agent"], ...JSON.parse(body || "{}") });
    return json({ ok: true, result: {} });
  }
  if (u.pathname === "/__sent") return json(sent);
  if (u.pathname === "/__ua") return json({ ua: req.headers["user-agent"] });
  if (u.pathname === "/api/v1/geocode") return json(fx("geocode-hbf.json"));
  if (u.pathname === "/api/v6/plan") {
    sent.push({ method: "transitous.plan", ua: req.headers["user-agent"], query: u.search });
    return json(plan);
  }
  if (u.pathname === "/api/v6/trip") {
    sent.push({ method: "transitous.trip", tripId: u.searchParams.get("tripId") });
    return json(trip(u.searchParams.get("tripId")));
  }
  if (u.pathname === "/api/v6/stoptimes") return json(fx("stoptimes-hbf.json"));
  json({ error: "not found" }, 404);
}).listen(port, "127.0.0.1", () => console.log(`mock apis on ${port}`));
