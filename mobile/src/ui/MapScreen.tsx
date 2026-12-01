// The map: OpenStreetMap in Lotse's own colours (parks, water, districts, places to go), the trip's
// lines on top, and you — the phone's fused position with its accuracy circle and heading.
// «Куда сходить» chips find cafés, sushi, shops, cinemas, parks around you or the map's centre;
// tap any place for hours, distance and «Маршрут сюда».

import { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Linking, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Camera, GeoJSONSource, Layer, LocationManager, Map, NativeUserLocation, type CameraRef, type GeolocationPosition, type MapRef, type TrackUserLocation } from "@maplibre/maplibre-react-native";
import { boundsOf, LAYER_SOURCES, layerSpecs, LEIPZIG, toGeoJSON } from "../../../cloud/app/mapdata";
import { lotseStyle, PLACE_GROUPS } from "../../../cloud/app/style";
import { distanceM } from "../../../core/src/places";
import { CATEGORIES, distText, fromTiles, type Place, type TileFeature } from "../places";
import { askLocation, engine, hasLocation, useClock, useEngine } from "../app";
import type { Found } from "../data";
import { tripNow } from "../status";
import { TABULAR, useTheme } from "../theme";
import { Button, Chip, s as bs } from "./bits";
import { locate, runSearch } from "./Home";

interface Picked {
  lat: number;
  lon: number;
  name?: string;
  found?: Found;
  loading?: boolean;
  /** A saved place («дом»). */
  place?: string;
  /** A café, shop, park… with its details. */
  spot?: Place;
}

const BASE_PLACE_LAYERS = ["place-dot-top", "place-dot", "place-name-top", "place-name", "place-query"];

