// One-off probe: does Transitous send real line shapes with detailedLegs=true?
const UA = "Lotse/probe (+https://github.com/lotsmanlotse-company/lotse)";
const B = "https://api.transitous.org";
const get = async (path, q) => {
  const u = `${B}${path}?${new URLSearchParams(q)}`;
  const r = await fetch(u, { headers: { "User-Agent": UA } });
  return r.json();
};
function decode(str, precision = 6) {
  let index = 0, lat = 0, lng = 0; const out = []; const f = Math.pow(10, precision);
  while (index < str.length) {
    let b, shift = 0, result = 0;
    do { b = str.charCodeAt(index++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
    lat += result & 1 ? ~(result >> 1) : result >> 1;
    shift = 0; result = 0;
    do { b = str.charCodeAt(index++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
    lng += result & 1 ? ~(result >> 1) : result >> 1;
    out.push([lat / f, lng / f]);
  }
  return out;
}
const cases = [
  ["Eilenburg Dr.-Külz-Ring → Leipzig Hbf", "51.457924,12.63391", "51.345795,12.38218"],
  ["Eilenburg Dr.-Külz-Ring → Eilenburg Bahnhof (bus)", "51.457924,12.63391", "51.45185,12.637013"],
  ["Leipzig Hbf → Connewitz Kreuz (tram)", "51.3446,12.3811", "51.3086,12.3742"],
  ["Leipzig Markt → Leipzig Messe", "51.3397,12.3731", "51.3966,12.4006"],
];
let trip;
for (const [name, from, to] of cases) {
  for (const detailed of [false, true]) {
    const r = await get("/api/v6/plan", { fromPlace: from, toPlace: to, detailedLegs: detailed, detailedTransfers: false, numItineraries: 1, maxItineraries: 1 });
    const it = r.itineraries?.[0];
    console.log(`\n## ${name} — detailedLegs=${detailed}`);
    for (const l of it?.legs ?? []) {
      const pts = l.legGeometry?.points ? decode(l.legGeometry.points, l.legGeometry.precision ?? 6) : [];
      const stops = 2 + (l.intermediateStops?.length ?? 0);
      console.log(`${l.mode} ${l.displayName ?? l.routeShortName ?? ""} ${l.from.name} → ${l.to.name}: points=${pts.length} stops=${stops} len=${l.legGeometry?.length ?? "?"} source=${l.source ?? ""}`);
      if (detailed && l.tripId && !trip) trip = l.tripId;
    }
  }
}
if (trip) {
  for (const detailed of [false, true]) {
    const t = await get("/api/v6/trip", { tripId: trip, detailedLegs: detailed });
    const l = t.legs?.[0];
    const pts = l?.legGeometry?.points ? decode(l.legGeometry.points, l.legGeometry.precision ?? 6) : [];
    console.log(`\n## /trip ${trip} detailedLegs=${detailed}: points=${pts.length} stops=${2 + (l?.intermediateStops?.length ?? 0)}`);
  }
}
