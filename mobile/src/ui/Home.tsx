// «Поездка» tab: where to? → routes in style B → «Еду». With a trip running it shows the trip.

import { useEffect, useState } from "react";
import { ActivityIndicator, Keyboard, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { LocationManager } from "@maplibre/maplibre-react-native";
import { changesText, leaveTime, short } from "../../../cloud/src/format";
import { HttpError } from "../../../core/src/http";
import { clock } from "../../../core/src/time";
import type { MappedLeg, MappedOption } from "../../../desktop/src/lotse";
import { parseQuery, type SavedPlace } from "../../../desktop/src/query";
import { CATEGORIES } from "../places";
import { askLocation, askNotifications, engine, useClock, useEngine } from "../app";
import { TABULAR, useTheme } from "../theme";
import { Button, Chip, LineBadge, s as bs, Section, Time } from "./bits";
import { TripView } from "./TripView";

const HERE = "здесь";

/** A fresh precise fix: the one the engine has, else ask the phone (permission first). */
export async function locate(): Promise<{ lat: number; lon: number; acc?: number } | undefined> {
  const f = engine.fix;
  if (f && Date.now() - f.at < 2 * 60_000) return f;
  if (!(await askLocation())) return undefined;
  const p = await LocationManager.getCurrentPosition();
  if (!p) return undefined;
  return { lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy };
}

export function friendly(e: unknown): string {
  if (e instanceof HttpError) {
    if (e.status === 0) return "Нет связи с Transitous. Проверьте интернет и попробуйте ещё раз.";
    if (e.status === 429) return "Transitous просит подождать минуту (слишком много запросов).";
    return `Transitous не ответил (${e.status}). Попробуйте через минуту.`;
  }
  return (e as Error)?.message ?? String(e);
}

/** Runs a search the way the bot reads it; a bare destination starts «здесь» (GPS), else at «дом». */
export async function runSearch(text: string, opts: { fromHere?: boolean; toLabel?: string; shown?: string } = {}) {
  const e = engine;
  const at = Date.now();
  const places: SavedPlace[] = [...e.settings.places];
  let defaultFrom = "дом";
  const shownText = opts.shown ?? text;
  e.setSearch({ text: shownText, busy: true, at });
  if (opts.fromHere !== false) {
    try {
      const me = await locate();
      if (me) {
        places.push({ key: HERE, label: "здесь", lat: me.lat, lon: me.lon });
        defaultFrom = HERE;
      }
    } catch {
      /* no fix: from home */
    }
  }
  if (/^здесь(?![а-яё])/i.test(text) && defaultFrom !== HERE) {
    e.setSearch({ text: shownText, error: "Не вижу, где вы: разрешите Lotse точную геопозицию и включите GPS.", at });
    return;
  }
  const q = parseQuery(text, places, new Date(), defaultFrom);
  if (!q.ok) {
    e.setSearch({ text: shownText, error: q.error, at });
    return;
  }
  try {
    const plan = await e.data.plan({ from: q.q.from, to: q.q.to, time: q.q.time, arrive_by: q.q.arriveBy, only: q.q.include, except: q.q.exclude, ...e.planOpts() });
    const fromLabel = q.q.fromLabel === HERE ? "здесь" : q.q.fromLabel;
    const toLabel = opts.toLabel ?? (places.some((p) => p.key === q.q.toLabel) ? q.q.toLabel : short(plan.to.understood_as));
    e.setSearch({
      text: shownText,
      at,
      plan,
      meta: {
        title: `${fromLabel} → ${toLabel}`,
        fromValue: q.q.from,
        fromLabel,
        toValue: q.q.to,
        toLabel,
        fromLat: plan.from.lat,
        fromLon: plan.from.lon,
        toLat: plan.to.lat,
        toLon: plan.to.lon,
      },
    });
  } catch (err) {
    e.setSearch({ text: shownText, error: friendly(err), at });
  }
}

export async function startOption(i: number) {
  const e = engine;
  const plan = e.search?.plan;
  const meta = e.search?.meta;
  const it = plan?.raw_itineraries[i];
  if (!it || !meta) return;
  await askLocation();
  await askNotifications();
  await e.start(it, meta);
}

export function Home({ goMap }: { goMap: () => void }) {
  const e = useEngine();
  const t = useTheme();
  const [text, setText] = useState(e.search?.text ?? "");
  // A search started elsewhere (the map, a link) shows its words in the box.
  useEffect(() => {
    if (e.search?.text) setText(e.search.text);
  }, [e.search?.text]);
  if (e.trip) return <TripView goMap={goMap} />;

  const search = e.search;
  const submit = (q = text) => {
    Keyboard.dismiss();
    if (q.trim()) void runSearch(q.trim());
  };
  const places = e.settings.places;

  return (
    <ScrollView style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={{ padding: 18, paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
      <View style={[bs.row, { marginBottom: 14 }]}>
        <View style={{ width: 26, height: 26, backgroundColor: t.red, borderRadius: 4, alignItems: "center", justifyContent: "center", marginRight: 10 }}>
          <Text style={{ color: "#fff", fontWeight: "900", fontSize: 17 }}>L</Text>
        </View>
        <Text style={{ color: t.ink, fontSize: 22, fontWeight: "900" }}>Lotse</Text>
      </View>

      <View style={{ flexDirection: "row", alignItems: "center", backgroundColor: t.soft, borderRadius: 16, borderWidth: 1.5, borderColor: t.line, paddingLeft: 16 }}>
        <TextInput
          value={text}
          onChangeText={setText}
          onSubmitEditing={() => submit()}
          placeholder="Куда едем?"
          placeholderTextColor={t.grey}
          returnKeyType="search"
          autoCorrect={false}
          style={{ flex: 1, color: t.ink, fontSize: 20, fontWeight: "600", paddingVertical: 15 }}
          accessibilityLabel="Куда едем"
        />
        <Pressable onPress={() => submit()} style={{ paddingHorizontal: 16, paddingVertical: 14 }} accessibilityLabel="Найти">
          <Text style={{ fontSize: 22 }}>🔍</Text>
        </Pressable>
      </View>
      <Text style={{ color: t.grey, marginTop: 8, fontSize: 13 }}>Например: «Messe», «на работу к 9:00», «Hbf → Connewitz завтра в 7:40». Откуда — от вас сейчас (GPS).</Text>

      {places.length > 0 && (
        <View style={{ flexDirection: "row", flexWrap: "wrap", marginTop: 14 }}>
          {places.map((p) => (
            <Chip
              key={p.key}
              title={`${p.key === "дом" ? "🏠" : p.key === "работа" ? "💼" : "📍"} ${p.key}`}
              onPress={() => {
                const q = p.key === "дом" ? "домой" : p.key === "работа" ? "на работу" : `в ${p.key}`;
                setText(q);
                submit(q);
              }}
            />
          ))}
        </View>
      )}

      {!search?.plan && <GoOut goMap={goMap} />}

      {search?.busy && (
        <View style={[bs.row, { marginTop: 24 }]}>
          <ActivityIndicator color={t.ink} />
          <Text style={{ color: t.grey, marginLeft: 10, fontSize: 16 }}>Ищу маршрут…</Text>
        </View>
      )}
      {!!search?.error && !search.busy && <Text style={{ color: t.red, marginTop: 20, fontSize: 16, lineHeight: 22 }}>{search.error}</Text>}
      {search?.plan && !search.busy && <Results goMap={goMap} />}
      {!!search?.plan && <GoOut goMap={goMap} />}
      {!search && places.length === 0 && (
        <Section title="Совет">
          <Text style={{ color: t.grey, fontSize: 15, lineHeight: 21 }}>Сохраните «дом» и «работа» на карте (долгое нажатие на точку) — тогда хватит одного касания.</Text>
        </Section>
      )}
    </ScrollView>
  );
}

/** «Куда сходить рядом»: one tap opens the map with places of that kind around you. */
function GoOut({ goMap }: { goMap: () => void }) {
  return (
    <Section title="Куда сходить рядом">
      <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
        {CATEGORIES.slice(0, 8).map((c) => (
          <Chip
            key={c.key}
            title={`${c.emoji} ${c.label}`}
            onPress={() => {
              engine.setPendingCategory(c.key);
              goMap();
            }}
          />
        ))}
      </View>
    </Section>

  );
}

function minutesTo(iso: string, now: number) {
  return Math.round((new Date(iso).getTime() - now) / 60_000);
}

function leaveText(iso: string, now: number): string {
  const m = minutesTo(iso, now);
  if (m <= 0) return "Выходите сейчас";
  if (m < 60) return `Выходите через ${m} мин`;
  return `Выход в ${clock(iso)}`;
}

function Results({ goMap }: { goMap: () => void }) {
  const e = useEngine();
  const t = useTheme();
  const now = useClock(15_000);
  const plan = e.search!.plan!;
  const meta = e.search!.meta!;
  if (!plan.options.length) return <Text style={{ color: t.grey, marginTop: 20, fontSize: 16 }}>{plan.note ?? "Маршрутов не найдено."}</Text>;
  const show = (i: number) => {
    e.setPreview(plan.raw_itineraries[i]);
    goMap();
  };
  return (
    <View style={{ marginTop: 22 }}>
      <Text style={{ color: t.grey, fontSize: 14, marginBottom: 10 }} numberOfLines={2}>
        {meta.fromLabel} → {meta.toLabel}
        {plan.transport_filter ? ` · ${plan.transport_filter}` : ""}
        {plan.walk_only_min ? ` · пешком ${plan.walk_only_min} мин` : ""}
      </Text>
      {plan.later_start && <Text style={{ color: t.ink, fontSize: 15, marginBottom: 10, lineHeight: 21 }}>⏳ Раньше выходить нет смысла: приедете не раньше, только подождёте дольше.</Text>}
      {!!plan.safer_note && <Text style={{ color: t.ink, fontSize: 15, marginBottom: 10, lineHeight: 21 }}>🛡 {plan.safer_note}</Text>}
      <BestCard o={plan.options[0]} leave={plan.raw_itineraries[0] ? leaveTime(plan.raw_itineraries[0]) : undefined} now={now} onGo={() => void startOption(0)} onMap={() => show(0)} />
      {plan.options.slice(1).map((o, k) => (
        <SmallCard key={k} o={o} leave={plan.raw_itineraries[k + 1] ? leaveTime(plan.raw_itineraries[k + 1]) : undefined} now={now} onGo={() => void startOption(k + 1)} onMap={() => show(k + 1)} />
      ))}
      <Text style={{ color: t.grey, fontSize: 12, marginTop: 14 }}>
        {plan.source} · {plan.fetched_at}
      </Text>
    </View>
  );
}

/** «🛡 Надёжно» or what could go wrong, from Lotse's reliability estimate. */
function Sure({ r }: { r?: MappedOption["reliability"] }) {
  const t = useTheme();
  if (!r) return null;
  const color = r.level === "high" ? t.ok : r.level === "medium" ? t.warn : t.red;
  const head = r.level === "high" ? "🛡 Надёжно" : r.level === "medium" ? "⚠️ Есть риск" : "❗ Рискованно";
  const pct = Math.round(r.p_all * 100);
  return (
    <Text style={{ color, fontSize: 15, marginTop: 6, fontWeight: "700" }}>
      {head}
      {r.level !== "high" && r.reasons[0] ? <Text style={{ fontWeight: "500" }}>{`: ${r.reasons[0]}`}</Text> : null}
      {r.level === "high" && pct < 100 ? <Text style={{ fontWeight: "500", color: t.grey }}>{` · пересадки сработают с шансом ~${pct}%`}</Text> : null}
    </Text>
  );
}

/** The longest wait at a change, minutes, and where. */
function longestWaitOf(o: MappedOption): { wait: number; at?: string } {
  const list = o.transfers ?? [];
  const top = list.reduce<{ at: string; slack_min: number } | undefined>((a, b) => (!a || b.slack_min > a.slack_min ? b : a), undefined);
  return { wait: top?.slack_min ?? 0, at: top?.at.split(" → ").pop() };
}

function transitLegs(o: MappedOption): MappedLeg[] {
  return o.legs.filter((l) => l.mode !== "WALK");
}

function BestCard({ o, leave, now, onGo, onMap }: { o: MappedOption; leave?: string; now: number; onGo: () => void; onMap: () => void }) {
  const t = useTheme();
  const legs = transitLegs(o);
  const first = legs[0];
  const walk0 = o.legs[0]?.mode === "WALK" ? (o.legs[0].minutes ?? 0) : 0;
  const tight = o.tightest_transfer_min ?? 0;
  const { wait, at: waitAt } = longestWaitOf(o);
  return (
    <View style={{ borderRadius: 18, borderWidth: 1.5, borderColor: t.line, overflow: "hidden", marginBottom: 14 }}>
      {!!leave && (
        <View style={{ backgroundColor: t.yellow, paddingHorizontal: 16, paddingVertical: 12 }}>
          <Text style={[{ color: t.onYellow, fontSize: 22, fontWeight: "900" }, TABULAR]}>
            🚶 {leaveText(leave, now)}
            {minutesTo(leave, now) > 0 && minutesTo(leave, now) < 60 ? <Text style={{ fontWeight: "600", fontSize: 17 }}> · в {clock(leave)}</Text> : null}
          </Text>
        </View>
      )}
      <View style={{ padding: 16, backgroundColor: t.bg }}>
        {first ? (
          <>
            <View style={bs.row}>
              <LineBadge mode={first.mode} line={first.line ?? ""} big />
              <Text style={{ color: t.ink, fontSize: 17, fontWeight: "700", marginLeft: 10, flex: 1 }} numberOfLines={2}>
                → {short(first.headsign ?? "")}
              </Text>
            </View>
            <View style={[bs.row, { marginTop: 10 }]}>
              <Time time={first.departure?.expected ?? first.departure?.planned} delay={first.departure?.delay_min} cancelled={first.cancelled} style={{ fontSize: 20 }} />
            </View>
            <Text style={{ color: t.grey, fontSize: 15, marginTop: 6 }}>
              📍 {short(first.from)}
              {first.from_platform ? `, ${first.from_platform}` : ""}
              {walk0 ? ` · ${walk0} мин пешком` : ""}
            </Text>
          </>
        ) : (
          <Text style={{ color: t.ink, fontSize: 17 }}>Только пешком: {o.duration_min} мин</Text>
        )}
        {o.changes > 0 && (
          <Text style={{ color: tight < 3 ? t.warn : t.ink, fontSize: 15, marginTop: 6 }}>
            🔁 {changesText(o.changes)} · {wait >= 15 ? `ждать ${wait} мин${waitAt ? ` — ${short(waitAt)}` : ""}` : `запас от ${tight} мин${tight < 3 ? " — впритык" : ""}`}
          </Text>
        )}
        <Text style={[{ color: t.ink, fontSize: 16, fontWeight: "700", marginTop: 6 }, TABULAR]}>
          🏁 Приедете в {o.arrive} · {o.duration_min} мин
        </Text>
        {o.realtime_coverage === "schedule_only" && <Text style={{ color: t.none, fontSize: 14, marginTop: 4 }}>Данных в реальном времени нет — по расписанию</Text>}
        <Sure r={o.reliability} />
        {legs.length > 1 && (
          <View style={[bs.row, { flexWrap: "wrap", marginTop: 8 }]}>
            {legs.map((l, i) => (
              <View key={i} style={{ marginRight: 6, marginTop: 6 }}>
                <LineBadge mode={l.mode} line={l.line ?? ""} />
              </View>
            ))}
          </View>
        )}
        <View style={[bs.row, { marginTop: 16 }]}>
          <Button title="Еду" onPress={onGo} style={{ flex: 1, marginRight: 10 }} />
          <Button title="На карте" kind="plain" onPress={onMap} />
        </View>
      </View>
    </View>
  );
}

function SmallCard({ o, leave, now, onGo, onMap }: { o: MappedOption; leave?: string; now: number; onGo: () => void; onMap: () => void }) {
  const t = useTheme();
  const legs = transitLegs(o);
  const first = legs[0];
  return (
    <Pressable onPress={onMap} style={{ borderRadius: 16, borderWidth: 1, borderColor: t.line, padding: 14, marginBottom: 10 }}>
      <View style={[bs.row, { justifyContent: "space-between" }]}>
        <Text style={[{ color: t.ink, fontSize: 18, fontWeight: "800" }, TABULAR]}>
          {o.depart} → {o.arrive}
        </Text>
        <Text style={{ color: t.grey, fontSize: 15 }}>{o.duration_min} мин</Text>
      </View>
      <View style={[bs.row, { flexWrap: "wrap", marginTop: 8 }]}>
        {legs.map((l, i) => (
          <View key={i} style={{ marginRight: 6, marginBottom: 4 }}>
            <LineBadge mode={l.mode} line={l.line ?? ""} />
          </View>
        ))}
        {first && <Time time={first.departure?.expected ?? first.departure?.planned} delay={first.departure?.delay_min} cancelled={first.cancelled} />}
      </View>
      <View style={[bs.row, { justifyContent: "space-between", marginTop: 8 }]}>
        <Text style={{ color: t.grey, fontSize: 14, flex: 1 }}>
          {leave ? leaveText(leave, now) : ""}
          {longestWaitOf(o).wait >= 15 ? ` · ждать ${longestWaitOf(o).wait} мин` : ""}
          {o.reliability && o.reliability.level !== "high" ? (o.reliability.level === "low" ? " · ❗ рискованно" : " · ⚠️ есть риск") : ""}
        </Text>
        <Button title="Еду" small onPress={onGo} />
      </View>
    </Pressable>
  );
}
