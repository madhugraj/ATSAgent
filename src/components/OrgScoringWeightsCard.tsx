import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { balanceWeights } from "@/lib/cv-extract";
import { getOrgScoringWeights, saveOrgScoringWeights } from "@/lib/requisitions.functions";

type Weights = {
  skills: number;
  experience: number;
  career: number;
  impact: number;
  education: number;
  social: number;
};

const LABELS = [
  ["skills", "Skills fit"],
  ["experience", "Experience"],
  ["career", "Career history"],
  ["impact", "Impact & innovation"],
  ["education", "Education"],
  ["social", "Social profiling"],
] as const;

const pick = (w: Weights): Weights => ({
  skills: w.skills,
  experience: w.experience,
  career: w.career,
  impact: w.impact,
  education: w.education,
  social: w.social,
});

/** Organisation default scoring weights — every new requisition starts from them. */
export function OrgScoringWeightsCard({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["org_scoring_weights"], queryFn: () => getOrgScoringWeights() });
  const [draft, setDraft] = useState<Weights | null>(null);
  const [busy, setBusy] = useState(false);
  if (!q.data) return <p className="text-sm text-muted-foreground">Loading…</p>;
  const saved = pick(q.data);
  const w = draft ?? saved;
  const total =
    Object.values(w).reduce((a, b) => a + b, 0) + q.data.custom.reduce((s, d) => s + d.weight, 0);
  const dirty = JSON.stringify(w) !== JSON.stringify(saved);

  async function save(weights: Weights | null) {
    setBusy(true);
    try {
      const out = await saveOrgScoringWeights({
        data: { weights, custom: weights ? (q.data?.custom ?? []) : [] },
      });
      toast.success(out.changed ? "Default weights saved." : "Nothing changed.");
      setDraft(null);
      await qc.invalidateQueries({ queryKey: ["org_scoring_weights"] });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not save");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      {LABELS.map(([k, label]) => (
        <div key={k}>
          <div className="mb-1.5 flex items-center justify-between text-sm">
            <span>{label}</span>
            <span className="num font-semibold">{w[k]}</span>
          </div>
          <Slider
            value={[w[k]]}
            min={0}
            max={70}
            step={5}
            disabled={!canEdit || busy}
            onValueChange={([v]) => setDraft({ ...w, [k]: v ?? w[k] })}
          />
        </div>
      ))}
      {q.data.custom.map((d) => (
        <div key={d.key} className="flex items-center justify-between text-sm">
          <span>{d.label}</span>
          <span className="num font-semibold">{d.weight}</span>
        </div>
      ))}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
        <p
          className={
            total === 100 ? "num text-xs text-muted-foreground" : "num text-xs text-destructive"
          }
        >
          Total {total} / 100
        </p>
        {canEdit ? (
          <div className="flex gap-2">
            {total !== 100 && q.data.custom.length === 0 ? (
              <Button size="sm" variant="outline" onClick={() => setDraft(balanceWeights(w))}>
                Balance to 100
              </Button>
            ) : null}
            {!q.data.isDefault && !dirty ? (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => save(null)}>
                Reset to built-in
              </Button>
            ) : null}
            {dirty ? (
              <>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => setDraft(null)}>
                  Undo
                </Button>
                <Button size="sm" disabled={busy || total !== 100} onClick={() => save(w)}>
                  Save
                </Button>
              </>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
