// Transport categories a person thinks in ("only trams", "no buses") mapped to MOTIS modes.

export type Category = "train" | "sbahn" | "tram" | "bus" | "subway";

export const CATEGORIES: Record<Category, { label: string; icon: string; modes: string[] }> = {
  train: { label: "Поезда", icon: "🚆", modes: ["HIGHSPEED_RAIL", "LONG_DISTANCE", "NIGHT_RAIL", "REGIONAL_RAIL"] },
  sbahn: { label: "S-Bahn", icon: "🚈", modes: ["SUBURBAN"] },
  tram: { label: "Трамваи", icon: "🚋", modes: ["TRAM"] },
  bus: { label: "Автобусы", icon: "🚌", modes: ["BUS", "COACH"] },
  subway: { label: "U-Bahn", icon: "🚇", modes: ["SUBWAY"] },
};

export const CATEGORY_ORDER: Category[] = ["train", "sbahn", "tram", "bus", "subway"];

const ALL_TRANSIT = ["HIGHSPEED_RAIL", "LONG_DISTANCE", "NIGHT_RAIL", "REGIONAL_RAIL", "SUBURBAN", "SUBWAY", "TRAM", "BUS", "COACH", "FERRY", "FUNICULAR", "AERIAL_LIFT", "OTHER"];

export function isCategory(x: string): x is Category {
  return x in CATEGORIES;
}

/** MOTIS modes for "only these" / "all but these"; undefined = no filter. */
export function modesFor(include: Category[] = [], exclude: Category[] = []): string[] | undefined {
  if (include.length) return [...new Set(include.flatMap((c) => CATEGORIES[c].modes))];
  if (exclude.length) {
    const out = new Set(exclude.flatMap((c) => CATEGORIES[c].modes));
    return ALL_TRANSIT.filter((m) => !out.has(m));
  }
  return undefined;
}

export function categoryOfMode(mode: string): Category | undefined {
  return CATEGORY_ORDER.find((c) => CATEGORIES[c].modes.includes(mode));
}

export function describeFilter(include: Category[] = [], exclude: Category[] = []): string | undefined {
  const names = (cs: Category[]) => cs.map((c) => CATEGORIES[c].label.toLowerCase()).join(", ");
  if (include.length) return `только ${names(include)}`;
  if (exclude.length) return `без: ${names(exclude)}`;
  return undefined;
}

// Words people type. "поезда" means any train, S-Bahn included; the buttons split them finer.
const WORDS: [string, Category[]][] = [
  ["поезд[а-яё]*|ж/?д|zug|züge|zuege|trains?|bahn", ["train", "sbahn"]],
  ["региональн[а-яё]*|дальн[а-яё]*|ice|regio", ["train"]],
  ["электричк[а-яё]*", ["sbahn", "train"]],
  ["s-?bahn|эс-?бан[а-яё]*|с-?бан[а-яё]*", ["sbahn"]],
  ["трамва[а-яё]*|tram|trams|straßenbahn(?:en)?|strassenbahn(?:en)?|strab", ["tram"]],
  ["автобус[а-яё]*|bus|busse|buses", ["bus"]],
  ["метро|u-?bahn", ["subway"]],
];
const KW = WORDS.map(([w]) => `(?:${w})`).join("|");
const LIST = `(?:${KW})(?:\\s*(?:,|и|und|and|\\+)\\s*(?:${KW}))*`;
const END = `(?=[\\s,.!?]|$)`;
const PHRASE = new RegExp(`(?:^|\\s)(только|лишь|без|кроме|nur|ohne|only|without|на|mit)\\s+(${LIST})${END}`, "iu");
const TRAILING = new RegExp(`\\s+(${LIST})\\s*$`, "iu");

function categoriesIn(list: string): Category[] {
  const out = new Set<Category>();
  for (const part of list.toLowerCase().split(/\s*(?:,|\sи\s|\sund\s|\sand\s|\+)\s*/)) {
    const word = part.trim();
    for (const [w, cats] of WORDS) if (new RegExp(`^(?:${w})$`, "iu").test(word)) cats.forEach((c) => out.add(c));
  }
  return CATEGORY_ORDER.filter((c) => out.has(c));
}

/** Takes "только трамваи", "без автобусов", or a trailing "трамваи" out of a message. */
export function extractCategories(text: string): { rest: string; include: Category[]; exclude: Category[] } {
  let rest = text;
  let include: Category[] = [];
  let exclude: Category[] = [];
  const m = PHRASE.exec(rest);
  if (m) {
    const cats = categoriesIn(m[2]);
    if (/^(без|кроме|ohne|without)$/i.test(m[1])) exclude = cats;
    else include = cats;
    rest = (rest.slice(0, m.index) + " " + rest.slice(m.index + m[0].length)).replace(/\s+/g, " ").trim();
  } else {
    const t = TRAILING.exec(rest);
    if (t && t.index > 0) {
      include = categoriesIn(t[1]);
      rest = rest.slice(0, t.index).trim();
    }
  }
  return { rest, include, exclude };
}
