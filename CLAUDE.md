# Lotse — notes for Claude

Personal transit co-pilot for Germany (pilot: Leipzig). Owner and main tester: the repo owner;
Claude writes all code. Talk to the owner in Russian, plain words, short answers.

## Product decisions (keep them)

- **Budget 0 €.** Everything runs on free tiers: Transitous, DB API Marketplace free plans,
  Cloudflare Workers + SQLite Durable Objects, GitHub Actions.
- **Non-commercial, open source (MIT).** Required by Transitous. Every request carries the
  User-Agent `Lotse/<version> (+https://github.com/lotsmanlotse-company/lotse)`.
- **Future audience: ~15 relatives and friends, free of charge** (decided 30.11.2026), once Lotse
  is polished. **Friends' personal data is not stored** (owner's decision): for invited users the
  bot works without memory — routes, departures, boards, lifts, and watching a trip only while it
  lasts (deleted right after). No saved places, patrols, stats or delay records for them. The only
  thing kept is the owner's invite list of chat ids. Saved places, patrols and data collection stay
  owner-only. Today the bot is single-owner (first `/start` claims it) — keep new features easy to
  split into "owner" and "guest without storage".
- **Message style «B — главное сверху»** (chosen 30.11.2026): first the action ("🚶 Выходите через
  9 мин"), then vehicle + time + status dot (🟢 вовремя · 🟡 +1–2 · 🔴 +3 · ⚪️ без данных · ❌ отменён),
  then arrival; details in an expandable quote; boards count down minutes.
- **Alerts explain and calm** (owner, 30.11.2026): bold headline (what happened) → what it means for
  this trip (new leave time, arrival, transfer margin) → 👉 what to do → for a cancelled vehicle or a
  change at risk the bot finds a «План Б» itself and offers «👁 Следить за Планом Б». Never contradict
  between messages (no "успеваете" while a change is at risk).
  Formatters live in `cloud/src/format.ts` — new messages follow the same style.
- **Live location** (1.12.2026): only during a watched trip; points live inside the watch and are
  wiped when sharing stops or the trip ends. GPS guesses («не сели», «проехали») always come with
  Plan B from the current spot and a «✅ Я еду, всё в порядке» undo. Sources: Telegram live location
  and OwnTracks (`POST /owntracks/<owner token>`, `/owntracks` in the bot); points are matched to
  the vehicle's line (`cloud/src/geo.ts`) and to where the vehicle is by live times. OwnTracks points
  outside a watched trip are dropped unread.
- **Map** (1.12.2026): Telegram Mini App at `/app` (code in `cloud/app/`, shared map component
  `cloud/app/map.ts`, server `cloud/src/miniapp.ts`), OpenFreeMap tiles + MapLibre 5.24.1 UMD.
  Tap → «Маршрут сюда» sends the normal route message; «Сохранить» adds a place. Owner-only (initData).
- **Own phone app is the main product** (owner, 1.12.2026): «Lotse» for Android first (`mobile/`,
  Expo + Kotlin module), iPhone later. It vibrates and speaks announcements; music pauses while it
  speaks. It has a precise map and keeps watching with the screen off. The Telegram bot stays as a
  basic companion (no new features unless asked). The phone keeps its data locally; nothing goes to
  a server.
- **Places and map colours** (owner, 1.12.2026): Lotse's own map style (`cloud/app/style.ts`,
  OpenStreetMap via OpenFreeMap) with parks, water and places to go. «Куда сходить» uses
  OpenStreetMap through the Overpass API (`mobile/src/places.ts`); opening hours are parsed, never
  guessed. Open data has no ratings: recommend by open now and distance and say so; paid
  sources (Google) are out (0 €).
- **Fast and reliable, not just fast** (owner, 1.12.2026): routes are ranked by the time you can
  count on (`core/src/rank.ts`): arrival + the cost of missed changes + changes + long waits. Every
  option shows its reliability and why. Stage 2 feeds the analyzer with Lotse's own delay
  statistics.
