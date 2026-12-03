import { Checkbox } from "@/components/ui/checkbox";
import type { RejectionCandidateView } from "@/lib/agents.functions";

/**
 * A proposed rejection batch, one row per candidate (name, score, stage, why).
 * Ticked rows are rejected on approval; untick anyone to keep them.
 */
export function RejectionBatch({
  candidates,
  kept,
  onToggle,
}: {
  candidates: RejectionCandidateView[];
  kept: Set<string>;
  onToggle: (applicationId: string) => void;
}) {
  return (
    <ul className="mt-3 divide-y divide-border rounded-md border border-border">
      {candidates.map((c) => {
        const rejecting = !kept.has(c.applicationId);
        return (
          <li key={c.applicationId} className="flex items-start gap-3 px-3 py-2.5">
            <Checkbox
              className="mt-0.5"
              checked={rejecting}
              onCheckedChange={() => onToggle(c.applicationId)}
              aria-label={`Reject ${c.name}`}
            />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline gap-x-2">
                <span
                  className={
                    rejecting ? "font-medium" : "font-medium text-muted-foreground line-through"
                  }
                >
                  {c.name}
                </span>
                <span className="text-xs text-muted-foreground">{c.stage}</span>
              </div>
              <p className="mt-0.5 text-sm text-muted-foreground">{c.reason}</p>
            </div>
            {c.score !== null ? (
              <span className="shrink-0 tabular-nums text-sm font-semibold">{c.score}</span>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
