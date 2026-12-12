import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { CheckCircle2, Clock, Loader2, Lock, RotateCcw, Upload } from "lucide-react";

import { getUploadPage, uploadWithLink } from "@/lib/document-upload.functions";
import { Button } from "@/components/ui/button";

export const Route = createFileRoute("/documents/$token")({
  head: () => ({
    meta: [{ title: "Your documents" }, { name: "robots", content: "noindex, nofollow" }],
  }),
  component: DocumentsPage,
});

const ACCEPT = ".pdf,.jpg,.jpeg,.png,.webp,.heic,.doc,.docx,.zip";

function toBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
    r.onerror = () => reject(new Error("Could not read that file"));
    r.readAsDataURL(file);
  });
}

function DocumentsPage() {
  const { token } = Route.useParams();
  const load = useServerFn(getUploadPage);
  const send = useServerFn(uploadWithLink);
  const q = useQuery({
    queryKey: ["upload-page", token],
    queryFn: () => load({ data: { token } }),
    retry: false,
  });
  const [busy, setBusy] = useState<string | null>(null);

  if (q.isLoading)
    return (
      <main className="grid min-h-screen place-items-center">
        <Loader2 className="size-6 animate-spin text-muted-foreground" />
      </main>
    );
  if (q.isError || !q.data)
    return (
      <main className="mx-auto grid min-h-screen max-w-lg place-items-center px-6">
        <p className="text-center text-sm text-muted-foreground">
          {q.error instanceof Error ? q.error.message : "This link is no longer valid."}
        </p>
      </main>
    );

  const data = q.data;
  const outstanding = data.slots.filter(
    (s) => s.required && (s.state === "missing" || s.state === "again"),
  );

  async function upload(docType: string, files: FileList | null) {
    if (!files?.length) return;
    setBusy(docType);
    try {
      for (const file of Array.from(files)) {
        const r = await send({
          data: { token, docType, fileName: file.name, base64: await toBase64(file) },
        });
        if (r.duplicate && !r.filed) toast.info(`${file.name} was already received.`);
        else toast.success(`${file.name} received.`);
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Upload failed");
    } finally {
      setBusy(null);
      await q.refetch();
    }
  }

  return (
    <main className="mx-auto max-w-xl px-6 py-10">
      <h1 className="text-xl font-semibold">Your documents</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        {data.candidateFirstName ? `Hi ${data.candidateFirstName}. ` : ""}
        For <strong>{data.jobTitle}</strong> at <strong>{data.orgName}</strong>. Your offer letter
        follows once these are checked.
      </p>
      <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
        <Lock className="size-3.5" /> Only the HR team sees your files. Link open until{" "}
        {new Date(data.expiresAt).toLocaleDateString(undefined, {
          day: "numeric",
          month: "long",
        })}
        .
      </p>

      {outstanding.length === 0 ? (
        <div className="panel mt-6 flex items-center gap-3 p-4 text-sm">
          <CheckCircle2 className="size-5 shrink-0 text-primary" />
          Everything we asked for is in. You can close this page.
        </div>
      ) : null}

      <ul className="mt-6 space-y-3">
        {data.slots.map((s) => (
          <Slot
            key={s.key}
            slot={s}
            busy={busy === s.key}
            disabled={busy !== null || data.uploadsLeft === 0}
            onFiles={(f) => upload(s.key, f)}
          />
        ))}
      </ul>
    </main>
  );
}

function Slot({
  slot,
  busy,
  disabled,
  onFiles,
}: {
  slot: Awaited<ReturnType<typeof getUploadPage>>["slots"][number];
  busy: boolean;
  disabled: boolean;
  onFiles: (f: FileList | null) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const status =
    slot.state === "accepted" ? (
      <span className="flex items-center gap-1 text-xs text-primary">
        <CheckCircle2 className="size-3.5" /> Accepted
      </span>
    ) : slot.state === "received" ? (
      <span className="flex items-center gap-1 text-xs text-muted-foreground">
        <Clock className="size-3.5" /> Received
      </span>
    ) : slot.state === "again" ? (
      <span className="flex items-center gap-1 text-xs text-destructive">
        <RotateCcw className="size-3.5" /> Send again
      </span>
    ) : null;

  return (
    <li className="panel p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium">
            {slot.label}
            {slot.required ? null : (
              <span className="ml-1 text-xs font-normal text-muted-foreground">(optional)</span>
            )}
          </p>
          <p className="mt-0.5 text-xs text-muted-foreground">{slot.hint}</p>
          {slot.note ? <p className="mt-1 text-xs text-destructive">{slot.note}</p> : null}
        </div>
        <div className="flex shrink-0 flex-col items-end gap-2">
          {status}
          <input
            ref={input}
            type="file"
            multiple
            accept={ACCEPT}
            className="hidden"
            onChange={(e) => {
              onFiles(e.target.files);
              e.target.value = "";
            }}
          />
          <Button
            size="sm"
            variant={slot.state === "missing" || slot.state === "again" ? "default" : "outline"}
            disabled={disabled}
            onClick={() => input.current?.click()}
          >
            {busy ? <Loader2 className="size-4 animate-spin" /> : <Upload className="size-4" />}
            {slot.state === "missing" || slot.state === "again" ? "Upload" : "Add more"}
          </Button>
        </div>
      </div>
    </li>
  );
}
