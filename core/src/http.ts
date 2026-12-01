// Small fetch wrapper: timeout, User-Agent, readable errors, tiny TTL cache.

export class HttpError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly url: string,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export interface RequestOptions {
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

let fetchImpl: FetchLike = (input, init) => fetch(input, init);

/** Tests replace the network with canned responses. */
export function setFetch(impl: FetchLike): void {
  fetchImpl = impl;
}

export async function requestJson<T>(url: string, userAgent: string, opts: RequestOptions = {}): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 15000);
  const headers: Record<string, string> = {
    "User-Agent": userAgent,
    Accept: "application/json",
    ...opts.headers,
  };
  let body: string | undefined;
  if (opts.body !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(opts.body);
  }
  let res: Response;
  try {
    res = await fetchImpl(url, { method: opts.method ?? "GET", headers, body, signal: controller.signal });
  } catch (err) {
    const reason = (err as Error).name === "AbortError" ? "timeout" : (err as Error).message;
    throw new HttpError(`network error (${reason})`, 0, redact(url));
  } finally {
    clearTimeout(timer);
  }
  const text = await res.text();
  if (!res.ok) {
    throw new HttpError(`HTTP ${res.status}: ${text.slice(0, 200)}`, res.status, redact(url));
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new HttpError(`invalid JSON: ${text.slice(0, 120)}`, res.status, redact(url));
  }
}

/** Raw bytes (map tiles, fonts, sprites) with their content type. */
export async function requestBytes(url: string, userAgent: string, timeoutMs = 20000): Promise<{ bytes: Uint8Array; contentType: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetchImpl(url, { headers: { "User-Agent": userAgent }, signal: controller.signal });
  } catch (err) {
    const reason = (err as Error).name === "AbortError" ? "timeout" : (err as Error).message;
    throw new HttpError(`network error (${reason})`, 0, redact(url));
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) throw new HttpError(`HTTP ${res.status}`, res.status, redact(url));
  return { bytes: new Uint8Array(await res.arrayBuffer()), contentType: res.headers.get("content-type") ?? "application/octet-stream" };
}

function redact(url: string): string {
  return url.replace(/(api[-_]?key|client[-_]?id)=[^&]+/gi, "$1=***");
}

export class TtlCache<V> {
  private store = new Map<string, { value: V; expires: number }>();
  constructor(
    private readonly ttlMs: number,
    private readonly maxEntries = 200,
  ) {}
  get(key: string): V | undefined {
    const hit = this.store.get(key);
    if (!hit) return undefined;
    if (hit.expires < Date.now()) {
      this.store.delete(key);
      return undefined;
    }
    return hit.value;
  }
  set(key: string, value: V): void {
    if (this.store.size >= this.maxEntries) {
      const oldest = this.store.keys().next().value;
      if (oldest !== undefined) this.store.delete(oldest);
    }
    this.store.set(key, { value, expires: Date.now() + this.ttlMs });
  }
}
