// The trip in progress: the yellow sign with the one thing to do now and a big countdown, the
// whole way as a timetable, and what Lotse said — with Plan B and «всё в порядке» buttons.

import { Alert as Dialog, ScrollView, Text, View } from "react-native";
import { short } from "../../../cloud/src/format";
import { clock } from "../../../core/src/time";
import { arrival, leaveAt } from "../../../desktop/src/trip";
import { native, useClock, useEngine } from "../app";
import type { Feed } from "../engine";
import { delayOf, minutesLeft, tripNow } from "../status";
import { TABULAR, useTheme } from "../theme";
import { Button, LineBadge, Rich, s as bs, Section, Time } from "./bits";

export function TripView({ goMap }: { goMap: () => void }) {
  const e = useEngine();
  const t = useTheme();
  const now = useClock(1000);
  const trip = e.trip!;
  const n = tripNow(trip, now);
  const w = trip.watch;
  const left = n.target !== undefined ? minutesLeft(n.target, now) : undefined;
  const leave = leaveAt(trip);
  const battery = !native.ignoresBatteryLimits();

  const end = () =>
    Dialog.alert("Закончить поездку?", "Lotse перестанет следить и забудет точки геопозиции этой поездки.", [
      { text: "Нет", style: "cancel" },
      { text: "Закончить", style: "destructive", onPress: () => e.stop() },
    ]);

  return (
    <ScrollView style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={{ padding: 18, paddingBottom: 40 }}>
      <Text style={{ color: t.grey, fontSize: 14, marginBottom: 8 }} numberOfLines={1}>
        {trip.meta.title}
      </Text>

      <View style={{ backgroundColor: t.yellow, borderRadius: 20, padding: 18 }} accessibilityLiveRegion="polite">
        {n.targetLabel && left !== undefined && left < 100 ? (
          <View style={{ flexDirection: "row", alignItems: "flex-end" }}>
            <Text style={[{ color: t.onYellow, fontSize: 84, fontWeight: "900", lineHeight: 88 }, TABULAR]}>{left}</Text>
            <View style={{ marginLeft: 10, marginBottom: 12 }}>
              <Text style={{ color: t.onYellow, fontSize: 22, fontWeight: "800" }}>мин</Text>
              <Text style={{ color: t.onYellow, fontSize: 15, fontWeight: "600" }}>{n.targetLabel}</Text>
            </View>
          </View>
        ) : null}
        <Text style={{ color: t.onYellow, fontSize: 24, fontWeight: "900", marginTop: 4 }}>{n.title}</Text>
        {n.leg && (
          <View style={[bs.row, { marginTop: 10, flexWrap: "wrap" }]}>
            <LineBadge mode={n.leg.mode} line={n.leg.line} big />
            <Text style={[{ color: t.onYellow, fontSize: 18, fontWeight: "800", marginLeft: 10 }, TABULAR]}>
              {clock(n.leg.dep)}
              {n.leg.cancelled ? " отменён" : delayOf(n.leg) > 0 ? ` +${delayOf(n.leg)}` : " вовремя"}
            </Text>
            {!!n.leg.track && <Text style={{ color: t.onYellow, fontSize: 16, marginLeft: 8 }}>путь {n.leg.track}</Text>}
          </View>
        )}
        <Text style={[{ color: t.onYellow, fontSize: 16, marginTop: 8, fontWeight: "600" }, TABULAR]}>🏁 Приезд в {clock(new Date(arrival(trip)).toISOString())}</Text>
      </View>

      {!!e.error && <Text style={{ color: t.red, fontSize: 15, marginTop: 12, lineHeight: 21 }}>{e.error}</Text>}
      {trip.stale && <Text style={{ color: t.warn, fontSize: 14, marginTop: 10 }}>Нет свежих данных ({trip.stale}). Показываю последние известные.</Text>}

      <View style={[bs.row, { marginTop: 14 }]}>
        <Button title="🗺 На карте" kind="plain" onPress={goMap} style={{ flex: 1, marginRight: 10 }} />
        <Button title="Закончить" kind="plain" onPress={end} />
      </View>

      {battery && (
        <View style={{ marginTop: 14, borderRadius: 14, borderWidth: 1, borderColor: t.warn, padding: 14 }}>
          <Text style={{ color: t.ink, fontSize: 15, lineHeight: 21 }}>Чтобы телефон не усыпил Lotse в дороге с выключенным экраном, разрешите ему работать в фоне без ограничений.</Text>
          <Button title="Разрешить работу в фоне" small kind="yellow" onPress={() => native.askBatteryLimits()} style={{ marginTop: 10, alignSelf: "flex-start" }} />
        </View>
      )}

      <Section title="Весь путь">
        {w.walkBefore[0] ? <Step t={t} time={clock(new Date(leave).toISOString())} text={`Выйти · ${w.walkBefore[0]} мин пешком до ${short(w.legs[0]?.fromName ?? "")}`} /> : null}
        {w.legs.map((l, i) => {
          const current = n.legIndex === i;
          return (
            <View key={i}>
              {i > 0 && w.walkBefore[i] ? <Step t={t} text={`Пересадка · ${w.walkBefore[i]} мин пешком`} /> : i > 0 ? <Step t={t} text="Пересадка на той же остановке" /> : null}
              <View style={{ borderLeftWidth: 4, borderLeftColor: current ? t.ink : t.line, paddingLeft: 14, paddingVertical: 10, marginVertical: 4 }}>
                <View style={[bs.row, { flexWrap: "wrap" }]}>
                  <LineBadge mode={l.mode} line={l.line} />
                  <Text style={{ color: t.ink, fontSize: 16, fontWeight: "700", marginLeft: 8, flexShrink: 1 }} numberOfLines={1}>
                    → {short(l.headsign ?? "")}
                  </Text>
                </View>
                <View style={[bs.row, { marginTop: 6 }]}>
                  <Time time={clock(l.dep)} delay={l.cancelled ? undefined : delayOf(l)} cancelled={l.cancelled} />
                  <Text style={{ color: t.grey, fontSize: 15, marginLeft: 8, flexShrink: 1 }} numberOfLines={1}>
                    {short(l.fromName)}
                    {l.track ? `, путь ${l.track}` : ""}
                  </Text>
                </View>
                <Text style={[{ color: t.grey, fontSize: 15, marginTop: 4 }, TABULAR]}>
                  выйти {clock(l.arr)} · {short(l.toName)}
                  {l.between?.length ? ` · остановок: ${l.between.length + 1}` : ""}
                </Text>
              </View>
            </View>
          );
        })}
        <Step t={t} time={clock(new Date(arrival(trip)).toISOString())} text={`На месте · ${trip.meta.toLabel}`} />
      </Section>

      <Section title="Что я говорил">
        {(trip.feed as Feed[]).map((f, i) => (
          <FeedCard key={`${f.at}-${i}`} f={f} />
        ))}
      </Section>

      <Text style={{ color: t.grey, fontSize: 12, marginTop: 18 }}>
        {trip.source ?? "Transitous"}
        {trip.checkedAt ? ` · обновлено ${clock(new Date(trip.checkedAt).toISOString())}` : ""}
        {w.live ? " · GPS включён" : ""}
      </Text>
    </ScrollView>
  );
}

