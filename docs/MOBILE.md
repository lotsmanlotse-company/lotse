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

- **Map in Lotse colours** (`cloud/app/style.ts`, built from OpenStreetMap data; OpenFreeMap rebuilds
  it about weekly):
  - parks and woods green, water blue, shopping and industrial areas tinted;
  - railways visible from the region zoom;
  - places as coloured dots: food, shops, culture, parks, health.
- **«Куда сходить»** (`mobile/src/places.ts`): кофе, суши, поесть, пекарни, бары, продукты, шопинг,
  кино, музеи и театры, парки, аптеки — around you, or around the map's centre when you look
  elsewhere.
  - Data comes from OpenStreetMap through the free Overpass API.
  - Opening hours are read properly (`src/hours.ts`): «открыто до 22:00», «откроется завтра в 09:00».
  - Recommendation order: open and near first, closed last. Open data has no ratings, and Lotse
    never pretends it does.
  - Tapping a dot (or any café on the base map) opens a card: hours, distance, address, website,
    phone, «Маршрут сюда», «Сохранить».
- **Reliability analyzer** (`core/src/rank.ts`). For every option it estimates the chance to make each
  change, from:
  - the margin against how late that kind of vehicle runs (S-Bahn and regional trains have a longer
    tail than trams);
  - live delays, cancellations, replacement buses and missing live data.
  The ranking uses arrival + the average cost of missed changes (chance × wait for the next one) +
  3 min per change + long waits. Cards show «🛡 Надёжно / ⚠️ Есть риск / ❗ Рискованно» with the
  reason. When the best option waits long, a second «arrive by» query finds the one that leaves later
  and arrives as early. Stage 2 replaces the spreads with Lotse's own delay statistics.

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
- `lotse://places?cat=coffee[&pick=1]` runs a place search; with `pick=1` it also opens the first
  card.

The APK is signed with the React Native template's debug key: it installs over itself. A personal
release key is a later step.

## Install on the phone

1. Download `lotse-<version>.apk`.
2. Open it. Android asks to allow installs from this source (the browser or Claude); allow it.
3. On first start, allow:
   - precise location;
   - notifications;
   - «работа в фоне без ограничений» (Settings → Телефон).
