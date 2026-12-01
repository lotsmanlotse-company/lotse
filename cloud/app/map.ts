// The Lotse map, shared by the Telegram Mini App and Lotse Desktop: OpenFreeMap tiles drawn by
// MapLibre (loaded by the page as the global `maplibregl`), with Lotse's own layers on top —
// saved places, the watched trip's lines and stops, the vehicle by live data, you, and a picked point.

declare const maplibregl: any;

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

const empty = () => ({ type: "FeatureCollection", features: [] as any[] });
const pt = (lon: number, lat: number, props: Record<string, unknown> = {}) => ({ type: "Feature", geometry: { type: "Point", coordinates: [lon, lat] }, properties: props });

/** GeoJSON for each layer — pure, so it can be tested without a browser. */
export function toGeoJSON(data: MapData, pick?: Pick) {
  const lines = empty();
  const stops = empty();
  const vehicles = empty();
  for (const l of data.legs) {
    if (l.shape.length >= 2)
      lines.features.push({ type: "Feature", geometry: { type: "LineString", coordinates: l.shape.map(([lat, lon]) => [lon, lat]) }, properties: { color: modeColor(l.mode), cancelled: l.cancelled ? 1 : 0, line: l.line } });
    l.stops.forEach((s, i) => stops.features.push(pt(s.lon, s.lat, { name: s.name, end: i === 0 || i === l.stops.length - 1 ? 1 : 0, color: modeColor(l.mode) })));
    if (l.vehicle) vehicles.features.push(pt(l.vehicle.lon, l.vehicle.lat, { line: l.line, color: modeColor(l.mode) }));
  }
  const places = empty();
  data.places.forEach((p) => places.features.push(pt(p.lon, p.lat, { key: p.key, label: p.label })));
  const me = empty();
  if (data.me) me.features.push(pt(data.me.lon, data.me.lat, { acc: Math.min(data.me.acc ?? 0, 500) }));
  const picked = empty();
  if (pick && !pick.place) picked.features.push(pt(pick.lon, pick.lat));
  return { lines, stops, vehicles, places, me, picked };
}

