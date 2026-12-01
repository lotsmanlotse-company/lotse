// Lotse's own map style on OpenFreeMap's OpenStreetMap tiles (OpenMapTiles schema): calm like a
// timetable, but readable — parks and woods green, water blue, shopping streets and industry
// tinted, railways visible, and places (food, shops, culture, parks, health) as coloured dots.
// One generator for light and dark. Pure data — every map (phone, Telegram, desktop) can use it.

/** The vector tiles OpenFreeMap's own styles point to (checked 1.12.2026). */
export const OFM_TILES = "https://tiles.openfreemap.org/backup_planet";
export const OFM_SPRITE = "https://tiles.openfreemap.org/sprites/ofm_f384/ofm";
export const OFM_GLYPHS = "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf";

/** Place groups: what a dot means. OSM values as OpenMapTiles carries them in `subclass`. */
export const PLACE_GROUPS = {
  food: { label: "Еда и кофе", light: "#e8590c", dark: "#ff8a3d", subclasses: ["cafe", "restaurant", "fast_food", "bar", "pub", "biergarten", "ice_cream", "food_court", "bakery", "confectionery", "deli"] },
  shop: { label: "Магазины", light: "#c2185b", dark: "#ff5c9a", subclasses: ["supermarket", "convenience", "mall", "department_store", "clothes", "shoes", "books", "electronics", "chemist", "variety_store", "greengrocer", "butcher", "beverages", "kiosk", "florist", "gift", "sports", "toys", "jewelry", "optician", "mobile_phone", "furniture", "hardware", "doityourself", "bicycle"] },
  culture: { label: "Кино и культура", light: "#1e6bd6", dark: "#6aa6ff", subclasses: ["cinema", "theatre", "museum", "gallery", "arts_centre", "attraction", "zoo", "castle", "nightclub", "library", "concert_hall", "planetarium", "aquarium", "viewpoint"] },
  green: { label: "Парки и спорт", light: "#2e8b3a", dark: "#5fd36f", subclasses: ["park", "playground", "garden", "sports_centre", "swimming_pool", "stadium", "water_park", "fitness_centre", "ice_rink", "dog_park"] },
  health: { label: "Здоровье", light: "#d32f2f", dark: "#ff6b6b", subclasses: ["pharmacy", "hospital", "doctors", "clinic", "dentist"] },
} as const;

export type PlaceGroup = keyof typeof PLACE_GROUPS;

export function groupOf(subclass: string | undefined): PlaceGroup | undefined {
  if (!subclass) return undefined;
  for (const [g, v] of Object.entries(PLACE_GROUPS)) if ((v.subclasses as readonly string[]).includes(subclass)) return g as PlaceGroup;
  return undefined;
}

const PALETTE = {
  light: {
    bg: "#f4f3ef",
    residential: "#ecebe6",
    commercial: "#f5e6e3",
    industrial: "#ebe7ee",
    cemetery: "#d8e4d2",
    school: "#f3eadb",
    hospital: "#f7e1e1",
    pitch: "#d3ecc8",
    park: "#cfe8c3",
    wood: "#bcdcad",
    grass: "#dcefcf",
    farmland: "#eef2df",
    wetland: "#d7ebe3",
    sand: "#f3ead2",
    water: "#a9d3f0",
    waterway: "#8cc2e8",
    building: "#e3ded6",
    buildingLine: "#d2ccc2",
    path: "#d9d3c7",
    minor: "#ffffff",
    minorCasing: "#e2ded6",
    major: "#ffffff",
    majorCasing: "#d6d1c8",
    motorway: "#fde3a7",
    motorwayCasing: "#e3c27f",
    rail: "#9a9a9a",
    railDash: "#ffffff",
    transit: "#b8b0b0",
    boundary: "#a9a39a",
    text: "#2b2b2b",
    textSoft: "#5c5c5c",
    halo: "#ffffff",
    waterText: "#3c6e99",
    parkText: "#2e6b34",
  },
  dark: {
    bg: "#121212",
    residential: "#171717",
    commercial: "#231a1c",
    industrial: "#1c1a22",
    cemetery: "#16211a",
    school: "#211d16",
    hospital: "#251818",
    pitch: "#172a19",
    park: "#173020",
    wood: "#163324",
    grass: "#18291b",
    farmland: "#1a1d16",
    wetland: "#152523",
    sand: "#24211a",
    water: "#18324a",
    waterway: "#1f4566",
    building: "#232323",
    buildingLine: "#2c2c2c",
    path: "#3a3a3a",
    minor: "#2b2b2b",
    minorCasing: "#1f1f1f",
    major: "#3a3a3a",
    majorCasing: "#262626",
    motorway: "#5a4a2a",
    motorwayCasing: "#3a3020",
    rail: "#6a6a6a",
    railDash: "#2a2a2a",
    transit: "#4d4646",
    boundary: "#5a5a5a",
    text: "#e6e6e6",
    textSoft: "#b0b0b0",
    halo: "#121212",
    waterText: "#7fb3e0",
    parkText: "#7fcf8a",
  },
};

