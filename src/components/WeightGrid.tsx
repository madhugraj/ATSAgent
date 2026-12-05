/**
 * One look for scoring weights everywhere (organisation template, requisition,
 * matching): a compact two-column grid of label + number, the organisation's own
 * dimensions as label / weight / evidence rows, and the total against 100.
 */
import { Plus, Trash2 } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/** The built-in dimensions' names — the same words on every weights screen. */
export const WEIGHT_NAMES = {
  skills: "Skills",
  experience: "Experience",
  career: "Career history",
  impact: "Impact",
  education: "Education",
  social: "Social profile",
} as const;
export type WeightKey = keyof typeof WEIGHT_NAMES;

export type WeightRow = { key: string; label: string; value: number };
export type CustomDimension = { key: string; label: string; hint: string; weight: number };

const clamp = (v: number) => Math.max(0, Math.min(100, Math.round(Number.isFinite(v) ? v : 0)));

export function WeightGrid({
  rows,
  onChange,
  custom,
  onCustomChange,
  maxCustom = 4,
  disabled = false,
  actions,
}: {
  rows: WeightRow[];
  /** Absent → read-only. */
  onChange?: ((key: string, value: number) => void) | undefined;
  /** The organisation's own dimensions, edited in place (label, weight, evidence). */
  custom?: CustomDimension[] | undefined;
  onCustomChange?: ((next: CustomDimension[]) => void) | undefined;
  maxCustom?: number;
  disabled?: boolean;
  /** Buttons beside the total (save, undo, balance…). */
  actions?: ReactNode;
}) {
  const readOnly = disabled || !onChange;
  const customEditable = !disabled && Boolean(onCustomChange);
  const total =
    rows.reduce((s, r) => s + r.value, 0) + (custom ?? []).reduce((s, d) => s + d.weight, 0);
  // Read-only: the organisation's dimensions sit in the grid like the built-ins.
  const gridRows = customEditable
    ? rows
    : [...rows, ...(custom ?? []).map((d) => ({ key: d.key, label: d.label, value: d.weight }))];
  const setCustom = (i: number, patch: Partial<CustomDimension>) =>
    onCustomChange?.((custom ?? []).map((d, j) => (j === i ? { ...d, ...patch } : d)));

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-x-3 gap-y-2">
        {gridRows.map((r) => (
          <label key={r.key} className="flex items-center justify-between gap-1.5 text-[13px]">
            <span
              className={`truncate ${r.value === 0 ? "text-muted-foreground line-through" : ""}`}
              title={r.label}
            >
              {r.label}
            </span>
            <Input
              type="number"
              min={0}
              max={100}
              disabled={readOnly || !rows.some((x) => x.key === r.key)}
              value={r.value}
              onChange={(e) => onChange?.(r.key, clamp(Number(e.target.value)))}
              className="num h-8 w-12 shrink-0 px-1.5 text-right"
            />
          </label>
        ))}
      </div>

      {(custom ?? []).map((d, i) =>
        customEditable ? (
          <div key={d.key} className="grid grid-cols-[minmax(0,1fr)_3.5rem_auto] gap-2">
            <Input
              placeholder="Dimension"
              value={d.label}
              onChange={(e) => setCustom(i, { label: e.target.value })}
              className="h-8"
            />
            <Input
              type="number"
              min={0}
              max={100}
              value={d.weight}
              onChange={(e) => setCustom(i, { weight: clamp(Number(e.target.value)) })}
              className="num h-8 px-2 text-right"
            />
            <Button
              size="icon"
              variant="ghost"
              className="size-8"
              aria-label={`Remove ${d.label || "dimension"}`}
              onClick={() => onCustomChange?.((custom ?? []).filter((_, j) => j !== i))}
            >
              <Trash2 className="size-4" />
            </Button>
            <Input
              placeholder="What job-related evidence counts"
              value={d.hint}
              onChange={(e) => setCustom(i, { hint: e.target.value })}
              className="col-span-3 h-8 text-xs"
            />
          </div>
        ) : null,
      )}

      <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
        {customEditable && (custom ?? []).length < maxCustom ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              onCustomChange?.([
                ...(custom ?? []),
                { key: `custom_${Date.now().toString(36)}`, label: "", hint: "", weight: 0 },
              ])
            }
          >
            <Plus className="size-4" /> Dimension
          </Button>
        ) : null}
        <span
          className={`num text-sm ${total === 100 ? "text-muted-foreground" : "font-semibold text-destructive"}`}
        >
          {total} / 100
        </span>
        <div className="ml-auto flex flex-wrap gap-2">{actions}</div>
      </div>
    </div>
  );
}
