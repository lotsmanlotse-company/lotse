// The AI layer: Claude checks and explains, it never computes times. Every clock time in its
// answer must exist in the data it was given — otherwise the page says so and trusts the data.

import type { Lotse, MappedOption } from "./lotse.js";

export type Sample = ((input: string | { role: "user" | "assistant"; content: string }[], options?: Record<string, unknown>) => Promise<{ text: string; truncated: boolean }>) & {
  limits?: () => Promise<{ tools?: { maxCount: number } }>;
};

export const RULES = `Ты — ИИ-контролёр Lotse, личного помощника по транспорту в Германии (Лейпциг).
Правила:
- Время, линии, пути и опоздания бери только из данных ниже или из инструментов. Ничего не придумывай и не считай время сам, кроме простой разницы двух времён из данных.
- Нет данных — так и скажи.
- Отвечай по-русски, коротко и спокойно, простыми словами. Время — по Берлину.
- "delay_min" > 0 — опоздание. "tightest_transfer_min" — запас на самой короткой пересадке; меньше 3 мин — риск.
- "realtime_coverage": "schedule_only" — данных реального времени нет, только расписание.`;

/** What the controller sees: the option, the person's pace and the moment. */
export function controllerPrompt(o: MappedOption, ctx: { from: string; to: string; walkKmh: number; now: string; source: string }): string {
  const data = { from: ctx.from, to: ctx.to, now_berlin: ctx.now, walking_speed_kmh: ctx.walkKmh, option: o, source: ctx.source };
  return `${RULES}

Задача: перед выходом перепроверь этот маршрут и найди его слабое место.
Ответ — 2–4 коротких предложения без списков и заголовков:
1) начни с «✅ Надёжно», «⚠️ Есть риск» или «❌ Ненадёжно»;
2) назови слабое место (пересадка с малым запасом, опоздание, нет данных реального времени, отмена, сообщение о сбое) с цифрами из данных;
3) скажи, что сделать (например, выйти раньше, идти без остановок, посмотреть другой вариант).

Данные (JSON):
${JSON.stringify(data)}`;
}

/** Clock times like 08:14 that the answer mentions but the data does not contain. */
export function unknownTimes(answer: string, ...data: unknown[]): string[] {
  const haystack = data.map((d) => (typeof d === "string" ? d : JSON.stringify(d))).join("\n");
  const seen = new Set<string>();
  for (const m of answer.matchAll(/\b([01]?\d|2[0-3])[:.]([0-5]\d)\b/g)) {
    const t = `${m[1].padStart(2, "0")}:${m[2]}`;
    if (!haystack.includes(t)) seen.add(t);
  }
  return [...seen];
}

export const SAMPLE_ERRORS: Record<string, string> = {
  not_granted: "ИИ выключен для этого приложения. Его можно включить в меню разрешений приложения.",
  sampling_disabled: "ИИ недоступен в этом аккаунте Claude.",
  rate_limited: "Лимит обращений к Claude на сейчас исчерпан — попробуйте позже.",
  session_expired: "Войдите в Claude заново.",
  refused: "Claude не стал отвечать на этот вопрос. Переформулируйте.",
  empty_completion: "Claude ничего не ответил. Спросите короче.",
  prompt_too_large: "Слишком много данных для одного вопроса.",
  cancelled: "Остановлено.",
};

export function sampleError(e: any): string {
  return SAMPLE_ERRORS[e?.code] ?? "Не получилось спросить Claude. Попробуйте ещё раз.";
}

/** Page functions Claude may call while answering a question: Lotse Core tools, small results only. */
export function lotseTools(lotse: Lotse, extra: { tripState: () => unknown; profile: () => unknown }, log: (s: string) => void, sink: unknown[]) {
  const place = { type: "string", description: "Адрес, остановка, вокзал или «lat,lon»" };
  const slim = (x: any) => {
    if (x && typeof x === "object") {
      const { raw_itineraries: _r, raw_trip: _t, ...rest } = x;
      return rest;
    }
    return x;
  };
  const run = (name: string, label: string, fn: (i: Record<string, unknown>) => Promise<unknown>) => ({
    name,
    execute: async (i: Record<string, unknown>) => {
      log(label);
      const out = slim(await fn(i));
      sink.push(out);
      return out;
    },
  });
  return [
    {
      ...run("plan_trip", "Ищу маршрут…", (i) =>
        lotse.call("plan_trip", { from: String(i.from), to: String(i.to), ...(i.time ? { time: String(i.time) } : {}), ...(i.arrive_by ? { arrive_by: true } : {}), max_results: 3 }),
      ),
      description: "Маршрут с данными реального времени: отправление, прибытие, линии, пути, опоздания, запас на пересадках.",
      inputSchema: {
        type: "object",
        properties: { from: place, to: place, time: { type: "string", description: "ISO 8601 или ЧЧ:ММ сегодня (Берлин); пусто — сейчас" }, arrive_by: { type: "boolean" } },
        required: ["from", "to"],
      },
    },
    {
      ...run("departures", "Смотрю отправления…", (i) => lotse.call("departures", { stop: String(i.stop), count: 8 })),
      description: "Ближайшие отправления с остановки (трамваи, автобусы, S-Bahn, поезда) с опозданиями.",
      inputSchema: { type: "object", properties: { stop: place }, required: ["stop"] },
    },
    {
      ...run("station_board", "Смотрю табло DB…", (i) => lotse.call("station_board", { station: String(i.station) })),
      description: "Табло поездов DB: пути, смена пути, отмены, сообщения о сбоях.",
      inputSchema: { type: "object", properties: { station: { type: "string" } }, required: ["station"] },
    },
    {
      ...run("elevators", "Проверяю лифты…", (i) => lotse.call("elevators", { station: String(i.station) })),
      description: "Работают ли лифты и эскалаторы на вокзале DB.",
      inputSchema: { type: "object", properties: { station: { type: "string" } }, required: ["station"] },
    },
    {
      name: "current_trip",
      description: "Поездка, за которой Lotse следит сейчас: линии, живое время, запасы на пересадках. null — слежения нет.",
      execute: async () => {
        const out = extra.tripState();
        sink.push(out);
        return out;
      },
    },
    {
      name: "profile",
      description: "Профиль человека: скорость шага, запас на пересадки, сохранённые места.",
      execute: async () => {
        const out = extra.profile();
        sink.push(out);
        return out;
      },
    },
  ];
}
