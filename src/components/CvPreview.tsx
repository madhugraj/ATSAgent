import { useServerFn } from "@tanstack/react-start";
import DOMPurify from "dompurify";
import { ChevronDown, ChevronUp, Download, Eye, Loader2, Search } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { downloadResume } from "@/lib/resume-download";
import { getResumeDownloadUrl } from "@/lib/resume.functions";

type Payload = { base64: string; contentType: string; filename: string };
type View =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "pdf"; url: string; pages: string[]; payload: Payload }
  | { kind: "html"; html: string; payload: Payload }
  | { kind: "none"; payload: Payload };

/** Text of each PDF page, for searching inside the CV. */
async function pdfPages(bytes: Uint8Array): Promise<string[]> {
  const pdfjs = await import("pdfjs-dist");
  const PdfWorker = (await import("pdfjs-dist/build/pdf.worker.min.mjs?worker")).default;
  pdfjs.GlobalWorkerOptions.workerPort = new PdfWorker() as unknown as Worker;
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const pages: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const items = (await (await doc.getPage(i)).getTextContent()).items as {
      str?: string;
      hasEOL?: boolean;
    }[];
    pages.push(items.map((t) => (t.str ?? "") + (t.hasEOL ? "\n" : "")).join(""));
  }
  void doc.cleanup?.();
  return pages;
}

/** Wrap every match of `term` under `root` in <mark>; returns the marks. */
function highlight(root: HTMLElement, term: string): HTMLElement[] {
  root.querySelectorAll("mark[data-cv-hit]").forEach((m) => m.replaceWith(...m.childNodes));
  root.normalize();
  if (!term) return [];
  const re = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  const marks: HTMLElement[] = [];
  for (const node of nodes) {
    const text = node.data;
    re.lastIndex = 0;
    if (!re.test(text)) continue;
    re.lastIndex = 0;
    const frag = document.createDocumentFragment();
    let last = 0;
    for (const m of text.matchAll(re)) {
      frag.append(text.slice(last, m.index));
      const mark = document.createElement("mark");
      mark.dataset["cvHit"] = "";
      mark.className = "rounded-sm bg-yellow-200 text-foreground dark:bg-yellow-500/60";
      mark.textContent = m[0];
      frag.append(mark);
      marks.push(mark);
      last = m.index + m[0].length;
    }
    frag.append(text.slice(last));
    node.replaceWith(frag);
  }
  return marks;
}

function bytesOf(base64: string): Uint8Array {
  return Uint8Array.from(window.atob(base64), (ch) => ch.charCodeAt(0));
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
        const pages = await pdfPages(bytes).catch(() => []);
        if (cancelled) return;
        return setView({ kind: "pdf", url: objectUrl, pages, payload: out });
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
  const [term, setTerm] = useState("");
  const [hits, setHits] = useState<HTMLElement[]>([]);
  const [at, setAt] = useState(0);
  const body = useRef<HTMLDivElement>(null);
  const searchable = view.kind === "html" || (view.kind === "pdf" && view.pages.length > 0);
  const q = term.trim();
  // A PDF is shown as the file; while searching, as its text so matches can be marked.
  const pdfText = view.kind === "pdf" && q.length > 0 && view.pages.length > 0;

  useEffect(() => {
    if (!open) setTerm("");
  }, [open]);
  useEffect(() => {
    const root = body.current;
    if (!root) return;
    const marks = highlight(root, q);
    setHits(marks);
    setAt(0);
    marks[0]?.scrollIntoView({ block: "center" });
  }, [q, view, pdfText]);
  const go = (d: number) => {
    if (!hits.length) return;
    const n = (at + d + hits.length) % hits.length;
    hits.forEach((h, i) => h.classList.toggle("ring-2", i === n));
    hits[n]?.scrollIntoView({ block: "center" });
    setAt(n);
  };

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
            {searchable ? (
              <div className="ml-auto flex items-center gap-1">
                <div className="relative">
                  <Search className="absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    value={term}
                    onChange={(e) => setTerm(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") go(e.shiftKey ? -1 : 1);
                    }}
                    placeholder="Find in CV"
                    aria-label="Find in CV"
                    className="h-8 w-48 pl-7 text-sm"
                  />
                </div>
                {q ? (
                  <>
                    <span className="w-14 text-center text-xs tabular-nums text-muted-foreground">
                      {hits.length ? `${at + 1}/${hits.length}` : "0"}
                    </span>
                    <Button
                      size="icon"
                      variant="ghost"
                      className="size-7"
                      aria-label="Previous match"
                      onClick={() => go(-1)}
                    >
                      <ChevronUp className="size-4" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      className="size-7"
                      aria-label="Next match"
                      onClick={() => go(1)}
                    >
                      <ChevronDown className="size-4" />
                    </Button>
                  </>
                ) : null}
              </div>
            ) : null}
            {payload ? (
              <Button size="sm" variant="outline" onClick={() => downloadResume(payload)}>
                <Download className="mr-1.5 size-3.5" />
                Download
              </Button>
            ) : null}
          </DialogHeader>
          <div ref={body} className="min-h-0 flex-1 overflow-auto rounded-md border bg-background">
            {view.kind === "loading" ? (
              <div className="flex h-full items-center justify-center text-muted-foreground">
                <Loader2 className="size-5 animate-spin" />
              </div>
            ) : view.kind === "error" ? (
              <p className="p-6 text-sm text-destructive">{view.message}</p>
            ) : pdfText ? (
              <div className="space-y-4 p-6 text-sm leading-relaxed">
                {view.pages.map((p, i) => (
                  <p key={i} className="whitespace-pre-wrap border-b pb-4 last:border-0">
                    {p}
                  </p>
                ))}
              </div>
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
