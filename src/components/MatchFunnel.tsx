/**
 * A role's matching funnel, drawn the same way wherever it appears (Shortlists,
 * a role's shortlist, the matching page's pool) from the one server-side count
 * (matchFunnels in src/lib/shortlist.functions.ts).
 */
import { Loader2 } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import type { MatchFunnel } from "@/lib/shortlist.functions";

export function MatchFunnelStatus({
  funnel,
  runStatus,
}: {
  funnel: MatchFunnel;
  runStatus: string | null | undefined;
}) {
  const running = runStatus === "queued" || runStatus === "running";
  if (funnel.waiting > 0)
    return running ? (
      <Badge variant="secondary" className="gap-1">
        <Loader2 className="size-3 animate-spin" /> checking {funnel.waiting} more
      </Badge>
    ) : (
      <Badge variant="destructive">{funnel.waiting} not checked</Badge>
    );
  return running ? (
    <Badge variant="secondary" className="gap-1">
      <Loader2 className="size-3 animate-spin" /> ranking
    </Badge>
  ) : null;
}

export function MatchFunnelStats({
  funnel,
  compact = false,
}: {
  funnel: MatchFunnel;
  /** Two rows for narrow columns (the matching page's pool panel). */
  compact?: boolean;
}) {
  const cells: [string, number | string][] = [
    ["Scanned", funnel.scanned],
    ["Keyword match", funnel.keyword],
    ["AI-checked", funnel.checked],
    ["Probable 60+", funnel.probable],
    ["Strong 75+", funnel.strong],
    ["Shortlisted", funnel.shortlisted],
    ["Best", funnel.best ?? "–"],
  ];
  return (
    <dl
      className={
        compact
          ? "grid grid-cols-3 gap-x-3 gap-y-2 text-sm"
          : "grid grid-cols-7 gap-5 text-right text-sm"
      }
    >
      {cells.map(([label, n]) => (
        <div key={label}>
          <dt className={`text-xs text-muted-foreground ${compact ? "" : "whitespace-nowrap"}`}>
            {label}
          </dt>
          <dd className={`num ${label === "Best" ? "font-medium" : ""}`}>{n}</dd>
        </div>
      ))}
    </dl>
  );
}
