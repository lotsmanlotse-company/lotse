// «Настройки»: voice and music, vibration, when to warn, walking speed, places, and the Android
// permissions Lotse needs — each with a button that fixes it.

import { useEffect, useState } from "react";
import { AppState, Linking, Pressable, ScrollView, Switch, Text, View } from "react-native";
import { APP_VERSION } from "../data";
import { askLocation, askNotifications, engine, hasLocation, hasNative, native, useEngine } from "../app";
import type { VoiceInfo } from "../native";
import { PATTERNS } from "../speech";
import { useTheme } from "../theme";
import { Button, Chip, s as bs, Section } from "./bits";

function Row({ title, sub, value, onChange }: { title: string; sub?: string; value: boolean; onChange: (v: boolean) => void }) {
  const t = useTheme();
  return (
    <Pressable onPress={() => onChange(!value)} style={[bs.row, { paddingVertical: 10, justifyContent: "space-between" }]}>
      <View style={{ flex: 1, paddingRight: 12 }}>
        <Text style={{ color: t.ink, fontSize: 17, fontWeight: "600" }}>{title}</Text>
        {!!sub && <Text style={{ color: t.grey, fontSize: 14, marginTop: 2, lineHeight: 19 }}>{sub}</Text>}
      </View>
      <Switch value={value} onValueChange={onChange} trackColor={{ true: t.ink, false: t.line }} thumbColor={value ? t.yellow : undefined} />
    </Pressable>
  );
}

function Choice<T extends string | number>({ title, value, options, onChange }: { title: string; value: T; options: [T, string][]; onChange: (v: T) => void }) {
  const t = useTheme();
  return (
    <View style={{ paddingVertical: 8 }}>
      <Text style={{ color: t.ink, fontSize: 17, fontWeight: "600", marginBottom: 8 }}>{title}</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
        {options.map(([v, label]) => (
          <Chip key={String(v)} title={label} active={v === value} onPress={() => onChange(v)} />
        ))}
      </View>
    </View>
  );
}

function Status({ ok, text, fix, fixTitle }: { ok: boolean; text: string; fix?: () => void; fixTitle?: string }) {
  const t = useTheme();
  return (
    <View style={[bs.row, { paddingVertical: 8, justifyContent: "space-between" }]}>
      <Text style={{ color: t.ink, fontSize: 16, flex: 1, paddingRight: 10 }}>
        {ok ? "✅" : "⚠️"} {text}
      </Text>
      {!ok && fix && <Button title={fixTitle ?? "Исправить"} small kind="yellow" onPress={fix} />}
    </View>
  );
}

