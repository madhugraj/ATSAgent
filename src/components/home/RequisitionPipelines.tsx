import { Link } from "@tanstack/react-router";
import { ArrowRight } from "lucide-react";

import { type Application, type MatchScore, type Requisition } from "@/lib/data";
import { sourceLabel } from "@/lib/job-channels";
import { canonical, stalledDays, type Stage } from "@/lib/lifecycle";

export const STAGE_GROUPS = [
  { key: "new", label: "New", cls: "bg-slate-300 dark:bg-slate-600" },
  { key: "screened", label: "Below bar", cls: "bg-sky-400" },
  { key: "shortlisted", label: "Shortlisted", cls: "bg-indigo-500" },
  { key: "interview", label: "Interviewing", cls: "bg-violet-500" },
  { key: "offer", label: "Offer", cls: "bg-emerald-500" },
  { key: "parked", label: "On hold or kept for later", cls: "bg-amber-400" },
] as const;

type Segment = { key: string; label: string; value: number; cls: string };

function stageGroup(stage: Stage): string {
  const s = canonical(stage);
  if (s === "sourced" || s === "applied") return "new";
  if (s === "ai_screened") return "screened";
  if (s === "shortlisted") return "shortlisted";
  if (s === "l1" || s === "l2" || s === "l3") return "interview";
  if (s.startsWith("offer") || s === "hired") return "offer";
  return "parked";
}

/** Stages an application has left the pipeline at. */
const CLOSED = new Set<Stage>(["joined", "rejected", "withdrawn"]);
const SHORTLISTED_ON = new Set<Stage>(["shortlisted", "l1", "l2", "l3", "offer", "hired"]);

/**
 * Who put a candidate on a requisition. Agent sources are named after the
 * agent so the count never reads as work the team did.
 */
export function addedBy(source: string): { label: string; agent: boolean } {
  if (source === "agent_talent_pool") return { label: "Sourcing agent", agent: true };
  if (source === "pool_match") return { label: "Pool match", agent: true };
  if (source === "talent_pool") return { label: "Your team", agent: false };
  return { label: sourceLabel(source), agent: false };
}

export type PipelineRow = {
  requisition: Requisition;
  inPlay: number;
  shortlisted: number;
  called: number;
  avgMatch: number | null;
  pastSla: number;
  stages: Segment[];
  addedBy: { label: string; agent: boolean; count: number }[];
};

export function pipelineRows(
  requisitions: Requisition[],
  applications: Application[],
  scoreMap: Map<string, MatchScore>,
  screenedAppIds: Set<string>,
  slaDays: number | null | undefined,
): PipelineRow[] {
  return requisitions
    .filter((r) => r.status === "approved")
    .map((requisition) => {
      const live = applications.filter(
        (a) => a.requisition_id === requisition.id && !CLOSED.has(canonical(a.stage as Stage)),
      );
      const scores = live
        .map((a) => scoreMap.get(a.id)?.overall_score)
        .filter((s): s is number => typeof s === "number");
      const by = new Map<string, { label: string; agent: boolean; count: number }>();
      for (const a of live) {
        const who = addedBy(a.source);
        const row = by.get(who.label) ?? { ...who, count: 0 };
        row.count += 1;
        by.set(who.label, row);
      }
      const shortlisted = live.filter((a) => SHORTLISTED_ON.has(canonical(a.stage as Stage)));
      return {
        requisition,
        inPlay: live.length,
        shortlisted: shortlisted.length,
        called: shortlisted.filter((a) => screenedAppIds.has(a.id)).length,
        avgMatch: scores.length
          ? Math.round(scores.reduce((s, n) => s + n, 0) / scores.length)
          : null,
        pastSla: live.filter(
          (a) => stalledDays(a.stage as Stage, a.last_activity_at, slaDays ?? undefined) !== null,
        ).length,
        stages: STAGE_GROUPS.map((g) => ({
          ...g,
          value: live.filter((a) => stageGroup(a.stage as Stage) === g.key).length,
        })),
        addedBy: [...by.values()].sort((a, b) => b.count - a.count),
      };
    })
    .sort((a, b) => b.inPlay - a.inPlay);
}

function StackedBar({ segments }: { segments: Segment[] }) {
  const total = segments.reduce((s, x) => s + x.value, 0);
  return (
    <div className="flex h-1.5 overflow-hidden rounded-full bg-secondary">
      {total
        ? segments
            .filter((s) => s.value > 0)
            .map((s) => (
              <div
                key={s.key}
                className={s.cls}
                style={{ width: `${(s.value / total) * 100}%` }}
                title={`${s.label}: ${s.value}`}
              />
            ))
        : null}
    </div>
  );
}

function matchTone(avg: number): string {
  if (avg >= 75) return "text-emerald-600";
  if (avg >= 60) return "text-foreground";
  if (avg >= 40) return "text-warning";
  return "text-destructive";
}

