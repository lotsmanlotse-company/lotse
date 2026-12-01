// Stand-in for the Claude runtime in the headless UI check. Plain JS: injected as text.
(() => {
  const cfg = window.__cfg || {};
  if (cfg.mini) localStorage.setItem("lotse.mode", "mini");
  const log = (window.__log = []);
  const mcp = {
    async callTool(_s, tool, input) {
      log.push([tool, input]);
      if (tool === "lotse_about") return { payload: { version: cfg.core || "0.4.0", settings: { db_keys: "заданы" } } };
      if (tool === "plan_trip") return { payload: await window.__plan() };
      if (tool === "trip_status") {
        const p = await window.__plan();
        const leg = p.raw_itineraries[0].legs.find((l) => l.tripId === input.trip_id);
        const late = (iso) => new Date(new Date(iso).getTime() + (input.trip_id === "trip-2" ? 3 : 0) * 60000).toISOString();
        leg.from.departure = late(leg.from.departure || leg.startTime);
        leg.to.arrival = late(leg.to.arrival || leg.endTime);
        return { payload: { line: "x", checked_at: "now", source: "Transitous", raw_trip: Object.assign({}, p.raw_itineraries[0], { legs: [leg] }) } };
      }
      if (tool === "map_fetch") {
        if (input.url.includes("/styles/")) return { payload: { json: { version: 8, sources: {}, layers: [{ id: "bg", type: "background", paint: { "background-color": "#eceee9" } }], glyphs: "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf" } } };
        return { payload: { base64: "", content_type: "application/x-protobuf" } };
      }
      if (tool === "reverse_geocode") return { payload: { results: [{ name: "Lützner Straße 90", type: "ADDRESS" }, { name: "Leipzig, Lindenauer Markt", type: "STOP" }] } };
      if (tool === "find_place") return { payload: { results: [{ name: "Karl-Liebknecht-Straße 12", city: "Leipzig", lat: 51.3247, lon: 12.3721 }] } };
      throw { code: "tool_error", message: "?" };
    },
  };
  const sample = Object.assign(
    async (_input, opts) => {
      const text = "⚠️ Есть риск: пересадка на трамвай 1 в Schönauer/Ratzelstr. с запасом 6 мин — нормально, но идите без остановок. Выходите в 07:01.";
      if (opts && opts.onText) opts.onText({ text, delta: text });
      return { text, truncated: false };
    },
    { limits: async () => ({ maxPromptBytes: 262144, tools: { maxCount: 8 } }) },
  );
  const win = { setOptions: async () => ({ applied: "now", reloading: false }), show: async () => {}, hide: async () => {} };
  const desktop = cfg.installed
    ? {
        install: { state: async () => "installed" },
        window: win,
        app: { dock: { setIcon: async () => ({ written: true }) } },
        permissions: {
          state: async () => ({ notifications: "prompt", "menu-bar": "prompt", shortcuts: "prompt", overlay: "prompt", "full-access": "unavailable" }),
          request: async () => ({ notifications: "granted", "menu-bar": "granted", shortcuts: "granted", overlay: "granted" }),
          manage: async () => {},
        },
        notification: { show: async (o) => log.push(["notify", o.body]) },
        tray: { set: async (o) => (log.push(["tray", o.title, o.toolTip]), true) },
        globalShortcut: { register: async () => true },
      }
    : { install: { state: async () => "available" } };
  const caps = { mcp, sample, desktop, db: null, tts: null, dictation: null };
  window.claude = { use: async (n) => (n in caps ? caps[n] : null) };
})();
