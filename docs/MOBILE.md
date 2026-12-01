# Lotse for Android

The main Lotse app from 1.12.2026 (the Telegram bot stays as a basic companion). Expo SDK 58,
React Native 0.88, MapLibre Native. Code in `mobile/`.

## What it does

- **Route search** in the bot's language («Messe», «на работу к 9:00», «Hbf → Connewitz завтра
  в 7:40»). A bare destination starts from where you are (GPS), else from «дом».
- **«Еду»**: Lotse leads the trip in the background. The trip notification is always visible. The
  phone gets a precise position every 2 s (fused GPS) and live times every 45 s.
- **Announcements** come from the same rules as the bot and Lotse Desktop (`cloud/src/watch.ts`).
  Each one is spoken in Russian, vibrates with its own pattern and shows a notification:
  - «Пора выходить» and «Через 3 минуты выходить» are read aloud, and music pauses meanwhile.
  - Delays, cancellations and Plan B are covered too.
  - Small news only lowers the music.
- **Map**: OpenFreeMap tiles drawn natively, with the same layers as the Telegram map.
  - Your position shows with its accuracy circle and the direction you face.
  - Tap a point to get «Маршрут сюда» or «Сохранить».

## Privacy

Everything stays on the phone (Android `SharedPreferences`): settings, places, the current trip and
a trip journal. Positions live only inside the running trip and are deleted when it ends. No server
is involved: the phone calls Transitous directly (User-Agent `Lotse/<version>-android (+repo)`).

## Native part (`mobile/modules/lotse-native`, Kotlin)

- `Voice`: Android text-to-speech in Russian.
  - It takes audio focus while speaking: `GAIN_TRANSIENT` pauses music, `MAY_DUCK` lowers it.
  - Usage is `ASSISTANCE_NAVIGATION_GUIDANCE`, so the voice goes to the same output as the music
    (headphones, car).
  - During a phone call it stays silent.
- `Buzz`: vibration patterns as alarm-class vibrations.
- `TripService`: a foreground service (type `location`) that runs while a trip is led.
  - It requests fused location (high accuracy within 10 minutes of leaving, coarse before).
  - It sends a heartbeat event every 15 s; JS timers stop with the screen off, so the engine is
    driven only by these events.
- `Notes`: the trip notification and the alerts (a silent, high-importance channel, because Lotse
  speaks and vibrates itself).

The JS engine is in `mobile/src/engine.ts` and reuses:
- `desktop/src/trip.ts`, `cloud/src/watch.ts` and `core/src/api.ts` (shared with Lotse Core);
- `cloud/app/mapdata.ts` (map layers).

## Build and test

- `cd mobile && npm test` runs the logic tests in node, with recorded Transitous answers.
- `npx tsc --noEmit`
- `npx expo export --platform android` builds the JS bundle only (fast check).
- CI (`.github/workflows/mobile.yml`) does three things:
  1. runs `expo prebuild`, then Gradle `assembleRelease`, with ABI splits:
     - arm64-v8a for phones;
     - x86_64 for the emulator.
  2. runs `mobile/scripts/emulator-check.sh` on an Android 14 emulator. It opens every screen
     through `lotse://` links with a fixed position in Leipzig.
  3. force-pushes the APK, screenshots and logs to the `mobile-ci` branch:
     `git fetch origin mobile-ci`.

Deep links:
- `lotse://map` and `lotse://settings` open those screens.
- `lotse://test-voice` plays a test announcement.
- `lotse://go?to=Messe[&from=Hbf][&start=1]` searches a route; with `start=1` it also starts
  leading the trip.

The APK is signed with the React Native template's debug key: it installs over itself. A personal
release key is a later step.

## Install on the phone

1. Download `lotse-<version>.apk`.
2. Open it. Android asks to allow installs from this source (the browser or Claude); allow it.
3. On first start, allow:
   - precise location;
   - notifications;
   - «работа в фоне без ограничений» (Settings → Телефон).
