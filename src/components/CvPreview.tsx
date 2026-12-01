import { useServerFn } from "@tanstack/react-start";
import DOMPurify from "dompurify";
import { Download, Eye, Loader2 } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { downloadResume } from "@/lib/resume-download";
import { getResumeDownloadUrl } from "@/lib/resume.functions";

type Payload = { base64: string; contentType: string; filename: string };
type View =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "pdf"; url: string; payload: Payload }
  | { kind: "html"; html: string; payload: Payload }
  | { kind: "none"; payload: Payload };

function bytesOf(base64: string): Uint8Array {
  const binary = window.atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

const isPdf = (p: Payload) => /pdf/i.test(p.contentType) || /\.pdf$/i.test(p.filename);
const isDocx = (p: Payload) =>
  /wordprocessingml/i.test(p.contentType) || /\.docx$/i.test(p.filename);

/** Opens the candidate's original CV in place: PDFs as they are, Word files as formatted text. */
export function CvPreviewButton({
  candidateId,
  candidateName,
  size = "sm",
}: {
  candidateId: string;
  candidateName: string;
  size?: "sm" | "xs";
}) {
  const fetchCv = useServerFn(getResumeDownloadUrl);
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<View>({ kind: "loading" });

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    let objectUrl: string | null = null;
    setView({ kind: "loading" });
    (async () => {
      const out = await fetchCv({ data: { candidateId } });
      if (cancelled) return;
      if (!out.ok) return setView({ kind: "error", message: out.error });
      const bytes = bytesOf(out.base64);
      if (isPdf(out)) {
        objectUrl = URL.createObjectURL(new Blob([bytes as BlobPart], { type: "application/pdf" }));
        return setView({ kind: "pdf", url: objectUrl, payload: out });
      }
      if (isDocx(out)) {
        const mammoth = (await import("mammoth/mammoth.browser")) as unknown as {
          convertToHtml: (i: { arrayBuffer: ArrayBuffer }) => Promise<{ value: string }>;
        };
        const { value } = await mammoth.convertToHtml({
          arrayBuffer: bytes.buffer.slice(
            bytes.byteOffset,
            bytes.byteOffset + bytes.byteLength,
          ) as ArrayBuffer,
        });
        if (cancelled) return;
        return setView({ kind: "html", html: DOMPurify.sanitize(value), payload: out });
      }
      setView({ kind: "none", payload: out });
    })().catch(
      () => !cancelled && setView({ kind: "error", message: "That CV could not be opened." }),
    );
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [open, candidateId, fetchCv]);

  const payload = "payload" in view ? view.payload : null;

  return (
    <>
      <Button
        size="sm"
        variant="outline"
        className={size === "xs" ? "h-7 px-2 text-xs" : undefined}
        onClick={() => setOpen(true)}
      >
        <Eye className="mr-1.5 size-3.5" />
        View CV
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="flex h-[88vh] max-w-4xl flex-col gap-3">
          <DialogHeader className="flex-row items-center justify-between gap-3 space-y-0 pr-8">
            <DialogTitle className="truncate">{candidateName}</DialogTitle>
            {payload ? (
              <Button size="sm" variant="outline" onClick={() => downloadResume(payload)}>
                <Download className="mr-1.5 size-3.5" />
                Download
              </Button>
            ) : null}
          </DialogHeader>
          <div className="min-h-0 flex-1 overflow-auto rounded-md border bg-background">
            {view.kind === "loading" ? (
              <div className="flex h-full items-center justify-center text-muted-foreground">
                <Loader2 className="size-5 animate-spin" />
              </div>
            ) : view.kind === "error" ? (
              <p className="p-6 text-sm text-destructive">{view.message}</p>
            ) : view.kind === "pdf" ? (
              <iframe title={`CV of ${candidateName}`} src={view.url} className="h-full w-full" />
            ) : view.kind === "html" ? (
              <div
                className="space-y-2 p-6 text-sm leading-relaxed [&_h1]:text-lg [&_h1]:font-semibold [&_h2]:font-semibold [&_h3]:font-medium [&_ol]:list-decimal [&_ol]:pl-5 [&_table]:w-full [&_table]:border-collapse [&_td]:border [&_td]:p-1.5 [&_td]:align-top [&_ul]:list-disc [&_ul]:pl-5"
                dangerouslySetInnerHTML={{ __html: view.html }}
              />
            ) : (
              <p className="p-6 text-sm text-muted-foreground">
                This file type can't be shown here — use Download.
              </p>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
