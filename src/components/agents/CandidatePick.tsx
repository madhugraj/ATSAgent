import { Checkbox } from "@/components/ui/checkbox";
import type { PickCandidateView } from "@/server/agents/rejection-view.server";

/**
 * The people an approval names (invite, add to a role, send to a client), one
 * row each. Ticked rows are included when the person approves; untick anyone
 * to leave them out.
 */
export function CandidatePick({
  rows,
  left,
  onToggle,
}: {
  rows: PickCandidateView[];
  left: Set<string>;
  onToggle: (id: string) => void;
}) {
  return (
    <ul className="mt-3 divide-y divide-border rounded-md border border-border">
      {rows.map((c) => {
        const included = !left.has(c.id);
        return (
          <li key={c.id} className="flex items-center gap-3 px-3 py-2.5">
            <Checkbox
              checked={included}
              onCheckedChange={() => onToggle(c.id)}
              aria-label={`Include ${c.name}`}
            />
            <span
              className={
                included ? "font-medium" : "font-medium text-muted-foreground line-through"
              }
            >
              {c.name}
            </span>
            {c.detail ? <span className="text-xs text-muted-foreground">{c.detail}</span> : null}
          </li>
        );
      })}
    </ul>
  );
}

/** The approved call with only the ticked people. */
export function pickedArgs(
  pick: { field: string; argsJson: string; rows: PickCandidateView[] },
  left: Set<string>,
): Record<string, unknown> {
  const args = JSON.parse(pick.argsJson) as Record<string, unknown>;
  return { ...args, [pick.field]: pick.rows.map((r) => r.id).filter((id) => !left.has(id)) };
}
