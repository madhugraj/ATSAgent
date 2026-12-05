/**
 * Organisation scoring template: the weights every new requisition starts from.
 * Six built-ins (0 switches one off) plus up to four of the organisation's own
 * dimensions, totalling 100. "Apply to open roles" pushes it to existing roles
 * through each role's own weight rules.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";
import { toast } from "sonner";

import { WEIGHT_NAMES, WeightGrid } from "@/components/WeightGrid";
import { Button } from "@/components/ui/button";
import {
  applyScoringTemplateFn,
  getScoringTemplateFn,
  saveScoringTemplateFn,
} from "@/lib/scoring-template.functions";

type Custom = { key: string; label: string; hint: string; weight: number };
type Template = {
  skills: number;
  experience: number;
  career: number;
  impact: number;
  education: number;
  social: number;
  custom: Custom[];
};

const BUILTINS = Object.entries(WEIGHT_NAMES) as [keyof Omit<Template, "custom">, string][];

export function ScoringTemplateCard() {
  const qc = useQueryClient();
  const get = useServerFn(getScoringTemplateFn);
  const save = useServerFn(saveScoringTemplateFn);
  const apply = useServerFn(applyScoringTemplateFn);
  const q = useQuery({ queryKey: ["scoring-template"], queryFn: () => get() });
  const [draft, setDraft] = useState<Template | null>(null);
  useEffect(() => {
    if (q.data) setDraft(q.data.template);
  }, [q.data]);

  const saveM = useMutation({
    mutationFn: (template: Template | null) => save({ data: { template } }),
    onSuccess: () => {
      toast.success("Scoring template saved");
      void qc.invalidateQueries({ queryKey: ["scoring-template"] });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not save"),
  });
  const applyM = useMutation({
    mutationFn: () => apply(),
    onSuccess: (r) => {
      const parts = [
        r.applied.length ? `Applied to ${r.applied.join(", ")}` : "",
        r.unchanged.length ? `${r.unchanged.length} already match` : "",
        r.skipped.length
          ? `Skipped ${r.skipped.map((s) => `${s.code} (${s.reason})`).join(", ")}`
          : "",
      ].filter(Boolean);
      toast.success(parts.join(" · ") || "No open roles");
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not apply"),
  });

  if (!draft || !q.data) return null;
  const canEdit = q.data.canEdit;
  const total =
    BUILTINS.reduce((s, [k]) => s + draft[k], 0) + draft.custom.reduce((s, d) => s + d.weight, 0);
  const dirty = JSON.stringify(draft) !== JSON.stringify(q.data.template);
  const setCustom = (i: number, patch: Partial<Custom>) =>
    setDraft({ ...draft, custom: draft.custom.map((d, j) => (j === i ? { ...d, ...patch } : d)) });

  return (
    <div className="space-y-4">
      <WeightGrid
        rows={BUILTINS.map(([k, label]) => ({ key: k, label, value: draft[k] }))}
        onChange={canEdit ? (k, v) => setDraft({ ...draft, [k]: v }) : undefined}
        custom={draft.custom}
        onCustomChange={canEdit ? (custom) => setDraft({ ...draft, custom }) : undefined}
      />

      {canEdit ? (
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            disabled={!dirty || total !== 100 || saveM.isPending}
            onClick={() => saveM.mutate(draft)}
          >
            Save template
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={dirty || applyM.isPending}
            onClick={() => applyM.mutate()}
          >
            Apply to open roles
          </Button>
          {q.data.isDefault ? null : (
            <Button
              size="sm"
              variant="ghost"
              disabled={saveM.isPending}
              onClick={() => saveM.mutate(null)}
            >
              Reset to platform default
            </Button>
          )}
        </div>
      ) : null}
    </div>
  );
}
