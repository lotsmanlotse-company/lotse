// Lotse Desktop — the computer app. Screens: Сейчас (plan), Поездка (watch), Спросить (AI),
// Журнал, Профиль; plus tray, mini window, global shortcut and notifications when installed.

import { icon, leaveTime, short } from "../../cloud/src/format.js";
import { CATEGORIES, type Category } from "../../core/src/modes.js";
import { clock, clockWithDay } from "../../core/src/time.js";
import type { Alert } from "../../cloud/src/watch.js";
import { controllerPrompt, lotseTools, RULES, sampleError, unknownTimes, type Sample } from "./ai.js";
import { ERROR_COPY, Lotse, LotseError, olderThan, type MappedLeg, type MappedOption, type PlanResult } from "./lotse.js";
import { parseQuery, type Query, type SavedPlace } from "./query.js";
import { rich } from "./rich.js";
import { makeShell, SHORTCUT, type Shell } from "./shell.js";
import { DEFAULT_PROFILE, effectiveKmh, makeStore, stats, type Profile, type Store } from "./store.js";
import { alerts, arrival, due, findPlanB, handoffLink, journalEntry, leaveAt, newTrip, phase, plain, refresh, switchTo, type Trip } from "./trip.js";
import { ago, countdown, delayClass, delayText, minutesUntil } from "./fmt.js";
import { MAP_CORE, MapView } from "./mapview.js";
import { mapLegs } from "../../cloud/src/watch.js";
import type { MotisItinerary } from "../../core/src/transitous.js";


// ---------- tiny DOM helper: text always goes in as text ----------

type Kid = Node | string | number | null | undefined | false;
function h(tag: string, attrs: Record<string, unknown> = {}, ...kids: Kid[]): HTMLElement {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") el.className = String(v);
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v as EventListener);
    else if (k === "text") el.textContent = String(v);
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of kids) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}
const $ = (id: string) => document.getElementById(id)!;
function fill(el: HTMLElement, ...kids: Kid[]) {
  el.replaceChildren(...(kids.filter((k) => k !== null && k !== undefined && k !== false) as (Node | string)[]).map((k) => (k instanceof Node ? k : String(k))));
}

// ---------- state ----------

interface Check {
  text: string;
  warn?: string;
  busy?: boolean;
}
interface ChatMsg {
  role: "me" | "ai";
  content: string;
  warn?: string;
  src?: string;
}
type Last = { q: Query; res: PlanResult & { raw_itineraries: MotisItinerary[] }; at: number };

const S = {
  lotse: new Lotse(null),
  store: makeStore(null) as Store,
  shell: null as Shell | null,
  profile: { ...DEFAULT_PROFILE } as Profile,
  trip: null as Trip | null,
  last: null as Last | null,
  searching: false,
  searchError: "",
  filter: [] as Category[],
  sample: null as Sample | null,
  sampleTools: false,
  tts: null as any,
  dictation: null as any,
  core: { state: "checking" as "checking" | "ok" | "old" | "none", version: "", dbKeys: "" },
  checks: new Map<number, Check>(),
  chat: [] as ChatMsg[],
  askCtl: null as AbortController | null,
  refreshing: false,
  replaceAsk: -1,
  stopAsk: 0,
  perms: {} as Record<string, string>,
  booted: false,
};

const VIEWS = ["now", "trip", "map", "ask", "journal", "profile"] as const;
type View = (typeof VIEWS)[number];

function view(): View {
  const v = location.hash.replace("#", "") as View;
  return VIEWS.includes(v) ? v : S.trip ? "trip" : "now";
}

