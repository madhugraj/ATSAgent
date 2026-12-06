/**
 * When insight building may run. Intake (CV parsing, claims, matching people
 * wait on) runs at once; building insights — CV terms, competencies, glossary
 * grouping, meaning links, the concept index and the organisation ontology —
 * runs only in the offline window, and only when new CVs or requisitions
 * arrived since the last build (each queue holds only new work).
 *
 * INSIGHT_WINDOW  "21:00-07:00" (local time in INSIGHT_TZ; may wrap midnight),
 *                 "always" or "never". Default 21:00-07:00.
 * INSIGHT_TZ      IANA time zone. Default Asia/Kolkata.
 * INSIGHT_WEEKENDS "off" to keep weekends out of the window. Default on.
 *
 * An administrator's "Rebuild now" opens the window for one organisation
 * until its queues are empty (org_insight_builds.requested_at,
 * src/server/insights.server.ts).
 */
const DEFAULT_WINDOW = "21:00-07:00";
const DEFAULT_TZ = "Asia/Kolkata";

const minutes = (hhmm: string) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

/** Whether `now` falls in the window (pure; the environment is passed in). */
export function inWindow(
  now: Date,
  cfg: { window?: string | undefined; tz?: string | undefined; weekends?: string | undefined } = {},
): boolean {
  const w = (cfg.window ?? DEFAULT_WINDOW).trim().toLowerCase();
  if (w === "always") return true;
  if (w === "never") return false;
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: cfg.tz || DEFAULT_TZ,
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  if (cfg.weekends !== "off" && (get("weekday") === "Sat" || get("weekday") === "Sun")) return true;
  const [a, b] = w.split("-");
  const from = minutes(a ?? ""),
    to = minutes(b ?? "");
  if (from === null || to === null) return inWindow(now, { ...cfg, window: DEFAULT_WINDOW });
  const t = Number(get("hour")) * 60 + Number(get("minute"));
  return from <= to ? t >= from && t < to : t >= from || t < to;
}

/** Whether the offline window is open now, from the environment. */
export function windowOpen(now = new Date()): boolean {
  return inWindow(now, {
    window: process.env["INSIGHT_WINDOW"],
    tz: process.env["INSIGHT_TZ"],
    weekends: process.env["INSIGHT_WEEKENDS"],
  });
}
