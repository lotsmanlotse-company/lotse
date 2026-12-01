// Lotse for Android: three tabs — the trip, the map, settings. Deep links (lotse://…) open a
// screen or run a search; the CI uses them to check every screen on an emulator.

import { useEffect, useState } from "react";
import { AppState, BackHandler, Linking, Pressable, StatusBar, Text, View } from "react-native";
import { SafeAreaProvider, useSafeAreaInsets } from "react-native-safe-area-context";
import { engine, useEngine } from "./src/app";
import { tripNow } from "./src/status";
import { useTheme } from "./src/theme";
import { Home, runSearch, startOption } from "./src/ui/Home";
import { MapScreen } from "./src/ui/MapScreen";
import { Settings } from "./src/ui/Settings";

type Tab = "trip" | "map" | "settings";

/** lotse://map[?follow=1] · lotse://places?cat=coffee[&pick=1] · lotse://settings · lotse://test-voice · lotse://go?to=Messe[&from=Hbf][&start=1 | &map=1] */
async function openLink(url: string | null | undefined, setTab: (t: Tab) => void) {
  if (!url) return;
  const m = /^lotse:\/\/([a-z-]+)\/?(?:\?(.*))?$/i.exec(url);
  if (!m) return;
  const params = new URLSearchParams(m[2] ?? "");
  const get = (k: string) => {
    const v = params.get(k);
    return v ? decodeURIComponent(v.replace(/\+/g, " ")) : undefined;
  };
  if (m[1] === "test-voice") {
    setTab("settings");
    const ok = await engine.testVoice();
    console.log(`[lotse] test-voice spoke=${ok}`, JSON.stringify(await engine.native.voiceInfo().catch(() => null)));
  } else if (m[1] === "places") {
    engine.pickFirst = get("pick") === "1";
    engine.setPendingCategory(get("cat") ?? "coffee");
    setTab("map");
  } else if (m[1] === "map") {
    setTab("map");
    if (get("follow") === "1") engine.setFollowOnOpen(true);
  }
  else if (m[1] === "settings") setTab("settings");
  else if (m[1] === "go") {
    setTab("trip");
    const to = get("to");
    if (!to) return;
    const from = get("from");
    await runSearch(from ? `${from} → ${to}` : to, { fromHere: !from });
    if (get("start") === "1" && engine.search?.plan?.raw_itineraries.length) await startOption(0);
    else if (get("map") === "1" && engine.search?.plan?.raw_itineraries[0]) {
      engine.setPreview(engine.search.plan.raw_itineraries[0]);
      setTab("map");
    }
  }
}

function Shell() {
  const e = useEngine();
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const [tab, setTab] = useState<Tab>("trip");

  useEffect(() => {
    void Linking.getInitialURL().then((u) => openLink(u, setTab));
    const link = Linking.addEventListener("url", (ev) => void openLink(ev.url, setTab));
    const app = AppState.addEventListener("change", (s) => s === "active" && engine.resume());
    const back = BackHandler.addEventListener("hardwareBackPress", () => {
      if (tab !== "trip") {
        setTab("trip");
        return true;
      }
      return false;
    });
    return () => {
      link.remove();
      app.remove();
      back.remove();
    };
  }, [tab]);

  const tripTitle = e.trip ? tripNow(e.trip, Date.now()).title : undefined;
  const tabs: [Tab, string, string][] = [
    ["trip", "🧭", e.trip ? "Поездка" : "Маршрут"],
    ["map", "🗺", "Карта"],
    ["settings", "⚙︎", "Настройки"],
  ];

  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <StatusBar barStyle={t.dark ? "light-content" : "dark-content"} />
      <View style={{ flex: 1, paddingTop: tab === "map" ? 0 : insets.top }}>
        {tab === "trip" && <Home goMap={() => setTab("map")} />}
        {tab === "map" && <MapScreen goTrip={() => setTab("trip")} />}
        {tab === "settings" && <Settings />}
      </View>
      {e.trip && tab !== "trip" && tab !== "map" && (
        <Pressable onPress={() => setTab("trip")} style={{ backgroundColor: t.yellow, paddingHorizontal: 16, paddingVertical: 10 }}>
          <Text style={{ color: t.onYellow, fontWeight: "800", fontSize: 15 }} numberOfLines={1}>
            {tripTitle}
          </Text>
        </Pressable>
      )}
      <View style={{ flexDirection: "row", borderTopWidth: 1, borderTopColor: t.line, paddingBottom: insets.bottom, backgroundColor: t.bg }}>
        {tabs.map(([id, ic, label]) => (
          <Pressable key={id} accessibilityRole="tab" accessibilityState={{ selected: tab === id }} onPress={() => setTab(id)} style={{ flex: 1, alignItems: "center", paddingVertical: 10 }}>
            <Text style={{ fontSize: 20, color: tab === id ? t.ink : t.grey }}>{ic}</Text>
            <Text style={{ fontSize: 12, fontWeight: tab === id ? "800" : "600", color: tab === id ? t.ink : t.grey, marginTop: 2 }}>{label}</Text>
            {tab === id && <View style={{ position: "absolute", top: 0, height: 3, width: 36, backgroundColor: t.red, borderRadius: 2 }} />}
          </Pressable>
        ))}
      </View>
    </View>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <Shell />
    </SafeAreaProvider>
  );
}
