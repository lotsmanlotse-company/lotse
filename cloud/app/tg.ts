// The map inside Telegram. Tap a point (or find a place) → «Маршрут сюда» sends the route to the
// chat, «Сохранить» makes it one of your places. While a trip is watched, its lines, the vehicle
// and you are on the map. Data comes from /app/api, signed with Telegram's initData.

import { LotseMap, modeColor, STYLE_DARK, STYLE_LIGHT, type MapData, type MapLegView, type MapPlace, type Pick } from "./map.js";

const tg = (window as any).Telegram?.WebApp;
tg?.ready?.();
tg?.expand?.();
tg?.disableVerticalSwipes?.();
const dark = tg?.colorScheme === "dark";

interface Trip {
  id: string;
  title: string;
  leaveAt: string;
  legs: MapLegView[];
  me?: { lat: number; lon: number; acc?: number };
}

const S = {
  places: [] as MapPlace[],
  trips: [] as Trip[],
  me: undefined as { lat: number; lon: number; acc?: number } | undefined,
  pick: undefined as (Pick & { name?: string; stop?: string }) | undefined,
  from: "" as string,
  saving: false,
  delAsk: false,
  busy: false,
};

// ---------- helpers ----------

type Kid = Node | string | null | undefined | false;
function h(tag: string, attrs: Record<string, unknown> = {}, ...kids: Kid[]): HTMLElement {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false || v === null) continue;
    if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v as EventListener);
    else if (k === "class") el.className = String(v);
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of kids) if (c) el.append(c);
  return el;
}
const $ = (id: string) => document.getElementById(id)!;
const clock = (iso: string) => new Date(iso).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Berlin" });

