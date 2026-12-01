// Profile, the running trip and the trip journal. Kept in the artifact's own database
// (readable and writable by the owner only), with a local copy so a window reload — for example
// switching to the mini window — comes back instantly.

import type { SavedPlace } from "./query.js";
import type { JournalEntry, Trip } from "./trip.js";

export interface Profile {
  walkKmh: number;
  luggage: boolean;
  transferBuffer: number;
  stepFree: boolean;
  notifyLeadMin: number;
  alightLead: number;
  speak: boolean;
  places: SavedPlace[];
}

export const DEFAULT_PROFILE: Profile = {
  walkKmh: 5,
  luggage: false,
  transferBuffer: 0,
  stepFree: false,
  notifyLeadMin: 5,
  alightLead: 3,
  speak: false,
  places: [],
};

/** Walking speed the router gets: with luggage a fifth slower. */
export function effectiveKmh(p: Profile): number {
  return Math.round((p.luggage ? p.walkKmh * 0.8 : p.walkKmh) * 10) / 10;
}

export interface Store {
  readonly kind: "db" | "local" | "memory";
  loadProfile(): Promise<Profile>;
  saveProfile(p: Profile): Promise<void>;
  loadTrip(): Promise<Trip | null>;
  saveTrip(t: Trip | null): Promise<void>;
  addJournal(e: JournalEntry): Promise<void>;
  setOutcome(id: string, outcome: "ok" | "miss"): Promise<void>;
  journal(): Promise<JournalEntry[]>;
}

const LS = {
  get<T>(k: string): T | undefined {
    try {
      const v = localStorage.getItem(`lotse.${k}`);
      return v ? (JSON.parse(v) as T) : undefined;
    } catch {
      return undefined;
    }
  },
  set(k: string, v: unknown) {
    try {
      if (v === null || v === undefined) localStorage.removeItem(`lotse.${k}`);
      else localStorage.setItem(`lotse.${k}`, JSON.stringify(v));
    } catch {
      /* private mode or full: the database copy is the real one */
    }
  },
};

/** One write at a time per document, as the database asks. */
function serial() {
  let chain: Promise<unknown> = Promise.resolve();
  return <T>(fn: () => Promise<T>): Promise<T> => {
    const next = chain.then(fn, fn);
    chain = next.catch(() => undefined);
    return next;
  };
}

type DbDoc = { get(): Promise<{ exists: boolean; data(): any }>; set(d: Record<string, unknown>): Promise<void>; update(d: Record<string, unknown>): Promise<void>; delete(): Promise<void> };
type Db = {
  doc(path: string): DbDoc;
  collection(path: string): { orderBy(f: string, d?: "asc" | "desc"): { limit(n: number): { get(): Promise<{ docs: { data(): any }[] }> } } };
};

export function makeStore(db: Db | null): Store {
  const mem: { profile?: Profile; trip?: Trip | null; journal: JournalEntry[] } = { journal: [] };
  const q = { profile: serial(), trip: serial(), journal: serial() };
  const withTimeout = <T>(p: Promise<T>, ms = 8000) => Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error("timeout")), ms))]);

  return {
    kind: db ? "db" : "local",
    async loadProfile() {
      const local = LS.get<Profile>("profile");
      if (db) {
        try {
          const s = await withTimeout(db.doc("lotse/profile").get());
          if (s.exists) {
            const p = { ...DEFAULT_PROFILE, ...(s.data() as Partial<Profile>) };
            LS.set("profile", p);
            return p;
          }
        } catch {
          /* fall back to the local copy */
        }
      }
      return { ...DEFAULT_PROFILE, ...(local ?? mem.profile ?? {}) };
    },
    async saveProfile(p) {
      mem.profile = p;
      LS.set("profile", p);
      if (db) await q.profile(() => db.doc("lotse/profile").set({ ...p }));
    },
    async loadTrip() {
      const local = LS.get<Trip>("trip");
      if (local) return local;
      if (db) {
        try {
          const s = await withTimeout(db.doc("lotse/trip").get());
          if (s.exists && (s.data() as any)?.trip) return JSON.parse((s.data() as any).trip) as Trip;
        } catch {
          /* no trip */
        }
      }
      return mem.trip ?? null;
    },
    async saveTrip(t) {
      mem.trip = t;
      LS.set("trip", t && JSON.parse(JSON.stringify(t, (k, v) => (k === "legGeometry" ? undefined : v))));
      // The watch keeps its own thinned lines, so the raw geometry is not stored (the database caps a document at 256 KiB).
      const json = t ? JSON.stringify(t, (k, v) => (k === "legGeometry" ? undefined : v)) : "";
      if (db) await q.trip(() => (t ? db.doc("lotse/trip").set({ trip: json, at: Date.now() }) : db.doc("lotse/trip").delete()));
    },
    async addJournal(e) {
      mem.journal = [e, ...mem.journal.filter((x) => x.id !== e.id)];
      const local = LS.get<JournalEntry[]>("journal") ?? [];
      LS.set("journal", [e, ...local.filter((x) => x.id !== e.id)].slice(0, 200));
      if (db) await q.journal(() => db.doc(`journal/${e.id}`).set({ ...e }));
    },
    async setOutcome(id, outcome) {
      mem.journal = mem.journal.map((x) => (x.id === id ? { ...x, outcome } : x));
      LS.set("journal", (LS.get<JournalEntry[]>("journal") ?? []).map((x) => (x.id === id ? { ...x, outcome } : x)));
      if (db) await q.journal(() => db.doc(`journal/${id}`).update({ outcome }));
    },
    async journal() {
      if (db) {
        try {
          const s = await withTimeout(db.collection("journal").orderBy("at", "desc").limit(200).get());
          return s.docs.map((d) => d.data() as JournalEntry);
        } catch {
          /* local copy below */
        }
      }
      return LS.get<JournalEntry[]>("journal") ?? mem.journal;
    },
  };
}

export interface JournalStats {
  trips: number;
  answered: number;
  ok: number;
  avgDelay?: number;
  /** Stage 1 is done after 10 real trips with every signal on time. */
  gate: number;
}

export function stats(list: JournalEntry[]): JournalStats {
  const answered = list.filter((x) => x.outcome);
  const delays = list.map((x) => x.arrDelayMin).filter((x) => Number.isFinite(x));
  return {
    trips: list.length,
    answered: answered.length,
    ok: answered.filter((x) => x.outcome === "ok").length,
    avgDelay: delays.length ? Math.round((delays.reduce((a, b) => a + b, 0) / delays.length) * 10) / 10 : undefined,
    gate: Math.min(10, answered.filter((x) => x.outcome === "ok").length),
  };
}
