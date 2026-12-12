import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useRef, useState } from "react";
import { toast } from "sonner";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Loader2,
  Lock,
  RotateCcw,
  Upload,
  XCircle,
} from "lucide-react";

import { getUploadPage, uploadWithLink } from "@/lib/document-upload.functions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export const Route = createFileRoute("/documents/$token")({
  head: () => ({
    meta: [{ title: "Your documents" }, { name: "robots", content: "noindex, nofollow" }],
  }),
  component: DocumentsPage,
});

const ACCEPT = ".pdf,.jpg,.jpeg,.png,.webp,.heic,.doc,.docx,.zip";

type Page = Awaited<ReturnType<typeof getUploadPage>>;
type SlotData = Page["slots"][number];
type Declared = {
  idType?: string;
  name?: string;
  idNumber?: string;
  qualification?: string;
  institution?: string;
  year?: string;
};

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
    (s) => s.required && s.state !== "received" && s.state !== "accepted",
  );

  async function upload(docType: string, files: File[], declared: Declared | null) {
    if (!files.length) return false;
    setBusy(docType);
    let ok = true;
    try {
      for (const file of files) {
        const r = await send({
          data: {
            token,
            docType,
            fileName: file.name,
            base64: await toBase64(file),
            declared,
          },
        });
        const failed = r.checks.filter((c) => c.status === "fail");
        if (r.duplicate && !r.filed) toast.info(`${file.name} was already received.`);
        else if (failed.length) {
          ok = false;
          toast.error(`${file.name}: ${failed[0]!.detail}`);
        } else toast.success(`${file.name} received.`);
      }
    } catch (e) {
      ok = false;
      toast.error(e instanceof Error ? e.message : "Upload failed");
    } finally {
      setBusy(null);
      await q.refetch();
    }
    return ok;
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
        {new Date(data.expiresAt).toLocaleDateString(undefined, { day: "numeric", month: "long" })}.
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
            idTypes={data.idTypes}
            busy={busy === s.key}
            disabled={busy !== null || data.uploadsLeft === 0}
            onUpload={(files, declared) => upload(s.key, files, declared)}
          />
        ))}
      </ul>
    </main>
  );
}

const STATUS = {
  accepted: { icon: CheckCircle2, text: "Accepted", cls: "text-primary" },
  received: { icon: Clock, text: "Received", cls: "text-muted-foreground" },
  again: { icon: RotateCcw, text: "Send again", cls: "text-destructive" },
  fix: { icon: AlertTriangle, text: "Needs attention", cls: "text-destructive" },
} as const;