/**
 * Every open requisition in one row: candidates, where they are, who added
 * them, match and screening. Columns follow the organisation's workflow.
 */
export function RequisitionPipelines({
  rows,
  showMatch,
  showScreening,
}: {
  rows: PipelineRow[];
  showMatch: boolean;
  showScreening: boolean;
}) {
  const sum = (pick: (r: PipelineRow) => number) => rows.reduce((s, r) => s + pick(r), 0);
  const th = "px-3 py-2 font-medium";
  const td = "px-3 py-2";
  return (
    <section className="p-5 sm:p-7" data-testid="requisition-pipelines">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-semibold">Open requisitions</h2>
        <div className="flex flex-wrap gap-x-3 gap-y-1 text-[0.6875rem] text-muted-foreground">
          {STAGE_GROUPS.map((g) => (
            <span key={g.key} className="inline-flex items-center gap-1.5">
              <span className={`size-1.5 rounded-full ${g.cls}`} />
              {g.label}
            </span>
          ))}
        </div>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[720px] text-left text-sm">
          <thead className="border-b border-border text-xs text-muted-foreground">
            <tr>
              <th className={th}>Requisition</th>
              <th className={`${th} text-right`}>Candidates</th>
              <th className={`${th} w-36`}>Stages</th>
              <th className={th}>Added by</th>
              {showMatch ? <th className={`${th} text-right`}>Match</th> : null}
              {showScreening ? <th className={`${th} text-right`}>Screened</th> : null}
              <th className={`${th} text-right`}>Past SLA</th>
              <th className="w-8" />
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rows.map((row) => (
              <tr key={row.requisition.id} className="group hover:bg-surface-2/60">
                <td className={td}>
                  <Link
                    to="/requisitions/$id"
                    params={{ id: row.requisition.id }}
                    className="font-medium hover:underline"
                  >
                    {row.requisition.title}
                  </Link>
                  <span className="num ml-2 text-xs text-muted-foreground">
                    {row.requisition.code}
                  </span>
                </td>
                <td className={`num ${td} text-right font-semibold`}>{row.inPlay || "—"}</td>
                <td className={td}>
                  <StackedBar segments={row.stages} />
                </td>
                <td className={td}>
                  {row.addedBy.length ? (
                    <div className="flex flex-wrap gap-1">
                      {row.addedBy.map((b) => (
                        <span
                          key={b.label}
                          className={`inline-flex items-center gap-1 rounded-full px-1.5 py-px text-[0.6875rem] ${
                            b.agent ? "bg-primary/10 text-primary" : "bg-secondary text-foreground"
                          }`}
                        >
                          {b.label}
                          <span className="num font-semibold">{b.count}</span>
                        </span>
                      ))}
                    </div>
                  ) : (
                    <span className="text-xs text-muted-foreground">No candidates yet</span>
                  )}
                </td>
                {showMatch ? (
                  <td
                    className={`num ${td} text-right ${row.avgMatch === null ? "" : matchTone(row.avgMatch)}`}
                  >
                    {row.avgMatch === null ? "—" : `${row.avgMatch}%`}
                  </td>
                ) : null}
                {showScreening ? (
                  <td className={`num ${td} text-right`}>
                    {row.shortlisted ? `${row.called}/${row.shortlisted}` : "—"}
                  </td>
                ) : null}
                <td
                  className={`num ${td} text-right ${row.pastSla ? "font-semibold text-warning" : ""}`}
                >
                  {row.pastSla || "—"}
                </td>
                <td className="pr-2 text-right">
                  <Link
                    to="/requisitions/$id"
                    params={{ id: row.requisition.id }}
                    aria-label={`Open ${row.requisition.title}`}
                    className="inline-flex text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100"
                  >
                    <ArrowRight className="size-3.5" />
                  </Link>
                </td>
              </tr>
            ))}
            {rows.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-3 py-8 text-center text-muted-foreground">
                  No open requisitions.
                </td>
              </tr>
            ) : null}
          </tbody>
          {rows.length > 1 ? (
            <tfoot className="border-t border-border text-xs text-muted-foreground">
              <tr>
                <td className={td}>Total</td>
                <td className={`num ${td} text-right font-semibold`}>{sum((r) => r.inPlay)}</td>
                <td />
                <td />
                {showMatch ? <td /> : null}
                {showScreening ? (
                  <td className={`num ${td} text-right`}>
                    {sum((r) => r.called)}/{sum((r) => r.shortlisted)}
                  </td>
                ) : null}
                <td className={`num ${td} text-right`}>{sum((r) => r.pastSla)}</td>
                <td />
              </tr>
            </tfoot>
          ) : null}
        </table>
      </div>
    </section>
  );
}
