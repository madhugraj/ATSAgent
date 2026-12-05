/**
 * How a run's time splits between the agent working and people deciding
 * (perf plan Phase 6). "Waiting" is the gap before each decision step — the
 * agent asked, a person answered; everything else is the agent's own steps.
 */
export type TimedStep = { kind: string; durationMs: number; at: string };

export function runTimeSplit(steps: TimedStep[]) {
  let workingMs = 0;
  let waitingMs = 0;
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i]!;
    if (s.kind === "decision") {
      const prev = steps[i - 1];
      if (prev) waitingMs += Math.max(0, Date.parse(s.at) - Date.parse(prev.at));
    } else workingMs += Math.max(0, s.durationMs);
  }
  return { workingMs, waitingMs };
}

/** "45 s", "3 min 5 s", "2 h 10 min", "3 d 4 h". */
export function spanLabel(ms: number) {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? `${m} min ${s % 60} s` : `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d} d ${h % 24} h` : `${d} d`;
}
