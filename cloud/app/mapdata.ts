// What the Lotse map shows, shared by every app (Telegram Mini App, Lotse Desktop, the phone app):
// the data, its GeoJSON and the layer styles. Pure — no map library here, so it runs anywhere.

export interface MapPlace {
  key: string;
  label: string;
  lat: number;
  lon: number;
}

export interface MapLegView {
  mode: string;
  line: string;
  headsign?: string;
  fromName: string;
  toName: string;
  dep: string;
  arr: string;
  delayMin: number;
  cancelled: boolean;
  shape: [number, number][];
  stops: { name: string; lat: number; lon: number; time?: string }[];
  vehicle?: { lat: number; lon: number };
}

export interface MapData {
  places: MapPlace[];
  legs: MapLegView[];
  /** Walking parts of the trip ([lat, lon] lines), drawn dotted. */
  walks?: [number, number][][];
  me?: { lat: number; lon: number; acc?: number };
}

export interface Pick {
  lat: number;
  lon: number;
  place?: MapPlace;
}

export const LEIPZIG: [number, number] = [12.3731, 51.3397];
export const STYLE_LIGHT = "https://tiles.openfreemap.org/styles/positron";
export const STYLE_DARK = "https://tiles.openfreemap.org/styles/dark";

/** Line colours by mode — the usual German signage colours, readable on a pale or dark map. */
export function modeColor(mode: string): string {
  if (mode === "TRAM") return "#e4002b";
  if (mode === "BUS" || mode === "COACH") return "#7b3fb5";
  if (mode === "SUBURBAN") return "#008d4f";
  if (mode === "SUBWAY") return "#0057b8";
  return "#0b5fa5";
}

/** Within ~150 m — the same place for a label. */
const near = (a: { lat: number; lon: number }, b: { lat: number; lon: number }) => Math.abs(a.lat - b.lat) < 0.00135 && Math.abs(a.lon - b.lon) < 0.0021;

export const empty = () => ({ type: "FeatureCollection", features: [] as any[] });
const pt = (lon: number, lat: number, props: Record<string, unknown> = {}) => ({ type: "Feature", geometry: { type: "Point", coordinates: [lon, lat] }, properties: props });

/** GeoJSON for each layer — pure, so it can be tested without a browser. */
export function toGeoJSON(data: MapData, pick?: Pick) {
  const lines = empty();
  const stops = empty();
  const vehicles = empty();
  const labelled: { lat: number; lon: number }[] = [];
  for (const l of data.legs) {
    if (l.shape.length >= 2)
      lines.features.push({ type: "Feature", geometry: { type: "LineString", coordinates: l.shape.map(([lat, lon]) => [lon, lat]) }, properties: { color: modeColor(l.mode), cancelled: l.cancelled ? 1 : 0, line: l.line } });
    l.stops.forEach((s, i) => {
      let end = i === 0 || i === l.stops.length - 1 ? 1 : 0;
      // A change at one place (arrive, then leave from the same or a stop next to it): one label, not two.
      if (end && labelled.some((q) => near(q, s))) end = 0;
      if (end) labelled.push(s);
      stops.features.push(pt(s.lon, s.lat, { name: s.name, end, color: modeColor(l.mode) }));
    });
    if (l.vehicle) vehicles.features.push(pt(l.vehicle.lon, l.vehicle.lat, { line: l.line, color: modeColor(l.mode) }));
  }
  const walks = empty();
  for (const w of data.walks ?? []) if (w.length >= 2) walks.features.push({ type: "Feature", geometry: { type: "LineString", coordinates: w.map(([lat, lon]) => [lon, lat]) }, properties: {} });
  const places = empty();
  data.places.forEach((p) => places.features.push(pt(p.lon, p.lat, { key: p.key, label: p.label })));
  const me = empty();
  if (data.me) me.features.push(pt(data.me.lon, data.me.lat, { acc: Math.min(data.me.acc ?? 0, 500) }));
  const picked = empty();
  if (pick && !pick.place) picked.features.push(pt(pick.lon, pick.lat));
  return { walks, lines, stops, vehicles, places, me, picked };
}

/** Bounds that show the trip, else the places, else nothing. */
export function boundsOf(data: MapData): [[number, number], [number, number]] | undefined {
  const pts: [number, number][] = [];
  for (const l of data.legs) for (const [lat, lon] of l.shape) pts.push([lon, lat]);
  for (const w of data.walks ?? []) for (const [lat, lon] of w) pts.push([lon, lat]);
  if (data.me) pts.push([data.me.lon, data.me.lat]);
  if (!pts.length) for (const p of data.places) pts.push([p.lon, p.lat]);
  if (!pts.length) return undefined;
  const lons = pts.map((p) => p[0]);
  const lats = pts.map((p) => p[1]);
  return [
    [Math.min(...lons), Math.min(...lats)],
    [Math.max(...lons), Math.max(...lats)],
  ];
}

