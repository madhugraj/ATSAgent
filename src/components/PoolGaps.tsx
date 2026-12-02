/**
 * Where the pool falls short, per open role: each must-have with the share of
 * the role's reviewed candidates whose CV shows it, hardest first. Built from
 * the requirement verdicts behind Shortlists; links to the role's shortlist.
 */
import { Link } from "@tanstack/react-router";

import type { RolePoolGaps } from "@/lib/org-ontology.functions";

const tone = (pct: number) =>
  pct < 15 ? "bg-red-500" : pct < 40 ? "bg-amber-500" : "bg-emerald-500";

export function PoolGaps({ roles }: { roles: RolePoolGaps[] }) {
  return (
    <div className="grid grid-cols-1 gap-3 px-4 py-3 lg:grid-cols-2">
      {roles.map((r) => (
        <Link
          key={r.requisitionId}
          to="/shortlists/$requisitionId"
          params={{ requisitionId: r.requisitionId }}
          className="rounded-xl border border-border bg-card p-4 transition-colors hover:bg-muted/40"
        >
          <div className="flex items-baseline justify-between gap-3">
            <p className="text-sm font-semibold leading-snug">{r.title}</p>
            <p className="shrink-0 text-xs tabular-nums text-muted-foreground">
              {r.strong} strong of {r.reviewed}
            </p>
          </div>
          <ul className="mt-3 space-y-2">
            {r.gaps.slice(0, 4).map((g) => (
              <li key={g.requirement} className="text-[0.8125rem]">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="line-clamp-1" title={g.requirement}>
                    {g.requirement}
                  </span>
                  <span className="shrink-0 font-medium tabular-nums">{g.metPct}%</span>
                </div>
                <div className="mt-1 h-1.5 rounded-full bg-muted">
                  <div
                    className={`h-1.5 rounded-full ${tone(g.metPct)}`}
                    style={{ width: `${Math.max(2, g.metPct)}%` }}
                  />
                </div>
              </li>
            ))}
          </ul>
        </Link>
      ))}
    </div>
  );
}
