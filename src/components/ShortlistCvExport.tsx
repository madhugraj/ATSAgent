import { useServerFn } from "@tanstack/react-start";
import { zipSync } from "fflate";
import { FileArchive } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { identityLeaks } from "@/lib/cv-format";
import { formatCandidateCv, recordShortlistCvExport } from "@/lib/cv-format.functions";
import type { CvDraft } from "@/lib/cv-format.server";
import { buildJdPdf } from "@/lib/jd-pdf";
import { cvExportDoc, cvLogo, useCvTemplateChoices } from "./CvFormatDialog";

/**
 * Shortlist page: every shortlisted candidate's CV in one template, as one
 * zip of branded PDFs. Fresh drafts (the agent's or a person's) are reused;
 * the rest are formatted one by one with progress.
 */
export function ShortlistCvExport({
  requisitionId,
  code,
  candidates,
}: {
  requisitionId: string;
  code: string;
  candidates: { candidateId: string; name: string }[];
}) {
  const [open, setOpen] = useState(false);
  const [templateKey, setTemplateKey] = useState<string | null>(null);
  const [done, setDone] = useState(0);
  const [running, setRunning] = useState(false);
  const [failed, setFailed] = useState<string[]>([]);
  const format = useServerFn(formatCandidateCv);
  const record = useServerFn(recordShortlistCvExport);
  const { choices, defaultKey } = useCvTemplateChoices(open);
  const chosen = templateKey ?? defaultKey;

  async function run() {
    setRunning(true);
    setDone(0);
    setFailed([]);
    const drafts: CvDraft[] = [];
    const misses: string[] = [];
    for (const c of candidates) {
      try {
        const out = await format({
          data: { candidateId: c.candidateId, templateKey: chosen, reuse: true },
        });
        if (
          out.ok &&
          !(out.draft.anonymise && identityLeaks(out.draft.markdown, out.draft.identity).length)
        )
          drafts.push(out.draft);
        else misses.push(c.name);
      } catch {
        misses.push(c.name);
      }
      setDone((n) => n + 1);
    }
    setFailed(misses);
    if (!drafts.length) {
      setRunning(false);
      toast.error("No CVs could be formatted");
      return;
    }
    try {
      const logo = await cvLogo(drafts[0]!.contentTemplateId);
      const files: Record<string, Uint8Array> = {};
      for (const d of drafts) {
        const doc = cvExportDoc(d, d.markdown);
        let name = `${doc.fileName}.pdf`;
        for (let i = 2; files[name]; i += 1) name = `${doc.fileName}-${i}.pdf`;
        files[name] = new Uint8Array(buildJdPdf(doc, logo).output("arraybuffer"));
      }
      const zip = zipSync(files);
      const url = URL.createObjectURL(new Blob([zip], { type: "application/zip" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `${code || "shortlist"}-cvs.zip`;
      a.click();
      URL.revokeObjectURL(url);
      void record({
        data: { requisitionId, templateKey: chosen, draftIds: drafts.map((d) => d.id) },
      }).catch(() => {});
    } catch {
      toast.error("Could not build the zip");
    } finally {
      setRunning(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (running) return;
        setOpen(o);
        if (!o) {
          setDone(0);
          setFailed([]);
          setTemplateKey(null);
        }
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" disabled={!candidates.length}>
          <FileArchive className="size-4" /> CVs
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Shortlisted CVs ({candidates.length})</DialogTitle>
        </DialogHeader>
        <div>
          <Label className="mb-1.5 block text-xs text-muted-foreground">Template</Label>
          <select
            className="h-9 w-full rounded-md border bg-background px-3 text-sm"
            value={chosen}
            disabled={running}
            onChange={(e) => setTemplateKey(e.target.value)}
          >
            {choices.map((t) => (
              <option key={t.key} value={t.key}>
                {t.name}
              </option>
            ))}
          </select>
        </div>
        {running || done ? (
          <div className="h-2 w-full overflow-hidden rounded bg-muted">
            <div
              className="h-full bg-primary transition-all"
              style={{ width: `${(done / Math.max(1, candidates.length)) * 100}%` }}
            />
          </div>
        ) : null}
        {failed.length ? (
          <p className="text-xs text-amber-700 dark:text-amber-300">
            Not included: {failed.join(", ")}
          </p>
        ) : null}
        <Button onClick={() => void run()} disabled={running}>
          {running ? `Formatting ${done}/${candidates.length}…` : "Download zip"}
        </Button>
      </DialogContent>
    </Dialog>
  );
}
