import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { FileText } from "lucide-react";
import { useEffect, useState } from "react";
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
import { Textarea } from "@/components/ui/textarea";
import { STOCK_CV_TEMPLATES, identityLeaks } from "@/lib/cv-format";
import { formatCandidateCv, getLatestFormattedCv, recordCvExport } from "@/lib/cv-format.functions";
import type { CvDraft } from "@/lib/cv-format.server";
import { downloadJdDocx } from "@/lib/jd-docx";
import { downloadJdPdf, type JdDocument, type JdLogo } from "@/lib/jd-pdf";
import { getTemplateLogo, listTemplates } from "@/lib/templates.functions";

/** Organisation CV templates and the platform stock ones, default first. */
export function useCvTemplateChoices(enabled: boolean) {
  const templates = useQuery({
    queryKey: ["templates"],
    queryFn: () => listTemplates(),
    enabled,
  });
  const own = (templates.data ?? []).filter((t) => t.kind === "cv");
  const choices = [
    ...own.map((t) => ({ key: t.id, name: t.name })),
    ...STOCK_CV_TEMPLATES.map((s) => ({ key: s.key, name: s.name })),
  ];
  const defaultKey = own.find((t) => t.is_default)?.id ?? "standard";
  return { choices, defaultKey, loading: templates.isLoading };
}

/** Logo bytes for an organisation template's branding (stock templates have none). */
export async function cvLogo(contentTemplateId: string | null): Promise<JdLogo | null> {
  if (!contentTemplateId) return null;
  const l = await getTemplateLogo({ data: { templateId: contentTemplateId } }).catch(() => null);
  return l?.ok ? { base64: l.base64, contentType: l.contentType } : null;
}

export function cvExportDoc(d: CvDraft, text: string): JdDocument {
  const safe = d.title
    .replace(/[^a-z0-9]+/gi, "-")
    .replace(/^-|-$/g, "")
    .toLowerCase();
  return {
    title: d.title,
    orgName: d.orgName,
    fullText: text,
    brand: d.brand,
    fileName: `cv-${safe || "candidate"}`,
  };
}

/** Candidate page: rewrite the CV into a CV template, review it, download PDF / Word. */
export function CvFormatDialog({
  candidateId,
  originalText,
}: {
  candidateId: string;
  originalText: string | null;
}) {
  const [open, setOpen] = useState(false);
  /** null = not chosen yet (the organisation's default). */
  const [templateKey, setTemplateKey] = useState<string | null>(null);
  const [draft, setDraft] = useState<CvDraft | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const format = useServerFn(formatCandidateCv);
  const latest = useServerFn(getLatestFormattedCv);
  const record = useServerFn(recordCvExport);
  const { choices, defaultKey } = useCvTemplateChoices(open);
  const chosen = templateKey ?? defaultKey;

  // Reopen the newest draft (the agent may have prepared one).
  useEffect(() => {
    if (!open) return;
    let live = true;
    void latest({ data: { candidateId } }).then((d) => {
      if (!live || !d) return;
      setDraft(d);
      setText(d.markdown);
      setTemplateKey(d.templateKey);
    });
    return () => {
      live = false;
    };
  }, [open, candidateId, latest]);

  async function run() {
    setBusy(true);
    try {
      const out = await format({ data: { candidateId, templateKey: chosen } });
      if (!out.ok) {
        toast.error(out.error);
        return;
      }
      setDraft(out.draft);
      setText(out.draft.markdown);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not format the CV");
    } finally {
      setBusy(false);
    }
  }

  async function download(kind: "pdf" | "docx") {
    if (!draft) return;
    if (draft.anonymise) {
      const leaks = identityLeaks(text, draft.identity);
      if (leaks.length) {
        toast.error(`This anonymised CV still shows ${leaks.join(", ")}. Remove it to download.`);
        return;
      }
    }
    const doc = cvExportDoc(draft, text);
    const logo = await cvLogo(draft.contentTemplateId);
    try {
      if (kind === "pdf") downloadJdPdf(doc, logo);
      else await downloadJdDocx(doc, logo);
    } catch {
      toast.error(kind === "pdf" ? "Could not build the PDF" : "Could not build the Word document");
      return;
    }
    void record({ data: { draftId: draft.id, format: kind, final: text } }).catch(() => {});
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) {
          setDraft(null);
          setText("");
          setTemplateKey(null);
        }
      }}
    >
      <DialogTrigger asChild>
        <Button size="sm" variant="outline">
          <FileText className="mr-1.5 size-3.5" />
          Format CV
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>Format CV</DialogTitle>
        </DialogHeader>

        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-56">
            <Label className="mb-1.5 block text-xs text-muted-foreground">Template</Label>
            <select
              className="h-9 w-full rounded-md border bg-background px-3 text-sm"
              value={chosen}
              onChange={(e) => {
                setTemplateKey(e.target.value);
                setDraft(null);
                setText("");
              }}
            >
              {choices.map((t) => (
                <option key={t.key} value={t.key}>
                  {t.name}
                </option>
              ))}
            </select>
          </div>
          <Button size="sm" onClick={() => void run()} disabled={busy}>
            {busy ? "Formatting…" : draft ? "Format again" : "Format"}
          </Button>
          {draft ? (
            <>
              <Button size="sm" variant="outline" onClick={() => void download("pdf")}>
                PDF
              </Button>
              <Button size="sm" variant="outline" onClick={() => void download("docx")}>
                Word
              </Button>
            </>
          ) : null}
        </div>

        {draft?.dropped.length ? (
          <ul className="rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100">
            {draft.dropped.map((d, i) => (
              <li key={i}>{d}</li>
            ))}
          </ul>
        ) : null}

        {draft ? (
          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <Label className="mb-1.5 block text-xs text-muted-foreground">Original</Label>
              <pre className="h-[60vh] overflow-auto whitespace-pre-wrap rounded-md border bg-muted/40 p-3 text-xs">
                {originalText ?? ""}
              </pre>
            </div>
            <div>
              <Label className="mb-1.5 block text-xs text-muted-foreground">
                {draft.title} · {draft.templateName}
              </Label>
              <Textarea
                className="h-[60vh] font-mono text-xs"
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
            </div>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
