// «Карта» in Lotse Desktop: the same map as in Telegram. The page has no internet of its own, so
// every style, tile, font and sprite comes through Lotse Core (tool map_fetch, OpenFreeMap only).

import { LotseMap, STYLE_DARK, STYLE_LIGHT, type MapData, type MapLegView, type Pick } from "../../cloud/app/map.js";
import { createWatch, mapLegs } from "../../cloud/src/watch.js";
import type { MotisItinerary } from "../../core/src/transitous.js";
import { olderThan, type Lotse } from "./lotse.js";
import type { SavedPlace } from "./query.js";

declare const maplibregl: any;

export const MAPLIBRE = "https://unpkg.com/maplibre-gl@5.24.1/dist/maplibre-gl.js";
const OFM = "https://tiles.openfreemap.org";

export interface MapCtx {
  lotse: Lotse;
  places(): SavedPlace[];
  tripLegs(now: number): MapLegView[] | undefined;
  tripTitle(): string | undefined;
  routeTo(to: { value: string; label: string }): void;
  savePlace(p: SavedPlace): Promise<void>;
  deletePlace(key: string): Promise<void>;
  startOption(i: number): void;
  note(text: string): void;
  /** Lotse Core as last checked: the map needs 0.4.0 (map_fetch, reverse_geocode). */
  core(): { state: "checking" | "ok" | "old" | "none"; version: string };
  recheck(): Promise<void>;
}

export const MAP_CORE = "0.4.0";

type Kid = Node | string | null | undefined | false;
function h(tag: string, attrs: Record<string, unknown> = {}, ...kids: Kid[]): HTMLElement {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v as EventListener);
    else if (k === "class") el.className = String(v);
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of kids) if (c) el.append(c);
  return el;
}

let loading: Promise<void> | null = null;
function loadMapLibre(): Promise<void> {
  if ((window as any).maplibregl) return Promise.resolve();
  loading ??= new Promise<void>((resolve, reject) => {
    const s = document.createElement("script");
    s.src = MAPLIBRE;
    s.onload = () => resolve();
    s.onerror = () => {
      loading = null;
      reject(new Error("Не загрузилась библиотека карты — проверьте интернет."));
    };
    document.head.append(s);
  });
  return loading;
}

