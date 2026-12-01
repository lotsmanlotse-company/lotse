// Runtime configuration. Values come from environment variables that Claude Desktop
// fills from the extension settings (manifest.json → user_config). Secrets never live in code.

export const VERSION = "0.3.0";
export const REPO_URL = "https://github.com/lotsmanlotse-company/lotse";

export interface Config {
  dbClientId: string | undefined;
  dbApiKey: string | undefined;
  walkingSpeedKmh: number;
  transferBufferMin: number;
  homeBias: { lat: number; lon: number };
  transitousBase: string;
  dbBase: string;
  userAgent: string;
}

function num(value: string | undefined, fallback: number, min: number, max: number): number {
  const n = value === undefined || value.trim() === "" ? NaN : Number(value.replace(",", "."));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function clean(value: string | undefined): string | undefined {
  // Claude Desktop passes the literal placeholder when an optional field is empty.
  if (!value) return undefined;
  const v = value.trim();
  if (v === "" || v.startsWith("${")) return undefined;
  return v;
}

export function loadConfig(env: Record<string, string | undefined> = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {}): Config {
  return {
    dbClientId: clean(env.LOTSE_DB_CLIENT_ID),
    dbApiKey: clean(env.LOTSE_DB_API_KEY),
    walkingSpeedKmh: num(clean(env.LOTSE_WALKING_SPEED_KMH), 5.0, 2, 9),
    transferBufferMin: num(clean(env.LOTSE_TRANSFER_BUFFER_MIN), 0, 0, 15),
    // Leipzig, Markt — only used to bias place search, never sent anywhere else.
    homeBias: { lat: 51.3397, lon: 12.3731 },
    transitousBase: clean(env.LOTSE_TRANSITOUS_BASE) ?? "https://api.transitous.org",
    dbBase: clean(env.LOTSE_DB_BASE) ?? "https://apis.deutschebahn.com/db-api-marketplace/apis",
    userAgent: `Lotse/${VERSION} (+${REPO_URL})`,
  };
}