export const LAYER_SOURCES = ["walks", "lines", "stops", "vehicles", "places", "me", "picked"] as const;

/** Lotse's layers on top of the base map, bottom to top. Each reads the source `lotse-<name>`. */
export function layerSpecs(o: { dark?: boolean; font?: string; me?: boolean } = {}): any[] {
  const font = [o.font ?? "Noto Sans Bold"];
  const ink = o.dark ? "#f2f2f2" : "#111111";
  const paper = o.dark ? "#111111" : "#ffffff";
  const layers: any[] = [
    { id: "lotse-walks", type: "line", source: "lotse-walks", layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": o.dark ? "#a6a6a6" : "#646464", "line-width": 4, "line-dasharray": [0, 2] } },
    { id: "lotse-lines-casing", type: "line", source: "lotse-lines", layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": paper, "line-width": 9 } },
    // Dashes cannot depend on the data in MapLibre Native: cancelled legs get their own layer.
    { id: "lotse-lines", type: "line", source: "lotse-lines", filter: ["!=", ["get", "cancelled"], 1], layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": ["get", "color"], "line-width": 5 } },
    { id: "lotse-lines-cancelled", type: "line", source: "lotse-lines", filter: ["==", ["get", "cancelled"], 1], layout: { "line-join": "round" }, paint: { "line-color": ["get", "color"], "line-width": 5, "line-dasharray": [1, 1.5] } },
    { id: "lotse-stops", type: "circle", source: "lotse-stops", paint: { "circle-radius": ["case", ["==", ["get", "end"], 1], 6, 3.5], "circle-color": paper, "circle-stroke-color": ["get", "color"], "circle-stroke-width": ["case", ["==", ["get", "end"], 1], 3, 2] } },
    {
      id: "lotse-stops-label",
      type: "symbol",
      source: "lotse-stops",
      filter: ["==", ["get", "end"], 1],
      layout: { "text-field": ["get", "name"], "text-font": font, "text-size": 12, "text-offset": [0, 1.2], "text-anchor": "top", "text-optional": true },
      paint: { "text-color": ink, "text-halo-color": paper, "text-halo-width": 1.6 },
    },
    { id: "lotse-places", type: "circle", source: "lotse-places", paint: { "circle-radius": 8, "circle-color": ink, "circle-stroke-color": paper, "circle-stroke-width": 2.5 } },
    {
      id: "lotse-places-label",
      type: "symbol",
      source: "lotse-places",
      layout: { "text-field": ["get", "key"], "text-font": font, "text-size": 13, "text-offset": [0, 1.3], "text-anchor": "top" },
      paint: { "text-color": ink, "text-halo-color": paper, "text-halo-width": 2 },
    },
  ];
  // The phone draws "you" with the map's own location puck instead.
  if (o.me !== false)
    layers.push(
      { id: "lotse-me-acc", type: "circle", source: "lotse-me", paint: { "circle-radius": ["interpolate", ["exponential", 2], ["zoom"], 10, ["/", ["get", "acc"], 40], 18, ["*", ["get", "acc"], 6]], "circle-color": "#2f7cf6", "circle-opacity": 0.15 } },
      { id: "lotse-me", type: "circle", source: "lotse-me", paint: { "circle-radius": 7, "circle-color": "#2f7cf6", "circle-stroke-color": "#ffffff", "circle-stroke-width": 2.5 } },
    );
  layers.push(
    { id: "lotse-vehicles", type: "circle", source: "lotse-vehicles", paint: { "circle-radius": 13, "circle-color": ["get", "color"], "circle-stroke-color": paper, "circle-stroke-width": 3 } },
    {
      id: "lotse-vehicles-label",
      type: "symbol",
      source: "lotse-vehicles",
      layout: { "text-field": ["get", "line"], "text-font": font, "text-size": 12, "text-allow-overlap": true },
      paint: { "text-color": "#ffffff" },
    },
    { id: "lotse-picked", type: "circle", source: "lotse-picked", paint: { "circle-radius": 9, "circle-color": "#e4002b", "circle-stroke-color": "#ffffff", "circle-stroke-width": 3 } },
  );
  return layers;
}
