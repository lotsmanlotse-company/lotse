// Probe: Overpass answers for Lotse's place search (Leipzig Markt), and which endpoint works.
const UA = "Lotse/probe (+https://github.com/lotsmanlotse-company/lotse)";
const EP = ["https://overpass-api.de/api/interpreter", "https://overpass.private.coffee/api/interpreter", "https://maps.mail.ru/osm/tools/overpass/api/interpreter"];
const q = (sel) => `[out:json][timeout:20];(${sel});out center tags 40;`;
const around = "around:1200,51.3397,12.3731";
const cases = {
  cafe: `nwr["amenity"="cafe"](${around});`,
  sushi: `nwr["cuisine"~"sushi"](${around});`,
  cinema: `nwr["amenity"="cinema"](${around});`,
  park: `nwr["leisure"="park"]["name"](${around});`,
  supermarket: `nwr["shop"="supermarket"](${around});`,
};
for (const ep of EP) {
  const t0 = Date.now();
  try {
    const r = await fetch(ep, { method: "POST", headers: { "User-Agent": UA, "Content-Type": "application/x-www-form-urlencoded" }, body: "data=" + encodeURIComponent(q(cases.cafe)) });
    const j = await r.json();
    console.log(`${ep}: HTTP ${r.status}, ${j.elements?.length} cafes, ${Date.now() - t0} ms`);
  } catch (e) {
    console.log(`${ep}: FAILED ${e.message}`);
  }
}
for (const [name, sel] of Object.entries(cases)) {
  const r = await fetch(EP[0], { method: "POST", headers: { "User-Agent": UA, "Content-Type": "application/x-www-form-urlencoded" }, body: "data=" + encodeURIComponent(q(sel)) });
  const j = await r.json().catch(() => ({}));
  const els = j.elements ?? [];
  console.log(`\n## ${name}: ${els.length}`);
  for (const e of els.slice(0, 6)) {
    const t = e.tags ?? {};
    console.log(`- ${e.type} ${t.name ?? "(no name)"} | cuisine=${t.cuisine ?? ""} | hours=${t.opening_hours ?? ""} | ${e.lat ?? e.center?.lat},${e.lon ?? e.center?.lon}`);
  }
  const hours = els.map((e) => e.tags?.opening_hours).filter(Boolean);
  console.log(`with opening_hours: ${hours.length}/${els.length}`);
  for (const h of hours.slice(0, 12)) console.log(`  oh: ${h}`);
}