function show() {
  const v = view();
  document.querySelectorAll<HTMLElement>("section[data-view]").forEach((s) => s.classList.toggle("on", s.dataset.view === v));
  document.querySelectorAll<HTMLElement>("nav a").forEach((a) => (a.dataset.nav === v ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current")));
  if (v === "journal") renderJournal();
  if (v === "profile") renderProfile();
  if (v === "map") mapView.open();
}

// ---------- Карта ----------

const mapView = new MapView($("mapbox"), $("mappanel"), {
  get lotse() {
    return S.lotse;
  },
  places: () => S.profile.places,
  tripLegs: (now) => (S.trip ? mapLegs(S.trip.watch, now) : undefined),
  tripTitle: () => S.trip?.meta.title,
  routeTo: (to) => {
    const saved = S.profile.places.find((p) => p.key === to.value);
    const dest = saved ? { value: `${saved.lat.toFixed(6)},${saved.lon.toFixed(6)}`, label: saved.key } : to;
    const home = S.profile.places.find((p) => p.key === "дом" && p.key !== saved?.key);
    location.hash = "#now";
    if (!home) {
      S.last = null;
      S.searchError = `Откуда едем в «${dest.label}»? Сохраните «дом» в профиле или напишите «откуда → ${dest.value}».`;
      ($("q") as HTMLInputElement).value = `… → ${dest.value}`;
      return renderResults();
    }
    ($("q") as HTMLInputElement).value = `дом → ${dest.label}`;
    runQuery({ from: `${home.lat.toFixed(6)},${home.lon.toFixed(6)}`, fromLabel: "дом", to: dest.value, toLabel: dest.label });
  },
  savePlace: async (p) => {
    S.profile.places = [...S.profile.places.filter((x) => x.key !== p.key), p];
    await S.store.saveProfile(S.profile);
    renderChips();
    alertNote(`Сохранено место «${p.key}».`);
  },
  deletePlace: async (key) => {
    S.profile.places = S.profile.places.filter((x) => x.key !== key);
    await S.store.saveProfile(S.profile);
    renderChips();
  },
  startOption: (i) => startTrip(i),
  note: (text) => alertNote(text),
  core: () => ({ state: S.core.state, version: S.core.version }),
  recheck: () => checkCore(),
});

// ---------- banners ----------

function renderBanners() {
  const out: HTMLElement[] = [];
  if (S.core.state === "none")
    out.push(h("div", { class: "banner", role: "alert" }, h("p", { text: ERROR_COPY.no_host }), h("button", { class: "btn small", type: "button", onclick: checkCore }, "Проверить снова")));
  if (S.core.state === "ok" && olderThan(S.core.version, MAP_CORE))
    out.push(h("div", { class: "banner" }, h("p", { text: `Для карты обновите расширение Lotse до ${MAP_CORE} (сейчас ${S.core.version}): файл lotse.mcpb → Claude → Настройки → Расширения → «Установить расширение», затем перезапустите Claude.` })));
  if (S.core.state === "old") out.push(h("div", { class: "banner", role: "alert" }, h("p", { text: `${ERROR_COPY.old_core} Сейчас установлена ${S.core.version}.` })));
  const p = S.perms;
  const ask = ["notifications", "menu-bar", "shortcuts"].filter((k) => p[k] === "prompt");
  if (S.shell?.installed && ask.length)
    out.push(
      h(
        "div",
        { class: "banner" },
        h("p", { text: "Разрешите уведомления, значок в трее с минутами до выхода и горячую клавишу Ctrl+Shift+L — тогда Lotse напомнит, даже если окно свёрнуто." }),
        h("button", { class: "btn small primary", type: "button", onclick: allowDesktop }, "Разрешить"),
      ),
    );
  fill($("banners"), ...out);
}

async function install() {
  const r = await S.shell?.install();
  if (r === "cancelled" || r === "failed" || r === "unavailable") alertNote(r === "cancelled" ? "Установка отменена." : "Установить не получилось — откройте Lotse Desktop в приложении Claude на компьютере.");
}

function alertNote(text: string) {
  const b = h("div", { class: "banner", role: "status" }, h("p", { text }));
  $("banners").prepend(b);
  setTimeout(() => b.remove(), 6000);
}

async function checkCore() {
  S.core.state = "checking";
  renderCoreChip();
  try {
    const a = await S.lotse.about();
    S.core.version = a.version;
    S.core.dbKeys = String((a.settings as any)?.db_keys ?? "");
    S.core.state = olderThan(a.version) ? "old" : "ok";
  } catch (e) {
    S.core.state = e instanceof LotseError && e.kind !== "no_host" ? "ok" : "none";
  }
  renderCoreChip();
  renderBanners();
  if (view() === "map") mapView.open();
}

function renderCoreChip() {
  const led = S.core.state === "ok" ? "ok" : S.core.state === "checking" ? "" : S.core.state === "old" ? "warn" : "bad";
  const text = S.core.state === "ok" ? `Lotse Core ${S.core.version}` : S.core.state === "checking" ? "Lotse Core…" : S.core.state === "old" ? `Lotse Core ${S.core.version} — обновите` : "Lotse Core не отвечает";
  fill($("core"), h("span", { class: `led ${led}` }), h("span", { text }));
}

// ---------- Сейчас: search and options ----------

function renderChips() {
  fill(
    $("placeChips"),
    ...S.profile.places.filter((p) => p.key !== "дом").map((p) =>
      h("button", { type: "button", onclick: () => go(p.key === "дом" ? "домой" : p.key) }, p.key === "дом" ? "🏠 домой" : p.key === "работа" ? "💼 на работу" : `📍 ${p.key}`),
    ),
  );
  const cats: Category[] = ["train", "sbahn", "tram", "bus"];
  fill(
    $("modeChips"),
    h("button", { type: "button", "aria-pressed": String(!S.filter.length), onclick: () => setFilter([]) }, "Весь транспорт"),
    ...cats.map((c) => h("button", { type: "button", "aria-pressed": String(S.filter.includes(c)), onclick: () => setFilter(S.filter.includes(c) ? S.filter.filter((x) => x !== c) : [...S.filter, c]) }, `${CATEGORIES[c].icon} ${CATEGORIES[c].label}`)),
  );
}

function setFilter(f: Category[]) {
  S.filter = f;
  renderChips();
  if (S.last) search(($("q") as HTMLInputElement).value);
}

function go(text: string) {
  ($("q") as HTMLInputElement).value = text;
  location.hash = "#now";
  search(text);
}

async function search(text: string) {
  const r = parseQuery(text, S.profile.places, new Date());
  S.checks.clear();
  S.replaceAsk = -1;
  if (!r.ok) {
    S.searchError = r.error;
    S.last = null;
    renderResults();
    return;
  }
  await runQuery(r.q);
}

/** Plans a parsed query (from the search box or «Маршрут сюда» on the map) and shows the options. */
async function runQuery(q: Query) {
  S.checks.clear();
  S.replaceAsk = -1;
  if (!q.include?.length && !q.exclude?.length && S.filter.length) q.include = S.filter;
  S.searching = true;
  S.searchError = "";
  renderResults();
  try {
    const res = await S.lotse.plan({
      from: q.from,
      to: q.to,
      time: q.time,
      arrive_by: q.arriveBy,
      walking_speed_kmh: effectiveKmh(S.profile),
      transfer_buffer_min: S.profile.transferBuffer || undefined,
      step_free: S.profile.stepFree || undefined,
      only: q.include,
      except: q.exclude,
    });
    S.last = { q, res, at: Date.now() };
  } catch (e) {
    S.last = null;
    S.searchError = (e as Error).message;
    if (e instanceof LotseError && (e.kind === "no_host" || e.kind === "old_core")) checkCore();
  } finally {
    S.searching = false;
    renderResults();
  }
}

function lineBadge(l: { mode: string; line?: string }) {
  return h("span", { class: "ln" }, `${icon(l.mode)} ${l.line ?? ""}`.trim());
}

function statusEl(delay: number | undefined, cancelled?: boolean) {
  return h("span", { class: `st ${delayClass(delay, cancelled)}` }, delayText(delay, cancelled));
}

function legsLine(legs: MappedLeg[]) {
  const parts: Node[] = [];
  legs.forEach((l) => {
    if (l.mode === "WALK") {
      if ((l.minutes ?? 0) >= 1) parts.push(h("span", { class: "ln walk" }, `🚶 ${l.minutes}`));
    } else {
      if (parts.length) parts.push(h("span", { class: "arrow", "aria-hidden": "true" }, "›"));
      parts.push(lineBadge(l));
    }
  });
  return h("div", { class: "lines" }, ...parts);
}

function riskClass(min: number | undefined) {
  if (min === undefined) return "";
  return min < 3 ? "risk-bad" : min < 5 ? "risk-warn" : "";
}

function optionRow(o: MappedOption, i: number, raw: MotisItinerary | undefined, now: number) {
  const transit = o.legs.filter((l) => l.mode !== "WALK");
  const first = transit[0];
  const leave = raw ? leaveTime(raw) : undefined;
  const leaveMin = leave ? minutesUntil(leave, now) : undefined;
  const walk0 = o.legs[0]?.mode === "WALK" ? o.legs[0].minutes ?? 0 : 0;
  const issues = transit.filter((l) => l !== first && (l.cancelled || (l.departure?.delay_min ?? 0) >= 2));
  const alertsText = [...new Set(transit.flatMap((l) => l.alerts ?? []))];
  const check = S.checks.get(i);
  const replacing = S.replaceAsk === i;
  return h(
    "div",
    { class: "row" },
    h(
      "div",
      { class: "t wide" },
      leave ? clockWithDay(leave, new Date(now)) : o.depart,
      h("small", { text: leaveMin === undefined ? "" : leaveMin <= 0 ? "выходите сейчас" : leaveMin < 60 ? `выход через ${leaveMin} мин` : "выход" }),
    ),
    h(
      "div",
      {},
      legsLine(o.legs),
      first
        ? h(
            "p",
            { class: "detail" },
            first.cancelled ? h("b", { class: "risk-bad" }, `${first.line} отменён`) : h("b", {}, first.departure?.expected ?? first.departure?.planned ?? ""),
            ` с ${short(first.from)}${first.from_platform ? `, ${first.from_platform}` : ""}${walk0 ? ` · ${walk0} мин пешком` : ""} `,
            statusEl(first.departure?.delay_min, first.cancelled),
          )
        : h("p", { class: "detail" }, `Только пешком: ${o.duration_min} мин`),
      ...issues.map((l) => h("p", { class: "detail" }, `${icon(l.mode)} ${l.line}: `, statusEl(l.departure?.delay_min, l.cancelled), ` · ${short(l.from)}`)),
      o.changes > 0
        ? h("p", { class: "detail" }, `${o.changes === 1 ? "1 пересадка" : `${o.changes} пересадки`} · `, h("span", { class: riskClass(o.tightest_transfer_min) }, `запас от ${o.tightest_transfer_min ?? 0} мин${(o.tightest_transfer_min ?? 0) < 3 ? " — впритык" : ""}`))
        : first
          ? h("p", { class: "detail muted" }, "без пересадок")
          : null,
      h("p", { class: "detail" }, "Прибытие ", h("b", {}, o.arrive), ` · ${o.duration_min} мин в пути`),
      o.realtime_coverage === "schedule_only" ? h("p", { class: "detail muted" }, "Данных в реальном времени нет — по расписанию") : null,
      alertsText.length ? h("p", { class: "detail risk-bad" }, `⚠ ${alertsText[0]}`) : null,
      h("p", { class: "detail muted small" }, "Шанс в процентах появится на этапе 2, когда накопится статистика опозданий."),
    ),
    h(
      "div",
      { class: "acts" },
      replacing
        ? h("p", { class: "small", text: "Сейчас я веду другую поездку. Заменить её этой?" })
        : null,
      h("button", { class: "btn primary", type: "button", disabled: !raw || !first, onclick: () => startTrip(i) }, replacing ? "Да, заменить" : "Еду"),
      replacing ? h("button", { class: "btn small", type: "button", onclick: () => ((S.replaceAsk = -1), renderResults()) }, "Нет") : null,
      raw ? h("button", { class: "btn small", type: "button", onclick: () => mapView.showOption(raw, `Выход ${leave ? clockWithDay(leave, new Date(now)) : o.depart} · прибытие ${o.arrive}`, i) }, "На карте") : null,
      S.sample ? h("button", { class: "btn small", type: "button", disabled: check?.busy, onclick: () => checkOption(i) }, "Проверить ИИ") : null,
    ),
    check ? h("div", { class: "ai", id: `ai${i}` }, check.text, check.warn ? h("span", { class: "warn" }, check.warn) : null) : null,
  );
}

function renderResults() {
  const box = $("results");
  if (S.searching) return fill(box, h("p", { class: "empty" }, "Ищу маршруты…"));
  if (S.searchError) return fill(box, h("div", { class: "banner", role: "alert" }, h("p", { text: S.searchError })));
  if (!S.last) {
    const places = S.profile.places.length;
    return fill(
      box,
      h(
        "div",
        { class: "empty" },
        h("p", {}, "Напишите так же, как боту в Telegram: ", h("b", {}, "Messe"), ", ", h("b", {}, "на работу к 9:00"), ", ", h("b", {}, "Hbf → Connewitzer Kreuz завтра в 7:40"), ", ", h("b", {}, "… только трамваи"), "."),
        places ? null : h("p", {}, "Сохраните «дом» в ", h("a", { href: "#profile" }, "профиле"), " — тогда хватит одного «куда»."),
      ),
    );
  }
  const { res, q } = S.last;
  const now = Date.now();
  const from = q.fromLabel !== q.from ? q.fromLabel : short(res.from.understood_as);
  const to = q.toLabel !== q.to ? q.toLabel : short(res.to.understood_as);
  const alts = [res.from, res.to].filter((p) => p.alternatives?.length);
  fill(
    box,
    h("div", { class: "result-head" }, h("b", {}, `${from} → ${to}`), h("span", { class: "muted" }, `${res.searched_for}${res.transport_filter ? ` · ${res.transport_filter}` : ""}`), h("span", { class: "muted small" }, `${res.source} · ${res.fetched_at}`)),
    ...alts.map((p) => h("p", { class: "muted small" }, `Понял как «${p.understood_as}». Если не то, уточните: ${(p.alternatives ?? []).slice(0, 3).join(" · ")}`)),
    res.walk_only_min ? h("p", { class: "detail" }, `🚶 Пешком — ${res.walk_only_min} мин.`) : null,
    res.options.length ? null : h("p", { class: "empty", text: res.note ?? "Маршрутов не найдено." }),
    ...res.options.map((o, i) => optionRow(o, i, res.raw_itineraries[i], now)),
  );
}

async function checkOption(i: number) {
  if (!S.sample || !S.last) return;
  const o = S.last.res.options[i];
  S.checks.set(i, { text: "Думаю…", busy: true });
  renderResults();
  const now = clockWithDay(new Date().toISOString()) ?? "";
  const prompt = controllerPrompt(o, { from: S.last.res.from.understood_as, to: S.last.res.to.understood_as, walkKmh: effectiveKmh(S.profile), now, source: `${S.last.res.source} · ${S.last.res.fetched_at}` });
  try {
    const { text } = await S.sample(prompt, {
      onText: ({ text }: { text: string }) => {
        const node = document.getElementById(`ai${i}`);
        if (node) node.textContent = text;
      },
    });
    const bad = unknownTimes(text, o, now, S.last.res.fetched_at);
    S.checks.set(i, { text, warn: bad.length ? `⚠ В ответе есть время, которого нет в данных: ${bad.join(", ")} — верьте карточке маршрута.` : undefined });
  } catch (e: any) {
    S.checks.set(i, { text: e?.text ?? "", warn: sampleError(e) });
  }
  renderResults();
}

async function startTrip(i: number) {
  if (!S.last) return;
  const now = Date.now();
  if (S.trip && !S.trip.ended && phase(S.trip, now) !== "over" && S.replaceAsk !== i) {
    S.replaceAsk = i;
    renderResults();
    return;
  }
  const { res, q } = S.last;
  const raw = res.raw_itineraries[i];
  const from = q.fromLabel !== q.from ? q.fromLabel : short(res.from.understood_as);
  const to = q.toLabel !== q.to ? q.toLabel : short(res.to.understood_as);
  S.trip = newTrip(
    raw,
    { title: `${from} → ${to}`, fromValue: q.from, fromLabel: from, toValue: q.to, toLabel: to, fromLat: res.from.lat, fromLon: res.from.lon, toLat: res.to.lat, toLon: res.to.lon },
    `t${now.toString(36)}`,
    now,
    S.profile.alightLead,
  );
  S.trip.feed.push({ at: now, kind: "info", html: "👁 <b>Слежу за поездкой.</b> Скажу, когда выходить, и предупрежу, если что-то изменится. Держите Lotse открытым или свёрнутым в трей." });
  S.replaceAsk = -1;
  await S.store.saveTrip(S.trip);
  location.hash = "#trip";
  renderTrip();
  tickRefresh(true);
}

// ---------- Поездка ----------

function signParts(t: Trip, now: number): { k: string; big: string; unit: string; what: (Node | string)[]; mini: string } {
  const p = phase(t, now);
  const first = t.watch.legs[0];
  const lastLeg = t.watch.legs[t.watch.legs.length - 1];
  const leave = leaveAt(t);
  const firstWhat = first
    ? [lineBadge(first), ` ${first.headsign ? `→ ${short(first.headsign)} ` : ""}в `, h("b", {}, clock(first.dep) ?? ""), ` с ${short(first.fromName)}${first.track ? `, путь ${first.track}` : ""} `, statusEl(Math.round((new Date(first.dep).getTime() - new Date(first.schedDep).getTime()) / 60000), first.cancelled)]
    : [];
  const firstMini = first ? `${icon(first.mode)} ${first.line} в ${clock(first.dep)} · ${short(first.fromName)}` : "";
  if (p === "before") {
    const c = countdown(leave - now, leave, now);
    return { k: c.far ? "Выход" : "Выходите через", big: c.text, unit: c.unit, what: [`в `, h("b", {}, clockWithDay(new Date(leave).toISOString(), new Date(now)) ?? ""), " · ", ...firstWhat], mini: firstMini };
  }
  if (p === "go" && first) {
    const dep = new Date(first.dep).getTime();
    const c = countdown(dep - now, dep, now);
    return { k: "Пора идти! До отправления", big: c.text, unit: c.unit, what: firstWhat, mini: firstMini };
  }
  if (p === "riding") {
    const arr = arrival(t);
    const next = t.watch.legs.find((l) => new Date(l.dep).getTime() > now);
    const c = countdown(arr - now, arr, now);
    return {
      k: "Прибытие через",
      big: c.text,
      unit: c.unit,
      what: [`в `, h("b", {}, clock(new Date(arr).toISOString()) ?? ""), next ? ` · пересадка: ` : ` · ${t.meta.toLabel}`, ...(next ? [lineBadge(next), ` в ${clock(next.dep)} с ${short(next.fromName)}`] : [])],
      mini: next ? `пересадка: ${icon(next.mode)} ${next.line} в ${clock(next.dep)}` : `в ${clock(new Date(arr).toISOString())} · ${lastLeg ? short(lastLeg.toName) : ""}`,
    };
  }
  return { k: "Приехали?", big: "✓", unit: "", what: ["Отметьте, как прошла поездка — это данные для будущих прогнозов."], mini: "отметьте, как прошло" };
}

function stripEl(t: Trip, now: number): HTMLElement {
  const w = t.watch;
  const L = leaveAt(t);
  const end = arrival(t);
  const span = Math.max(end - L, 60_000);
  const pct = (x: number) => ((Math.min(Math.max(x, L), end) - L) / span) * 100;
  const segs: HTMLElement[] = [];
  const seg = (a: number, b: number, cls: string, label = "") => {
    if (b - a <= 0) return;
    segs.push(h("div", { class: `seg ${cls}`, style: `left:${pct(a)}%;width:${pct(b) - pct(a)}%`, title: label }, pct(b) - pct(a) > 7 ? label : ""));
  };
  let cursor = L;
  w.legs.forEach((l, i) => {
    const dep = new Date(l.dep).getTime();
    const arr = new Date(l.arr).getTime();
    const walkEnd = cursor + (w.walkBefore[i] ?? 0) * 60_000;
    seg(cursor, Math.min(walkEnd, dep), "walk");
    const slack = i > 0 ? Math.round((dep - new Date(w.legs[i - 1].arr).getTime()) / 60_000) - (w.walkBefore[i] ?? 0) : 9;
    seg(Math.min(walkEnd, dep), dep, `wait${slack < 1 ? " risk" : ""}`, "");
    seg(dep, arr, "ride", `${icon(l.mode)} ${l.line}`);
    cursor = arr;
  });
  seg(cursor, end, "walk");
  const ticks: { at: number; label: string }[] = [{ at: L, label: clock(new Date(L).toISOString()) ?? "" }];
  w.legs.forEach((l) => ticks.push({ at: new Date(l.dep).getTime(), label: clock(l.dep) ?? "" }));
  ticks.push({ at: end, label: clock(new Date(end).toISOString()) ?? "" });
  let lastShown = -100;
  const minGap = Math.max(7, (56 / Math.max(300, $("trip").clientWidth || 900)) * 100);
  const tickEls = ticks
    .map((tk, i) => {
      const x = pct(tk.at);
      const isLast = i === ticks.length - 1;
      if (!isLast && (x - lastShown < minGap || 100 - x < minGap)) return null;
      lastShown = x;
      return h("span", { class: `tick${i === 0 ? " first" : isLast ? " last" : ""}`, style: `left:${x}%` }, tk.label);
    })
    .filter(Boolean) as HTMLElement[];
  const nowEl = h("div", { class: "now", id: "nowMark", style: `left:${pct(now)}%`, hidden: now < L || now > end });
  return h("div", { class: "strip", "aria-label": "Шкала поездки: пешком, ожидание, поездка" }, ...segs, ...tickEls, nowEl);
}

function legsEl(t: Trip, now: number): HTMLElement {
  const w = t.watch;
  const rows: HTMLElement[] = [];
  w.legs.forEach((l, i) => {
    if (i > 0) {
      const prev = w.legs[i - 1];
      const walk = w.walkBefore[i] ?? 0;
      const slack = Math.round((new Date(l.dep).getTime() - new Date(prev.arr).getTime()) / 60_000) - walk;
      rows.push(h("div", { class: "change" }, `Пересадка в ${short(l.fromName)}${walk ? ` · идти ${walk} мин` : ""} · `, h("span", { class: riskClass(slack) }, slack < 1 ? `запаса нет (${slack} мин)` : `запас ${slack} мин`)));
    }
    const delay = Math.round((new Date(l.dep).getTime() - new Date(l.schedDep).getTime()) / 60_000);
    const gone = new Date(l.arr).getTime() < now;
    rows.push(
      h(
        "div",
        { class: `row${gone ? " muted" : ""}` },
        h("div", { class: "t wide" }, clock(l.dep) ?? ""),
        h(
          "div",
          {},
          h("div", { class: "lines" }, lineBadge(l), l.headsign ? h("span", {}, `→ ${short(l.headsign)}`) : null),
          h("p", { class: "detail" }, `с ${short(l.fromName)}${l.track ? `, путь ${l.track}` : ""} `, statusEl(l.cancelled ? undefined : delay, l.cancelled), delay ? h("span", { class: "muted" }, ` по плану ${clock(l.schedDep)}`) : null),
          h("p", { class: "detail" }, `до ${short(l.toName)} · прибытие `, h("b", {}, clock(l.arr) ?? "")),
        ),
      ),
    );
  });
  if ((w.walkAfter ?? 0) > 0) rows.push(h("div", { class: "change" }, `Дальше пешком ${w.walkAfter} мин до цели: ${t.meta.toLabel}`));
  return h("div", { class: "legs" }, ...rows);
}

function feedEl(t: Trip): HTMLElement {
  return h(
    "ul",
    { class: "feed" },
    ...t.feed.map((f, idx) => {
      const acts: HTMLElement[] = [];
      if (f.planB) acts.push(h("button", { class: "btn small primary", type: "button", onclick: () => followPlanB(idx) }, "👁 Вести по Плану Б"));
      if (f.altFromLeg !== undefined) acts.push(h("button", { class: "btn small", type: "button", onclick: () => alternatives(f.altFromLeg!) }, "🔁 Другие варианты"));
      return h(
        "li",
        { class: f.kind },
        h("time", {}, clock(new Date(f.at).toISOString()) ?? ""),
        rich(f.html),
        f.planB ? h("div", {}, rich(`\n${f.planB.html}`)) : null,
        acts.length ? h("div", { class: "acts" }, ...acts) : null,
      );
    }),
  );
}

function freshnessText(t: Trip, now: number): string {
  if (!due(t, now)) {
    const begin = new Date(t.watch.start).getTime() - 45 * 60_000;
    return `Живые данные начну проверять в ${clockWithDay(new Date(begin).toISOString(), new Date(now))} — за 45 мин до поездки.`;
  }
  if (!t.checkedAt) return "Проверяю живые данные…";
  return `Данные: ${t.source ?? "Transitous"} · проверено ${ago(now - t.checkedAt)}`;
}

function renderTrip() {
  const box = $("trip");
  const t = S.trip;
  const badge = $("tripBadge");
  if (!t) {
    badge.hidden = true;
    fill(box, h("p", { class: "empty" }, "Сейчас ни за чем не слежу. Найдите маршрут на вкладке ", h("a", { href: "#now" }, "«Сейчас»"), " и нажмите «Еду»."));
    return;
  }
  const now = Date.now();
  const s = signParts(t, now);
  const over = phase(t, now) === "over" || phase(t, now) === "arrived";
  const link = handoffLink(t);
  fill(
    box,
    h("p", { class: "muted" }, t.meta.title),
    h(
      "div",
      { class: "sign", role: "status" },
      h("div", { class: "k", id: "signK" }, s.k),
      h("div", { class: "big wide", id: "signBig" }, s.big, h("small", { id: "signUnit" }, s.unit)),
      h("div", { class: "what", id: "signWhat" }, ...s.what),
      over
        ? h(
            "div",
            { class: "outcome" },
            h("button", { class: "btn primary", type: "button", onclick: () => finish("ok") }, "✅ Всё успел"),
            h("button", { class: "btn", type: "button", onclick: () => finish("miss") }, "❌ Не успел"),
          )
        : null,
    ),
    stripEl(t, now),
    h(
      "div",
      { class: "fresh" },
      h("span", { id: "fresh" }, freshnessText(t, now)),
      t.stale ? h("span", { class: "risk-bad" }, `Не удалось обновить: ${t.stale} Показываю последние данные.`) : null,
      h("a", { href: "#map" }, "🗺 На карте"),
      link ? h("a", { href: link, target: "_blank", rel: "noopener" }, "📱 Следить в Telegram") : null,
      h("button", { class: "btn small", type: "button", onclick: stopTrip }, Date.now() - S.stopAsk < 5000 ? "Точно остановить?" : "Остановить слежение"),
    ),
    h("h3", {}, "Маршрут"),
    legsEl(t, now),
    t.feed.length ? h("h3", {}, "Сообщения") : null,
    feedEl(t),
  );
}

/** Once a second: the countdown, the «now» mark, the freshness line, the tray and the mini window. */
function tick1s() {
  const now = Date.now();
  const t = S.trip;
  const badge = $("tripBadge");
  if (!t) {
    fill($("miniBig"), "—");
    fill($("miniWhat"), "Нет поездки — нажмите ⤢ и найдите маршрут");
    S.shell?.tray(undefined, "Lotse — нет поездки", trayMenu());
    return;
  }
  const s = signParts(t, now);
  const k = document.getElementById("signK");
  if (k && k.textContent !== s.k) renderTrip();
  else {
    const big = document.getElementById("signBig");
    if (big) fill(big, s.big, h("small", { id: "signUnit" }, s.unit));
  }
  const mark = document.getElementById("nowMark");
  if (mark) {
    const L = leaveAt(t);
    const end = arrival(t);
    mark.hidden = now < L || now > end;
    mark.style.left = `${((Math.min(Math.max(now, L), end) - L) / Math.max(end - L, 60_000)) * 100}%`;
  }
  const fresh = document.getElementById("fresh");
  if (fresh) fresh.textContent = freshnessText(t, now);
  fill($("miniBig"), s.big, h("small", {}, s.unit));
  fill($("miniWhat"), h("b", {}, s.k), h("br"), s.mini);
  const p = phase(t, now);
  const target = p === "before" ? leaveAt(t) : p === "go" ? new Date(t.watch.legs[0]?.dep ?? 0).getTime() : p === "riding" ? arrival(t) : undefined;
  const mins = target !== undefined ? Math.max(0, Math.ceil((target - now) / 60_000)) : undefined;
  badge.hidden = false;
  badge.textContent = mins !== undefined && mins < 100 ? `${mins}′` : "●";
  const tip = mins === undefined ? `${s.k} · ${t.meta.title}` : `${s.k} ${mins} мин · ${s.mini}`;
  S.shell?.tray(mins, tip, trayMenu());
}

function trayMenu() {
  const items = [{ label: "Открыть Lotse", click: () => S.shell?.show() }];
  if (S.shell?.installed) items.push({ label: S.shell.mode === "mini" ? "Обычное окно" : "Мини-окно поверх окон", click: () => toggleMini() });
  if (S.trip) items.push({ label: "Остановить слежение", click: () => ((S.stopAsk = Date.now()), stopTrip()) });
  return items;
}

/** Every 15 s: time-based reminders; once a minute: fresh live data. */
async function tickRefresh(force = false) {
  const t = S.trip;
  if (!t || S.refreshing) return;
  const now = Date.now();
  if (t.ended) return;
  if (phase(t, now) === "over") return endTrip();
  if (!due(t, now)) return;
  S.refreshing = true;
  try {
    if (force || now - (t.checkedAt ?? 0) >= 60_000) await refresh(t, S.lotse, now);
    if (S.trip !== t) return; // replaced meanwhile
    const list = alerts(t, Date.now(), S.profile.notifyLeadMin);
    for (const a of list) deliver(t, a);
    await S.store.saveTrip(t);
    renderTrip();
  } finally {
    S.refreshing = false;
  }
}

function deliver(t: Trip, a: Alert) {
  const item = { at: Date.now(), html: a.html, kind: "alert" as const, altFromLeg: a.altFromLeg };
  t.feed.unshift(item);
  const text = plain(a.html);
  S.shell?.notify(text);
  speak(text);
  if (a.planB) {
    findPlanB(t, a.planB, S.lotse, { walking_speed_kmh: effectiveKmh(S.profile), transfer_buffer_min: S.profile.transferBuffer || undefined }, Date.now())
      .then(async (offer) => {
        (item as any).planB = offer ?? undefined;
        if (!offer) item.html += "\n👉 Другого пути сейчас не вижу. Нажмите «Другие варианты» через пару минут.";
        else S.shell?.notify(plain(offer.html));
        if (S.trip === t) {
          await S.store.saveTrip(t);
          renderTrip();
        }
      })
      .catch(() => undefined);
  }
}

async function followPlanB(idx: number) {
  const t = S.trip;
  const offer = t?.feed[idx]?.planB;
  if (!t || !offer) return;
  S.trip = switchTo(t, offer.itinerary, Date.now(), S.profile.alightLead);
  await S.store.saveTrip(S.trip);
  renderTrip();
  tickRefresh(true);
}

function alternatives(legIdx: number) {
  const t = S.trip;
  const leg = t?.watch.legs[legIdx];
  if (!t || !leg) return;
  go(`${short(leg.fromName)} → ${t.meta.toLabel === t.meta.toValue ? t.meta.toValue : t.meta.toLabel}`);
}

async function stopTrip() {
  if (Date.now() - S.stopAsk > 5000) {
    S.stopAsk = Date.now();
    renderTrip();
    setTimeout(() => S.trip && renderTrip(), 5100);
    return;
  }
  S.stopAsk = 0;
  S.trip = null;
  await S.store.saveTrip(null);
  renderTrip();
  tick1s();
}

async function endTrip() {
  const t = S.trip;
  if (!t || t.ended) return;
  t.ended = true;
  await S.store.addJournal(journalEntry(t)).catch(() => undefined);
  await S.store.saveTrip(t);
  S.shell?.notify(`🏁 Поездка «${t.meta.title}» закончилась. Как прошло? Отметьте в Lotse.`);
  renderTrip();
}

async function finish(outcome: "ok" | "miss") {
  const t = S.trip;
  if (!t) return;
  if (!t.ended) {
    t.ended = true;
    await S.store.addJournal(journalEntry(t)).catch(() => undefined);
  }
  await S.store.setOutcome(t.id, outcome).catch(() => undefined);
  S.trip = null;
  await S.store.saveTrip(null);
  renderTrip();
  location.hash = "#journal";
}

function speak(text: string) {
  if (!S.profile.speak || !S.tts) return;
  S.tts.speak(text.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, "").slice(0, 1900), { language: "ru" }).catch(() => undefined);
}

// ---------- Спросить ----------

function tripState() {
  const t = S.trip;
  if (!t) return null;
  const w = t.watch;
  return {
    title: t.meta.title,
    leave_at: clock(new Date(leaveAt(t)).toISOString()),
    legs: w.legs.map((l, i) => ({
      line: l.line,
      mode: l.mode,
      from: l.fromName,
      to: l.toName,
      departure: clock(l.dep),
      scheduled_departure: clock(l.schedDep),
      arrival: clock(l.arr),
      platform: l.track,
      cancelled: l.cancelled || undefined,
      walk_before_min: w.walkBefore[i],
    })),
    checked_at: t.checkedAt ? clock(new Date(t.checkedAt).toISOString()) : undefined,
  };
}

function profileForAi() {
  return { walking_speed_kmh: effectiveKmh(S.profile), with_luggage: S.profile.luggage, transfer_buffer_min: S.profile.transferBuffer, places: S.profile.places.map((p) => ({ name: p.key, place: p.label, coords: `${p.lat},${p.lon}` })) };
}

function renderChat() {
  fill(
    $("chat"),
    ...S.chat.map((m) => h("div", { class: `msg ${m.role}` }, m.content, m.warn ? h("span", { class: "warn" }, m.warn) : null, m.src ? h("span", { class: "src" }, m.src) : null)),
  );
  ($("askStop") as HTMLElement).hidden = !S.askCtl;
  fill(
    $("askChips"),
    ...["Что с моей поездкой?", "Как мне завтра к 9:00 в Leipzig Hbf?", "Работают ли лифты на Leipzig Hbf?", "Что уходит с Augustusplatz?"].map((q) => h("button", { type: "button", onclick: () => ask(q) }, q)),
  );
}

async function ask(question: string) {
  if (!S.sample) {
    S.chat.push({ role: "ai", content: "Спрашивать Claude можно, когда Lotse открыт в приложении Claude." });
    return renderChat();
  }
  if (S.askCtl) return;
  S.chat.push({ role: "me", content: question });
  const sink: unknown[] = [];
  const msg: ChatMsg = { role: "ai", content: "Думаю…" };
  S.chat.push(msg);
  S.askCtl = new AbortController();
  renderChat();
  const now = new Date();
  const context = `${RULES}
- Сейчас в Берлине: ${clockWithDay(now.toISOString(), new Date(0))}.
- Нужен маршрут, отправления, табло DB или лифты — вызывай инструменты; «дом», «работа» и другие места бери из profile.
- Отвечай кратко, до 6 предложений; в конце одной строкой: «По данным …, обновлено …» из ответа инструмента.`;
  const turns = [{ role: "user" as const, content: context }, ...S.chat.slice(-9, -1).filter((m) => m.content.trim()).map((m) => ({ role: m.role === "me" ? ("user" as const) : ("assistant" as const), content: m.content }))];
  const log = (s: string) => {
    msg.content = s;
    renderChat();
  };
  try {
    const tools = S.sampleTools ? lotseTools(S.lotse, { tripState, profile: profileForAi }, log, sink) : undefined;
    const extra = tools ? "" : `\n\nДанные, которые есть (инструменты недоступны): ${JSON.stringify({ trip: tripState(), profile: profileForAi() })}`;
    if (extra) turns[0].content += extra;
    const { text } = await S.sample(turns, {
      cache: false,
      signal: S.askCtl.signal,
      ...(tools ? { tools } : {}),
      onText: ({ text }: { text: string }) => {
        msg.content = text;
        renderChat();
      },
    });
    msg.content = text;
    const bad = unknownTimes(text, context, ...sink, tripState() ?? "");
    if (bad.length) msg.warn = `⚠ Время ${bad.join(", ")} не пришло из данных Lotse — не полагайтесь на него.`;
    msg.src = sink.length ? `Ответ собран из ${sink.length} запрос(ов) к Lotse Core.` : "Без новых запросов к данным.";
  } catch (e: any) {
    msg.content = e?.text ?? "";
    msg.warn = sampleError(e);
  } finally {
    S.askCtl = null;
    renderChat();
  }
}

// ---------- Журнал ----------

async function renderJournal() {
  const box = $("journal");
  fill(box, h("p", { class: "muted" }, "Загружаю…"));
  const list = await S.store.journal();
  const st = stats(list);
  fill(
    box,
    h(
      "div",
      { class: "stats" },
      h("div", {}, h("b", {}, st.trips), "поездок"),
      h("div", {}, h("b", {}, st.answered ? `${st.ok}/${st.answered}` : "—"), "всё успел / отмечено"),
      h("div", {}, h("b", {}, st.avgDelay === undefined ? "—" : `${st.avgDelay > 0 ? "+" : ""}${st.avgDelay}`), "мин к обещанному прибытию, в среднем"),
      h("div", {}, h("b", {}, `${st.gate}/10`), "проверка этапа 1", h("div", { class: "gate", "aria-hidden": "true" }, h("i", { style: `width:${st.gate * 10}%` }))),
    ),
    list.length
      ? h(
          "div",
          { class: "scroll" },
          h(
            "table",
            { class: "stack" },
            h("thead", {}, h("tr", {}, h("th", {}, "Когда"), h("th", {}, "Маршрут"), h("th", {}, "Линии"), h("th", {}, "Обещано"), h("th", {}, "Факт"), h("th", {}, "Итог"))),
            h(
              "tbody",
              {},
              ...list.map((e) =>
                h(
                  "tr",
                  {},
                  h("td", {}, clockWithDay(new Date(e.at).toISOString(), new Date(0)) ?? ""),
                  h("td", {}, e.title),
                  h("td", {}, e.lines.join(" › ")),
                  h("td", { class: "num" }, clock(e.promisedArr) ?? ""),
                  h("td", { class: "num" }, `${clock(e.actualArr)}${e.arrDelayMin ? ` (${e.arrDelayMin > 0 ? "+" : ""}${e.arrDelayMin})` : ""}`),
                  h(
                    "td",
                    {},
                    e.outcome
                      ? e.outcome === "ok"
                        ? "✅ успел"
                        : "❌ не успел"
                      : h(
                          "span",
                          {},
                          h("button", { class: "btn small", type: "button", onclick: () => S.store.setOutcome(e.id, "ok").then(renderJournal) }, "✅"),
                          " ",
                          h("button", { class: "btn small", type: "button", onclick: () => S.store.setOutcome(e.id, "miss").then(renderJournal) }, "❌"),
                        ),
                  ),
                ),
              ),
            ),
          ),
        )
      : h("p", { class: "empty" }, "Здесь появятся поездки, за которыми следил Lotse: обещанное и фактическое прибытие. Этап 1 закрыт после 10 реальных поездок, где все сигналы пришли вовремя."),
    h("p", { class: "muted small" }, S.store.kind === "db" ? "Журнал и профиль хранятся в базе этого приложения — видите их только вы." : "База приложения недоступна: журнал хранится только в этом окне."),
  );
}

// ---------- Профиль ----------

let saveTimer: ReturnType<typeof setTimeout> | undefined;
function saveProfileSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => S.store.saveProfile(S.profile).catch(() => alertNote("Профиль не сохранился — попробуйте ещё раз.")), 500);
}

