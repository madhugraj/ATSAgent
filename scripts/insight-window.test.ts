/** The offline window for insight building (src/server/insight-window.ts). */
import { describe, expect, test } from "bun:test";

import { inWindow } from "../src/server/insight-window";

// Monday 7 December 2026, times in UTC (IST = UTC+5:30)
const at = (hhmmUtc: string, day = "07") => new Date(`2026-12-${day}T${hhmmUtc}:00Z`);

describe("inWindow", () => {
  test("default 21:00-07:00 IST wraps midnight", () => {
    expect(inWindow(at("08:30"), {})).toBe(false); // 14:00 IST
    expect(inWindow(at("15:29"), {})).toBe(false); // 20:59 IST
    expect(inWindow(at("15:30"), {})).toBe(true); // 21:00 IST
    expect(inWindow(at("01:29"), {})).toBe(true); // 06:59 IST
    expect(inWindow(at("01:30"), {})).toBe(false); // 07:00 IST
  });

  test("weekends are offline unless turned off", () => {
    expect(inWindow(at("08:30", "06"), {})).toBe(true); // Sunday 14:00 IST
    expect(inWindow(at("08:30", "06"), { weekends: "off" })).toBe(false);
  });

  test("a window inside the day, another zone, always and never", () => {
    const cfg = { window: "19:00-21:00", weekends: "off" };
    expect(inWindow(at("13:30"), cfg)).toBe(true); // 19:00 IST
    expect(inWindow(at("15:30"), cfg)).toBe(false); // 21:00 IST
    expect(inWindow(at("23:30"), { window: "23:00-05:00", tz: "UTC" })).toBe(true);
    expect(inWindow(at("08:30"), { window: "always" })).toBe(true);
    expect(inWindow(at("17:30"), { window: "never" })).toBe(false);
  });

  test("a malformed window falls back to the default", () => {
    expect(inWindow(at("17:30"), { window: "nonsense" })).toBe(true);
    expect(inWindow(at("08:30"), { window: "nonsense" })).toBe(false);
  });
});
