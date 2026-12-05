/**
 * Per-feature AI request timeouts (perf plan). The gateway default is 120 s;
 * a CV parse normally takes 5–20 s, so waiting longer only holds the person
 * or the drain — a timed-out parse fails over to the organisation's secondary
 * provider instead.
 */
export const CV_PARSE_TIMEOUT_MS = 60_000;
