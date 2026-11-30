# Lotse

Личный «лоцман» для общественного транспорта в Германии. Пилот — Лейпциг.
Lotse не просто строит маршрут, а показывает, **насколько он надёжен**: опоздания в реальном времени,
запас на каждой пересадке, смену пути, отмены и неработающие лифты.

*A personal, non-commercial transit co-pilot for Germany (pilot city: Leipzig). Open source, MIT.*

## Что есть сейчас (этап 0)

**Lotse Core** — локальный MCP-сервер, который подключается к Claude Desktop как расширение.
После установки можно спросить Claude обычными словами: «Как мне сейчас доехать от Connewitz до Messe?»,
«Что уходит с Hauptbahnhof в ближайшие 15 минут?», «Работают ли лифты на Leipzig Hbf?».

| Инструмент | Что делает | Источник |
|---|---|---|
| `plan_trip` | Маршрут с реальным временем, вашей скоростью ходьбы и запасом на каждой пересадке | Transitous |
| `departures` | Табло любой остановки: трамваи, автобусы, S-Bahn, поезда | Transitous |
| `station_board` | Официальное табло поездов DB: пути, смена пути, отмены, сбои | DB OpenBoards |
| `elevators` | Лифты и эскалаторы на вокзалах DB | DB FaSta |
| `find_place` | Поиск адресов, остановок и вокзалов | Transitous |
| `lotse_about` | Версия, настройки, источники | — |

Установка — в [docs/INSTALL.md](docs/INSTALL.md). Node.js ставить не нужно: он встроен в Claude Desktop.

## Принципы

- **Никаких выдуманных данных.** Время, линии и пути — только из ответов API, с источником и временем обновления.
- **Секреты не в коде.** Ключи DB хранятся в настройках расширения (защищённое хранилище ОС), в репозитории их нет.
- **Личные данные остаются на вашем компьютере.** Адреса и поездки никуда не отправляются, кроме запросов маршрута к Transitous.
- **Бережно к бесплатным API.** User-Agent с контактом, кэш, дневной лимит ниже правил Transitous.

## Разработка

```bash
cd core
npm ci
npm test          # юнит- и MCP-тесты на записанных ответах API
npm run build     # один файл server/index.mjs
npm run pack      # dist/lotse.mcpb для Claude Desktop
```

Структура: `core/src/transitous.ts` (маршруты и табло), `core/src/db.ts` (OpenBoards, FaSta),
`core/src/tools.ts` (MCP-инструменты), `core/src/time.ts` (время по Берлину).

## Дальше

Этап 1 — Lotse Desktop (окно, трей, уведомления), этап 2 — вероятность успеть на пересадку,
этап 3 — Telegram-бот на Cloudflare, этап 4 — путь по вокзалу, этап 5 — Android.

## Данные и лицензии

- Маршруты и реальное время: [Transitous](https://transitous.org) — [источники данных](https://transitous.org/sources/). Некоммерческое использование.
- Табло и лифты DB: [DB API Marketplace](https://developers.deutschebahn.com/db-api-marketplace/apis/) (OpenBoards, FaSta), CC BY 4.0.
- Код: MIT, см. [LICENSE](LICENSE).
