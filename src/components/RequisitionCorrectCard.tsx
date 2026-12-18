import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import type { Requisition } from "@/lib/data";
import { errorToastMessage } from "@/lib/errors";
import { payHidden } from "@/lib/pay-visibility";
import { editRequisitionInApproval } from "@/lib/requisitions.functions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

/** The role title rule the server applies (editRequisitionInApproval), in plain words. */
export function titleProblem(title: string): string | null {
  const t = title.trim();
  return t.length < 2 || t.length > 200
    ? "The role title needs between 2 and 200 characters."
    : null;
}

const list = (v: string) =>
  v
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);

/**
 * The person who raised a requisition corrects it while it waits for the
 * department head and nobody has approved it yet (e.g. one made by a JD
 * import). The server decides who may; this only appears when it said so.
 */
export function RequisitionCorrectCard({ r }: { r: Requisition }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const hidden = payHidden(r);
  const [f, setF] = useState<Record<string, string>>({});
  function start() {
    setF({
      title: r.title,
      openings: String(r.openings),
      location: r.location ?? "",
      experienceMin: String(r.experience_min),
      experienceMax: String(r.experience_max),
      ctcBandMin: r.ctc_band_min == null ? "" : String(Number(r.ctc_band_min)),
      ctcBandMax: r.ctc_band_max == null ? "" : String(Number(r.ctc_band_max)),
      mustHaveSkills: (r.must_have_skills ?? []).join(", "),
      goodToHaveSkills: (r.good_to_have_skills ?? []).join(", "),
      responsibilities: r.responsibilities ?? "",
    });
    setOpen(true);
  }
  async function save() {
    const problem = titleProblem(f["title"] ?? "");
    if (problem) {
      toast.error(problem);
      return;
    }
    const num = (v: string | undefined) => (v && v.trim() ? Number(v) : null);
    setBusy(true);
    try {
      const res = await editRequisitionInApproval({
        data: {
          id: r.id,
          title: (f["title"] ?? "").trim(),
          openings: Number(f["openings"]) || 1,
          location: f["location"] ?? "",
          experienceMin: Number(f["experienceMin"]) || 0,
          experienceMax: Number(f["experienceMax"]) || 0,
          ...(hidden ? {} : { ctcBandMin: num(f["ctcBandMin"]), ctcBandMax: num(f["ctcBandMax"]) }),
          mustHaveSkills: list(f["mustHaveSkills"] ?? ""),
          goodToHaveSkills: list(f["goodToHaveSkills"] ?? ""),
          responsibilities: f["responsibilities"] ?? "",
        },
      });
      toast.success(
        res.changed.length ? `Corrected ${res.changed.join(", ")}` : "Nothing changed — no update",
      );
      setOpen(false);
      void qc.invalidateQueries({ queryKey: ["requisition", r.id] });
      void qc.invalidateQueries({ queryKey: ["requisitions"] });
    } catch (e) {
      toast.error(errorToastMessage(e, "Could not save the corrections"));
    } finally {
      setBusy(false);
    }
  }
  const field = (k: string, label: string, type = "text") => (
    <div className="grid gap-1">
      <Label className="text-xs text-muted-foreground">{label}</Label>
      <Input type={type} value={f[k] ?? ""} onChange={(e) => setF({ ...f, [k]: e.target.value })} />
    </div>
  );
  return (
    <section className="panel p-5">
      <h2 className="font-semibold">Correct before approval</h2>
      <p className="mt-1 text-xs text-muted-foreground">
        You raised this requisition and no one has approved it yet, so you can still fix its
        details. The change goes on the approval trail for the department head.
      </p>
      {!open ? (
        <Button size="sm" variant="outline" className="mt-3" onClick={start}>
          Correct details
        </Button>
      ) : (
        <div className="mt-3 grid gap-2">
          {field("title", "Role")}
          {field("openings", "Openings", "number")}
          {field("location", "Location")}
          <div className="grid grid-cols-2 gap-2">
            {field("experienceMin", "Experience from (yrs)", "number")}
            {field("experienceMax", "Experience to (yrs)", "number")}
          </div>
          {hidden ? null : (
            <div className="grid grid-cols-2 gap-2">
              {field("ctcBandMin", "Pay band from", "number")}
              {field("ctcBandMax", "Pay band to", "number")}
            </div>
          )}
          {field("mustHaveSkills", "Must-have skills (comma separated)")}
          {field("goodToHaveSkills", "Good to have (comma separated)")}
          <div className="grid gap-1">
            <Label className="text-xs text-muted-foreground">Responsibilities</Label>
            <Textarea
              rows={3}
              value={f["responsibilities"] ?? ""}
              onChange={(e) => setF({ ...f, responsibilities: e.target.value })}
            />
          </div>
          <div className="flex gap-2">
            <Button size="sm" disabled={busy} onClick={() => void save()}>
              Save corrections
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setOpen(false)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