export function MapScreen({ goTrip }: { goTrip: () => void }) {
  const e = useEngine();
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const now = useClock(5000);
  const cam = useRef<CameraRef>(null);
  const mapRef = useRef<MapRef>(null);
  const center = useRef<{ lat: number; lon: number }>({ lat: LEIPZIG[1], lon: LEIPZIG[0] });
  const style = useMemo(() => lotseStyle(t.dark), [t.dark]);
  const [listOpen, setListOpen] = useState(true);
  const [granted, setGranted] = useState(false);
  const [follow, setFollow] = useState<TrackUserLocation | undefined>(undefined);
  const [me, setMe] = useState<GeolocationPosition | undefined>(undefined);
  const [pick, setPick] = useState<Picked | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState("");
  const fitted = useRef<string>("");

  useEffect(() => {
    if (e.followOnOpen && granted) {
      setFollow("heading");
      engine.setFollowOnOpen(false);
    }
  }, [e.followOnOpen, granted]);

  // Positions for the accuracy readout; the dot itself is MapLibre's own (smooth, with heading).
  useEffect(() => {
    if (!granted) return;
    const onPos = (p: GeolocationPosition) => setMe(p);
    LocationManager.setMinDisplacement(0);
    LocationManager.addListener(onPos);
    return () => LocationManager.removeListener(onPos);
  }, [granted]);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const ok = (await hasLocation()) || (await askLocation());
      if (alive) setGranted(ok);
    })();
    return () => {
      alive = false;
    };
  }, []);

  const data = e.mapData(now);
  const geo = toGeoJSON(data, pick && !pick.place ? { lat: pick.lat, lon: pick.lon } : undefined);
  const layers = useMemo(() => layerSpecs({ dark: t.dark, me: false }), [t.dark]);

  // Show the trip (or the previewed route) once each time it changes — and once the map has
  // loaded, since a camera move sent before that is lost.
  const key = e.trip ? `trip:${e.trip.id}:${e.trip.watch.legs.length}` : e.preview ? `preview:${e.preview.startTime}` : "";
  const [loaded, setLoaded] = useState(false);
  const padding = { top: insets.top + 90, bottom: 260, left: 40, right: 40 };
  const bounds = (() => {
    const b = boundsOf({ ...data, me: undefined });
    return b ? ([b[0][0], b[0][1], b[1][0], b[1][1]] as [number, number, number, number]) : undefined;
  })();
  const [initial] = useState(() => (bounds ? { bounds, padding } : { center: LEIPZIG, zoom: 12 }));
  useEffect(() => {
    if (!loaded || !key || fitted.current === key || !bounds) return;
    fitted.current = key;
    setFollow(undefined);
    cam.current?.fitBounds(bounds, { padding, duration: 600 });
  }, [key, loaded]);

  const onPress = async (lngLat: [number, number], point?: [number, number]) => {
    setSaving(false);
    const [lon, lat] = lngLat;
    let hits: GeoJSON.Feature[] = [];
    if (point && mapRef.current) {
      try {
        const [x, y] = point;
        hits = await mapRef.current.queryRenderedFeatures([[x - 16, y - 16], [x + 16, y + 16]], { layers: ["lotse-found-dot", "lotse-found-name", "lotse-places", "lotse-places-label", ...BASE_PLACE_LAYERS] });
      } catch {
        hits = [];
      }
    }
    const props = (f?: GeoJSON.Feature) => (f?.properties ?? {}) as Record<string, any>;
    const saved = hits.find((f) => typeof props(f).key === "string" && props(f).label);
    if (saved) {
      setPick({ lat, lon, place: props(saved).key, name: props(saved).label });
      return;
    }
    const found = hits.find((f) => typeof props(f).fid === "string");
    const spot = found ? engine.found?.places.find((p) => p.id === props(found).fid) : undefined;
    if (spot) {
      setPick({ lat: spot.lat, lon: spot.lon, spot, name: spot.name });
      return;
    }
    const base = hits.find((f) => props(f).subclass && props(f).name);
    if (base) {
      // A café or shop of the base map: ask OpenStreetMap for its hours and contacts.
      const g = (base.geometry as GeoJSON.Point | undefined)?.coordinates;
      const pLat = g ? g[1] : lat;
      const pLon = g ? g[0] : lon;
      const name0 = props(base)["name:de"] ?? props(base).name;
      setPick({ lat: pLat, lon: pLon, name: name0, loading: true });
      try {
        const from = myPos() ?? { lat: pLat, lon: pLon };
        const p = await engine.placeSearch.details(name0, pLat, pLon, from, new Date());
        setPick((q) => (q && q.name === name0 ? { lat: pLat, lon: pLon, name: name0, spot: p ?? undefined, loading: false } : q));
      } catch {
        setPick((q) => (q && q.name === name0 ? { ...q, loading: false } : q));
      }
      return;
    }
    setPick({ lat, lon, loading: true });
    try {
      const f = await engine.data.whatIsHere(lat, lon);
      setPick((p) => (p && p.lat === lat && p.lon === lon ? { ...p, loading: false, found: f, name: f ? [f.name, f.city].filter(Boolean).join(", ") : undefined } : p));
    } catch {
      setPick((p) => (p && p.lat === lat ? { ...p, loading: false } : p));
    }
  };

  const myPos = () => (me ? { lat: me.coords.latitude, lon: me.coords.longitude } : engine.fix ? { lat: engine.fix.lat, lon: engine.fix.lon } : undefined);

  /** The base map's place dots on screen right now (street zoom), for instant results. */
  const dotsOnScreen = async (): Promise<TileFeature[]> => {
    try {
      const feats = (await mapRef.current?.queryRenderedFeatures({ layers: ["place-query"] })) ?? [];
      return feats.flatMap((f) => {
        const g = f.geometry as GeoJSON.Point | undefined;
        const p = (f.properties ?? {}) as Record<string, any>;
        return g?.type === "Point" ? [{ name: p["name:de"] ?? p.name, subclass: p.subclass, lat: g.coordinates[1], lon: g.coordinates[0] }] : [];
      });
    } catch {
      return [];
    }
  };

  /** Around you when the map shows where you are, else around the map's centre. */
  const startSearch = async (key: string, at: { lat: number; lon: number }, aroundMe: boolean) => {
    const cat = CATEGORIES.find((c) => c.key === key);
    if (!cat) return;
    setPick(undefined);
    setListOpen(true);
    setFollow(undefined);
    // Street zoom around the spot, so the map's own dots for this kind are drawn and can be read.
    const zoom = await mapRef.current?.getZoom().catch(() => 0);
    if ((zoom ?? 0) < 15.5) {
      cam.current?.easeTo({ center: [at.lon, at.lat], zoom: 16, duration: 500 });
      await new Promise((r) => setTimeout(r, 1300));
    }
    // The tiles of a new view may still be loading: look again a couple of times before giving up.
    let quick = fromTiles(await dotsOnScreen(), cat, at, engine.settings.walkKmh);
    for (let k = 0; k < 3 && !quick.length; k++) {
      await new Promise((r) => setTimeout(r, 800));
      quick = fromTiles(await dotsOnScreen(), cat, at, engine.settings.walkKmh);
    }
    void engine.findPlaces(key, at, aroundMe, quick);
  };

  const findPlaces = (key: string) => {
    const mine = myPos();
    const c = center.current;
    const aroundMe = !!mine && distanceM(mine, c) < 1500;
    void startSearch(key, aroundMe ? mine! : c, aroundMe);
  };

  // Chips on the trip screen open the map with a search waiting.
  useEffect(() => {
    if (!e.pendingCategory || !loaded) return;
    const key = e.pendingCategory;
    engine.setPendingCategory(undefined);
    void (async () => {
      const mine = myPos() ?? (await locate().catch(() => undefined));
      void startSearch(key, mine ?? center.current, !!mine);
    })();
  }, [e.pendingCategory, loaded]);

  // New results: show them all.
  const foundKey = e.found && !e.found.busy ? `${e.found.cat.key}:${e.found.at.lat}:${e.found.places.length}` : "";
  useEffect(() => {
    const f = engine.found;
    if (!foundKey || !f || !f.places.length) return;
    const pts = f.places.slice(0, 15).map((p) => [p.lon, p.lat]);
    pts.push([f.at.lon, f.at.lat]);
    const lons = pts.map((p) => p[0]);
    const lats = pts.map((p) => p[1]);
    cam.current?.fitBounds([Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)], { padding: { top: insets.top + 130, bottom: 330, left: 40, right: 40 }, duration: 600 });
    if (engine.pickFirst && f.places[0]) {
      engine.pickFirst = false;
      setPick({ lat: f.places[0].lat, lon: f.places[0].lon, spot: f.places[0], name: f.places[0].name });
    }
  }, [foundKey]);

  const routeHere = () => {
    if (!pick) return;
    const target = `${pick.lat.toFixed(6)},${pick.lon.toFixed(6)}`;
    const name = pick.place ?? pick.spot?.name ?? pick.found?.name ?? pick.name ?? "точка на карте";
    setPick(undefined);
    if (pick.place) void runSearch(pick.place === "дом" ? "домой" : `в ${pick.place}`);
    else void runSearch(`здесь → ${target}`, { toLabel: name, shown: `→ ${name}` });
    goTrip();
  };

  const save = (key: string) => {
    if (!pick || !key.trim()) return;
    engine.savePlace({ key: key.trim().toLowerCase(), label: pick.spot?.name ?? pick.name ?? `${pick.lat.toFixed(5)}, ${pick.lon.toFixed(5)}`, lat: pick.lat, lon: pick.lon });
    setSaving(false);
    setName("");
    setPick(undefined);
  };

  const acc = me?.coords.accuracy;
  const fs = e.found;
  const foundGeo = {
    type: "FeatureCollection",
    features: (fs?.places ?? []).map((p) => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [p.lon, p.lat] },
      properties: { fid: p.id, name: p.name, color: t.dark ? PLACE_GROUPS[p.group].dark : PLACE_GROUPS[p.group].light, open: p.open ? (p.open.open ? 1 : 0) : 2, sel: pick?.spot?.id === p.id ? 1 : 0 },
    })),
  };
  const n = e.trip ? tripNow(e.trip, now) : undefined;

  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <Map
        ref={mapRef}
        style={{ flex: 1 }}
        mapStyle={style as any}
        logo={false}
        attribution
        attributionPosition={{ bottom: 8, left: 8 }}
        compass
        compassPosition={{ top: insets.top + 70, right: 14 }}
        touchPitch={false}
        androidView="texture"
        onDidFinishLoadingMap={() => setLoaded(true)}
        onPress={(ev) => void onPress(ev.nativeEvent.lngLat as [number, number], ev.nativeEvent.point as [number, number])}
        onLongPress={(ev) => void onPress(ev.nativeEvent.lngLat as [number, number])}
        onRegionDidChange={(ev) => {
          const c = ev.nativeEvent.center;
          if (c) center.current = { lat: c[1], lon: c[0] };
        }}
      >
        <Camera ref={cam} initialViewState={initial as any} trackUserLocation={follow} onTrackUserLocationChange={(ev) => setFollow(ev.nativeEvent.trackUserLocation ?? undefined)} />
        {LAYER_SOURCES.filter((id) => id !== "me").map((id) => (
          <GeoJSONSource key={id} id={`lotse-${id}`} data={(geo as any)[id]}>
            {layers
              .filter((l) => l.source === `lotse-${id}`)
              .map((l) => (
                <Layer key={l.id} {...l} />
              ))}
          </GeoJSONSource>
        ))}
        <GeoJSONSource id="lotse-found" data={foundGeo as any}>
          <Layer id="lotse-found-dot" type="circle" paint={{ "circle-radius": ["case", ["==", ["get", "sel"], 1], 11, 8], "circle-color": ["get", "color"], "circle-stroke-color": t.bg, "circle-stroke-width": 2.5, "circle-opacity": ["case", ["==", ["get", "open"], 0], 0.55, 1] } as any} />
          <Layer
            id="lotse-found-name"
            type="symbol"
            layout={{ "text-field": ["get", "name"], "text-font": ["Noto Sans Bold"], "text-size": 12, "text-anchor": "top", "text-offset": [0, 0.9], "text-max-width": 9, "text-optional": true } as any}
            paint={{ "text-color": ["get", "color"], "text-halo-color": t.bg, "text-halo-width": 1.6 } as any}
          />
        </GeoJSONSource>
        {granted && <NativeUserLocation mode="heading" />}
      </Map>

      {/* Top: your position's accuracy and the follow button. */}
      <View style={{ position: "absolute", top: insets.top + 12, left: 14, right: 14, flexDirection: "row", justifyContent: "space-between" }} pointerEvents="box-none">
        <View style={{ backgroundColor: t.bg, borderRadius: 14, paddingHorizontal: 12, paddingVertical: 8, borderWidth: 1, borderColor: t.line, flexDirection: "row", alignItems: "center" }}>
          <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: !granted ? t.none : acc === undefined ? t.warn : acc <= 10 ? t.ok : acc <= 30 ? t.warn : t.red, marginRight: 8 }} />
          <Text style={[{ color: t.ink, fontWeight: "700", fontSize: 15 }, TABULAR]}>
            {!granted ? "Геопозиция выключена" : acc === undefined ? "Ищу спутники…" : acc > 30 ? `± ${Math.round(acc)} м · GPS уточняет…` : `Вы здесь · ± ${Math.max(1, Math.round(acc))} м`}
          </Text>
        </View>
        <Pressable
          accessibilityLabel="Показать меня"
          onPress={async () => {
            if (!granted) {
              const ok = await askLocation();
              setGranted(ok);
              if (!ok) return;
            }
            setFollow(follow ? undefined : "heading");
          }}
          style={{ width: 48, height: 48, borderRadius: 24, backgroundColor: follow ? t.blue : t.bg, borderWidth: 1, borderColor: t.line, alignItems: "center", justifyContent: "center" }}
        >
          <Text style={{ fontSize: 22, color: follow ? "#fff" : t.ink }}>◎</Text>
        </Pressable>
      </View>

      {/* «Куда сходить»: one tap finds places of that kind around you (or around the map's centre). */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ position: "absolute", top: insets.top + 70, left: 0, right: 70 }} contentContainerStyle={{ paddingHorizontal: 14 }} keyboardShouldPersistTaps="handled">
        {CATEGORIES.map((c) => {
          const active = fs?.cat.key === c.key;
          return (
            <Pressable
              key={c.key}
              onPress={() => (active ? engine.clearPlaces() : findPlaces(c.key))}
              style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", backgroundColor: active ? t.ink : t.bg, borderColor: active ? t.ink : t.line, borderWidth: 1, borderRadius: 18, paddingHorizontal: 12, paddingVertical: 7, marginRight: 8, opacity: pressed ? 0.7 : 1 })}
            >
              <Text style={{ fontSize: 15 }}>{c.emoji}</Text>
              <Text style={{ color: active ? t.bg : t.ink, fontWeight: "700", fontSize: 14, marginLeft: 5 }}>{c.label}</Text>
              {active && fs?.busy ? <ActivityIndicator size="small" color={t.bg} style={{ marginLeft: 6 }} /> : null}
            </Pressable>
          );
        })}
      </ScrollView>

      {/* Bottom: a picked place, else the search results, else the trip's next step. */}
      {pick?.spot ? (
        <SpotCard spot={pick.spot} onClose={() => setPick(undefined)} onRoute={routeHere} onSave={() => setSaving(true)} saving={saving} name={name} setName={setName} save={save} />
      ) : pick ? (
        <View style={{ position: "absolute", left: 10, right: 10, bottom: 10, backgroundColor: t.bg, borderRadius: 20, padding: 16, borderWidth: 1, borderColor: t.line }}>
          <View style={[bs.row, { justifyContent: "space-between" }]}>
            <View style={{ flex: 1 }}>
              {pick.loading ? (
                <ActivityIndicator color={t.ink} style={{ alignSelf: "flex-start" }} />
              ) : (
                <Text style={{ color: t.ink, fontSize: 18, fontWeight: "800" }} numberOfLines={2}>
                  {pick.place ? `📍 ${pick.place}` : (pick.name ?? "Точка на карте")}
                </Text>
              )}
              <Text style={[{ color: t.grey, fontSize: 13, marginTop: 2 }, TABULAR]}>
                {pick.place ? pick.name : `${pick.lat.toFixed(5)}, ${pick.lon.toFixed(5)}`}
              </Text>
            </View>
            <Pressable onPress={() => setPick(undefined)} hitSlop={12}>
              <Text style={{ color: t.grey, fontSize: 22 }}>✕</Text>
            </Pressable>
          </View>
          {saving ? (
            <SaveRow name={name} setName={setName} save={save} />
          ) : (
            <View style={[bs.row, { marginTop: 14 }]}>
              <Button title="Маршрут сюда" onPress={routeHere} style={{ flex: 1, marginRight: 10 }} />
              {pick.place ? <Button title="Удалить" kind="plain" onPress={() => (engine.removePlace(pick.place!), setPick(undefined))} /> : <Button title="Сохранить" kind="plain" onPress={() => setSaving(true)} />}
            </View>
          )}
        </View>
      ) : fs ? (
        <View style={{ position: "absolute", left: 10, right: 10, bottom: 10, backgroundColor: t.bg, borderRadius: 20, borderWidth: 1, borderColor: t.line, maxHeight: listOpen ? "46%" : undefined }}>
          <Pressable onPress={() => setListOpen(!listOpen)} style={[bs.row, { justifyContent: "space-between", paddingHorizontal: 16, paddingTop: 14, paddingBottom: 8 }]}>
            <Text style={{ color: t.ink, fontSize: 17, fontWeight: "800", flex: 1 }} numberOfLines={1}>
              {fs.cat.emoji} {fs.cat.label} {fs.aroundMe ? "рядом с вами" : "в этом районе"}
              {fs.places.length ? <Text style={{ color: t.grey, fontWeight: "600" }}>{` · ${fs.places.length}`}</Text> : null}
            </Text>
            <Text style={{ color: t.grey, fontSize: 15, marginLeft: 8 }}>{listOpen ? "▾" : "▴"}</Text>
            <Pressable onPress={() => engine.clearPlaces()} hitSlop={12} style={{ marginLeft: 14 }}>
              <Text style={{ color: t.grey, fontSize: 20 }}>✕</Text>
            </Pressable>
          </Pressable>
          {fs.busy && !fs.places.length ? <ActivityIndicator color={t.ink} style={{ marginBottom: 16 }} /> : null}
          {fs.busy && fs.places.length ? <Text style={{ color: t.grey, fontSize: 13, paddingHorizontal: 16, paddingBottom: 6 }}>Уточняю часы работы в OpenStreetMap…</Text> : null}
          {!!fs.error && <Text style={{ color: t.grey, fontSize: 15, paddingHorizontal: 16, paddingBottom: 14 }}>{fs.error}</Text>}
          {listOpen && (
            <ScrollView style={{ paddingHorizontal: 16 }} contentContainerStyle={{ paddingBottom: 14 }}>
              {fs.places.map((p) => (
                <Pressable
                  key={p.id}
                  onPress={() => {
                    setPick({ lat: p.lat, lon: p.lon, spot: p, name: p.name });
                    cam.current?.easeTo({ center: [p.lon, p.lat], zoom: 16, duration: 500 });
                  }}
                  style={({ pressed }) => ({ paddingVertical: 10, borderTopWidth: 1, borderTopColor: t.line, opacity: pressed ? 0.6 : 1 })}
                >
                  <View style={[bs.row, { justifyContent: "space-between" }]}>
                    <Text style={{ color: t.ink, fontSize: 16, fontWeight: "700", flex: 1 }} numberOfLines={1}>
                      {p.name}
                    </Text>
                    <Text style={[{ color: t.grey, fontSize: 14, marginLeft: 8 }, TABULAR]}>{`${p.walkMin} мин`}</Text>
                  </View>
                  <Text style={{ color: t.grey, fontSize: 14, marginTop: 2 }} numberOfLines={1}>
                    {p.kind}
                    {p.open ? <Text style={{ color: p.open.open ? t.ok : t.grey }}>{` · ${p.open.open ? "открыто" : "закрыто"} ${p.open.text}`}</Text> : null}
                    {p.tip ? <Text style={{ color: t.ink, fontWeight: "700" }}>{` · ${p.tip}`}</Text> : null}
                  </Text>
                </Pressable>
              ))}
              <Text style={{ color: t.grey, fontSize: 12, marginTop: 6 }}>Данные: © OpenStreetMap. Сначала — открытые и ближе; оценок в открытых данных нет.</Text>
            </ScrollView>
          )}
        </View>
      ) : n ? (
        <Pressable onPress={goTrip} style={{ position: "absolute", left: 10, right: 10, bottom: 10, backgroundColor: t.yellow, borderRadius: 20, padding: 16 }}>
          <Text style={{ color: t.onYellow, fontSize: 20, fontWeight: "900" }}>{n.title}</Text>
          <Text style={{ color: t.onYellow, fontSize: 15, marginTop: 4 }} numberOfLines={2}>
            {n.text}
          </Text>
        </Pressable>
      ) : e.preview ? (
        <View style={{ position: "absolute", left: 10, right: 10, bottom: 10, backgroundColor: t.bg, borderRadius: 20, padding: 14, borderWidth: 1, borderColor: t.line, flexDirection: "row", alignItems: "center" }}>
          <Text style={{ color: t.ink, fontSize: 15, flex: 1 }}>Это предпросмотр маршрута</Text>
          <Button title="Назад к вариантам" small kind="plain" onPress={() => (engine.setPreview(undefined), goTrip())} />
        </View>
      ) : null}
    </View>
  );
}

