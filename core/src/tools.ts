// MCP tool definitions. Every answer carries its source and the moment it was fetched,
// so Claude can say "по данным …, обновлено …" and never has to invent a time or a platform.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { planTrip, tripStatus } from "./api.js";
import { z } from "zod";
import { REPO_URL, VERSION, type Config } from "./config.js";
import { DB_ATTRIBUTION, fetchDepartureBoard, fetchFacilities, fetchStationFacilities, mapBoard, mapFacilities, MissingKeysError, requireDbKeys } from "./db.js";
import { HttpError } from "./http.js";
import { resolvePlace } from "./places.js";
import { clock, parseUserTime } from "./time.js";
import { fetchMapResource } from "./map.js";
import { describeMatch, mapStopTime, Transitous, TRANSITOUS_ATTRIBUTION } from "./transitous.js";
import { CATEGORY_ORDER, describeFilter, modesFor, type Category } from "./modes.js";

export const INSTRUCTIONS = `Lotse — помощник по общественному транспорту в Германии (пилот: Лейпциг).
Правила ответа:
- Время, линии, пути и задержки бери только из инструментов Lotse. Нет данных — так и скажи.
- В конце ответа укажи источник и время обновления из поля "source"/"fetched_at".
- Время в ответах — по Берлину. "delay_min" > 0 — опоздание в минутах.
- "tightest_transfer_min" — запас на самой короткой пересадке. Меньше 3 минут — предупреди о риске.
- "realtime_coverage": "schedule_only" значит, что данных реального времени нет: только расписание.
- Для поездов DB (пути, смена пути, отмены, сообщения) используй station_board; для трамваев и автобусов — departures.
- Просят «только трамваи», «без автобусов» — передай only/except (train, sbahn, tram, bus, subway).
- Если место распознано неоднозначно (есть "alternatives"), назови, что выбрано, и предложи уточнить.`;

type Json = Record<string, unknown>;

function ok(data: Json, source: string) {
  const payload = { ...data, source, fetched_at: clock(new Date().toISOString()) };
  return { content: [{ type: "text" as const, text: JSON.stringify(payload, null, 1) }] };
}

function fail(err: unknown) {
  let text: string;
  if (err instanceof MissingKeysError) text = err.message;
  else if (err instanceof HttpError) {
    text =
      err.status === 401 || err.status === 403
        ? "DB API отклонил ключи (401/403). Проверьте Client ID и API Key в настройках расширения Lotse и подписку приложения на API."
        : err.status === 429
          ? "Слишком много запросов к API (429). Подождите минуту."
          : `Источник данных не ответил: ${err.message}`;
  } else text = (err as Error)?.message ?? String(err);
  return { content: [{ type: "text" as const, text }], isError: true };
}

const placeText = z.string().min(1).describe("Адрес, остановка или вокзал (как сказал человек), координаты «lat,lon» или stop id из find_place");
const categoryList = z
  .array(z.enum(CATEGORY_ORDER as [Category, ...Category[]]))
  .optional();
const onlyArg = categoryList.describe("Только эти виды транспорта: train (ICE/IC/RE/RB), sbahn (S-Bahn), tram, bus, subway (U-Bahn)");
const exceptArg = categoryList.describe("Без этих видов транспорта (те же значения)");

const timeText = z
  .string()
  .optional()
  .describe("Время: ISO 8601 с часовым поясом (лучше) или «ЧЧ:ММ» на сегодня по Берлину. Пусто — сейчас.");

