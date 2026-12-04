import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import type { RejectionCandidateView } from "@/lib/agents.functions";

/** Rows shown at first, and added by each "Show next". */
export const SHORTLIST_PAGE = 20;

/**
 * The agent's final shortlist in rank order (rank, name, stage, why, score).
 * Everyone starts ticked; untick to leave someone off. The top 20 show first,
 * the next 20 on request.
 */
export function ShortlistBatch({
  candidates,
  leftOut,
  onToggle,
}: {
  candidates: RejectionCandidateView[];
  leftOut: Set<string>;
  onToggle: (applicationId: string) => void;
}) {
  const [shown, setShown] = useState(SHORTLIST_PAGE);
  const rest = candidates.length - shown;
  return (
    <>
      <ol className="mt-3 divide-y divide-border rounded-md border border-border">
        {candidates.slice(0, shown).map((c, i) => {
          const included = !leftOut.has(c.applicationId);
          return (
            <li key={c.applicationId} className="flex items-start gap-3 px-3 py-2.5">
              <Checkbox
                className="mt-0.5"
                checked={included}
                onCheckedChange={() => onToggle(c.applicationId)}
                aria-label={`Shortlist ${c.name}`}
              />
              <span className="num w-5 shrink-0 text-right text-xs text-muted-foreground">
                {i + 1}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span
                    className={
                      included ? "font-medium" : "font-medium text-muted-foreground line-through"
                    }
                  >
                    {c.name}
                  </span>
                  <span className="text-xs text-muted-foreground">{c.stage}</span>
                </div>
                <p className="mt-0.5 text-sm text-muted-foreground">{c.reason}</p>
              </div>
              {c.score !== null ? (
                <span className="num shrink-0 text-sm font-semibold">{c.score}</span>
              ) : null}
            </li>
          );
        })}
      </ol>
      {rest > 0 ? (
        <Button
          size="sm"
          variant="ghost"
          className="mt-1"
          onClick={() => setShown((n) => n + SHORTLIST_PAGE)}
        >
          Show next {Math.min(rest, SHORTLIST_PAGE)}
        </Button>
      ) : null}
    </>
  );
}