function field(label: string, id: string, input: HTMLElement, hint?: string) {
  return [h("label", { for: id }, label, hint ? h("span", { class: "muted small", style: "display:block;font-weight:400" }, hint) : null), input];
}

let found: { name: string; city?: string; lat: number; lon: number }[] = [];
let foundKey = "";

function renderProfile() {
  const p = S.profile;
  const num = (id: string, value: number, min: number, max: number, step: number, set: (v: number) => void) =>
    h("input", { type: "number", id, value, min, max, step, oninput: (e: Event) => {
      const v = Number((e.target as HTMLInputElement).value);
      if (Number.isFinite(v) && v >= min && v <= max) {
        set(v);
        saveProfileSoon();
      }
    } });
  const sw = (id: string, checked: boolean, label: string, set: (v: boolean) => void) =>
    h("div", { class: "switch" }, h("input", { type: "checkbox", id, checked, onchange: (e: Event) => (set((e.target as HTMLInputElement).checked), saveProfileSoon()) }), h("label", { for: id }, label));
  const perms = S.perms;
  const permText = (k: string) => (perms[k] === "granted" ? "включено" : perms[k] === "denied" ? "запрещено" : perms[k] === "prompt" ? "не спрашивали" : "недоступно");
  fill(
    $("profile"),
    h("h3", {}, "Шаг и пересадки"),
    h(
      "div",
      { class: "form" },
      ...field("Скорость шага, км/ч", "pf-walk", num("pf-walk", p.walkKmh, 2, 8, 0.1, (v) => (p.walkKmh = v)), "Обычно 4,5–5,5. Маршруты считаются под неё."),
      h("span", {}),
      sw("pf-lug", p.luggage, "С багажом (шаг на 20% медленнее)", (v) => (p.luggage = v)),
      ...field("Доп. минуты на пересадку", "pf-buf", num("pf-buf", p.transferBuffer, 0, 15, 1, (v) => (p.transferBuffer = v))),
      h("span", {}),
      sw("pf-sf", p.stepFree, "Без лестниц (лифты, пандусы)", (v) => (p.stepFree = v)),
    ),
    h("h3", {}, "Напоминания"),
    h(
      "div",
      { class: "form" },
      ...field("Предупредить до выхода, мин", "pf-lead", num("pf-lead", p.notifyLeadMin, 0, 30, 1, (v) => (p.notifyLeadMin = v)), "«Через 5 мин выходить»; 0 — не надо."),
      ...field("«Скоро выходить» до остановки, мин", "pf-al", num("pf-al", p.alightLead, 1, 10, 1, (v) => (p.alightLead = v))),
      h("span", {}),
      S.tts ? sw("pf-tts", p.speak, "Читать сообщения вслух", (v) => (p.speak = v)) : h("span", { class: "muted small" }, "Чтение вслух недоступно в этом окне."),
    ),
    h("h3", {}, "Мои места"),
    h(
      "ul",
      { class: "places" },
      ...p.places.map((pl) =>
        h(
          "li",
          {},
          h("b", {}, pl.key),
          h("span", { style: "flex:1" }, pl.label),
          h("button", { class: "btn small", type: "button", onclick: () => ((p.places = p.places.filter((x) => x !== pl)), saveProfileSoon(), renderProfile(), renderChips()) }, "Удалить"),
        ),
      ),
    ),
    h(
      "form",
      {
        class: "addplace",
        onsubmit: async (e: Event) => {
          e.preventDefault();
          const f = e.target as HTMLFormElement;
          foundKey = (f.elements.namedItem("key") as HTMLInputElement).value.trim().toLowerCase();
          const query = (f.elements.namedItem("addr") as HTMLInputElement).value.trim();
          if (!foundKey || !query) return alertNote("Нужны и название места (например «дом»), и адрес.");
          try {
            found = (await S.lotse.findPlace(query)).results;
            if (!found.length) alertNote("Ничего не нашёл — уточните адрес.");
          } catch (err) {
            alertNote((err as Error).message);
          }
          renderProfile();
        },
      },
      h("input", { name: "key", "aria-label": "Название места", placeholder: "дом" }),
      h("input", { name: "addr", "aria-label": "Адрес", placeholder: "Karl-Liebknecht-Str. 12" }),
      h("button", { class: "btn primary", type: "submit" }, "Найти"),
    ),
    found.length
      ? h(
          "ul",
          { class: "found" },
          ...found.slice(0, 6).map((r) =>
            h(
              "li",
              {},
              h(
                "button",
                {
                  type: "button",
                  onclick: () => {
                    const key = foundKey.replace(/^(домой|дома)$/, "дом").replace(/^(работу|работе)$/, "работа");
                    const place: SavedPlace = { key, label: `${r.name}${r.city ? `, ${r.city}` : ""}`, lat: r.lat, lon: r.lon };
                    p.places = [...p.places.filter((x) => x.key !== key), place];
                    found = [];
                    saveProfileSoon();
                    renderProfile();
                    renderChips();
                  },
                },
                `Сохранить как «${foundKey}»: ${r.name}${r.city ? `, ${r.city}` : ""}`,
              ),
            ),
          ),
        )
      : null,
    h("h3", {}, "Приложение"),
    S.shell?.installed
      ? h(
          "div",
          {},
          h("p", {}, `Уведомления: ${permText("notifications")} · значок в трее: ${permText("menu-bar")} · ${SHORTCUT.replace("CmdOrCtrl", "Ctrl")}: ${permText("shortcuts")} · мини-окно: ${permText("overlay")}`),
          h("button", { class: "btn small", type: "button", onclick: () => S.shell?.managePermissions().then(refreshPerms) }, "Изменить разрешения"),
        )
      : h("p", { class: "muted" }, S.shell?.canInstall ? "Lotse открыт как страница. Установите его как приложение — появятся трей, мини-окно, горячая клавиша и уведомления." : "Трей, мини-окно и уведомления работают в установленном приложении Lotse (Claude Desktop → меню артефакта → «Установить как приложение»)."),
    h("p", { class: "muted small" }, `Lotse Core: ${S.core.version || "нет связи"}${S.core.dbKeys ? ` · ключи DB API: ${S.core.dbKeys}` : ""}. Код: github.com/lotsmanlotse-company/lotse (MIT).`),
  );
}

