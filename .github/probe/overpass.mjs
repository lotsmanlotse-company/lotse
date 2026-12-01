// Probe 2: which Overpass servers answer quickly from outside, with POST and GET.
const UA = "Lotse/probe (+https://github.com/lotsmanlotse-company/lotse)";
const EP = [
  "https://overpass-api.de/api/interpreter",
  "https://lz4.overpass-api.de/api/interpreter",
  "https://z.overpass-api.de/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
  "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
];
const sel = `nwr["amenity"="cafe"]["name"](around:1200,51.33970,12.37310);`;
const q = `[out:json][timeout:20];(${sel});out center tags 80;`;
const timed = async (label, p) => {
  const t0 = Date.now();
  try {
    const r = await Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error("timeout 40s")), 40000))]);
    const text = await r.text();
    let n = "?";
    try { n = JSON.parse(text).elements?.length; } catch { n = `not json: ${text.slice(0, 80).replace(/\s+/g, " ")}`; }
    console.log(`${label}: HTTP ${r.status} · ${n} · ${Date.now() - t0} ms`);
  } catch (e) {
    console.log(`${label}: FAILED ${e.message} · ${Date.now() - t0} ms`);
  }
};
for (const ep of EP) {
  await timed(`POST ${ep}`, fetch(ep, { method: "POST", headers: { "User-Agent": UA, "Content-Type": "application/x-www-form-urlencoded" }, body: "data=" + encodeURIComponent(q) }));
  await timed(`GET  ${ep}`, fetch(`${ep}?data=${encodeURIComponent(q)}`, { headers: { "User-Agent": UA } }));
  await new Promise((r) => setTimeout(r, 1500));
}
// Repeat on the main one to see warm latency.
for (let i = 0; i < 3; i++) {
  await timed(`again main #${i + 1}`, fetch(EP[0], { method: "POST", headers: { "User-Agent": UA, "Content-Type": "application/x-www-form-urlencoded" }, body: "data=" + encodeURIComponent(q) }));
  await new Promise((r) => setTimeout(r, 3000));
}