function b64ToBuffer(b64: string): ArrayBuffer {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

/** "https://tiles.openfreemap.org/…" ↔ "lotse://tiles.openfreemap.org/…" */
export const toLotse = (url: string) => (url.startsWith(`${OFM}/`) ? `lotse://${url.slice("https://".length)}` : undefined);
export const fromLotse = (url: string) => `https://${url.slice("lotse://".length)}`;

export class MapView {
  private map?: LotseMap;
  private pick?: Pick & { name?: string; stop?: string };
  private preview?: { legs: MapLegView[]; title: string; index: number };
  private saving = false;
  private delAsk = false;
  private timer?: ReturnType<typeof setInterval>;

  constructor(
    private box: HTMLElement,
    private panel: HTMLElement,
    private ctx: MapCtx,
  ) {}

  /** A plain message over the map: why it is empty and what fixes it. */
  private message(text: string | undefined, retry = false) {
    const wrap = this.box.parentElement!;
    wrap.querySelector(".mapmsg")?.remove();
    if (!text) return;
    wrap.append(
      h(
        "div",
        { class: "mapmsg", role: "alert" },
        h("p", {}, text),
        retry
          ? h(
              "button",
              {
                class: "btn small",
                type: "button",
                onclick: async () => {
                  await this.ctx.recheck();
                  this.open();
                },
              },
              "Проверить снова",
            )
          : null,
      ),
    );
  }

  /** Called when the «Карта» view opens. */
  async open() {
    const core = this.ctx.core();
    if (core.state === "checking") return; // opened again once the check is done
    if (core.state === "none") return this.message("Карта берёт данные через Lotse Core, а он сейчас не отвечает. Откройте Lotse Desktop в приложении Claude на компьютере с расширением Lotse.", true);
    if (olderThan(core.version, MAP_CORE))
      return this.message(
        `Карте нужно расширение Lotse ${MAP_CORE}, а установлено ${core.version || "старое"}. Установите файл lotse.mcpb: Claude → Настройки → Расширения → Расширенные настройки → «Установить расширение», затем перезапустите Claude.`,
        true,
      );
    this.message(undefined);
    if (!this.map) {
      try {
        await loadMapLibre();
      } catch (e) {
        this.box.replaceChildren(h("p", { class: "empty" }, (e as Error).message));
        return;
      }
      maplibregl.addProtocol("lotse", async (params: { url: string }) => {
        const r = await this.ctx.lotse.call<{ json?: unknown; base64?: string }>("map_fetch", { url: fromLotse(params.url) });
        if ("json" in r) return { data: r.json };
        return { data: b64ToBuffer(r.base64 ?? "") };
      });
      const root = document.documentElement.dataset.theme;
      const dark = root === "dark" || (!root && matchMedia("(prefers-color-scheme: dark)").matches);
      this.map = new LotseMap({
        container: this.box,
        style: toLotse(dark ? STYLE_DARK : STYLE_LIGHT)!,
        dark,
        transformRequest: (url) => {
          const u = toLotse(url);
          return u ? { url: u } : undefined;
        },
        padding: () => ({ top: 40, bottom: 40, left: 40, right: Math.min(this.panel.offsetWidth + 40, this.box.clientWidth * 0.5) }),
        onPick: (p) => this.onPick(p),
      });
      this.map.map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-left");
      // The view may be hidden while the map is made, or the window resized: keep the canvas in step.
      new ResizeObserver(() => this.map?.map.resize()).observe(this.box);
      let shown = false;
      this.map.map.on("error", (e: any) => {
        // A failed tile now and then is normal; a map without its style stays empty — say why.
        if (shown || this.map?.map.isStyleLoaded()) return;
        shown = true;
        const msg = String(e?.error?.message ?? "");
        this.message(`Карта не загрузилась${msg ? `: ${msg}` : ""}. Проверьте интернет и что расширение Lotse ${MAP_CORE} включено.`, true);
      });
    }
    requestAnimationFrame(() => this.map?.map.resize());
    this.refresh(true);
    clearInterval(this.timer);
    this.timer = setInterval(() => location.hash === "#map" && this.refresh(), 30_000);
  }

  /** Show one search option on the map (from «Сейчас»). */
  showOption(it: MotisItinerary, title: string, index: number) {
    const w = createWatch(it, 0, "preview", title, "");
    this.preview = { legs: mapLegs(w, Date.now()), title, index };
    this.pick = undefined;
    location.hash = "#map";
    setTimeout(() => this.refresh(true), 50);
  }

  refresh(fit = false) {
    if (!this.map) return;
    const legs = this.preview?.legs ?? this.ctx.tripLegs(Date.now()) ?? [];
    const data: MapData = { places: this.ctx.places().map((p) => ({ key: p.key, label: p.label, lat: p.lat, lon: p.lon })), legs };
    this.map.update(data);
    if (fit) this.map.fit(true);
    this.renderPanel();
  }

  private async onPick(p: Pick) {
    this.pick = p;
    this.saving = false;
    this.delAsk = false;
    this.renderPanel();
    if (p.place) return;
    try {
      const r = await this.ctx.lotse.call<{ results: { name: string; type?: string }[] }>("reverse_geocode", { lat: p.lat, lon: p.lon });
      if (this.pick?.lat === p.lat && this.pick.lon === p.lon) {
        this.pick.name = r.results[0]?.name;
        this.pick.stop = r.results.find((x) => x.type === "STOP")?.name;
        this.renderPanel();
      }
    } catch {
      /* the point keeps its coordinates as a name */
    }
  }

  private renderPanel() {
    const p = this.pick;
    const kids: Kid[] = [];
    if (p) {
      const title = p.place ? p.place.key : p.name ?? "Точка на карте";
      const sub = p.place ? p.place.label : p.stop && p.stop !== p.name ? `Ближайшая остановка: ${p.stop}` : `${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}`;
      const value = `${p.lat.toFixed(6)},${p.lon.toFixed(6)}`;
      const input = h("input", { class: "mapfield", id: "mapSaveKey", placeholder: "дом, работа, спорт…", "aria-label": "Название места" }) as HTMLInputElement;
      const save = async () => {
        const key = input.value.trim().toLowerCase();
        if (!key) return input.focus();
        await this.ctx.savePlace({ key, label: p.name ?? p.stop ?? value, lat: p.lat, lon: p.lon });
        this.pick = undefined;
        this.map?.clearPick();
        this.refresh();
      };
      input.addEventListener("keydown", (e) => (e as KeyboardEvent).key === "Enter" && save());
      kids.push(
        h("h3", {}, title),
        h("p", { class: "muted small" }, sub),
        h("button", { class: "btn primary", type: "button", onclick: () => this.ctx.routeTo({ value: p.place ? p.place.key : value, label: p.place?.key ?? p.name ?? p.stop ?? "точка на карте" }) }, "🧭 Маршрут сюда"),
        p.place
          ? h(
              "button",
              {
                class: "btn",
                type: "button",
                onclick: async () => {
                  if (!this.delAsk) {
                    this.delAsk = true;
                    return this.renderPanel();
                  }
                  await this.ctx.deletePlace(p.place!.key);
                  this.pick = undefined;
                  this.map?.clearPick();
                  this.refresh();
                },
              },
              this.delAsk ? "Точно удалить?" : "Удалить место",
            )
          : this.saving
            ? h("div", { class: "mapsave" }, input, h("button", { class: "btn", type: "button", onclick: save }, "Сохранить"))
            : h("button", { class: "btn", type: "button", onclick: () => ((this.saving = true), this.renderPanel(), setTimeout(() => (document.getElementById("mapSaveKey") as HTMLInputElement)?.focus(), 30)) }, "⭐ Сохранить место"),
        h("button", { class: "btn small", type: "button", onclick: () => ((this.pick = undefined), this.map?.clearPick(), this.renderPanel()) }, "Закрыть"),
      );
    } else if (this.preview) {
      kids.push(
        h("h3", {}, this.preview.title),
        h("p", { class: "muted small" }, "Вариант из поиска. Линии — по данным Transitous."),
        h("button", { class: "btn primary", type: "button", onclick: () => this.ctx.startOption(this.preview!.index) }, "Еду"),
        h("button", { class: "btn small", type: "button", onclick: () => ((this.preview = undefined), this.refresh(true)) }, "Убрать вариант"),
      );
    } else {
      const t = this.ctx.tripTitle();
      kids.push(
        h("h3", {}, t ? t : "Куда едем?"),
        h("p", { class: "muted small" }, t ? "Поездка на карте: линии, остановки и сам транспорт по живым данным." : "Щёлкните по карте, чтобы выбрать цель, или по своему месту."),
      );
    }
    this.panel.replaceChildren(...(kids.filter(Boolean) as Node[]));
  }
}
