// Data layer: every time, line and platform comes from Lotse Core, the local MCP server
// installed in Claude Desktop, reached through the page's `mcp` capability as `host:Lotse`.

import type { MotisItinerary } from "../../core/src/transitous.js";
import type { Category } from "../../core/src/modes.js";

export const SERVER = "host:Lotse";
export const NEED_CORE = "0.3.0";

export interface McpLike {
  callTool(server: string, tool: string, input?: unknown, options?: unknown): Promise<{ payload?: unknown; content?: { type: string; text?: string }[] }>;
}

export type LotseErrorKind = "no_host" | "not_allowed" | "old_core" | "tool" | "busy" | "other";

export class LotseError extends Error {
  constructor(
    public kind: LotseErrorKind,
    message: string,
  ) {
    super(message);
  }
}

export interface TimeInfo {
  planned?: string;
  expected?: string;
  delay_min?: number;
}

export interface MappedLeg {
  mode: string;
  line?: string;
  headsign?: string;
  from: string;
  to: string;
  from_platform?: string;
  minutes?: number;
  meters?: number;
  departure?: TimeInfo;
  arrival?: TimeInfo;
  realtime?: boolean;
  cancelled?: boolean;
  alerts?: string[];
}

export interface MappedOption {
  depart: string;
  arrive: string;
  duration_min: number;
  changes: number;
  realtime_coverage: string;
  tightest_transfer_min?: number;
  transfers?: { at: string; slack_min: number }[];
  legs: MappedLeg[];
  /** Lotse's estimate how surely this works out (Core ≥ 0.5 / phone app). */
  reliability?: { level: "high" | "medium" | "low"; p_all: number; risk_min: number; reasons: string[] };
}

export interface PlanPlace {
  understood_as: string;
  alternatives?: string[];
  lat?: number;
  lon?: number;
}

export interface PlanResult {
  from: PlanPlace;
  to: PlanPlace;
  searched_for: string;
  transport_filter?: string;
  walk_only_min?: number;
  options: MappedOption[];
  note?: string;
  /** The first option leaves later than the router first offered and arrives just as early. */
  later_start?: boolean;
  /** The fastest on paper is risky, so a surer one comes first — and why. */
  safer_note?: string;
  raw_itineraries?: MotisItinerary[];
  source: string;
  fetched_at: string;
}

export interface TripStatus {
  line?: string;
  headsign?: string;
  cancelled?: boolean;
  checked_at: string;
  raw_trip: MotisItinerary;
  source: string;
}

export interface PlanInput {
  from: string;
  to: string;
  time?: string;
  arrive_by?: boolean;
  walking_speed_kmh?: number;
  transfer_buffer_min?: number;
  step_free?: boolean;
  only?: Category[];
  except?: Category[];
}

/** Copy for each way a call can fail — each says what fixes it. */
export const ERROR_COPY: Record<LotseErrorKind, string> = {
  no_host:
    "Lotse Core не отвечает. Откройте Lotse Desktop из приложения Claude на компьютере, где установлено расширение Lotse (Настройки → Расширения), и проверьте, что оно включено.",
  not_allowed: "Нет разрешения обращаться к Lotse Core. Разрешите доступ к «Lotse» в окне Claude и попробуйте ещё раз.",
  old_core: `Расширение Lotse устарело — нужна версия ${NEED_CORE} или новее. Установите новый файл lotse.mcpb в Claude Desktop.`,
  tool: "Lotse Core ответил ошибкой.",
  busy: "Источник данных сейчас не отвечает. Попробуйте через минуту.",
  other: "Что-то пошло не так при обращении к Lotse Core.",
};

function errorText(e: any): string | undefined {
  const r = e?.result;
  const t = r?.content?.find?.((c: any) => c?.type === "text")?.text;
  return typeof t === "string" ? t : typeof e?.message === "string" ? e.message : undefined;
}

export class Lotse {
  constructor(private mcp: McpLike | null) {}

  get connected(): boolean {
    return !!this.mcp;
  }

  async call<T>(tool: string, input: Record<string, unknown> = {}, retry = true): Promise<T> {
    if (!this.mcp) throw new LotseError("no_host", ERROR_COPY.no_host);
    try {
      const r = await this.mcp.callTool(SERVER, tool, input, { cache: false });
      const p = r.payload;
      if (p && typeof p === "object") return p as T;
      if (typeof p === "string") {
        try {
          return JSON.parse(p) as T;
        } catch {
          throw new LotseError("tool", p);
        }
      }
      throw new LotseError("other", ERROR_COPY.other);
    } catch (e: any) {
      if (e instanceof LotseError) throw e;
      switch (e?.code) {
        case "server_not_connected":
        case "not_granted":
        case "capability_disabled":
        case "capability_removed":
          throw new LotseError("no_host", ERROR_COPY.no_host);
        case "not_in_manifest":
        case "approval_required":
        case "cancelled":
        case "blocked_by_policy":
          throw new LotseError("not_allowed", ERROR_COPY.not_allowed);
        case "tool_error":
          throw new LotseError("tool", errorText(e) ?? ERROR_COPY.tool);
        case "server_unavailable":
        case "rate_limited":
        case "upstream_error":
          if (retry && e?.retryable) {
            await new Promise((res) => setTimeout(res, Math.min(e.retryAfterMs ?? 1500, 5000) + Math.random() * 500));
            return this.call<T>(tool, input, false);
          }
          throw new LotseError("busy", ERROR_COPY.busy);
        default:
          throw new LotseError("other", errorText(e) ?? ERROR_COPY.other);
      }
    }
  }

  /** Route with the raw MOTIS itineraries the trip watch needs. */
  async plan(p: PlanInput): Promise<PlanResult & { raw_itineraries: MotisItinerary[] }> {
    const res = await this.call<PlanResult>("plan_trip", { ...stripUndefined(p), raw: true, max_results: 3 });
    if (!res.raw_itineraries) throw new LotseError("old_core", ERROR_COPY.old_core);
    return res as PlanResult & { raw_itineraries: MotisItinerary[] };
  }

  async trip(tripId: string): Promise<TripStatus> {
    try {
      return await this.call<TripStatus>("trip_status", { trip_id: tripId });
    } catch (e) {
      // An older Core has no trip_status: the call is outside what it offers.
      if (e instanceof LotseError && e.kind === "tool" && /trip_status|not found|unknown tool/i.test(e.message)) throw new LotseError("old_core", ERROR_COPY.old_core);
      throw e;
    }
  }

  about(): Promise<{ version: string; settings: Record<string, unknown> }> {
    return this.call("lotse_about");
  }

  findPlace(query: string): Promise<{ results: { name: string; type?: string; city?: string; address?: string; lat: number; lon: number; id?: string }[] }> {
    return this.call("find_place", { query });
  }
}

function stripUndefined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && !(Array.isArray(v) && !v.length))) as Partial<T>;
}

/** "0.2.0" < "0.3.0" */
export function olderThan(v: string | undefined, need = NEED_CORE): boolean {
  if (!v) return true;
  const a = v.split(".").map(Number);
  const b = need.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) < (b[i] ?? 0);
  }
  return false;
}
