// OpenStreetMap opening hours (`opening_hours`), the common forms people actually enter:
// «Mo-Fr 08:00-18:00; Sa 09:00-14:00», «Mo,We 10:00-12:00,14:00-18:00», «24/7», «Su off»,
// «Fr,Sa 11:00-02:00» (past midnight), «Mo-Fr 07:00-19:00, Sa 08:00-16:00».
// Anything fancier (months, sunrise, week numbers) → «unknown», never a guess.

const DAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
const RU_DAYS = ["пн", "вт", "ср", "чт", "пт", "сб", "вс"];

/** Minutes from midnight, per weekday (0 = Monday); ends may pass 24:00 (open past midnight). */
export type Week = [number, number][][];

export function parseHours(raw: string | undefined): Week | undefined {
  if (!raw) return undefined;
  const s = raw.trim();
  if (/^24\/7$/.test(s)) return DAYS.map(() => [[0, 1440]]);
  const week: Week = DAYS.map(() => []);
  // Rules: «;» replaces what earlier rules said for those days, «, » before a day adds to it.
  const rules: { text: string; add: boolean }[] = [];
  for (const part of s.split(/\s*;\s*/)) {
    const sub = part.split(/,\s+(?=(?:Mo|Tu|We|Th|Fr|Sa|Su|PH)\b)/);
    sub.forEach((t, i) => t.trim() && rules.push({ text: t.trim(), add: i > 0 }));
  }
  for (const r of rules) {
    const m = /^((?:(?:Mo|Tu|We|Th|Fr|Sa|Su|PH)(?:-(?:Mo|Tu|We|Th|Fr|Sa|Su))?)(?:,(?:Mo|Tu|We|Th|Fr|Sa|Su|PH)(?:-(?:Mo|Tu|We|Th|Fr|Sa|Su))?)*)?\s*(.*)$/.exec(r.text);
    if (!m) return undefined;
    const daysPart = m[1];
    const rest = m[2].trim();
    let days: number[] = [0, 1, 2, 3, 4, 5, 6];
    if (daysPart) {
      days = [];
      for (const d of daysPart.split(",")) {
        if (d === "PH") continue; // public holidays: not modelled, ignore the rule part
        const [a, b] = d.split("-");
        const ia = DAYS.indexOf(a);
        const ib = b ? DAYS.indexOf(b) : ia;
        if (ia < 0 || ib < 0) return undefined;
        for (let k = ia; ; k = (k + 1) % 7) {
          days.push(k);
          if (k === ib) break;
        }
      }
      if (!days.length) continue; // «PH off» and the like
    }
    let spans: [number, number][] = [];
    if (/^(off|closed)$/i.test(rest)) spans = [];
    else if (rest === "" && daysPart) spans = [[0, 1440]];
    else {
      for (const t of rest.split(/\s*,\s*/)) {
        const x = /^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})\+?$/.exec(t);
        if (!x) return undefined;
        const a = +x[1] * 60 + +x[2];
        let b = +x[3] * 60 + +x[4];
        if (a > 1440 || b > 2880) return undefined;
        if (b <= a) b += 1440; // past midnight
        spans.push([a, b]);
      }
    }
    for (const d of days) week[d] = r.add ? [...week[d], ...spans] : spans.slice();
  }
  return week;
}

export interface OpenState {
  open: boolean;
  /** «до 22:00», «до 02:00», «откроется в 10:00», «откроется в пн в 09:00», «круглосуточно». */
  text: string;
}

const hm = (m: number) => `${String(Math.floor((m % 1440) / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

/** Open now? `day` 0 = Monday, `min` minutes since midnight (Berlin). */
export function openState(week: Week | undefined, day: number, min: number): OpenState | undefined {
  if (!week) return undefined;
  if (week.every((d) => d.length === 1 && d[0][0] === 0 && d[0][1] >= 1440)) return { open: true, text: "круглосуточно" };
  const prev = (day + 6) % 7;
  const now: [number, number][] = [...week[day].map(([a, b]) => [a, b] as [number, number]), ...week[prev].filter(([, b]) => b > 1440).map(([a, b]) => [a - 1440, b - 1440] as [number, number])];
  const cur = now.find(([a, b]) => a <= min && min < b);
  if (cur) {
    // Follow on to a span that starts right where this one ends (e.g. «-24:00» then «00:00-»).
    let end = cur[1];
    const next = week[(day + 1) % 7].find(([a]) => a === 0);
    if (end >= 1440 && next && end - 1440 >= next[0]) end = Math.max(end, 1440 + next[1]);
    return { open: true, text: end >= 1440 + 1440 ? "круглосуточно" : `до ${hm(end)}` };
  }
  const later = week[day].filter(([a]) => a > min).sort((x, y) => x[0] - y[0])[0];
  if (later) return { open: false, text: `откроется в ${hm(later[0])}` };
  for (let k = 1; k <= 7; k++) {
    const d = (day + k) % 7;
    const first = week[d].slice().sort((x, y) => x[0] - y[0])[0];
    if (first) return { open: false, text: k === 1 ? `откроется завтра в ${hm(first[0])}` : `откроется в ${RU_DAYS[d]} в ${hm(first[0])}` };
  }
  return { open: false, text: "закрыто" };
}
