/**
 * Shortlists (C2): every requisition ranked by profile matching, as a funnel —
 * CVs scanned, likely matches, AI-checked, strong fits, shortlisted, best score.
 * A draft or a role waiting for approval is listed as "not ranked yet".
 */
import { Link, createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";

import { EmptyState, PageHeader } from "@/components/ats";
import { MatchFunnelStats, MatchFunnelStatus } from "@/components/MatchFunnel";
import { Badge } from "@/components/ui/badge";
import { notRankedLabel, rerankRefusal } from "@/lib/shortlist";
import { listRankedRequisitionsFn } from "@/lib/shortlist.functions";
import { requireRouteCapability } from "@/lib/route-guard";

export const Route = createFileRoute("/shortlists/")({
  beforeLoad: requireRouteCapability,
  head: () => ({ meta: [{ title: "Shortlists — ATSIQ" }] }),
  component: ShortlistsPage,
});

function ShortlistsPage() {
  const list = useServerFn(listRankedRequisitionsFn);
  const q = useQuery({
    queryKey: ["ranked_requisitions"],
    queryFn: () => list(),
    refetchInterval: (s) =>
      s.state.data?.some((r) => r.runStatus === "queued" || r.runStatus === "running")
        ? 10_000
        : false,
  });
  return (
    <div className="space-y-6">
      <PageHeader title="Shortlists" />
      {q.data?.length ? (
        <div className="panel divide-y">
          {q.data.map((r) => (
            <Link
              key={r.id}
              to="/shortlists/$requisitionId"
              params={{ requisitionId: r.id }}
              className="flex flex-wrap items-center gap-3 p-4 hover:bg-muted/50"
            >
              {/* On a phone the status wraps below the title instead of cutting it short. */}
              <div className="min-w-[12rem] flex-1">
                <div className="truncate font-medium">{r.title}</div>
                <div className="num text-xs text-muted-foreground">{r.code}</div>
              </div>
              {!r.ranked && r.runStatus !== "queued" && r.runStatus !== "running" ? (
                <Badge
                  variant="outline"
                  className="text-muted-foreground"
                  title={rerankRefusal(r.status) ?? undefined}
                >
                  {notRankedLabel(r.status)}
                </Badge>
              ) : (
                <>
                  <MatchFunnelStatus
                    funnel={r.funnel}
                    runStatus={r.runStatus}
                    weightsStale={r.weightsStale}
                    lastRunAt={r.lastRunAt}
                  />
                  <MatchFunnelStats funnel={r.funnel} />
                </>
              )}
            </Link>
          ))}
        </div>
      ) : q.isLoading ? null : (
        <EmptyState title="No roles to rank yet" />
      )}
    </div>
  );
}
