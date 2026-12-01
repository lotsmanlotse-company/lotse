// The Android side (modules/lotse-native) behind one interface, so the trip engine can be tested in
// node with a fake and keeps working (quietly) where the native part is missing.

import type { NativeFix } from "../modules/lotse-native/src/LotseNative.types";

export type { NativeFix };

export type LangState = "ok" | "missing_data" | "not_supported" | "no_engine" | "unknown";

export interface VoiceInfo {
  ready: boolean;
  language: LangState;
  /** The German voice for stop names (falls back to Russian when missing). */
  german?: LangState;
  engine?: string | null;
}

export interface NativeLike {
  speak(text: string, pause: boolean): Promise<boolean>;
  /** Several pieces in a row, each in its own language (ru / de), under one hold on the audio. */
  speakParts(parts: { text: string; lang: string }[], pause: boolean): Promise<boolean>;
  stopSpeaking(): void;
  voiceInfo(): Promise<VoiceInfo>;
  openVoiceSettings(): boolean;
  vibrate(pattern: number[]): void;
  startTrip(title: string, text: string, precise: boolean): void;
  updateTrip(title: string, text: string, precise: boolean): void;
  stopTrip(): void;
  isTripRunning(): boolean;
  notify(id: number, title: string, text: string): void;
  cancelNotification(id: number): void;
  canNotify(): boolean;
  getItem(key: string): string | null;
  setItem(key: string, value: string | null): void;
  ignoresBatteryLimits(): boolean;
  askBatteryLimits(): boolean;
  openAppSettings(): boolean;
  addListener(event: "onLocation", fn: (f: NativeFix) => void): { remove(): void };
  addListener(event: "onTick", fn: (e: { at: number }) => void): { remove(): void };
  addListener(event: "onTripError", fn: (e: { message: string }) => void): { remove(): void };
}

/** Stand-in without sound, vibration or service: keeps settings in memory. */
export function memoryNative(): NativeLike & { said: string[]; buzzed: number[][]; notes: { title: string; text: string }[]; running: boolean } {
  const kv = new Map<string, string>();
  const self = {
    said: [] as string[],
    buzzed: [] as number[][],
    notes: [] as { title: string; text: string }[],
    running: false,
    async speak(text: string) {
      self.said.push(text);
      return true;
    },
    async speakParts(parts: { text: string; lang: string }[]) {
      self.said.push(parts.map((p) => p.text).join(" "));
      return true;
    },
    stopSpeaking() {},
    async voiceInfo(): Promise<VoiceInfo> {
      return { ready: false, language: "no_engine" };
    },
    openVoiceSettings: () => false,
    vibrate(p: number[]) {
      self.buzzed.push(p);
    },
    startTrip() {
      self.running = true;
    },
    updateTrip() {},
    stopTrip() {
      self.running = false;
    },
    isTripRunning: () => self.running,
    notify(_id: number, title: string, text: string) {
      self.notes.push({ title, text });
    },
    cancelNotification() {},
    canNotify: () => true,
    getItem: (k: string) => kv.get(k) ?? null,
    setItem(k: string, v: string | null) {
      if (v === null) kv.delete(k);
      else kv.set(k, v);
    },
    ignoresBatteryLimits: () => true,
    askBatteryLimits: () => false,
    openAppSettings: () => false,
    addListener: () => ({ remove() {} }),
  };
  return self as typeof self & NativeLike;
}
