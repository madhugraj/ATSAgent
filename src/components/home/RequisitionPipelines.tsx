import { Link } from "@tanstack/react-router";
import { ArrowRight } from "lucide-react";

import { type Application, type MatchScore, type Requisition } from "@/lib/data";
import { sourceLabel } from "@/lib/job-channels";
import { canonical, stalledDays, type Stage } from "@/lib/lifecycle";
import { Legend, StackedBar, type Segment } from "./RequisitionInsights";

export const STAGE_GROUPS = [
  { key: "new", label: "New", cls: "bg-slate-300 dark:bg-slate-600" },
  { key: "screened", label: "AI screened", cls: "bg-sky-400" },
  { key: "shortlisted", label: "Shortlisted", cls: "bg-indigo-500" },
  { key: "interview", label: "Interviewing", cls: "bg-violet-500" },
  { key: "offer", label: "Offer", cls: "bg-emerald-500" },
  { key: "parked", label: "Parked", cls: "bg-amber-400" },
] as const;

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
  avgMatch: number | null;
  pastSla: number;
  stages: Segment[];
  addedBy: { label: string; agent: boolean; count: number }[];
};

export function pipelineRows(
  requisitions: Requisition[],
  applications: Application[],
  scoreMap: Map<string, MatchScore>,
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
      return {
        requisition,
        inPlay: live.length,
        shortlisted: live.filter((a) => SHORTLISTED_ON.has(canonical(a.stage as Stage))).length,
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

/** Every open requisition with its live candidates, who added them, and what is waiting. */
export function RequisitionPipelines({ rows }: { rows: PipelineRow[] }) {
  const total = (pick: (r: PipelineRow) => number) => rows.reduce((s, r) => s + pick(r), 0);
  return (
    <section className="p-5 sm:p-7" data-testid="requisition-pipelines">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-semibold">Open requisitions</h2>
        <Legend items={STAGE_GROUPS} />
      </div>
      <div className="overflow-x-auto rounded-md border border-border">
        <table className="w-full min-w-[760px] text-left text-sm">
          <thead className="border-b border-border bg-surface-2/70 text-xs text-muted-foreground">
            <tr>
              <th className="px-4 py-3 font-semibold">Requisition</th>
              <th className="px-4 py-3 text-right font-semibold">Candidates</th>
              <th className="w-40 px-4 py-3 font-semibold">Stages</th>
              <th className="px-4 py-3 font-semibold">Added by</th>
              <th className="px-4 py-3 text-right font-semibold">Shortlisted</th>
              <th className="px-4 py-3 text-right font-semibold">Avg match</th>
              <th className="px-4 py-3 text-right font-semibold">Past SLA</th>
              <th className="px-4 py-3" />
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rows.map((row) => (
              <tr key={row.requisition.id} className="transition-colors hover:bg-surface-2/70">
                <td className="px-4 py-3">
                  <div className="font-semibold">{row.requisition.title}</div>
                  <div className="num text-xs text-muted-foreground">{row.requisition.code}</div>
                </td>
                <td className="num px-4 py-3 text-right font-semibold">{row.inPlay}</td>
                <td className="px-4 py-3">
                  <StackedBar segments={row.stages} />
                </td>
                <td className="px-4 py-3">
                  {row.addedBy.length ? (
                    <div className="flex flex-wrap gap-1.5">
                      {row.addedBy.map((b) => (
                        <span
                          key={b.label}
                          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs ${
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
                <td className="num px-4 py-3 text-right">{row.shortlisted || "—"}</td>
                <td className="num px-4 py-3 text-right">
                  {row.avgMatch === null ? "—" : `${row.avgMatch}%`}
                </td>
                <td
                  className={`num px-4 py-3 text-right ${row.pastSla ? "font-semibold text-warning" : ""}`}
                >
                  {row.pastSla || "—"}
                </td>
                <td className="px-4 py-3 text-right">
                  <Link
                    to="/requisitions/$id"
                    params={{ id: row.requisition.id }}
                    aria-label={`Open ${row.requisition.title}`}
                    className="inline-flex text-muted-foreground hover:text-foreground"
                  >
                    <ArrowRight className="size-4" />
                  </Link>
                </td>
              </tr>
            ))}
            {rows.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-4 py-10 text-center text-muted-foreground">
                  No open requisitions.
                </td>
              </tr>
            ) : null}
          </tbody>
          {rows.length > 1 ? (
            <tfoot className="border-t border-border bg-surface-2/40 text-xs text-muted-foreground">
              <tr>
                <td className="px-4 py-2.5 font-semibold">Total</td>
                <td className="num px-4 py-2.5 text-right font-semibold">
                  {total((r) => r.inPlay)}
                </td>
                <td />
                <td />
                <td className="num px-4 py-2.5 text-right">{total((r) => r.shortlisted)}</td>
                <td />
                <td className="num px-4 py-2.5 text-right">{total((r) => r.pastSla)}</td>
                <td />
              </tr>
            </tfoot>
          ) : null}
        </table>
      </div>
    </section>
  );
}
