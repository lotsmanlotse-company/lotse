#!/usr/bin/env bash
# Runs on the CI emulator: installs the APK, walks every screen through deep links with a fixed
# position in Leipzig, and saves screenshots plus what Android says about the trip service,
# notifications, audio focus and the app's own log. Never fails the build by itself.
set -u
APK="$1"
OUT="$2"
PKG=com.lotsmanlotse.lotse
mkdir -p "$OUT"
# A slow emulator shows «… isn't responding» dialogs for the launcher: close them before each shot.
calm() { adb shell am broadcast -a android.intent.action.CLOSE_SYSTEM_DIALOGS >/dev/null 2>&1; }
shot() { sleep "${2:-6}"; calm; sleep 1; adb exec-out screencap -p > "$OUT/$1.png"; echo "shot $1"; }
link() { adb shell am start -W -a android.intent.action.VIEW -d "'$1'" "$PKG" >/dev/null; }
fix() { adb emu geo fix "$2" "$1" >/dev/null; } # lat lon

adb install -r -g "$APK" | tee "$OUT/install.txt"
adb shell pm grant $PKG android.permission.POST_NOTIFICATIONS 2>/dev/null
adb shell cmd uimode night no
adb shell settings put global hide_error_dialogs 1
adb shell settings put global anr_show_background 0
adb logcat -c
fix 51.3397 12.3731                     # Markt
adb shell monkey -p $PKG -c android.intent.category.LAUNCHER 1 >/dev/null
shot 1-start 20
link "lotse://go?from=Leipzig%20Hbf&to=Connewitz%20Kreuz"
shot 2-routes 20
link "lotse://settings"
shot 2b-settings-before-map 6
# The owner's real case: bus 233 in Eilenburg, then S4 to Leipzig — lines must follow roads and rails.
link "lotse://go?from=Eilenburg%2C%20Dr.-K%C3%BClz-Ring&to=Leipzig%20Hbf&map=1"
shot 2c-eilenburg-map 25
link "lotse://map"
shot 3-map 25
fix 51.3402 12.3740; sleep 2; fix 51.3407 12.3750
shot 3b-map-moved 6
link "lotse://map?follow=1"
shot 3c-map-follow 12
link "lotse://settings"
shot 3d-settings-after-map 6
# Places: coffee around Markt with the first card open, then sushi, then the coloured map close up.
link "lotse://places?cat=coffee&pick=1"
shot 3e-places-coffee 25
link "lotse://places?cat=sushi"
shot 3f-places-sushi 20
link "lotse://places?cat=park"
shot 3g-places-park 20
adb shell dumpsys window windows > "$OUT/window-after-map.txt"
link "lotse://go?from=Leipzig%20Hbf&to=Connewitz%20Kreuz&start=1"
shot 4-trip 20
adb shell dumpsys window windows > "$OUT/window-trip.txt"
shot 4c-trip-30s-later 30
adb shell dumpsys activity services $PKG > "$OUT/services.txt"
adb shell dumpsys notification --noredact > "$OUT/notifications-all.txt"
grep -n -A12 "pkg=$PKG" "$OUT/notifications-all.txt" > "$OUT/notifications.txt" || true
rm -f "$OUT/notifications-all.txt"
link "lotse://map"
shot 5-map-trip 20
link "lotse://test-voice"
sleep 3
adb shell dumpsys audio | sed -n '/Audio Focus stack/,/^$/p' > "$OUT/audio-focus.txt"
shot 6-settings 6
adb shell cmd statusbar expand-notifications; shot 7-notifications 4; adb shell cmd statusbar collapse
adb shell cmd uimode night yes
link "lotse://go?from=Leipzig%20Hbf&to=Messe"
shot 8-dark-trip 15
link "lotse://places?cat=culture"
shot 8b-dark-map-places 25
adb shell cmd uimode night no
adb logcat -d -v time ReactNativeJS:V AndroidRuntime:E Lotse:V LotseNative:V ExpoModulesCore:W "*:S" > "$OUT/logcat.txt"
adb logcat -d -v time | grep -i -E "lotse|fatal|exception" | tail -400 > "$OUT/logcat-grep.txt"
echo done