function SaveRow({ name, setName, save }: { name: string; setName: (s: string) => void; save: (k: string) => void }) {
  const t = useTheme();
  return (
    <View style={{ marginTop: 12 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
        {["дом", "работа"].map((k) => (
          <Chip key={k} title={k} onPress={() => save(k)} />
        ))}
      </View>
      <View style={bs.row}>
        <TextInput value={name} onChangeText={setName} placeholder="своё название" placeholderTextColor={t.grey} onSubmitEditing={() => save(name)} style={{ flex: 1, color: t.ink, borderWidth: 1, borderColor: t.line, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16, marginRight: 8 }} />
        <Button title="OK" small onPress={() => save(name)} />
      </View>
    </View>
  );
}

/** A café, shop, cinema, park: what it is, open or not, how far, contacts, and the way there. */
function SpotCard({ spot, onClose, onRoute, onSave, saving, name, setName, save }: { spot: Place; onClose: () => void; onRoute: () => void; onSave: () => void; saving: boolean; name: string; setName: (s: string) => void; save: (k: string) => void }) {
  const t = useTheme();
  const color = t.dark ? PLACE_GROUPS[spot.group].dark : PLACE_GROUPS[spot.group].light;
  const extras = [spot.outdoor ? "есть места на улице" : undefined, spot.wheelchair === true ? "доступно на коляске" : spot.wheelchair === false ? "нет доступа на коляске" : undefined].filter(Boolean);
  return (
    <View style={{ position: "absolute", left: 10, right: 10, bottom: 10, backgroundColor: t.bg, borderRadius: 20, padding: 16, borderWidth: 1, borderColor: t.line }}>
      <View style={[bs.row, { justifyContent: "space-between", alignItems: "flex-start" }]}>
        <View style={{ flex: 1 }}>
          <Text style={{ color: t.ink, fontSize: 19, fontWeight: "900" }} numberOfLines={2}>
            {spot.name}
          </Text>
          <Text style={{ color, fontSize: 14, fontWeight: "700", marginTop: 2 }}>{spot.kind}</Text>
        </View>
        <Pressable onPress={onClose} hitSlop={12}>
          <Text style={{ color: t.grey, fontSize: 22 }}>✕</Text>
        </Pressable>
      </View>
      <Text style={{ color: spot.open?.open ? t.ok : spot.open ? t.red : t.grey, fontSize: 16, fontWeight: "700", marginTop: 8 }}>
        {spot.open ? `${spot.open.open ? "Открыто" : "Закрыто"} · ${spot.open.text}` : spot.hoursRaw ? `Часы: ${spot.hoursRaw}` : "Часы работы неизвестны"}
      </Text>
      <Text style={[{ color: t.grey, fontSize: 14, marginTop: 4 }, TABULAR]}>
        {distText(spot.distM)} · ~{spot.walkMin} мин пешком{spot.address ? ` · ${spot.address}` : ""}
      </Text>
      {extras.length ? <Text style={{ color: t.grey, fontSize: 13, marginTop: 2 }}>{extras.join(" · ")}</Text> : null}
      {saving ? (
        <SaveRow name={name} setName={setName} save={save} />
      ) : (
        <>
          <View style={[bs.row, { marginTop: 14 }]}>
            <Button title="Маршрут сюда" onPress={onRoute} style={{ flex: 1, marginRight: 10 }} />
            <Button title="Сохранить" kind="plain" onPress={onSave} />
          </View>
          {(spot.website || spot.phone) && (
            <View style={[bs.row, { marginTop: 10 }]}>
              {spot.website ? <Button title="Сайт" small kind="plain" onPress={() => void Linking.openURL(spot.website!.startsWith("http") ? spot.website! : `https://${spot.website}`)} style={{ marginRight: 8 }} /> : null}
              {spot.phone ? <Button title="Позвонить" small kind="plain" onPress={() => void Linking.openURL(`tel:${spot.phone!.replace(/[^+\d]/g, "")}`)} /> : null}
            </View>
          )}
        </>
      )}
    </View>
  );
}
