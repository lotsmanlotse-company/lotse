import { NativeModule, requireOptionalNativeModule } from "expo";

import type { LotseNativeModuleEvents } from "./LotseNative.types";

declare class LotseNativeModule extends NativeModule<LotseNativeModuleEvents> {
  /** Speak Russian text; music pauses (`pause`) or ducks meanwhile. Resolves false if it could not speak. */
  speak(text: string, pause: boolean): Promise<boolean>;
  speakParts(parts: { text: string; lang: string }[], pause: boolean): Promise<boolean>;
  stopSpeaking(): void;
  voiceInfo(): Promise<{ ready: boolean; language: "ok" | "missing_data" | "not_supported" | "no_engine" | "unknown"; german?: "ok" | "missing_data" | "not_supported" | "no_engine" | "unknown"; engine?: string | null }>;
  openVoiceSettings(): boolean;
  /** off, on, off, on… in ms */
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
}

/** null on platforms without the native side yet (iOS later) and in tests. */
export default requireOptionalNativeModule<LotseNativeModule>("LotseNative");