export function createServer(cfg: Config): McpServer {
  const server = new McpServer({ name: "lotse", version: VERSION, title: "Lotse" }, { instructions: INSTRUCTIONS });
  const tr = new Transitous(cfg);
  const readOnly = { readOnlyHint: true, openWorldHint: true } as const;

  server.registerTool(
    "find_place",
    {
      title: "Найти место или остановку",
      description: "Ищет адреса, остановки и вокзалы (с уклоном к Лейпцигу). Возвращает варианты с id и координатами.",
      inputSchema: { query: z.string().min(1).describe("Что искать"), stops_only: z.boolean().optional().describe("Только остановки и вокзалы") },
      annotations: readOnly,
    },
    async ({ query, stops_only }) => {
      try {
        const res = await tr.geocode(query, { stopsOnly: stops_only, limit: 6 });
        return ok({ query, results: res.map(describeMatch) }, TRANSITOUS_ATTRIBUTION);
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "plan_trip",
    {
      title: "Построить маршрут",
      description:
        "Маршрут общественным транспортом по Германии с данными реального времени: время отправления/прибытия, линии, пути, опоздания, запас на пересадках. Учитывает скорость ходьбы человека.",
      inputSchema: {
        from: placeText,
        to: placeText,
        time: timeText,
        arrive_by: z.boolean().optional().describe("true — нужно прибыть к указанному времени"),
        walking_speed_kmh: z.number().min(2).max(9).optional().describe(`Скорость ходьбы, км/ч (по умолчанию из настроек: ${cfg.walkingSpeedKmh})`),
        transfer_buffer_min: z.number().min(0).max(15).optional().describe("Доп. минуты на каждую пересадку"),
        step_free: z.boolean().optional().describe("Без лестниц (лифты, пандусы)"),
        max_results: z.number().int().min(1).max(6).optional().describe("Сколько вариантов (по умолчанию 3)"),
        only: onlyArg,
        except: exceptArg,
        raw: z.boolean().optional().describe("Только для приложения Lotse Desktop: добавить исходные маршруты MOTIS (raw_itineraries) для слежения. В чате не нужно."),
      },
      annotations: readOnly,
    },
    async (a) => {
      try {
        return ok(await planTrip(tr, cfg, a), TRANSITOUS_ATTRIBUTION);
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "trip_status",
    {
      title: "Где сейчас транспорт",
      description:
        "Живое состояние одного рейса (трамвай, автобус, поезд) по trip id из plan_trip или departures: время на каждой остановке с опозданием, отмена, путь. Для слежения за поездкой.",
      inputSchema: { trip_id: z.string().min(1).describe("tripId рейса (из raw_itineraries или departures)") },
      annotations: readOnly,
    },
    async ({ trip_id }) => {
      try {
        return ok(await tripStatus(tr, trip_id), TRANSITOUS_ATTRIBUTION);
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "reverse_geocode",
    {
      title: "Что за место",
      description: "Ближайшие адреса, места и остановки к точке (широта, долгота). Например, чтобы назвать точку, выбранную на карте.",
      inputSchema: { lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180) },
      annotations: readOnly,
    },
    async ({ lat, lon }) => {
      try {
        const res = await tr.reverseGeocode(lat, lon);
        return ok({ results: res.slice(0, 5).map(describeMatch) }, TRANSITOUS_ATTRIBUTION);
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "map_fetch",
    {
      title: "Данные карты",
      description: "Только для карты Lotse Desktop: стиль, тайлы, шрифты и значки OpenFreeMap по адресу https://tiles.openfreemap.org/… В чате не нужно.",
      inputSchema: { url: z.string().url().max(500) },
      annotations: readOnly,
    },
    async ({ url }) => {
      try {
        const r = await fetchMapResource(url, cfg.userAgent);
        return { content: [{ type: "text" as const, text: JSON.stringify(r) }] };
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "departures",
    {
      title: "Ближайшие отправления",
      description: "Табло отправлений с любой остановки (трамваи, автобусы, S-Bahn, поезда) с опозданиями в реальном времени.",
      inputSchema: {
        stop: placeText,
        time: timeText,
        count: z.number().int().min(1).max(30).optional().describe("Сколько отправлений (по умолчанию 10)"),
        only: onlyArg,
        except: exceptArg,
      },
      annotations: readOnly,
    },
    async (a) => {
      try {
        const place = await resolvePlace(tr, a.stop, { stopsOnly: true });
        const res = await tr.stopTimes({
          stopId: place.stopId,
          center: place.lat !== undefined ? `${place.lat},${place.lon}` : undefined,
          time: parseUserTime(a.time),
          n: a.count ?? 10,
          modes: modesFor(a.only, a.except),
        });
        const now = new Date();
        return ok(
          { stop: place.label, alternatives: place.alternatives, transport_filter: describeFilter(a.only, a.except), departures: res.stopTimes.map((s) => mapStopTime(s, now)) },
          TRANSITOUS_ATTRIBUTION,
        );
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "station_board",
    {
      title: "Табло вокзала DB",
      description:
        "Официальное табло отправлений поездов DB (ICE/IC/RE/RB/S-Bahn): пути и смена пути, отмены, доп. поезда, сообщения о сбоях. Только железная дорога. Нужны ключи DB API.",
      inputSchema: {
        station: z.string().min(1).describe("Вокзал: название («Leipzig Hbf») или EVA-номер (7 цифр, 80xxxxx)"),
        time: timeText,
        minutes: z.number().int().min(10).max(180).optional().describe("Окно в минутах (по умолчанию 60)"),
      },
      annotations: readOnly,
    },
    async (a) => {
      try {
        requireDbKeys(cfg);
        let eva: string | undefined;
        let label = a.station;
        if (/^80\d{5}$/.test(a.station.trim())) eva = a.station.trim();
        else {
          const p = await resolvePlace(tr, a.station, { stopsOnly: true });
          eva = p.eva;
          label = p.label;
        }
        if (!eva) return fail(new Error(`«${label}» — не вокзал DB (нет EVA-номера). Для трамваев и автобусов используйте departures.`));
        const start = parseUserTime(a.time) ?? new Date();
        const res = await fetchDepartureBoard(cfg, eva, start, a.minutes ?? 60);
        return ok({ eva, ...mapBoard(res) }, DB_ATTRIBUTION);
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "elevators",
    {
      title: "Лифты и эскалаторы",
      description: "Работают ли лифты и эскалаторы на вокзале DB сейчас (данные FaSta). Нужны ключи DB API.",
      inputSchema: {
        station: z.string().min(1).describe("Вокзал: название или номер станции StaDa (до 5 цифр)"),
      },
      annotations: readOnly,
    },
    async (a) => {
      try {
        requireDbKeys(cfg);
        const s = a.station.trim();
        if (/^\d{1,5}$/.test(s)) {
          const res = await fetchStationFacilities(cfg, s);
          return ok({ station: res.name, ...mapFacilities(res.facilities ?? []) }, DB_ATTRIBUTION);
        }
        const p = await resolvePlace(tr, s, { stopsOnly: true });
        if (p.lat === undefined || p.lon === undefined) return fail(new Error(`Не нашёл координаты для «${s}».`));
        const list = await fetchFacilities(cfg, { lat: p.lat, lon: p.lon });
        return ok(
          { station: p.label, note: list.length ? undefined : "В радиусе ~450 м нет лифтов и эскалаторов DB (или вокзал не DB).", ...mapFacilities(list) },
          DB_ATTRIBUTION,
        );
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "lotse_about",
    {
      title: "О Lotse",
      description: "Версия Lotse, настройки (без секретов), источники данных и их условия.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () =>
      ok(
        {
          version: VERSION,
          repository: REPO_URL,
          settings: {
            walking_speed_kmh: cfg.walkingSpeedKmh,
            transfer_buffer_min: cfg.transferBufferMin,
            db_keys: cfg.dbClientId && cfg.dbApiKey ? "заданы" : "не заданы (station_board и elevators недоступны)",
          },
          sources: [
            "Transitous — маршруты и реальное время, некоммерческое использование: https://transitous.org/sources/",
            "DB OpenBoards и FaSta — DB API Marketplace, CC BY 4.0",
          ],
        },
        "Lotse",
      ),
  );

  return server;
}