const NAME = ["coalesce", ["get", "name:de"], ["get", "name"], ["get", "name_en"]];
const POLY = ["match", ["geometry-type"], ["MultiPolygon", "Polygon"], true, false];
const LINE = ["match", ["geometry-type"], ["LineString", "MultiLineString"], true, false];
const SRC = "openmaptiles";

const fill = (id: string, layer: string, filter: unknown, color: unknown, extra: Record<string, unknown> = {}) => ({
  id,
  type: "fill",
  source: SRC,
  "source-layer": layer,
  filter,
  paint: { "fill-color": color, ...((extra.paint as object) ?? {}) },
  ...Object.fromEntries(Object.entries(extra).filter(([k]) => k !== "paint")),
});

const road = (id: string, classes: string[], color: string, widths: [number, number, number, number], extra: Record<string, unknown> = {}) => ({
  id,
  type: "line",
  source: SRC,
  "source-layer": "transportation",
  filter: ["all", LINE, ["match", ["get", "class"], classes, true, false], ["!=", ["get", "brunnel"], "tunnel"]],
  layout: { "line-cap": "round", "line-join": "round" },
  paint: { "line-color": color, "line-width": ["interpolate", ["exponential", 1.4], ["zoom"], widths[0], widths[1], widths[2], widths[3]] },
  ...extra,
});

