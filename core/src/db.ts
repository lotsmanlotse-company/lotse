// Deutsche Bahn APIs from the DB API Marketplace:
//  - OpenBoards v1: departure boards for rail (platforms, platform changes, cancellations, messages)
//  - FaSta v2: live state of elevators and escalators at DB stations
// Both need the user's own Client ID + API key (set in the extension settings).

import type { Config } from "./config.js";
import { requestJson } from "./http.js";
import { clockWithDay, delayMinutes } from "./time.js";

export const DB_ATTRIBUTION = "Deutsche Bahn, DB API Marketplace (CC BY 4.0)";

export class MissingKeysError extends Error {
  constructor() {
    super(
      "Ключи DB API не заданы. Откройте в Claude Desktop: Настройки → Расширения → Lotse → Configure, " +
        "впишите Client ID и API Key приложения «Lotse» из DB API Marketplace.",
    );
    this.name = "MissingKeysError";
  }
}

export function requireDbKeys(cfg: Config): void {
  if (!cfg.dbClientId || !cfg.dbApiKey) throw new MissingKeysError();
}

function dbHeaders(cfg: Config): Record<string, string> {
  requireDbKeys(cfg);
  return { "DB-Client-ID": cfg.dbClientId as string, "DB-Api-Key": cfg.dbApiKey as string };
}

// ---------- OpenBoards ----------

export const RAIL_TYPES = ["HIGH_SPEED_TRAIN", "INTERCITY_TRAIN", "INTER_REGIONAL_TRAIN", "REGIONAL_TRAIN", "CITY_TRAIN"];

interface LocalizedText {
  language: string;
  text: string;
}
interface ObMessageBase {
  messageID: number;
  descriptions: (LocalizedText & { textShort?: string })[];
  code?: string;
  effect?: string;
}
interface ObPlatform {
  name: string;
}
export interface ObDeparture {
  departureId: string;
  evaNumber: string;
  time: string;
  timeSchedule: string;
  timeType: "SCHEDULE" | "PREVIEW" | "REAL" | string;
  cancelled?: boolean;
  additional?: boolean;
  platform?: ObPlatform;
  platformSchedule?: ObPlatform;
  messages?: number[];
  transport: {
    category: string;
    journeyNumber: number;
    label?: string;
    line?: { name: string };
    type: string;
    direction?: { texts?: string[] };
    replacementTransport?: { realType: string };
  };
  journeyInfo: { destination: { evaNumber: string; cancelled?: boolean } };
}
export interface ObResponse {
  departures: ObDeparture[];
  disruptionCommunications?: number[];
  messages?: {
    attributes?: ObMessageBase[];
    disruptions?: ObMessageBase[];
    notes?: ObMessageBase[];
    risCauseCodes?: ObMessageBase[];
    risQualityDeviations?: ObMessageBase[];
  };
  stopPlaces: { evaNumber: string; stada?: string; localizedNames: { language: string; name: string }[] }[];
  stations?: { stada: string; localizedNames: { language: string; name: string }[] }[];
}

export function boardRequest(eva: string, start: Date, minutes: number) {
  return {
    stopPlaceOrStation: { evaNumbers: [eva] },
    timeWindow: { timeStart: start.toISOString(), timeEnd: new Date(start.getTime() + minutes * 60000).toISOString() },
    transportTypes: RAIL_TYPES,
    maxEntriesPerTransportType: 25,
    maxViaStops: 3,
    languages: ["deu"],
    sortBy: "TIME",
  };
}

export async function fetchDepartureBoard(cfg: Config, eva: string, start: Date, minutes: number): Promise<ObResponse> {
  return requestJson<ObResponse>(`${cfg.dbBase}/open-boards/v1/departures`, cfg.userAgent, {
    method: "POST",
    headers: { ...dbHeaders(cfg), Accept: "application/vnd.de.db.ris+json, application/json" },
    body: boardRequest(eva, start, minutes),
  });
}

function pickText(m: ObMessageBase | undefined): string | undefined {
  if (!m) return undefined;
  const d = m.descriptions.find((x) => x.language === "deu") ?? m.descriptions[0];
  const t = (d?.textShort || d?.text || "").trim();
  return t ? (t.length > 220 ? `${t.slice(0, 217)}…` : t) : undefined;
}