// ---------- desktop pieces ----------

async function refreshPerms() {
  S.perms = (await S.shell?.permissions()) ?? {};
  renderBanners();
  if (view() === "profile") renderProfile();
  await setupDesktop();
}

async function allowDesktop() {
  S.perms = (await S.shell?.askPermissions()) ?? {};
  renderBanners();
  await setupDesktop();
}

let shortcutOn = false;
async function setupDesktop() {
  if (!S.shell?.installed) return;
  if (S.perms.shortcuts === "granted" && !shortcutOn) {
    shortcutOn = await S.shell.shortcut(() => {
      S.shell?.show();
      if (S.shell?.mode === "full") {
        location.hash = "#now";
        setTimeout(() => ($("q") as HTMLInputElement).focus(), 50);
      }
    });
  }
  tick1s();
}

async function toggleMini() {
  try {
    await S.shell?.setMode(S.shell.mode === "mini" ? "full" : "mini");
  } catch (e) {
    alertNote((e as Error).message);
  }
}

// ---------- voice input ----------

function setupMic() {
  const d = S.dictation;
  const mic = $("mic") as HTMLButtonElement;
  if (!d) return;
  mic.hidden = false;
  const input = $("q") as HTMLInputElement;
  d.onFinal(({ text }: { text: string }) => {
    input.value = (input.value + text).trimStart();
  });
  d.onPartial(({ text }: { text: string }) => {
    input.placeholder = text || "Говорите…";
  });
  d.onState(({ state, reason }: { state: string; reason?: string }) => {
    mic.classList.toggle("on", state !== "idle");
    if (state === "idle") {
      input.placeholder = "Messe · на работу к 9:00 · Hbf → Connewitz завтра в 7:40";
      if (reason === "unavailable" || reason === "not_granted") mic.hidden = true;
      if (input.value.trim() && reason === "stopped") search(input.value);
    }
  });
  mic.addEventListener("click", () => {
    if (d.active()) d.stop().catch(() => undefined);
    else d.start().catch((e: any) => e?.code === "not_granted" && (mic.hidden = true));
  });
}