- **No invented data.** Times, lines, platforms come only from API answers, with source and time.
- **Secrets never in the repo or chat.** Keys live in Claude Desktop extension settings (core)
  and GitHub Secrets → Worker secrets (cloud). The owner enters them; Claude never sees them.
- Be gentle with free APIs: `/plan` well under 720/day; sampling uses `/stoptimes`, max 5 stops.

## Layout

- `core/` — Lotse Core, local MCP server packaged as `.mcpb` for Claude Desktop.
  `npm test`, `npm run build`, `npm run pack`.
- `cloud/` — Telegram bot @lotse_lotsman_bot on Cloudflare (Worker + Durable Object `LotseBot`,
  alarms for watching, patrols and delay sampling; SQLite table `obs`). Reuses `core/src`.
  `npm test`; local end-to-end: `cloud/test/e2e/README.md`.
- `desktop/` — Lotse Desktop (stage 1): a Claude artifact installed as a desktop app
  (https://claude.ai/artifact/NuSdC2EUqe8jAUf2s7Kzap, slug b1626115-3496-4d23-8010-bc184d725d5d).
  Talks to Lotse Core through the `mcp` capability as `host:Lotse` (needs Core ≥ 0.3.0, map ≥ 0.4.0); reuses
  `cloud/src/watch.ts`, `format.ts`, `commands.ts`. `npm test`, `npm run build` → publish
  `dist/index.html` + `dist/app.js` + `dist/maplibre-gl.css` with publish_files (patch); `npx tsx scripts/ui-check.ts`.
  A cloud session cannot add host tools to an existing artifact (only a local session can): adding a
  Core tool to the app means a new artifact (done once on 1.12.2026: old e09c2bd2… now a «moved» page).
  Declared tools: plan_trip, trip_status, departures, station_board, elevators, find_place,
  lotse_about, map_fetch, reverse_geocode.
  Capabilities: mcp (host:Lotse), db (owner-only), sample, tts, dictation, desktop. Docs: `docs/DESKTOP.md`.
- `mobile/` — Lotse for Android (Expo SDK 58, RN 0.88, MapLibre Native 11, package
  `com.lotsmanlotse.lotse`). Logic in `src/engine.ts` (reuses `desktop/src/trip.ts`,
  `cloud/src/watch.ts`, `core/src/api.ts`, `cloud/app/mapdata.ts`). Kotlin module
  `modules/lotse-native` covers voice with audio focus, vibration, the trip foreground service with
  fused GPS and a 15 s heartbeat, and notifications.
  - Commands: `npm test`, `npx tsc --noEmit`, `npx expo export --platform android` (bundle check).
  - The sandbox has no Google Maven, so native builds run only in CI
    (`.github/workflows/mobile.yml`): APK + Android 14 emulator check. Results go to the
    `mobile-ci` branch (`git fetch origin mobile-ci`): APK, screenshots, logcat.
  - Docs: `docs/MOBILE.md`. Use `npx expo install` offline: check versions in
    `node_modules/expo/bundledNativeModules.json` and install with npm.
- `.github/workflows/cloud.yml` deploys on push to main (needs GitHub secrets
  `CLOUDFLARE_API_TOKEN`, `TELEGRAM_BOT_TOKEN`, `DB_CLIENT_ID`, `DB_API_KEY`).
- Plan document (Claude Doc): https://claude.ai/artifact/4v2xAm2WnkkDDZnMWceHWz

## Roadmap status (1.12.2026)

Stage 0 (Core) done · Stage 3 (Telegram bot) done early, plus places, morning patrol,
delay collection, live location · Stage 1 (Lotse Desktop) built 1.12.2026, closes after 10 real
trips with all signals on time (owner tests) · next: stage 2 (probabilities, ~3–4 weeks of data
from 30.11), stage 4 (stations), stage 5 (Android), then multi-user for friends.
- 1.12.2026: the owner chose the own Android app as the main product; v0.1 built (routes, trip in
  the background, voice + vibration, map with precise position).
- Leave time is one rule everywhere: walk to the first stop + 2 min before the first vehicle
  (`leaveTime` in `cloud/src/format.ts`).