/** Bounds that show the trip, else the places, else nothing. */
export function boundsOf(data: MapData): [[number, number], [number, number]] | undefined {
  const pts: [number, number][] = [];
  for (const l of data.legs) for (const [lat, lon] of l.shape) pts.push([lon, lat]);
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

export interface LotseMapOptions {
  container: HTMLElement;
  style: string | object;
  dark?: boolean;
  transformRequest?: (url: string, kind: string) => { url: string } | undefined;
  onPick: (p: Pick) => void;
  /** Font the labels use; must exist in the style's glyphs. */
  font?: string;
  /** Space the page covers over the map (a bottom sheet), so fitting keeps the trip visible. */
  padding?: () => { top: number; bottom: number; left: number; right: number };
}

export class LotseMap {
  map: any;
  private data: MapData = { places: [], legs: [] };
  private pick?: Pick;
  private ready = false;
  private fitted = false;

  constructor(private o: LotseMapOptions) {
    this.map = new maplibregl.Map({
      container: o.container,
      style: o.style,
      center: LEIPZIG,
      zoom: 11.5,
      attributionControl: { compact: true },
      transformRequest: o.transformRequest,
      dragRotate: false,
      pitchWithRotate: false,
    });
    this.map.touchZoomRotate?.disableRotation?.();
    this.map.on("load", () => {
      this.addLayers();
      this.ready = true;
      this.render();
    });
    this.map.on("click", (e: any) => {
      const hit = this.map.queryRenderedFeatures(e.point, { layers: ["lotse-places", "lotse-places-label"] })[0];
      const place = hit ? this.data.places.find((p) => p.key === hit.properties.key) : undefined;
      this.pick = place ? { lat: place.lat, lon: place.lon, place } : { lat: e.lngLat.lat, lon: e.lngLat.lng };
      this.render();
      this.o.onPick(this.pick);
    });
  }

  private addLayers() {
    const m = this.map;
    const font = [this.o.font ?? "Noto Sans Bold"];
    const ink = this.o.dark ? "#f2f2f2" : "#111111";
    const paper = this.o.dark ? "#111111" : "#ffffff";
    for (const id of ["lines", "stops", "vehicles", "places", "me", "picked"]) m.addSource(`lotse-${id}`, { type: "geojson", data: empty() });
    m.addLayer({ id: "lotse-lines-casing", type: "line", source: "lotse-lines", layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": paper, "line-width": 9 } });
    m.addLayer({
      id: "lotse-lines",
      type: "line",
      source: "lotse-lines",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": ["get", "color"], "line-width": 5, "line-dasharray": ["case", ["==", ["get", "cancelled"], 1], ["literal", [1, 1.5]], ["literal", [1, 0]]] },
    });
    m.addLayer({ id: "lotse-stops", type: "circle", source: "lotse-stops", paint: { "circle-radius": ["case", ["==", ["get", "end"], 1], 6, 3.5], "circle-color": paper, "circle-stroke-color": ["get", "color"], "circle-stroke-width": ["case", ["==", ["get", "end"], 1], 3, 2] } });
    m.addLayer({
      id: "lotse-stops-label",
      type: "symbol",
      source: "lotse-stops",
      filter: ["==", ["get", "end"], 1],
      layout: { "text-field": ["get", "name"], "text-font": font, "text-size": 12, "text-offset": [0, 1.2], "text-anchor": "top", "text-optional": true },
      paint: { "text-color": ink, "text-halo-color": paper, "text-halo-width": 1.6 },
    });
    m.addLayer({ id: "lotse-places", type: "circle", source: "lotse-places", paint: { "circle-radius": 8, "circle-color": ink, "circle-stroke-color": paper, "circle-stroke-width": 2.5 } });
    m.addLayer({
      id: "lotse-places-label",
      type: "symbol",
      source: "lotse-places",
      layout: { "text-field": ["get", "key"], "text-font": font, "text-size": 13, "text-offset": [0, 1.3], "text-anchor": "top" },
      paint: { "text-color": ink, "text-halo-color": paper, "text-halo-width": 2 },
    });
    m.addLayer({ id: "lotse-me-acc", type: "circle", source: "lotse-me", paint: { "circle-radius": ["interpolate", ["exponential", 2], ["zoom"], 10, ["/", ["get", "acc"], 40], 18, ["*", ["get", "acc"], 6]], "circle-color": "#2f7cf6", "circle-opacity": 0.15 } });
    m.addLayer({ id: "lotse-me", type: "circle", source: "lotse-me", paint: { "circle-radius": 7, "circle-color": "#2f7cf6", "circle-stroke-color": "#ffffff", "circle-stroke-width": 2.5 } });
    m.addLayer({ id: "lotse-vehicles", type: "circle", source: "lotse-vehicles", paint: { "circle-radius": 13, "circle-color": ["get", "color"], "circle-stroke-color": paper, "circle-stroke-width": 3 } });
    m.addLayer({
      id: "lotse-vehicles-label",
      type: "symbol",
      source: "lotse-vehicles",
      layout: { "text-field": ["get", "line"], "text-font": font, "text-size": 12, "text-allow-overlap": true },
      paint: { "text-color": "#ffffff" },
    });
    m.addLayer({ id: "lotse-picked", type: "circle", source: "lotse-picked", paint: { "circle-radius": 9, "circle-color": "#e4002b", "circle-stroke-color": "#ffffff", "circle-stroke-width": 3 } });
  }

  update(data: MapData) {
    this.data = data;
    this.render();
  }

  clearPick() {
    this.pick = undefined;
    this.render();
  }

  setPick(p: Pick) {
    this.pick = p;
    this.render();
    this.map.easeTo({ center: [p.lon, p.lat], zoom: Math.max(this.map.getZoom(), 14) });
  }

  /** Show the trip (or the places) once; later updates keep the person's view. */
  fit(force = false) {
    if (!this.ready || (this.fitted && !force)) return;
    const b = boundsOf(this.data);
    if (b) {
      const pad = this.o.padding?.() ?? { top: 90, bottom: 220, left: 40, right: 40 };
      try {
        this.map.fitBounds(b, { padding: pad, maxZoom: 15, duration: force ? 600 : 0 });
      } catch {
        this.map.fitBounds(b, { padding: 20, maxZoom: 15, duration: 0 });
      }
      this.fitted = true;
    }
  }

  centerOn(lat: number, lon: number) {
    this.map.easeTo({ center: [lon, lat], zoom: Math.max(this.map.getZoom(), 15) });
  }

  private render() {
    if (!this.ready) return;
    const g = toGeoJSON(this.data, this.pick);
    for (const [id, fc] of Object.entries(g)) this.map.getSource(`lotse-${id}`)?.setData(fc);
    this.fit();
  }
}