async function api<T = any>(body: Record<string, unknown>): Promise<T> {
  const r = await fetch("/app/api", { method: "POST", headers: { "content-type": "application/json", "X-Init-Data": tg?.initData ?? "" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? `Ошибка ${r.status}`);
  return j as T;
}

function toast(text: string, ms = 1800) {
  const t = h("div", { class: "toast", role: "status" }, text);
  document.body.append(t);
  setTimeout(() => t.remove(), ms);
}

function haptic(kind: "success" | "error" | "warning") {
  tg?.HapticFeedback?.notificationOccurred?.(kind);
}

// ---------- map ----------

const map = new LotseMap({
  container: $("map"),
  style: dark ? STYLE_DARK : STYLE_LIGHT,
  dark,
  padding: () => ({ top: 80, bottom: Math.min(($("sheet") as HTMLElement).offsetHeight + 24, window.innerHeight * 0.6), left: 36, right: 36 }),
  onPick: (p) => {
    S.pick = { ...p };
    S.saving = false;
    S.delAsk = false;
    S.from = defaultFrom(p.place?.key);
    $("results").replaceChildren();
    sheet();
    if (!p.place) {
      api<{ name?: string; stop?: { name: string } }>({ op: "near", lat: p.lat, lon: p.lon })
        .then((n) => {
          if (S.pick && S.pick.lat === p.lat && S.pick.lon === p.lon) {
            S.pick.name = n.name;
            S.pick.stop = n.stop?.name;
            sheet();
          }
        })
        .catch(() => undefined);
    }
  },
});

function data(): MapData {
  return { places: S.places, legs: S.trips.flatMap((t) => t.legs), me: S.me ?? S.trips.find((t) => t.me)?.me };
}

async function load() {
  try {
    const st = await api<{ places: MapPlace[]; trips: Trip[] }>({ op: "state" });
    S.places = st.places;
    S.trips = st.trips;
    map.update(data());
    if (!S.pick) sheet();
  } catch (e) {
    fill($("sheet"), h("h2", {}, "Карта не загрузилась"), h("p", {}, (e as Error).message));
  }
}

function defaultFrom(exclude?: string): string {
  if (S.me) return "me";
  const home = S.places.find((p) => p.key === "дом" && p.key !== exclude);
  return home ? home.key : S.places.find((p) => p.key !== exclude)?.key ?? "";
}

// ---------- location (Telegram LocationManager, else the browser's) ----------

function gotLocation(lat: number, lon: number, acc?: number, center = false) {
  S.me = { lat, lon, acc };
  map.update(data());
  if (center) map.centerOn(lat, lon);
  if (S.pick && !S.from) S.from = "me";
  sheet();
}

const lm = tg?.LocationManager;
function locate(center: boolean) {
  if (lm?.init) {
    const go = () => {
      if (!lm.isLocationAvailable) return center && toast("Геопозиция недоступна на этом устройстве");
      if (center && lm.isAccessRequested && !lm.isAccessGranted) return lm.openSettings?.();
      if (!center && !lm.isAccessGranted) return; // ask only when the person taps ◎
      lm.getLocation((loc: any) => (loc ? gotLocation(loc.latitude, loc.longitude, loc.horizontal_accuracy ?? undefined, center) : center && toast("Нет доступа к геопозиции")));
    };
    lm.isInited ? go() : lm.init(go);
  } else if (center && navigator.geolocation) {
    navigator.geolocation.getCurrentPosition(
      (p) => gotLocation(p.coords.latitude, p.coords.longitude, p.coords.accuracy, true),
      () => toast("Нет доступа к геопозиции"),
      { enableHighAccuracy: true, timeout: 10_000 },
    );
  }
}

// ---------- bottom sheet ----------

function fill(el: HTMLElement, ...kids: Kid[]) {
  el.replaceChildren(...(kids.filter(Boolean) as Node[]));
}

function fromChips(exclude?: string) {
  const opts: [string, string][] = [];
  if (S.me) opts.push(["me", "📍 Отсюда"]);
  for (const p of S.places) if (p.key !== exclude) opts.push([p.key, p.key === "дом" ? "🏠 дом" : p.key === "работа" ? "💼 работа" : `⭐ ${p.key}`]);
  if (!opts.length) return h("p", {}, "Откуда едем? Нажмите ◎ (моё место) или сохраните «дом».");
  return h(
    "div",
    { class: "chips", role: "group", "aria-label": "Откуда" },
    h("span", { style: "align-self:center;color:var(--hint);font-size:14px" }, "Откуда:"),
    ...opts.map(([k, label]) => h("button", { type: "button", "aria-pressed": String(S.from === k), onclick: () => ((S.from = k), sheet()) }, label)),
  );
}

async function routeHere() {
  const p = S.pick;
  if (!p || S.busy) return;
  const from = S.from === "me" && S.me ? { lat: S.me.lat, lon: S.me.lon, label: "📍 вы здесь" } : S.from ? { key: S.from } : undefined;
  if (!from) return toast("Выберите, откуда едем");
  S.busy = true;
  sheet();
  try {
    await api({ op: "plan", to: { lat: p.lat, lon: p.lon, label: p.place?.key ?? p.name ?? p.stop }, from });
    haptic("success");
    toast("Маршрут — в чате");
    setTimeout(() => tg?.close?.(), 900);
  } catch (e) {
    haptic("error");
    toast((e as Error).message, 3000);
  } finally {
    S.busy = false;
    sheet();
  }
}

async function save(key: string) {
  const p = S.pick;
  if (!p || !key.trim()) return;
  try {
    await api({ op: "save", key, lat: p.lat, lon: p.lon, label: p.name ?? p.stop });
    haptic("success");
    toast(`Сохранено: ${key.trim().toLowerCase()}`);
    S.saving = false;
    S.pick = undefined;
    map.clearPick();
    await load();
  } catch (e) {
    toast((e as Error).message, 3000);
  }
}

async function remove(key: string) {
  if (!S.delAsk) {
    S.delAsk = true;
    return sheet();
  }
  try {
    await api({ op: "delete", key });
    S.pick = undefined;
    map.clearPick();
    await load();
  } catch (e) {
    toast((e as Error).message, 3000);
  }
}

function legRow(l: MapLegView) {
  const cls = l.cancelled ? "bad" : l.delayMin <= 0 ? "ok" : l.delayMin <= 2 ? "warn" : "bad";
  const status = l.cancelled ? "отменён" : l.delayMin > 0 ? `+${l.delayMin}` : "вовремя";
  return h(
    "div",
    { class: "leg" },
    h("span", { class: "ln", style: `background:${modeColor(l.mode)}` }, l.line),
    h("span", { class: "t" }, clock(l.dep)),
    h("span", { style: "flex:1" }, `${l.fromName} → ${l.toName}`),
    h("span", { style: "white-space:nowrap;font-size:13px" }, h("span", { class: `dot ${cls}` }), status),
  );
}

function sheet() {
  const box = $("sheet");
  const p = S.pick;
  if (p) {
    const title = p.place ? p.place.key : p.name ?? "Точка на карте";
    const sub = p.place ? p.place.label : p.stop && p.stop !== p.name ? `Ближайшая остановка: ${p.stop}` : `${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}`;
    const input = h("input", { class: "field", id: "saveKey", placeholder: "Как назвать: дом, работа, спорт…", enterkeyhint: "done" }) as HTMLInputElement;
    input.addEventListener("keydown", (e) => (e as KeyboardEvent).key === "Enter" && save(input.value));
    fill(
      box,
      h("h2", {}, title),
      h("p", {}, sub),
      fromChips(p.place?.key),
      h(
        "div",
        { class: "row" },
        h("button", { class: "btn main", type: "button", disabled: S.busy, onclick: routeHere }, S.busy ? "Строю маршрут…" : "🧭 Маршрут сюда"),
      ),
      S.saving ? input : null,
      h(
        "div",
        { class: "row" },
        p.place
          ? h("button", { class: "btn danger", type: "button", onclick: () => remove(p.place!.key) }, S.delAsk ? "Точно удалить?" : "🗑 Удалить место")
          : h("button", { class: "btn", type: "button", onclick: () => (S.saving ? save(input.value) : ((S.saving = true), sheet(), setTimeout(() => (document.getElementById("saveKey") as HTMLInputElement)?.focus(), 30))) }, S.saving ? "Сохранить" : "⭐ Сохранить место"),
        h("button", { class: "btn", type: "button", onclick: () => ((S.pick = undefined), map.clearPick(), sheet()) }, "Закрыть"),
      ),
    );
    return;
  }
  const t = S.trips[0];
  if (t) {
    const now = Date.now();
    const leave = new Date(t.leaveAt).getTime();
    const head = now < leave ? `Выход в ${clock(t.leaveAt)} — через ${Math.max(1, Math.round((leave - now) / 60000))} мин` : `В пути · прибытие ${clock(t.legs[t.legs.length - 1]?.arr ?? t.leaveAt)}`;
    fill(box, h("h2", {}, head), h("p", {}, t.title), ...t.legs.map(legRow), h("div", { class: "row" }, h("button", { class: "btn", type: "button", onclick: () => map.fit(true) }, "Показать всю поездку")));
    return;
  }
  fill(box, h("h2", {}, "Куда едем?"), h("p", {}, "Коснитесь карты, чтобы выбрать цель, или найдите место сверху. Место можно сохранить — и потом писать боту просто его название."));
}

// ---------- search ----------

$("find").addEventListener("submit", async (e) => {
  e.preventDefault();
  const q = ($("q") as HTMLInputElement).value.trim();
  if (q.length < 2) return;
  ($("q") as HTMLInputElement).blur();
  try {
    const { results } = await api<{ results: { name: string; area?: string; type: string; lat: number; lon: number }[] }>({ op: "find", q });
    const list = $("results");
    if (!results.length) return toast("Ничего не нашёл");
    fill(
      list,
      ...results.map((r) =>
        h(
          "li",
          {},
          h(
            "button",
            {
              type: "button",
              onclick: () => {
                list.replaceChildren();
                S.pick = { lat: r.lat, lon: r.lon, name: r.name, stop: r.type === "STOP" ? r.name : undefined };
                S.saving = false;
                S.from = defaultFrom();
                map.setPick(S.pick);
                sheet();
              },
            },
            r.name,
            h("small", {}, [r.type === "STOP" ? "остановка" : r.type === "ADDRESS" ? "адрес" : "место", r.area].filter(Boolean).join(" · ")),
          ),
        ),
      ),
    );
  } catch (err) {
    toast((err as Error).message, 3000);
  }
});
$("locate").addEventListener("click", () => locate(true));

sheet();
load();
locate(false);
setInterval(() => document.visibilityState === "visible" && load(), 20_000);