export function Settings() {
  const e = useEngine();
  const t = useTheme();
  const s = e.settings;
  const [voice, setVoice] = useState<VoiceInfo | undefined>();
  const [loc, setLoc] = useState(false);
  const [notes, setNotes] = useState(true);
  const [battery, setBattery] = useState(true);
  const [testing, setTesting] = useState<string | undefined>();

  const check = async () => {
    setLoc(await hasLocation());
    setNotes(native.canNotify());
    setBattery(native.ignoresBatteryLimits());
    try {
      setVoice(await native.voiceInfo());
    } catch {
      setVoice(undefined);
    }
  };
  useEffect(() => {
    void check();
    const sub = AppState.addEventListener("change", (st) => st === "active" && void check());
    return () => sub.remove();
  }, []);

  const testVoice = async () => {
    setTesting("Говорю…");
    const ok = await engine.testVoice();
    setTesting(ok ? "Готово. Если играла музыка — она должна была встать на паузу и продолжиться." : "Не получилось сказать — проверьте голос ниже (или идёт звонок).");
  };

  const voiceText =
    !voice || voice.language === "unknown"
      ? "Голос: проверяю…"
      : voice.ready
        ? `Русский голос готов${voice.engine ? ` (${voice.engine.replace(/^com\.google\.android\.tts$/, "Google")})` : ""}`
        : voice.language === "missing_data"
          ? "Русский голос не скачан"
          : voice.language === "not_supported"
            ? "Синтез речи не умеет по-русски"
            : "Нет синтеза речи на телефоне";

  return (
    <ScrollView style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={{ padding: 18, paddingBottom: 40 }}>
      <Text style={{ color: t.ink, fontSize: 26, fontWeight: "900" }}>Настройки</Text>

      <Section title="Голос и музыка">
        <Row title="Говорить вслух" sub="«Пора выходить», «Через 3 минуты выходить», опоздания и План Б — в наушники или динамик." value={s.speak} onChange={(v) => e.saveSettings({ speak: v })} />
        <Choice
          title="Музыка, пока я говорю"
          value={s.music}
          options={[
            ["pause", "Ставить на паузу"],
            ["duck", "Делать тише"],
          ]}
          onChange={(v) => e.saveSettings({ music: v })}
        />
        <Text style={{ color: t.grey, fontSize: 13, marginBottom: 8 }}>Мелкие новости («вижу, вы едете») всегда только приглушают музыку.</Text>
        <Button title="▶ Проверить голос" kind="plain" onPress={() => void testVoice()} />
        {!!testing && <Text style={{ color: t.grey, fontSize: 14, marginTop: 8 }}>{testing}</Text>}
      </Section>

      <Section title="Вибрация">
        <Row title="Вибрировать" sub="Разный рисунок: «пора выходить» — три длинных, «ваша остановка» — четыре очень длинных, проблема — частая дробь." value={s.vibrate} onChange={(v) => e.saveSettings({ vibrate: v })} />
        <View style={{ flexDirection: "row", flexWrap: "wrap", marginTop: 4 }}>
          <Chip title="Пора выходить" onPress={() => native.vibrate(PATTERNS.leave)} />
          <Chip title="Ваша остановка" onPress={() => native.vibrate(PATTERNS.alight)} />
          <Chip title="Проблема" onPress={() => native.vibrate(PATTERNS.warn)} />
        </View>
      </Section>

      <Section title="Когда предупреждать">
        <Choice title="О выходе из дома — заранее" value={s.notifyLeadMin} options={[[0, "не нужно"], [3, "3 мин"], [5, "5 мин"], [10, "10 мин"]]} onChange={(v) => e.saveSettings({ notifyLeadMin: v })} />
        <Choice title="О вашей остановке — за" value={s.alightLead} options={[[2, "2 мин"], [3, "3 мин"], [4, "4 мин"], [5, "5 мин"]]} onChange={(v) => e.saveSettings({ alightLead: v })} />
      </Section>

      <Section title="Как вы ходите">
        <Choice title="Скорость шага" value={s.walkKmh} options={[[4, "спокойно"], [5, "обычно"], [6, "быстро"]]} onChange={(v) => e.saveSettings({ walkKmh: v })} />
        <Row title="С багажом" sub="Шаг на пятую часть медленнее." value={s.luggage} onChange={(v) => e.saveSettings({ luggage: v })} />
        <Row title="Без лестниц" sub="Лифты и пандусы." value={s.stepFree} onChange={(v) => e.saveSettings({ stepFree: v })} />
        <Choice title="Запас на пересадку" value={s.transferBuffer} options={[[0, "нет"], [2, "+2 мин"], [5, "+5 мин"]]} onChange={(v) => e.saveSettings({ transferBuffer: v })} />
      </Section>

      <Section title="Места">
        {s.places.length === 0 && <Text style={{ color: t.grey, fontSize: 15 }}>Пока нет. На карте нажмите на точку → «Сохранить».</Text>}
        {s.places.map((p) => (
          <View key={p.key} style={[bs.row, { paddingVertical: 8, justifyContent: "space-between" }]}>
            <View style={{ flex: 1 }}>
              <Text style={{ color: t.ink, fontSize: 17, fontWeight: "700" }}>{p.key}</Text>
              <Text style={{ color: t.grey, fontSize: 13 }} numberOfLines={1}>
                {p.label}
              </Text>
            </View>
            <Button title="Удалить" small kind="plain" onPress={() => e.removePlace(p.key)} />
          </View>
        ))}
      </Section>

      <Section title="Телефон">
        {!hasNative && <Status ok={false} text="Нет нативной части Lotse (это не сборка APK)" />}
        <Status ok={loc} text={loc ? "Точная геопозиция разрешена" : "Нет доступа к точной геопозиции"} fix={async () => setLoc(await askLocation())} fixTitle="Разрешить" />
        <Status ok={notes} text={notes ? "Уведомления включены" : "Уведомления выключены"} fix={async () => ((await askNotifications()) ? setNotes(true) : native.openAppSettings())} fixTitle="Включить" />
        <Status ok={battery} text={battery ? "Работа в фоне без ограничений" : "Android может усыпить Lotse в дороге"} fix={() => native.askBatteryLimits()} fixTitle="Разрешить" />
        <Status ok={!!voice?.ready} text={voiceText} fix={() => native.openVoiceSettings()} fixTitle="Настроить" />
        {voice?.ready && (
          <Status
            ok={voice.german === "ok"}
            text={voice.german === "ok" ? "Немецкий голос для названий остановок готов" : "Немецкий голос не скачан — названия прочитает русский голос"}
            fix={() => native.openVoiceSettings()}
            fixTitle="Скачать"
          />
        )}
      </Section>

      <Section title="О приложении">
        <Text style={{ color: t.grey, fontSize: 14, lineHeight: 20 }}>
          Lotse {APP_VERSION} для Android · открытый код (MIT){"\n"}Маршруты и реальное время: Transitous{"\n"}Карта: OpenFreeMap, © OpenStreetMap{"\n"}Геопозиция остаётся в телефоне и стирается после поездки.
        </Text>
        <View style={[bs.row, { marginTop: 10 }]}>
          <Button title="Код на GitHub" small kind="plain" onPress={() => void Linking.openURL("https://github.com/lotsmanlotse-company/lotse")} style={{ marginRight: 8 }} />
          <Button title="Источники" small kind="plain" onPress={() => void Linking.openURL("https://transitous.org/sources/")} />
        </View>
      </Section>
    </ScrollView>
  );
}
