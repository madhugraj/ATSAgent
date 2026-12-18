/**
 * A role's matching funnel, drawn the same way wherever it appears (Shortlists,
 * a role's shortlist, the matching page's pool) from the one server-side count
 * (matchFunnels in src/lib/shortlist.functions.ts).
 */
import { formatDistanceToNow } from "date-fns";
import { Loader2 } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import type { MatchFunnel } from "@/lib/shortlist.functions";

export function MatchFunnelStatus({
  funnel,
  runStatus,
  weightsStale = false,
  lastRunAt,
}: {
  funnel: MatchFunnel;
  runStatus: string | null | undefined;
  /** When the ranking last ran — shown so a person knows the scores are current. */
  lastRunAt?: string | null | undefined;
  /** The scores were computed with earlier weights than the role has now. */
  weightsStale?: boolean | undefined;
}) {
  const running = runStatus === "queued" || runStatus === "running";
  if (weightsStale)
    return (
      <Badge variant="outline" className="border-amber-500 text-amber-700">
        scored with earlier weights
        {lastRunAt ? ` · ${formatDistanceToNow(new Date(lastRunAt), { addSuffix: true })}` : ""}
      </Badge>
    );
  if (funnel.waiting > 0)
    return running ? (
      <Badge variant="secondary" className="gap-1">
        <Loader2 className="size-3 animate-spin" /> checking {funnel.waiting} more
      </Badge>
    ) : (
      <Badge variant="destructive">{funnel.waiting} not checked</Badge>
    );
  if (running)
    return (
      <Badge variant="secondary" className="gap-1">
        <Loader2 className="size-3 animate-spin" /> ranking
      </Badge>
    );
  return lastRunAt ? (
    <span className="text-xs text-muted-foreground" title={new Date(lastRunAt).toLocaleString()}>
      Ranked {formatDistanceToNow(new Date(lastRunAt), { addSuffix: true })} · current weights
    </span>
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
    ["On hold", funnel.held],
    ["Best", funnel.best ?? "–"],
  ];
  if (compact)
    return (
      <dl className="grid grid-cols-4 gap-x-2 gap-y-1.5 rounded-md bg-muted/40 p-2">
        {cells.map(([label, n]) => (
          <div key={label} className="min-w-0">
            <dd className={`num text-sm leading-tight ${label === "Best" ? "font-semibold" : ""}`}>
              {n}
            </dd>
            <dt className="truncate text-[10px] leading-tight text-muted-foreground" title={label}>
              {label}
            </dt>
          </div>
        ))}
      </dl>
    );
  return (
    <dl className="grid grid-cols-4 gap-x-5 gap-y-2 text-right text-sm sm:grid-cols-8">
      {cells.map(([label, n]) => (
        <div key={label}>
          <dt className="whitespace-nowrap text-xs text-muted-foreground">{label}</dt>
          <dd className={`num ${label === "Best" ? "font-medium" : ""}`}>{n}</dd>
        </div>
      ))}
    </dl>
  );
}
