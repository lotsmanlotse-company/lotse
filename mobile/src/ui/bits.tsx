import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { modeColor } from "../../../cloud/app/mapdata";
import { icon } from "../../../cloud/src/format";
import { delayColor, TABULAR, useTheme } from "../theme";

/** Line badge in the line's colour: «🚋 16». */
export function LineBadge({ mode, line, big }: { mode: string; line: string; big?: boolean }) {
  return (
    <View style={[s.badge, { backgroundColor: modeColor(mode) }, big && s.badgeBig]}>
      <Text style={[s.badgeText, big && s.badgeTextBig]} numberOfLines={1}>
        {icon(mode)} {line}
      </Text>
    </View>
  );
}

/** Status dot 🟢🟡🔴⚪️❌ drawn as a circle, with the delay next to the time. */
export function Dot({ delay, cancelled, size = 10 }: { delay?: number; cancelled?: boolean; size?: number }) {
  const t = useTheme();
  return <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: delayColor(t, delay, cancelled) }} />;
}

export function Time({ time, delay, cancelled, style }: { time?: string; delay?: number; cancelled?: boolean; style?: object }) {
  const t = useTheme();
  return (
    <View style={s.row}>
      <Dot delay={delay} cancelled={cancelled} />
      <Text style={[{ color: t.ink, fontWeight: "700", marginLeft: 6, textDecorationLine: cancelled ? "line-through" : "none" }, TABULAR, style]}>{time ?? "—"}</Text>
      {!!delay && !cancelled && <Text style={[{ color: delayColor(t, delay), fontWeight: "700", marginLeft: 4 }, TABULAR]}>{delay > 0 ? `+${delay}` : delay}</Text>}
      {cancelled && <Text style={{ color: t.red, fontWeight: "700", marginLeft: 6 }}>отменён</Text>}
    </View>
  );
}

export function Button({ title, onPress, kind = "primary", style, disabled, small }: { title: string; onPress: () => void; kind?: "primary" | "plain" | "yellow" | "danger"; style?: StyleProp<ViewStyle>; disabled?: boolean; small?: boolean }) {
  const t = useTheme();
  const bg = kind === "primary" ? t.ink : kind === "yellow" ? t.yellow : kind === "danger" ? t.red : "transparent";
  const fg = kind === "primary" ? t.bg : kind === "yellow" ? t.onYellow : kind === "danger" ? "#fff" : t.ink;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [s.button, small && s.buttonSmall, { backgroundColor: bg, borderColor: kind === "plain" ? t.line : bg, opacity: disabled ? 0.4 : pressed ? 0.75 : 1 }, style]}
    >
      <Text style={[s.buttonText, small && s.buttonTextSmall, { color: fg }]}>{title}</Text>
    </Pressable>
  );
}

export function Chip({ title, onPress, active, onLongPress }: { title: string; onPress: () => void; active?: boolean; onLongPress?: () => void }) {
  const t = useTheme();
  return (
    <Pressable onPress={onPress} onLongPress={onLongPress} style={({ pressed }) => [s.chip, { backgroundColor: active ? t.ink : t.soft, borderColor: active ? t.ink : t.line, opacity: pressed ? 0.7 : 1 }]}>
      <Text style={{ color: active ? t.bg : t.ink, fontWeight: "600", fontSize: 15 }}>{title}</Text>
    </Pressable>
  );
}

export function Section({ title, children }: { title?: string; children: ReactNode }) {
  const t = useTheme();
  return (
    <View style={s.section}>
      {!!title && <Text style={[s.sectionTitle, { color: t.grey }]}>{title.toUpperCase()}</Text>}
      {children}
    </View>
  );
}

/** Rich text from the shared formatters: <b>…</b> bold, the rest plain. */
export function Rich({ html, style }: { html: string; style?: object }) {
  const t = useTheme();
  const text = html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/?(i|s|a|blockquote)[^>]*>/gi, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
  const parts = text.split(/(<b>[\s\S]*?<\/b>)/g).filter(Boolean);
  return (
    <Text style={[{ color: t.ink, fontSize: 16, lineHeight: 23 }, style]}>
      {parts.map((p, i) =>
        p.startsWith("<b>") ? (
          <Text key={i} style={{ fontWeight: "800" }}>
            {p.slice(3, -4)}
          </Text>
        ) : (
          p
        ),
      )}
    </Text>
  );
}

export const s = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center" },
  badge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, alignSelf: "flex-start" },
  badgeBig: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 8 },
  badgeText: { color: "#fff", fontWeight: "800", fontSize: 14 },
  badgeTextBig: { fontSize: 18 },
  button: { minHeight: 52, borderRadius: 14, paddingHorizontal: 18, alignItems: "center", justifyContent: "center", borderWidth: 1.5 },
  buttonSmall: { minHeight: 40, borderRadius: 11, paddingHorizontal: 14 },
  buttonText: { fontSize: 17, fontWeight: "800" },
  buttonTextSmall: { fontSize: 15 },
  chip: { paddingHorizontal: 14, paddingVertical: 9, borderRadius: 20, borderWidth: 1, marginRight: 8, marginBottom: 8 },
  section: { marginTop: 22 },
  sectionTitle: { fontSize: 12, fontWeight: "800", letterSpacing: 1.2, marginBottom: 8 },
});