function Step({ t, time, text }: { t: ReturnType<typeof useTheme>; time?: string; text: string }) {
  return (
    <View style={[bs.row, { paddingVertical: 6 }]}>
      <Text style={[{ color: t.ink, fontWeight: "800", width: 56, fontSize: 15 }, TABULAR]}>{time ?? ""}</Text>
      <Text style={{ color: t.grey, fontSize: 15, flexShrink: 1 }}>{text}</Text>
    </View>
  );
}

function FeedCard({ f }: { f: Feed }) {
  const e = useEngine();
  const t = useTheme();
  const border = f.kindOf === "warn" ? t.red : f.kindOf === "alight" || f.kindOf === "leave" ? t.ink : t.line;
  return (
    <View style={{ borderRadius: 14, borderWidth: 1.5, borderColor: border, padding: 14, marginBottom: 10 }}>
      <Text style={[{ color: t.grey, fontSize: 12, marginBottom: 4 }, TABULAR]}>{clock(new Date(f.at).toISOString())}</Text>
      <Rich html={f.html} />
      {f.planB && (
        <View style={{ marginTop: 10, borderTopWidth: 1, borderTopColor: t.line, paddingTop: 10 }}>
          <Rich html={f.planB.html} />
          <Button title="👁 Следить за Планом Б" kind="yellow" small onPress={() => e.followPlanB(f.planB!)} style={{ marginTop: 10, alignSelf: "flex-start" }} />
        </View>
      )}
      {f.guess && e.trip?.watch.offPlan && <Button title="✅ Я еду, всё в порядке" kind="plain" small onPress={() => e.allGood()} style={{ marginTop: 10, alignSelf: "flex-start" }} />}
    </View>
  );
}