export function mapBoard(res: ObResponse, now: Date = new Date()) {
  const names = new Map<string, string>();
  for (const sp of res.stopPlaces ?? []) {
    const n = sp.localizedNames.find((x) => x.language === "deu") ?? sp.localizedNames[0];
    if (n) names.set(sp.evaNumber, n.name);
  }
  const byId = new Map<number, { kind: string; text: string }>();
  const m = res.messages ?? {};
  for (const [kind, list] of [
    ["disruption", m.disruptions],
    ["note", m.notes],
    ["cause", m.risCauseCodes],
    ["quality", m.risQualityDeviations],
    ["attribute", m.attributes],
  ] as const) {
    for (const x of list ?? []) {
      const t = pickText(x);
      if (t) byId.set(x.messageID, { kind, text: t });
    }
  }
  const departures = res.departures.map((d) => {
    const realish = d.timeType !== "SCHEDULE";
    const plat = d.platform?.name;
    const platPlanned = d.platformSchedule?.name;
    const msgs = (d.messages ?? [])
      .map((id) => byId.get(id))
      .filter((x): x is { kind: string; text: string } => !!x && x.kind !== "attribute")
      .map((x) => x.text);
    return {
      time: {
        planned: clockWithDay(d.timeSchedule, now),
        expected: realish ? clockWithDay(d.time, now) : undefined,
        delay_min: realish ? delayMinutes(d.time, d.timeSchedule) : undefined,
        source: d.timeType,
      },
      train: d.transport.line?.name ? `${d.transport.category} ${d.transport.line.name}`.replace(/^(\S+) \1/, "$1") : `${d.transport.category} ${d.transport.journeyNumber}`,
      number: d.transport.journeyNumber,
      type: d.transport.replacementTransport ? `${d.transport.type} (SEV: ${d.transport.replacementTransport.realType})` : d.transport.type,
      destination: names.get(d.journeyInfo.destination.evaNumber) ?? d.transport.direction?.texts?.[0],
      platform: plat,
      platform_changed: plat && platPlanned && plat !== platPlanned ? `${platPlanned} → ${plat}` : undefined,
      cancelled: d.cancelled || undefined,
      extra_train: d.additional || undefined,
      messages: msgs.length ? [...new Set(msgs)].slice(0, 3) : undefined,
    };
  });
  const stationWide = (res.disruptionCommunications ?? []).map((id) => byId.get(id)?.text).filter((x): x is string => !!x);
  const station = res.stations?.[0];
  return {
    // The board covers the whole station group (e.g. Leipzig Hbf + Hbf (tief)); name the group, not one part.
    station: (station?.localizedNames.find((x) => x.language === "deu") ?? station?.localizedNames[0])?.name ?? names.get(res.departures[0]?.evaNumber ?? ""),
    stada: station?.stada ?? res.stopPlaces?.[0]?.stada,
    station_messages: stationWide.length ? [...new Set(stationWide)].slice(0, 5) : undefined,
    departures,
  };
}

// ---------- FaSta ----------

export interface Facility {
  equipmentnumber: number;
  type: "ELEVATOR" | "ESCALATOR";
  state: "ACTIVE" | "INACTIVE" | "UNKNOWN";
  stateExplanation?: string;
  description?: string;
  operationalResumeDate?: string;
  stationnumber: number;
  geocoordX?: number;
  geocoordY?: number;
}

export async function fetchFacilities(cfg: Config, around: { lat: number; lon: number }, radiusM = 450): Promise<Facility[]> {
  const dLat = radiusM / 111_320;
  const dLon = radiusM / (111_320 * Math.cos((around.lat * Math.PI) / 180));
  const area = [around.lon - dLon, around.lat - dLat, around.lon + dLon, around.lat + dLat].map((x) => x.toFixed(5)).join(",");
  const url = `${cfg.dbBase}/fasta/v2/facilities?type=ELEVATOR,ESCALATOR&area=${area}`;
  return requestJson<Facility[]>(url, cfg.userAgent, { headers: dbHeaders(cfg) });
}

export async function fetchStationFacilities(cfg: Config, stada: string): Promise<{ name: string; facilities: Facility[] }> {
  const url = `${cfg.dbBase}/fasta/v2/stations/${encodeURIComponent(stada)}`;
  return requestJson(url, cfg.userAgent, { headers: dbHeaders(cfg) });
}

const STATE_RU: Record<string, string> = { ACTIVE: "работает", INACTIVE: "не работает", UNKNOWN: "нет данных" };
const TYPE_RU: Record<string, string> = { ELEVATOR: "лифт", ESCALATOR: "эскалатор" };

export function mapFacilities(list: Facility[]) {
  const order = { INACTIVE: 0, UNKNOWN: 1, ACTIVE: 2 } as const;
  const sorted = [...list].sort((a, b) => order[a.state] - order[b.state] || a.type.localeCompare(b.type));
  return {
    summary: {
      elevators_total: list.filter((f) => f.type === "ELEVATOR").length,
      elevators_out: list.filter((f) => f.type === "ELEVATOR" && f.state === "INACTIVE").length,
      escalators_total: list.filter((f) => f.type === "ESCALATOR").length,
      escalators_out: list.filter((f) => f.type === "ESCALATOR" && f.state === "INACTIVE").length,
      unknown: list.filter((f) => f.state === "UNKNOWN").length,
    },
    facilities: sorted.map((f) => ({
      type: TYPE_RU[f.type] ?? f.type,
      where: f.description || `#${f.equipmentnumber}`,
      state: STATE_RU[f.state] ?? f.state,
      reason: f.state !== "ACTIVE" ? f.stateExplanation || undefined : undefined,
      back_on: f.operationalResumeDate || undefined,
    })),
  };
}
