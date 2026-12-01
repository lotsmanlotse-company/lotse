// The map: OpenFreeMap tiles drawn natively by MapLibre, Lotse's layers on top (the same styles as
// the Telegram map and Lotse Desktop), and you — the phone's fused position (GPS + Wi-Fi + sensors)
// with its accuracy circle and the direction you face. Tap a point: «Маршрут сюда» or «Сохранить».

import { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Pressable, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Camera, GeoJSONSource, Layer, LocationManager, Map, NativeUserLocation, type CameraRef, type GeolocationPosition, type TrackUserLocation } from "@maplibre/maplibre-react-native";
import { boundsOf, LAYER_SOURCES, layerSpecs, LEIPZIG, STYLE_DARK, STYLE_LIGHT, toGeoJSON } from "../../../cloud/app/mapdata";
import { askLocation, engine, hasLocation, useClock, useEngine } from "../app";
import type { Found } from "../data";
import { tripNow } from "../status";
import { TABULAR, useTheme } from "../theme";
import { Button, Chip, s as bs } from "./bits";
import { runSearch } from "./Home";

interface Picked {
  lat: number;
  lon: number;
  name?: string;
  found?: Found;
  loading?: boolean;
  place?: string;
}

export function MapScreen({ goTrip }: { goTrip: () => void }) {
  const e = useEngine();
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const now = useClock(5000);
  const cam = useRef<CameraRef>(null);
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

  const onPress = async (lngLat: [number, number], features?: GeoJSON.Feature[]) => {
    setSaving(false);
    const placeKey = features?.find((f) => f.properties && typeof (f.properties as any).key === "string" && (f.properties as any).label)?.properties as any;
    const [lon, lat] = lngLat;
    if (placeKey) {
      setPick({ lat, lon, place: placeKey.key, name: placeKey.label });
      return;
    }
    setPick({ lat, lon, loading: true });
    try {
      const found = await engine.data.whatIsHere(lat, lon);
      setPick((p) => (p && p.lat === lat && p.lon === lon ? { ...p, loading: false, found, name: found ? [found.name, found.city].filter(Boolean).join(", ") : undefined } : p));
    } catch {
      setPick((p) => (p && p.lat === lat ? { ...p, loading: false } : p));
    }
  };

  const routeHere = () => {
    if (!pick) return;
    const target = `${pick.lat.toFixed(6)},${pick.lon.toFixed(6)}`;
    const name = pick.place ?? pick.found?.name ?? pick.name ?? "точка на карте";
    setPick(undefined);
    if (pick.place) void runSearch(pick.place === "дом" ? "домой" : `в ${pick.place}`);
    else void runSearch(`здесь → ${target}`, { toLabel: name, shown: `→ ${name}` });
    goTrip();
  };

  const save = (key: string) => {
    if (!pick || !key.trim()) return;
    engine.savePlace({ key: key.trim().toLowerCase(), label: pick.name ?? `${pick.lat.toFixed(5)}, ${pick.lon.toFixed(5)}`, lat: pick.lat, lon: pick.lon });
    setSaving(false);
    setName("");
    setPick(undefined);
  };

  const acc = me?.coords.accuracy;
  const n = e.trip ? tripNow(e.trip, now) : undefined;

  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <Map
        style={{ flex: 1 }}
        mapStyle={t.dark ? STYLE_DARK : STYLE_LIGHT}
        logo={false}
        attribution
        attributionPosition={{ bottom: 8, left: 8 }}
        compass
        compassPosition={{ top: insets.top + 70, right: 14 }}
        touchPitch={false}
        androidView="texture"
        onDidFinishLoadingMap={() => setLoaded(true)}
        onPress={(ev) => void onPress(ev.nativeEvent.lngLat as [number, number], (ev.nativeEvent as any).features)}
        onLongPress={(ev) => void onPress(ev.nativeEvent.lngLat as [number, number])}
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

      {/* Bottom: the picked point, else the trip's next step. */}
      {pick ? (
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
            <View style={{ marginTop: 12 }}>
              <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
                {["дом", "работа"].map((k) => (
                  <Chip key={k} title={k} onPress={() => save(k)} />
                ))}
              </View>
              <View style={[bs.row]}>
                <TextInput value={name} onChangeText={setName} placeholder="своё название" placeholderTextColor={t.grey} onSubmitEditing={() => save(name)} style={{ flex: 1, color: t.ink, borderWidth: 1, borderColor: t.line, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16, marginRight: 8 }} />
                <Button title="OK" small onPress={() => save(name)} />
              </View>
            </View>
          ) : (
            <View style={[bs.row, { marginTop: 14 }]}>
              <Button title="Маршрут сюда" onPress={routeHere} style={{ flex: 1, marginRight: 10 }} />
              {pick.place ? <Button title="Удалить" kind="plain" onPress={() => (engine.removePlace(pick.place!), setPick(undefined))} /> : <Button title="Сохранить" kind="plain" onPress={() => setSaving(true)} />}
            </View>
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