/** The whole style object for MapLibre (GL JS or Native). */
export function lotseStyle(dark = false, opts: { tiles?: string } = {}) {
  const c = dark ? PALETTE.dark : PALETTE.light;
  const groupColor = (["match", ["get", "subclass"]] as unknown[]).concat(
    ...Object.values(PLACE_GROUPS).map((g) => [[...g.subclasses], dark ? g.dark : g.light]),
    [c.textSoft],
  );
  const allPlaces = Object.values(PLACE_GROUPS).flatMap((g) => [...g.subclasses]);
  const isPlace = ["match", ["get", "subclass"], allPlaces, true, false];
  const placeDots = (id: string, minzoom: number, extra: unknown) => ({
    id,
    type: "circle",
    source: SRC,
    "source-layer": "poi",
    minzoom,
    filter: ["all", isPlace, extra],
    paint: { "circle-color": groupColor, "circle-opacity": 0.85, "circle-radius": ["interpolate", ["linear"], ["zoom"], 14, 2.5, 16, 3.5, 18, 5], "circle-stroke-color": c.halo, "circle-stroke-width": 1 },
  });
  const placeNames = (id: string, minzoom: number, extra: unknown) => ({
    id,
    type: "symbol",
    source: SRC,
    "source-layer": "poi",
    minzoom,
    filter: ["all", isPlace, ["has", "name"], extra],
    layout: { "text-field": NAME, "text-font": ["Noto Sans Regular"], "text-size": 11, "text-anchor": "top", "text-offset": [0, 0.6], "text-max-width": 8, "text-optional": true },
    paint: { "text-color": groupColor, "text-halo-color": c.halo, "text-halo-width": 1.4 },
  });
  const placeLabel = (id: string, classes: string[], font: string[], size: unknown, maxzoom: number) => ({
    id,
    type: "symbol",
    source: SRC,
    "source-layer": "place",
    minzoom: 5,
    maxzoom,
    filter: ["match", ["get", "class"], classes, true, false],
    layout: { "text-field": NAME, "text-font": font, "text-size": size, "text-max-width": 8 },
    paint: { "text-color": c.text, "text-halo-color": c.halo, "text-halo-width": 1.5 },
  });
  return {
    version: 8,
    name: dark ? "Lotse dark" : "Lotse",
    sources: { [SRC]: { type: "vector", url: opts.tiles ?? OFM_TILES } },
    sprite: OFM_SPRITE,
    glyphs: OFM_GLYPHS,
    layers: [
      { id: "background", type: "background", paint: { "background-color": c.bg } },
      fill("landuse-residential", "landuse", ["all", POLY, ["match", ["get", "class"], ["residential", "suburb", "neighbourhood"], true, false]], c.residential, { maxzoom: 17 }),
      fill(
        "landuse",
        "landuse",
        ["all", POLY, ["match", ["get", "class"], ["commercial", "retail", "industrial", "railway", "cemetery", "school", "university", "college", "kindergarten", "hospital", "stadium", "pitch", "playground", "track"], true, false]],
        [
          "match",
          ["get", "class"],
          ["commercial", "retail"], c.commercial,
          ["industrial", "railway"], c.industrial,
          "cemetery", c.cemetery,
          ["school", "university", "college", "kindergarten"], c.school,
          "hospital", c.hospital,
          c.pitch,
        ],
      ),
      fill(
        "landcover",
        "landcover",
        ["all", POLY, ["match", ["get", "class"], ["wood", "grass", "farmland", "wetland", "sand"], true, false]],
        ["match", ["get", "class"], "wood", c.wood, "grass", c.grass, "farmland", c.farmland, "wetland", c.wetland, "sand", c.sand, c.grass],
        { paint: { "fill-opacity": ["interpolate", ["linear"], ["zoom"], 5, 0.5, 10, 1] } },
      ),
      fill("park", "park", POLY, c.park, { paint: { "fill-opacity": ["interpolate", ["linear"], ["zoom"], 6, 0.5, 11, 1] } }),
      fill("water", "water", ["all", POLY, ["!=", ["get", "brunnel"], "tunnel"]], c.water),
      {
        id: "waterway",
        type: "line",
        source: SRC,
        "source-layer": "waterway",
        filter: LINE,
        paint: { "line-color": c.waterway, "line-width": ["interpolate", ["exponential", 1.3], ["zoom"], 8, 0.5, 13, 1.5, 18, 6] },
      },
      fill("aeroway", "aeroway", ["all", POLY, ["match", ["get", "class"], ["runway", "taxiway"], true, false]], c.minor, { minzoom: 11 }),
      fill("building", "building", ["all"], c.building, { minzoom: 13, paint: { "fill-outline-color": c.buildingLine, "fill-opacity": ["interpolate", ["linear"], ["zoom"], 13, 0.4, 16, 1] } }),
      road("path", ["path", "track"], c.path, [14, 0.5, 20, 4], { minzoom: 14, paint: { "line-color": c.path, "line-dasharray": [2, 1.5], "line-width": ["interpolate", ["linear"], ["zoom"], 14, 0.8, 20, 3] } }),
      road("minor-casing", ["minor", "service"], c.minorCasing, [12, 0.8, 20, 22], { minzoom: 12 }),
      road("minor", ["minor", "service"], c.minor, [12, 0.5, 20, 18], { minzoom: 12 }),
      road("major-casing", ["primary", "secondary", "tertiary", "trunk"], c.majorCasing, [8, 1, 20, 28], { minzoom: 8 }),
      road("major", ["primary", "secondary", "tertiary", "trunk"], c.major, [8, 0.6, 20, 24], { minzoom: 8 }),
      road("motorway-casing", ["motorway"], c.motorwayCasing, [5, 0.6, 20, 34], { minzoom: 5 }),
      road("motorway", ["motorway"], c.motorway, [5, 0.4, 20, 30], { minzoom: 5 }),
      // Railways stay visible from the region view on: this is a transit map.
      {
        id: "rail",
        type: "line",
        source: SRC,
        "source-layer": "transportation",
        minzoom: 8,
        filter: ["all", LINE, ["==", ["get", "class"], "rail"], ["!", ["has", "service"]], ["!=", ["get", "brunnel"], "tunnel"]],
        paint: { "line-color": c.rail, "line-width": ["interpolate", ["linear"], ["zoom"], 8, 0.6, 14, 2, 18, 4] },
      },
      {
        id: "rail-dash",
        type: "line",
        source: SRC,
        "source-layer": "transportation",
        minzoom: 13,
        filter: ["all", LINE, ["==", ["get", "class"], "rail"], ["!", ["has", "service"]], ["!=", ["get", "brunnel"], "tunnel"]],
        paint: { "line-color": c.railDash, "line-dasharray": [3, 3], "line-width": ["interpolate", ["linear"], ["zoom"], 13, 0.8, 18, 2.5] },
      },
      {
        id: "transit",
        type: "line",
        source: SRC,
        "source-layer": "transportation",
        minzoom: 13,
        filter: ["all", LINE, ["==", ["get", "class"], "transit"], ["!=", ["get", "brunnel"], "tunnel"]],
        paint: { "line-color": c.transit, "line-width": ["interpolate", ["linear"], ["zoom"], 13, 0.8, 18, 2.5] },
      },
      {
        id: "boundary",
        type: "line",
        source: SRC,
        "source-layer": "boundary",
        minzoom: 5,
        filter: ["all", ["<=", ["get", "admin_level"], 6], ["!=", ["get", "maritime"], 1]],
        paint: { "line-color": c.boundary, "line-dasharray": [2, 2], "line-width": 1 },
      },
      // ---- labels ----
      {
        id: "water-name",
        type: "symbol",
        source: SRC,
        "source-layer": "water_name",
        layout: { "text-field": NAME, "text-font": ["Noto Sans Italic"], "text-size": 13, "symbol-placement": ["step", ["zoom"], "point", 12, "line"] },
        paint: { "text-color": c.waterText, "text-halo-color": c.halo, "text-halo-width": 1.2 },
      },
      {
        id: "waterway-name",
        type: "symbol",
        source: SRC,
        "source-layer": "waterway",
        minzoom: 12,
        filter: LINE,
        layout: { "symbol-placement": "line", "text-field": NAME, "text-font": ["Noto Sans Italic"], "text-size": 12 },
        paint: { "text-color": c.waterText, "text-halo-color": c.halo, "text-halo-width": 1.2 },
      },
      {
        id: "park-name",
        type: "symbol",
        source: SRC,
        "source-layer": "park",
        minzoom: 13,
        filter: ["has", "name"],
        layout: { "text-field": NAME, "text-font": ["Noto Sans Italic"], "text-size": 12, "text-max-width": 8 },
        paint: { "text-color": c.parkText, "text-halo-color": c.halo, "text-halo-width": 1.2 },
      },
      {
        id: "road-name",
        type: "symbol",
        source: SRC,
        "source-layer": "transportation_name",
        minzoom: 13,
        filter: ["match", ["get", "class"], ["primary", "secondary", "tertiary", "trunk", "minor", "service"], true, false],
        layout: { "symbol-placement": "line", "text-field": NAME, "text-font": ["Noto Sans Regular"], "text-size": ["interpolate", ["linear"], ["zoom"], 13, 10, 17, 13], "text-rotation-alignment": "map" },
        paint: { "text-color": c.textSoft, "text-halo-color": c.halo, "text-halo-width": 1.2 },
      },
      {
        id: "road-shield",
        type: "symbol",
        source: SRC,
        "source-layer": "transportation_name",
        minzoom: 9,
        filter: ["all", ["<=", ["get", "ref_length"], 6], LINE, ["match", ["get", "network"], ["us-highway", "us-interstate", "us-state"], false, true]],
        layout: { "icon-image": ["concat", "road_", ["get", "ref_length"]], "icon-rotation-alignment": "viewport", "symbol-placement": ["step", ["zoom"], "point", 11, "line"], "symbol-spacing": 250, "text-field": ["to-string", ["get", "ref"]], "text-font": ["Noto Sans Regular"], "text-rotation-alignment": "viewport", "text-size": 10 },
      },
      // Places to go: a coloured dot from street level (the better-known first), the name when you zoom in.
      // Every place, practically invisible (MapLibre Native skips fully transparent layers, so not 0),
      // so the app can read what is around for instant search results.
      {
        id: "place-query",
        type: "circle",
        source: SRC,
        "source-layer": "poi",
        minzoom: 14,
        filter: isPlace,
        paint: { "circle-radius": 2, "circle-opacity": 0.01, "circle-color": c.bg },
      },
      placeDots("place-dot-top", 14, ["<=", ["get", "rank"], 15]),
      placeDots("place-dot", 16.5, true),
      placeNames("place-name-top", 15, ["<=", ["get", "rank"], 15]),
      placeNames("place-name", 16.5, true),
      {
        id: "place-label-small",
        type: "symbol",
        source: SRC,
        "source-layer": "place",
        minzoom: 11,
        filter: ["match", ["get", "class"], ["suburb", "quarter", "neighbourhood", "hamlet", "isolated_dwelling"], true, false],
        layout: { "text-field": NAME, "text-font": ["Noto Sans Italic"], "text-size": ["interpolate", ["linear"], ["zoom"], 11, 10, 15, 13], "text-transform": "uppercase", "text-letter-spacing": 0.08, "text-max-width": 9 },
        paint: { "text-color": c.textSoft, "text-halo-color": c.halo, "text-halo-width": 1.2 },
      },
      // Town names step aside at street level, where they would sit on top of everything else.
      placeLabel("place-label-city", ["city"], ["Noto Sans Bold"], ["interpolate", ["linear"], ["zoom"], 5, 12, 12, 20], 14),
      placeLabel("place-label", ["town", "village"], ["Noto Sans Regular"], ["interpolate", ["linear"], ["zoom"], 7, 10, 12, ["match", ["get", "class"], "town", 15, 13]], 15),
    ],
  };
}
