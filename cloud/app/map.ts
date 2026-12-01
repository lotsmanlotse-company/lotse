// The Lotse map for web pages (Telegram Mini App, Lotse Desktop): OpenFreeMap tiles drawn by
// MapLibre (loaded by the page as the global `maplibregl`), with Lotse's own layers on top —
// saved places, the watched trip's lines and stops, the vehicle by live data, you, and a picked point.

import { boundsOf, empty, LAYER_SOURCES, layerSpecs, LEIPZIG, toGeoJSON, type MapData, type Pick } from "./mapdata.js";

export * from "./mapdata.js";

declare const maplibregl: any;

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
    for (const id of LAYER_SOURCES) m.addSource(`lotse-${id}`, { type: "geojson", data: empty() });
    for (const l of layerSpecs({ dark: this.o.dark, font: this.o.font })) m.addLayer(l);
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
