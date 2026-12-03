import { Link } from "@tanstack/react-router";

import type { Application, MatchScore, Requisition } from "@/lib/data";
import { canonical, type Stage } from "@/lib/lifecycle";

const CLOSED = new Set<Stage>(["joined", "rejected", "withdrawn"]);

export const MATCH_BANDS = [
  { key: "strong", label: "75+", min: 75, cls: "bg-emerald-500" },
  { key: "good", label: "60–74", min: 60, cls: "bg-sky-500" },
  { key: "fair", label: "40–59", min: 40, cls: "bg-amber-400" },
  { key: "weak", label: "Under 40", min: 0, cls: "bg-rose-400" },
] as const;

export type Segment = { key: string; label: string; value: number; cls: string };

export function StackedBar({ segments }: { segments: Segment[] }) {
  const total = segments.reduce((s, x) => s + x.value, 0);
  if (!total) return <div className="h-2.5 rounded-full bg-secondary" />;
  return (
    <div className="flex h-2.5 overflow-hidden rounded-full bg-secondary">
      {segments
        .filter((s) => s.value > 0)
        .map((s) => (
          <div
            key={s.key}
            className={s.cls}
            style={{ width: `${(s.value / total) * 100}%` }}
            title={`${s.label}: ${s.value}`}
          />
        ))}
    </div>
  );
}

export function Legend({ items }: { items: readonly { label: string; cls: string }[] }) {
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1 text-[0.6875rem] text-muted-foreground">
      {items.map((i) => (
        <span key={i.label} className="inline-flex items-center gap-1.5">
          <span className={`size-2 rounded-full ${i.cls}`} />
          {i.label}
        </span>
      ))}
    </div>
  );
}

function ReqRows({
  rows,
}: {
  rows: { requisition: Requisition; segments: Segment[]; right: string }[];
}) {
  return (
    <div className="space-y-3">
      {rows.map((r) => (
        <Link
          key={r.requisition.id}
          to="/requisitions/$id"
          params={{ id: r.requisition.id }}
          className="block rounded-md px-1 py-0.5 hover:bg-surface-2/70"
        >
          <div className="mb-1 flex items-baseline justify-between gap-3 text-xs">
            <span className="truncate font-medium">{r.requisition.title}</span>
            <span className="num shrink-0 text-muted-foreground">{r.right}</span>
          </div>
          <StackedBar segments={r.segments} />
        </Link>
      ))}
    </div>
  );
}

/** Match-score bands per requisition over its live, scored candidates. */
export function MatchQuality({
  requisitions,
  applications,
  scoreMap,
}: {
  requisitions: Requisition[];
  applications: Application[];
  scoreMap: Map<string, MatchScore>;
}) {
  const rows = requisitions
    .filter((r) => r.status === "approved")
    .map((requisition) => {
      const scores = applications
        .filter(
          (a) => a.requisition_id === requisition.id && !CLOSED.has(canonical(a.stage as Stage)),
        )
        .map((a) => scoreMap.get(a.id)?.overall_score)
        .filter((s): s is number => typeof s === "number");
      const band = (min: number, max: number) => scores.filter((s) => s >= min && s < max).length;
      const segments = MATCH_BANDS.map((b, i) => ({
        key: b.key,
        label: b.label,
        cls: b.cls,
        value: band(b.min, i === 0 ? Infinity : MATCH_BANDS[i - 1]!.min),
      }));
      const avg = scores.length ? Math.round(scores.reduce((s, n) => s + n, 0) / scores.length) : 0;
      return {
        requisition,
        segments,
        scored: scores.length,
        right: `avg ${avg}% · ${scores.length}`,
      };
    })
    .filter((r) => r.scored > 0)
    .sort((a, b) => b.scored - a.scored);
  if (!rows.length) return null;
  return (
    <section className="p-5 sm:p-7" data-testid="match-quality">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-semibold">Match quality</h2>
        <Legend items={MATCH_BANDS} />
      </div>
      <ReqRows rows={rows} />
    </section>
  );
}

type Run = { application_id: string | null; recommendation: string | null };

const SCREEN_SEGMENTS = [
  { key: "advance", label: "Advance", cls: "bg-emerald-500" },
  { key: "hold", label: "Hold", cls: "bg-amber-400" },
  { key: "reject", label: "Not a fit", cls: "bg-rose-400" },
  { key: "pending", label: "Not called yet", cls: "bg-slate-300 dark:bg-slate-600" },
] as const;

const SHORTLISTED_ON = new Set<Stage>(["shortlisted", "l1", "l2", "l3", "offer", "hired"]);

/** Screening-call outcomes for each requisition's shortlisted candidates. */
export function ScreeningProgress({
  requisitions,
  applications,
  runs,
}: {
  requisitions: Requisition[];
  applications: Application[];
  runs: Run[];
}) {
  // Newest run per application (runs arrive newest first).
  const latest = new Map<string, string>();
  for (const r of runs)
    if (r.application_id && !latest.has(r.application_id))
      latest.set(r.application_id, (r.recommendation ?? "hold").toLowerCase());
  const rows = requisitions
    .filter((r) => r.status === "approved")
    .map((requisition) => {
      const apps = applications.filter(
        (a) =>
          a.requisition_id === requisition.id &&
          (SHORTLISTED_ON.has(canonical(a.stage as Stage)) || latest.has(a.id)),
      );
      const count = (k: string) =>
        apps.filter((a) => {
          const rec = latest.get(a.id);
          if (k === "pending") return !rec;
          if (k === "advance") return rec === "advance";
          if (k === "reject") return rec === "reject" || rec === "decline";
          return rec !== undefined && !["advance", "reject", "decline"].includes(rec);
        }).length;
      const segments = SCREEN_SEGMENTS.map((s) => ({ ...s, value: count(s.key) }));
      const called = apps.length - count("pending");
      return {
        requisition,
        segments,
        total: apps.length,
        right: `${called} of ${apps.length} called`,
      };
    })
    .filter((r) => r.total > 0)
    .sort((a, b) => b.total - a.total);
  if (!rows.length) return null;
  return (
    <section className="p-5 sm:p-7" data-testid="screening-progress">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-semibold">Screening</h2>
        <Legend items={SCREEN_SEGMENTS} />
      </div>
      <ReqRows rows={rows} />
    </section>
  );
}
