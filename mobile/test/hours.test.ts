import { test } from "node:test";
import assert from "node:assert/strict";
import { openState, parseHours } from "../src/hours.js";

const at = (raw: string, day: number, hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return openState(parseHours(raw), day, h * 60 + m);
};

test("opening hours: the forms people enter", () => {
  assert.deepEqual(at("Mo-Fr 08:00-18:00; Sa 09:00-14:00", 0, "09:30"), { open: true, text: "до 18:00" });
  assert.deepEqual(at("Mo-Fr 08:00-18:00; Sa 09:00-14:00", 0, "07:00"), { open: false, text: "откроется в 08:00" });
  assert.deepEqual(at("Mo-Fr 08:00-18:00; Sa 09:00-14:00", 5, "15:00"), { open: false, text: "откроется в пн в 08:00" });
  assert.deepEqual(at("Mo-Fr 08:00-18:00; Sa 09:00-14:00", 4, "19:00"), { open: false, text: "откроется завтра в 09:00" });
  assert.deepEqual(at("24/7", 3, "03:00"), { open: true, text: "круглосуточно" });
  assert.deepEqual(at("Mo,We 10:00-12:00,14:00-18:00", 2, "13:00"), { open: false, text: "откроется в 14:00" });
  assert.deepEqual(at("Mo-Su 11:00-23:00; Su off", 6, "12:00"), { open: false, text: "откроется завтра в 11:00" });
  // Past midnight: Friday's bar still open at 01:30 on Saturday.
  assert.deepEqual(at("Mo-Th 17:00-24:00; Fr,Sa 17:00-02:00", 5, "01:30"), { open: true, text: "до 02:00" });
  assert.deepEqual(at("Mo-Fr 07:00-19:00, Sa 08:00-16:00", 5, "10:00"), { open: true, text: "до 16:00" });
  assert.deepEqual(at("10:00-20:00", 6, "19:59"), { open: true, text: "до 20:00" });
  assert.deepEqual(at("Mo-Fr 09:00-18:00; PH off", 1, "12:00"), { open: true, text: "до 18:00" });
  assert.equal(parseHours("Jan-Mar Mo-Fr 09:00-17:00"), undefined, "months: unknown, not a guess");
  assert.equal(parseHours("sunrise-sunset"), undefined);
  assert.equal(parseHours(undefined), undefined);
});
