// What a New design page hears while Claude is still writing.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { heard, passOn, wasUnderWay } from "../src/server/following.ts";

// Each test starts an hour after the one before. By then everything it held is gone.
let hours = 0;
beforeEach(() => void vi.useFakeTimers({ now: ++hours * 3_600_000 }));
afterEach(() => void vi.useRealTimers());

const write = (call: string, input: Record<string, unknown>, { whole = false, stopped = "", person = "ana" } = {}) => passOn(person, call, { input, whole, stopped });

test("nothing is held while nobody waits for it", () => {
  const since = Date.now();
  expect(write("one", { name: "Vase" })).toBe(false);
  expect(heard("ana", since)).toBeUndefined();
  // Now there is a page. It's gone once it stops asking.
  expect(write("one", { name: "Vase" })).toBe(true);
  vi.advanceTimersByTime(91_000);
  expect(write("one", { name: "Vase" })).toBe(false);
  expect(heard("ana", since)).toBeUndefined();
});

test("a page follows one request to its end, and then the next", () => {
  const since = Date.now();
  heard("ana", since);
  write("one", { name: "Sta" });
  write("one", { name: "Stand", parts: [] });
  expect(heard("ana", since, "one")).toEqual({ call: "one", step: 2, input: { name: "Stand", parts: [] }, whole: false, stopped: "" });
  // Another chat doesn't get in between.
  write("two", { name: "Hook" });
  expect(heard("ana", since, "one")!.call).toBe("one");
  expect(heard("ana", since)!.call).toBe("two");
  // A mistake keeps what was there.
  passOn("ana", "one", { whole: false, stopped: "A mistake" });
  expect(heard("ana", since, "two")!.call).toBe("two");
  write("two", { name: "Hook", parts: [] }, { whole: true });
  write("three", { name: "Box" });
  expect(heard("ana", since, "two")!.call).toBe("three");
});

test("a page for a design hears about changes to that design, and other pages don't", () => {
  const since = Date.now();
  heard("ana", since);
  write("one", { name: "Stand" }, { whole: true });
  write("two", { model_id: "abc", plan: "Make it taller" });
  write("three", { model_id: "xyz", plan: "Another one" });
  expect(heard("ana", since)!.call).toBe("one");
  expect(heard("ana", since, "one", "abc")!.call).toBe("two");
  expect(heard("ana", since, "", "other")).toBeUndefined();
});

test("a page doesn't hear what started before it, or what belongs to someone else", () => {
  const early = Date.now();
  heard("ana", early);
  write("one", { name: "Vase " });
  vi.advanceTimersByTime(10);
  const since = Date.now();
  expect(heard("ana", since)).toBeUndefined();
  write("one", { name: "Vase ", parts: [] });
  expect(heard("ana", since)).toBeUndefined();
  expect(heard("ben", early)).toBeUndefined();
  const made = { name: "Vase", sliders: {}, parts: [] };
  expect([wasUnderWay("ana", since, made), wasUnderWay("ana", early, made), wasUnderWay("ben", since, made)]).toEqual([true, false, false]);
});

test("asking for the same thing again gives the same name again, and the page still finds the right one", () => {
  const vase = (width: number, code = "return box(width, 10, 10);") => ({ name: "Vase", sliders: { width: { label: "Width", value: width } }, parts: [{ name: "body", code }] });
  const since = Date.now() + 10, old = (design: ReturnType<typeof vase>) => wasUnderWay("ana", since, design);
  heard("ana", since);
  write("one", vase(10), { whole: true });
  vi.advanceTimersByTime(10);
  write("two", { name: "Vase", sliders: { width: null }, parts: "ret" });
  expect(old(vase(10))).toBe(true);
  write("two", vase(20), { whole: true });
  expect([old(vase(10)), old(vase(20)), old(vase(20, "return ball(width);"))]).toEqual([true, false, true]);
});