function Slot({
  slot,
  idTypes,
  busy,
  disabled,
  onUpload,
}: {
  slot: SlotData;
  idTypes: Page["idTypes"];
  busy: boolean;
  disabled: boolean;
  onUpload: (files: File[], declared: Declared | null) => Promise<boolean>;
}) {
  const input = useRef<HTMLInputElement>(null);
  const needsForm = slot.key === "id_proof" || slot.key === "education_certificate";
  const open = slot.state === "missing" || slot.state === "again" || slot.state === "fix";
  const [form, setForm] = useState<Declared>({});
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState<string | null>(null);
  const st = slot.state === "missing" ? null : STATUS[slot.state];
  const set =
    (k: keyof Declared) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
      setForm((f) => ({ ...f, [k]: e.target.value }));
      setError(null);
    };
  const idType = idTypes.find((t) => t.key === form.idType);

  async function submit() {
    if (slot.key === "id_proof" && (!form.idType || !form.name?.trim() || !form.idNumber?.trim()))
      return setError("Choose the ID, then type your name and the number as printed on it.");
    if (
      slot.key === "education_certificate" &&
      (!form.qualification?.trim() ||
        !form.institution?.trim() ||
        !/^(19|20)\d{2}$/.test(form.year ?? ""))
    )
      return setError("Enter the qualification, institution and the year (for example 2018).");
    if (!files.length) return setError("Choose the file to upload.");
    const ok = await onUpload(files, form);
    if (ok) {
      setFiles([]);
      setForm({});
    }
  }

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
        {st ? (
          <span className={`flex shrink-0 items-center gap-1 text-xs ${st.cls}`}>
            <st.icon className="size-3.5" /> {st.text}
          </span>
        ) : null}
      </div>

      {slot.coverage ? (
        <p
          className={`mt-2 text-xs ${slot.coverage.ok ? "text-muted-foreground" : "text-destructive"}`}
        >
          {slot.coverage.ok
            ? `Covers ${slot.coverage.expected}.`
            : `We need ${slot.coverage.expected}. Still missing: ${slot.coverage.missing}.`}
        </p>
      ) : null}

      {slot.files.length ? (
        <ul className="mt-2 space-y-2">
          {slot.files.map((f, i) => (
            <li key={`${f.fileName}-${i}`} className="rounded-md border p-2 text-xs">
              <p className="truncate font-medium">{f.fileName}</p>
              {f.checks.map((c, j) => (
                <p key={j} className="mt-1 flex items-start gap-1.5">
                  {c.status === "pass" ? (
                    <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-primary" />
                  ) : c.status === "fail" ? (
                    <XCircle className="mt-0.5 size-3.5 shrink-0 text-destructive" />
                  ) : (
                    <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-600" />
                  )}
                  <span>
                    <span className="font-medium">{c.label}:</span> {c.detail}
                  </span>
                </p>
              ))}
            </li>
          ))}
        </ul>
      ) : null}

      {open || !needsForm ? (
        <div className="mt-3 space-y-3">
          {slot.key === "id_proof" ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <Label htmlFor="id-type">Which ID</Label>
                <select
                  id="id-type"
                  className="mt-1 h-9 w-full rounded-md border bg-background px-2 text-sm"
                  value={form.idType ?? ""}
                  onChange={set("idType")}
                >
                  <option value="">Choose</option>
                  {idTypes.map((t) => (
                    <option key={t.key} value={t.key}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <Label htmlFor="id-name">Name as printed</Label>
                <Input
                  id="id-name"
                  className="mt-1"
                  value={form.name ?? ""}
                  onChange={set("name")}
                />
              </div>
              <div>
                <Label htmlFor="id-number">ID number</Label>
                <Input
                  id="id-number"
                  className="mt-1"
                  autoComplete="off"
                  placeholder={idType?.example || ""}
                  value={form.idNumber ?? ""}
                  onChange={set("idNumber")}
                />
              </div>
            </div>
          ) : null}
          {slot.key === "education_certificate" ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <Label htmlFor="edu-q">Highest qualification</Label>
                <Input
                  id="edu-q"
                  className="mt-1"
                  placeholder="B.Tech, Computer Science"
                  value={form.qualification ?? ""}
                  onChange={set("qualification")}
                />
              </div>
              <div>
                <Label htmlFor="edu-y">Year completed</Label>
                <Input
                  id="edu-y"
                  className="mt-1"
                  inputMode="numeric"
                  maxLength={4}
                  placeholder="2018"
                  value={form.year ?? ""}
                  onChange={set("year")}
                />
              </div>
              <div className="sm:col-span-2">
                <Label htmlFor="edu-i">Institution</Label>
                <Input
                  id="edu-i"
                  className="mt-1"
                  placeholder="Anna University"
                  value={form.institution ?? ""}
                  onChange={set("institution")}
                />
              </div>
            </div>
          ) : null}

          <input
            ref={input}
            type="file"
            multiple={!needsForm}
            accept={ACCEPT}
            className="hidden"
            onChange={(e) => {
              const picked = Array.from(e.target.files ?? []);
              e.target.value = "";
              setError(null);
              if (needsForm) setFiles(picked.slice(0, 1));
              else void onUpload(picked, null);
            }}
          />
          <div className="flex flex-wrap items-center justify-end gap-2">
            {needsForm && files[0] ? (
              <span className="mr-auto truncate text-xs text-muted-foreground">
                {files[0].name}
              </span>
            ) : null}
            <Button
              size="sm"
              variant={needsForm ? "outline" : open ? "default" : "outline"}
              disabled={disabled}
              onClick={() => input.current?.click()}
            >
              {busy && !needsForm ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Upload className="size-4" />
              )}
              {needsForm
                ? files[0]
                  ? "Change file"
                  : "Choose file"
                : open
                  ? "Upload"
                  : "Add more"}
            </Button>
            {needsForm ? (
              <Button size="sm" disabled={disabled} onClick={submit}>
                {busy ? <Loader2 className="size-4 animate-spin" /> : null}
                Check and upload
              </Button>
            ) : null}
          </div>
          {error ? <p className="text-xs text-destructive">{error}</p> : null}
        </div>
      ) : null}
    </li>
  );
}
