// Russian numbers in words, so the voice never has to guess a case or a stress:
// «в двадцать один ноль четыре», «через одну минуту», «запас две минуты».

const ONES = ["ноль", "один", "два", "три", "четыре", "пять", "шесть", "семь", "восемь", "девять", "десять", "одиннадцать", "двенадцать", "тринадцать", "четырнадцать", "пятнадцать", "шестнадцать", "семнадцать", "восемнадцать", "девятнадцать"];
const TENS = ["", "", "двадцать", "тридцать", "сорок", "пятьдесят", "шестьдесят", "семьдесят", "восемьдесят", "девяносто"];
const HUNDREDS = ["", "сто", "двести", "триста", "четыреста", "пятьсот", "шестьсот", "семьсот", "восемьсот", "девятьсот"];

/** "m" один/два · "f" одна/две · "facc" одну/две (через одну минуту). Up to 999; bigger stays digits. */
export function num(n: number, g: "m" | "f" | "facc" = "m"): string {
  if (!Number.isInteger(n) || n < 0 || n > 999) return String(n);
  if (n === 0) return ONES[0];
  const words: string[] = [];
  const h = Math.floor(n / 100);
  const r = n % 100;
  if (h) words.push(HUNDREDS[h]);
  if (r >= 20) {
    words.push(TENS[Math.floor(r / 10)]);
    if (r % 10) words.push(unit(r % 10, g));
  } else if (r > 0) words.push(unit(r, g));
  return words.join(" ");
}

function unit(d: number, g: "m" | "f" | "facc"): string {
  if (d === 1) return g === "f" ? "одна" : g === "facc" ? "одну" : "один";
  if (d === 2) return g === "m" ? "два" : "две";
  return ONES[d];
}

function plural(n: number, one: string, few: string, many: string): string {
  const a = n % 100;
  const b = n % 10;
  if (a >= 11 && a <= 14) return many;
  if (b === 1) return one;
  if (b >= 2 && b <= 4) return few;
  return many;
}

/** «три минуты», «одна минута»; `acc` — «через одну минуту». */
export function minutesRu(n: number, acc = false): string {
  return `${num(n, acc ? "facc" : "f")} ${plural(n, acc ? "минуту" : "минута", "минуты", "минут")}`;
}

export function hoursRu(n: number): string {
  return `${num(n)} ${plural(n, "час", "часа", "часов")}`;
}

/** "21:04" → «двадцать один ноль четыре», "08:00" → «восемь ноль-ноль». */
export function timeRu(hh: number, mm: number): string {
  const h = num(hh);
  if (mm === 0) return `${h} ноль-ноль`;
  if (mm < 10) return `${h} ноль ${num(mm)}`;
  return `${h} ${num(mm)}`;
}

/** Numbers in a Russian sentence → words: times, minutes with the right case, hours, counts. */
export function sayNumbers(s: string): string {
  return s
    .replace(/\b([01]?\d|2[0-3]):([0-5]\d)\b/g, (_m, h, m) => timeRu(+h, +m))
    .replace(/(^|[^а-яё])(через|на|идти|за|ещё|Через|На|Идти|За|Ещё)\s+(\d+)\s*мин(?:ут[ауы]?)?(?![а-яё])/g, (_m, pre, w, n) => `${pre}${w} ${minutesRu(+n, true)}`)
    .replace(/(\d+)\s*мин(?:ут[ауы]?)?(?![а-яё])/g, (_m, n) => minutesRu(+n))
    .replace(/(\d+)\s*ч(?![а-яё])/g, (_m, n) => hoursRu(+n))
    .replace(/остановок:\s*(\d+)/g, (_m, n) => `остановок: ${num(+n)}`);
}
