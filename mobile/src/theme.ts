// Lotse's look, shared with Lotse Desktop: a Swiss timetable — white or black, a yellow «Abfahrt»
// sign for the one thing to do now, signal red, and status dots.

import { useColorScheme } from "react-native";

export interface Theme {
  dark: boolean;
  bg: string;
  ink: string;
  grey: string;
  line: string;
  soft: string;
  yellow: string;
  onYellow: string;
  red: string;
  ok: string;
  warn: string;
  none: string;
  blue: string;
}

const LIGHT: Theme = {
  dark: false,
  bg: "#ffffff",
  ink: "#0e0e0e",
  grey: "#646464",
  line: "#e2e2e2",
  soft: "#f4f4f2",
  yellow: "#ffd200",
  onYellow: "#0e0e0e",
  red: "#e4002b",
  ok: "#0a7d34",
  warn: "#a86f00",
  none: "#8d8d8d",
  blue: "#2f7cf6",
};

const DARK: Theme = {
  dark: true,
  bg: "#0e0e0e",
  ink: "#f2f2f2",
  grey: "#a6a6a6",
  line: "#2b2b2b",
  soft: "#171717",
  yellow: "#ffd200",
  onYellow: "#0e0e0e",
  red: "#ff2d4f",
  ok: "#41d17a",
  warn: "#ffc533",
  none: "#7a7a7a",
  blue: "#5b9bff",
};

export function useTheme(): Theme {
  return useColorScheme() === "dark" ? DARK : LIGHT;
}

export function delayColor(t: Theme, delay: number | undefined, cancelled?: boolean): string {
  if (cancelled) return t.red;
  if (delay === undefined) return t.none;
  if (delay <= 0) return t.ok;
  if (delay <= 2) return t.warn;
  return t.red;
}

export const TABULAR = { fontVariant: ["tabular-nums" as const] };
