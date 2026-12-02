import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { FileText } from "lucide-react";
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
import { Textarea } from "@/components/ui/textarea";
import { identityLeaks } from "@/lib/cv-format";
import { formatCandidateCv, recordCvExport } from "@/lib/cv-format.functions";
import { downloadJdDocx } from "@/lib/jd-docx";
import { downloadJdPdf, jdBrandFromConfig, type JdDocument } from "@/lib/jd-pdf";
import { getTemplateLogo, listTemplates } from "@/lib/templates.functions";

type Formatted = Extract<Awaited<ReturnType<typeof formatCandidateCv>>, { ok: true }>;

/** Candidate page: rewrite the CV into a CV template, review it, download PDF / Word. */
export function CvFormatDialog({
  candidateId,
  originalText,
}: {
  candidateId: string;
  originalText: string | null;
}) {
  const [open, setOpen] = useState(false);
  /** null = not chosen yet (the default template); "" = Standard. */
  const [templateId, setTemplateId] = useState<string | null>(null);
  const [result, setResult] = useState<Formatted | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const format = useServerFn(formatCandidateCv);
  const record = useServerFn(recordCvExport);

  const templates = useQuery({
    queryKey: ["templates"],
    queryFn: () => listTemplates(),
    enabled: open,
  });
  const cvTemplates = (templates.data ?? []).filter((t) => t.kind === "cv");
  const chosen = templateId ?? cvTemplates.find((t) => t.is_default)?.id ?? "";

  const logo = useQuery({
    queryKey: ["template_logo", result?.template?.id],
    queryFn: () => getTemplateLogo({ data: { templateId: result!.template!.id } }),
    enabled: Boolean(result?.template?.id),
  });

  async function run() {
    setBusy(true);
    try {
      const out = await format({ data: { candidateId, templateId: chosen || null } });
      if (!out.ok) {
        toast.error(out.error);
        return;
      }
      setResult(out);
      setText(out.markdown);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not format the CV");
    } finally {
      setBusy(false);
    }
  }

  async function download(kind: "pdf" | "docx") {
    if (!result) return;
    if (result.anonymise) {
      const leaks = identityLeaks(text, result.identity);
      if (leaks.length) {
        toast.error(`This anonymised CV still shows ${leaks.join(", ")}. Remove it to download.`);
        return;
      }
    }
    const safe = result.title
      .replace(/[^a-z0-9]+/gi, "-")
      .replace(/^-|-$/g, "")
      .toLowerCase();
    const doc: JdDocument = {
      title: result.title,
      orgName: result.orgName,
      fullText: text,
      brand: jdBrandFromConfig(result.template?.config),
      fileName: `cv-${safe || "candidate"}`,
    };
    const l = logo.data?.ok
      ? { base64: logo.data.base64, contentType: logo.data.contentType }
      : null;
    try {
      if (kind === "pdf") downloadJdPdf(doc, l);
      else await downloadJdDocx(doc, l);
    } catch {
      toast.error(kind === "pdf" ? "Could not build the PDF" : "Could not build the Word document");
      return;
    }
    void record({
      data: {
        candidateId,
        templateId: result.template?.id ?? null,
        format: kind,
        anonymise: result.anonymise,
        draft: result.markdown,
        final: text,
      },
    }).catch(() => {});
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) {
          setResult(null);
          setText("");
          setTemplateId(null);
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
                setTemplateId(e.target.value);
                setResult(null);
                setText("");
              }}
            >
              <option value="">Standard</option>
              {cvTemplates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </div>
          <Button size="sm" onClick={() => void run()} disabled={busy}>
            {busy ? "Formatting…" : result ? "Format again" : "Format"}
          </Button>
          {result ? (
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

        {result?.dropped.length ? (
          <ul className="rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100">
            {result.dropped.map((d, i) => (
              <li key={i}>{d}</li>
            ))}
          </ul>
        ) : null}

        {result ? (
          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <Label className="mb-1.5 block text-xs text-muted-foreground">Original</Label>
              <pre className="h-[60vh] overflow-auto whitespace-pre-wrap rounded-md border bg-muted/40 p-3 text-xs">
                {originalText ?? ""}
              </pre>
            </div>
            <div>
              <Label className="mb-1.5 block text-xs text-muted-foreground">
                {result.title}
                {result.template ? ` · ${result.template.name}` : ""}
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