// ---------- boot ----------

async function use(name: string): Promise<any> {
  const c = (globalThis as any).claude;
  if (!c?.use) return null;
  try {
    return await c.use(name);
  } catch {
    return null;
  }
}

async function boot() {
  // Paint at once; capabilities light features up as they arrive.
  renderCoreChip();
  renderChips();
  renderResults();
  renderTrip();
  renderChat();
  show();
  window.addEventListener("hashchange", show);
  $("search").addEventListener("submit", (e) => {
    e.preventDefault();
    search(($("q") as HTMLInputElement).value);
  });
  $("askForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const q = ($("askQ") as HTMLInputElement).value.trim();
    if (q) {
      ($("askQ") as HTMLInputElement).value = "";
      ask(q);
    }
  });
  $("askStop").addEventListener("click", () => S.askCtl?.abort());
  $("miniExpand").addEventListener("click", toggleMini);
  $("miniBtn").addEventListener("click", toggleMini);
  $("installBtn").addEventListener("click", install);

  const [mcp, db, sample, tts, dictation, desktop] = await Promise.all(["mcp", "db", "sample", "tts", "dictation", "desktop"].map(use));
  S.lotse = new Lotse(mcp);
  S.store = makeStore(db);
  S.sample = sample;
  S.tts = tts;
  S.dictation = dictation;
  S.sampleTools = !!(await sample?.limits?.().catch(() => null))?.tools;
  S.shell = await makeShell(desktop);
  if (S.shell.mode === "mini") document.body.classList.add("mini");
  ($("miniBtn") as HTMLElement).hidden = !S.shell.installed;
  ($("installBtn") as HTMLElement).hidden = !S.shell.canInstall;
  S.profile = await S.store.loadProfile();
  S.trip = await S.store.loadTrip();
  if (S.trip && S.trip.ended && phase(S.trip, Date.now()) === "over" && Date.now() - S.trip.startedAt > 36 * 3600_000) S.trip = null;
  S.perms = (await S.shell.permissions()) ?? {};
  S.booted = true;
  renderChips();
  renderResults();
  renderTrip();
  renderChat();
  renderBanners();
  show();
  setupMic();
  await setupDesktop();
  checkCore();
  setInterval(tick1s, 1000);
  setInterval(() => tickRefresh(), 15_000);
  tickRefresh();
}

boot();
