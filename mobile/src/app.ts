// One engine for the whole app (screens and the Android service share it) and the hooks screens use.

import { useEffect, useState, useSyncExternalStore } from "react";
import { AppState, PermissionsAndroid, Platform, type Permission } from "react-native";
import LotseNative from "../modules/lotse-native";
import { cfg, makeData } from "./data";
import { Engine } from "./engine";
import { memoryNative, type NativeLike } from "./native";

export const native: NativeLike = (LotseNative as unknown as NativeLike | null) ?? memoryNative();
export const hasNative = !!LotseNative;
export const engine = new Engine({ native, data: makeData(), isForeground: () => AppState.currentState === "active", userAgent: cfg.userAgent });

export function useEngine(): Engine {
  useSyncExternalStore(
    (cb) => engine.subscribe(cb),
    () => engine.version,
  );
  return engine;
}

/** Re-render every `ms` so countdowns move (only while the screen is visible). */
export function useClock(ms = 1000): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}

const P = PermissionsAndroid.PERMISSIONS;

/** Precise location: asked when it is needed (map, «здесь», a trip). */
export async function askLocation(): Promise<boolean> {
  if (Platform.OS !== "android") return false;
  const res = await PermissionsAndroid.requestMultiple([P.ACCESS_FINE_LOCATION as Permission, P.ACCESS_COARSE_LOCATION as Permission]);
  return res[P.ACCESS_FINE_LOCATION as Permission] === PermissionsAndroid.RESULTS.GRANTED;
}

export async function hasLocation(): Promise<boolean> {
  if (Platform.OS !== "android") return false;
  return PermissionsAndroid.check(P.ACCESS_FINE_LOCATION as Permission);
}

/** Notifications (Android 13+ asks): the trip notification and alerts on the lock screen. */
export async function askNotifications(): Promise<boolean> {
  if (Platform.OS !== "android") return false;
  if ((Platform.Version as number) < 33) return true;
  const r = await PermissionsAndroid.request(P.POST_NOTIFICATIONS as Permission);
  return r === PermissionsAndroid.RESULTS.GRANTED;
}
