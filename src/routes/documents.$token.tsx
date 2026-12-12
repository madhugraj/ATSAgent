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

import {
  consentWithLink,
  declareWithLink,
  getUploadPage,
  submitWithLink,
  uploadWithLink,
} from "@/lib/document-upload.functions";
import { Checkbox } from "@/components/ui/checkbox";
import { EDUCATION_LEVELS, FIELDS_OF_STUDY, STUDY_MODES } from "@/lib/document-checks";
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
  idType?: string | undefined;
  name?: string | undefined;
  idNumber?: string | undefined;
  qualification?: string | undefined;
  institution?: string | undefined;
  year?: string | undefined;
  level?: string | undefined;
  degree?: string | undefined;
  degreeOther?: string | undefined;
  field?: string | undefined;
  fieldOther?: string | undefined;
  university?: string | undefined;
  startYear?: string | undefined;
  mode?: string | undefined;
  grade?: string | undefined;
};

const YEARS = Array.from({ length: 60 }, (_, i) => String(new Date().getFullYear() - i));
const SELECT = "mt-1 h-9 w-full rounded-md border bg-background px-2 text-sm";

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
    (s) => s.required && !s.later && s.state !== "received" && s.state !== "accepted",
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

      {!data.consent.given ? (
        <ConsentCard token={token} text={data.consent.text} onDone={() => q.refetch()} />
      ) : (
        <>
          <DetailsCard
            token={token}
            details={data.details}
            currency={data.currency}
            onDone={() => q.refetch()}
          />
          {outstanding.length === 0 && data.details ? (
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
          <SubmitBar
            token={token}
            attestation={data.attestation}
            sentAt={data.sentToHrAt}
            onDone={() => q.refetch()}
          />
        </>
      )}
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
  const needsForm = slot.key === "id_proof";
  const isPhoto = slot.key === "photo";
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
            {slot.later ? (
              <span className="ml-1 text-xs font-normal text-muted-foreground">
                (optional now — due after you accept the offer)
              </span>
            ) : slot.required ? null : (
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
          <input
            ref={input}
            type="file"
            multiple={!needsForm && !isPhoto}
            accept={isPhoto ? ".jpg,.jpeg,.png" : ACCEPT}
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

function ConsentCard({ token, text, onDone }: { token: string; text: string; onDone: () => void }) {
  const consent = useServerFn(consentWithLink);
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="panel mt-6 space-y-3 p-4 text-sm">
      <p className="font-medium">Before you start</p>
      <label className="flex items-start gap-2">
        <Checkbox
          checked={agree}
          onCheckedChange={(v) => {
            setAgree(v === true);
            setError(null);
          }}
          className="mt-0.5"
        />
        <span className="text-muted-foreground">{text}</span>
      </label>
      {error ? <p className="text-xs text-destructive">{error}</p> : null}
      <div className="flex justify-end">
        <Button
          size="sm"
          disabled={busy}
          onClick={async () => {
            if (!agree) return setError("Tick the box to continue.");
            setBusy(true);
            try {
              await consent({ data: { token, agree: true } });
              onDone();
            } catch (e) {
              setError(e instanceof Error ? e.message : "Something went wrong.");
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? <Loader2 className="size-4 animate-spin" /> : null}I agree, continue
        </Button>
      </div>
    </div>
  );
}

type Job = { employer: string; designation: string; from: string; to: string | null };
type Details = Page["details"];
const emptyJob = (): Job => ({ employer: "", designation: "", from: "", to: null });

function DetailsCard({
  token,
  details,
  currency,
  onDone,
}: {
  token: string;
  details: Details;
  currency: string;
  onDone: () => void;
}) {
  const declare = useServerFn(declareWithLink);
  const [editing, setEditing] = useState(!details);
  const [none, setNone] = useState(details?.noExperience ?? false);
  const [jobs, setJobs] = useState<Job[]>(
    details?.experience.length ? details.experience : [{ ...emptyJob(), to: null }],
  );
  const [pay, setPay] = useState({
    employer: details?.pay?.employer ?? "",
    monthlyGross: details?.pay ? String(details.pay.monthlyGross) : "",
    monthlyNet: details?.pay ? String(details.pay.monthlyNet) : "",
    annualCtc: details?.pay ? String(details.pay.annualCtc) : "",
  });
  const known = details?.education;
  const knownLevel = EDUCATION_LEVELS.find((l) => l.key === known?.level);
  const knownField = known?.field && FIELDS_OF_STUDY.includes(known.field);
  const knownDegree = known?.degree && knownLevel?.degrees.includes(known.degree);
  const [edu, setEdu] = useState<Declared>(
    known
      ? {
          ...known,
          degree: knownDegree ? known.degree : known.degree ? "Other" : "",
          degreeOther: knownDegree ? "" : (known.degree ?? ""),
          field: knownField ? known.field : known.field ? "Other" : "",
          fieldOther: knownField ? "" : (known.field ?? ""),
        }
      : {},
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const setJob = (i: number, patch: Partial<Job>) => {
    setJobs((js) => js.map((j, k) => (k === i ? { ...j, ...patch } : j)));
    setError(null);
  };
  const amount = (v: string) => Number(v.replace(/[^0-9.]/g, ""));

  if (!editing && details)
    return (
      <div className="panel mt-6 space-y-2 p-4 text-sm">
        <div className="flex items-center justify-between">
          <p className="font-medium">Your education, experience and pay</p>
          <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
            Edit
          </Button>
        </div>
        {details.education ? (
          <p className="text-muted-foreground">
            {[details.education.degree, details.education.field].filter(Boolean).join(" ")},{" "}
            {details.education.institution}
            {details.education.university ? ` (${details.education.university})` : ""} ·{" "}
            {details.education.startYear ? `${details.education.startYear}–` : ""}
            {details.education.year}
            {details.education.grade ? ` · ${details.education.grade}` : ""}
          </p>
        ) : null}
        {details.noExperience ? (
          <p className="text-muted-foreground">No work experience.</p>
        ) : (
          <>
            {details.experience.map((j, i) => (
              <p key={i} className="text-muted-foreground">
                {j.designation}, {j.employer} · {j.from} to {j.to ?? "now"}
              </p>
            ))}
            {details.pay ? (
              <p className="text-muted-foreground">
                Pay at {details.pay.employer}: {details.pay.monthlyGross.toLocaleString()} gross /{" "}
                {details.pay.monthlyNet.toLocaleString()} take-home a month,{" "}
                {details.pay.annualCtc.toLocaleString()} CTC a year ({currency})
              </p>
            ) : null}
          </>
        )}
        {details.checks.map((c, i) => (
          <p key={i} className="flex items-start gap-1.5 text-xs">
            {c.status === "pass" ? (
              <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-primary" />
            ) : (
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-600" />
            )}
            <span>
              <span className="font-medium">{c.label}:</span> {c.detail}
            </span>
          </p>
        ))}
      </div>
    );

  async function save() {
    const eduProblem = educationProblem(edu);
    if (eduProblem) return setError(eduProblem);
    setBusy(true);
    try {
      await declare({
        data: {
          token,
          noExperience: none,
          education: educationPayload(edu),
          experience: none ? [] : jobs,
          pay: none
            ? null
            : {
                employer: pay.employer,
                monthlyGross: amount(pay.monthlyGross),
                monthlyNet: amount(pay.monthlyNet),
                annualCtc: amount(pay.annualCtc),
              },
        },
      });
      setEditing(false);
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="panel mt-6 space-y-4 p-4 text-sm">
      <p className="font-medium">Your highest education</p>
      <EducationFields form={edu} setForm={setEdu} />
      <p className="font-medium">Your experience and pay</p>
      <label className="flex items-center gap-2 text-muted-foreground">
        <Checkbox checked={none} onCheckedChange={(v) => setNone(v === true)} />I have no work
        experience
      </label>
      {none ? null : (
        <>
          {jobs.map((j, i) => (
            <div key={i} className="grid gap-2 rounded-md border p-3 sm:grid-cols-2">
              <div>
                <Label>Employer</Label>
                <Input
                  className="mt-1"
                  value={j.employer}
                  onChange={(e) => setJob(i, { employer: e.target.value })}
                />
              </div>
              <div>
                <Label>Designation</Label>
                <Input
                  className="mt-1"
                  value={j.designation}
                  onChange={(e) => setJob(i, { designation: e.target.value })}
                />
              </div>
              <div>
                <Label>Joined</Label>
                <Input
                  className="mt-1"
                  type="month"
                  value={j.from}
                  onChange={(e) => setJob(i, { from: e.target.value })}
                />
              </div>
              <div>
                <Label>Left</Label>
                <Input
                  className="mt-1"
                  type="month"
                  disabled={j.to === null}
                  value={j.to ?? ""}
                  onChange={(e) => setJob(i, { to: e.target.value })}
                />
                <label className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
                  <Checkbox
                    checked={j.to === null}
                    onCheckedChange={(v) => setJob(i, { to: v === true ? null : "" })}
                  />
                  I work here now
                </label>
              </div>
              {jobs.length > 1 ? (
                <div className="sm:col-span-2 flex justify-end">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setJobs((js) => js.filter((_, k) => k !== i))}
                  >
                    Remove
                  </Button>
                </div>
              ) : null}
            </div>
          ))}
          <Button
            size="sm"
            variant="outline"
            onClick={() => setJobs((js) => [...js, { ...emptyJob(), to: "" }])}
          >
            Add another job
          </Button>

          <div className="grid gap-2 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <Label>Current employer (who pays you now)</Label>
              <Input
                className="mt-1"
                value={pay.employer}
                onChange={(e) => setPay({ ...pay, employer: e.target.value })}
              />
            </div>
            <div>
              <Label>Monthly gross ({currency})</Label>
              <Input
                className="mt-1"
                inputMode="numeric"
                value={pay.monthlyGross}
                onChange={(e) => setPay({ ...pay, monthlyGross: e.target.value })}
              />
            </div>
            <div>
              <Label>Monthly take-home ({currency})</Label>
              <Input
                className="mt-1"
                inputMode="numeric"
                value={pay.monthlyNet}
                onChange={(e) => setPay({ ...pay, monthlyNet: e.target.value })}
              />
            </div>
            <div className="sm:col-span-2">
              <Label>Annual CTC, fixed and variable ({currency})</Label>
              <Input
                className="mt-1"
                inputMode="numeric"
                value={pay.annualCtc}
                onChange={(e) => setPay({ ...pay, annualCtc: e.target.value })}
              />
            </div>
          </div>
        </>
      )}
      {error ? <p className="text-xs text-destructive">{error}</p> : null}
      <div className="flex justify-end gap-2">
        {details ? (
          <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
            Cancel
          </Button>
        ) : null}
        <Button size="sm" disabled={busy} onClick={save}>
          {busy ? <Loader2 className="size-4 animate-spin" /> : null}Save details
        </Button>
      </div>
    </div>
  );
}

function SubmitBar({
  token,
  attestation,
  sentAt,
  onDone,
}: {
  token: string;
  attestation: string;
  sentAt: string | null;
  onDone: () => void;
}) {
  const submit = useServerFn(submitWithLink);
  const [attest, setAttest] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="panel mt-6 space-y-2 p-4 text-sm">
      {sentAt ? (
        <p className="flex items-center gap-2">
          <CheckCircle2 className="size-4 text-primary" />
          Sent to HR on{" "}
          {new Date(sentAt).toLocaleString(undefined, {
            day: "numeric",
            month: "short",
            hour: "numeric",
            minute: "2-digit",
          })}
          . We will email you if anything else is needed.
        </p>
      ) : null}
      <label className="flex items-start gap-2">
        <Checkbox
          checked={attest}
          onCheckedChange={(v) => {
            setAttest(v === true);
            setError(null);
          }}
          className="mt-0.5"
        />
        <span className="text-muted-foreground">{attestation}</span>
      </label>
      {error ? <p className="text-xs text-destructive">{error}</p> : null}
      <div className="flex justify-end">
        <Button
          disabled={busy}
          variant={sentAt ? "outline" : "default"}
          onClick={async () => {
            if (!attest) return setError("Tick the declaration to submit.");
            setBusy(true);
            setError(null);
            try {
              await submit({ data: { token, attest: true } });
              onDone();
            } catch (e) {
              setError(e instanceof Error ? e.message : "Could not submit.");
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? <Loader2 className="size-4 animate-spin" /> : null}
          {sentAt ? "Submit again" : "Submit to HR"}
        </Button>
      </div>
    </div>
  );
}

function EducationFields({
  form,
  setForm,
}: {
  form: Declared;
  setForm: React.Dispatch<React.SetStateAction<Declared>>;
}) {
  const setError = (_: null) => undefined;
  const set = (k: keyof Declared) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <div>
        <Label htmlFor="edu-level">Level</Label>
        <select
          id="edu-level"
          className={SELECT}
          value={form.level ?? ""}
          onChange={(e) => {
            setForm((f) => ({ ...f, level: e.target.value, degree: "" }));
            setError(null);
          }}
        >
          <option value="">Choose</option>
          {EDUCATION_LEVELS.map((l) => (
            <option key={l.key} value={l.key}>
              {l.label}
            </option>
          ))}
        </select>
      </div>
      <div>
        <Label htmlFor="edu-degree">Degree</Label>
        <select
          id="edu-degree"
          className={SELECT}
          disabled={!form.level}
          value={form.degree ?? ""}
          onChange={set("degree")}
        >
          <option value="">Choose</option>
          {(EDUCATION_LEVELS.find((l) => l.key === form.level)?.degrees ?? []).map((d) => (
            <option key={d} value={d}>
              {d}
            </option>
          ))}
        </select>
        {form.degree === "Other" ? (
          <Input
            className="mt-1"
            placeholder="Degree name"
            value={form.degreeOther ?? ""}
            onChange={set("degreeOther")}
          />
        ) : null}
      </div>
      <div className="sm:col-span-2">
        <Label htmlFor="edu-field">Field of study</Label>
        <select id="edu-field" className={SELECT} value={form.field ?? ""} onChange={set("field")}>
          <option value="">Choose</option>
          {FIELDS_OF_STUDY.map((f) => (
            <option key={f} value={f}>
              {f}
            </option>
          ))}
        </select>
        {form.field === "Other" ? (
          <Input
            className="mt-1"
            placeholder="Field of study"
            value={form.fieldOther ?? ""}
            onChange={set("fieldOther")}
          />
        ) : null}
      </div>
      <div>
        <Label htmlFor="edu-i">Institution</Label>
        <Input
          id="edu-i"
          className="mt-1"
          placeholder="College of Engineering, Guindy"
          value={form.institution ?? ""}
          onChange={set("institution")}
        />
      </div>
      <div>
        <Label htmlFor="edu-u">University or board</Label>
        <Input
          id="edu-u"
          className="mt-1"
          placeholder="Anna University"
          value={form.university ?? ""}
          onChange={set("university")}
        />
      </div>
      <div>
        <Label htmlFor="edu-start">Start year</Label>
        <select
          id="edu-start"
          className={SELECT}
          value={form.startYear ?? ""}
          onChange={set("startYear")}
        >
          <option value="">Choose</option>
          {YEARS.map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
        </select>
      </div>
      <div>
        <Label htmlFor="edu-y">Completion year</Label>
        <select id="edu-y" className={SELECT} value={form.year ?? ""} onChange={set("year")}>
          <option value="">Choose</option>
          {YEARS.map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
        </select>
      </div>
      <div>
        <Label htmlFor="edu-mode">Mode</Label>
        <select id="edu-mode" className={SELECT} value={form.mode ?? ""} onChange={set("mode")}>
          <option value="">Choose</option>
          {STUDY_MODES.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
      </div>
      <div>
        <Label htmlFor="edu-grade">Grade (optional)</Label>
        <Input
          id="edu-grade"
          className="mt-1"
          placeholder="8.2 CGPA or 76%"
          value={form.grade ?? ""}
          onChange={set("grade")}
        />
      </div>
    </div>
  );
}

/** What the education form sends: "Other" replaced by what was typed. */
function educationPayload(f: Declared) {
  return {
    level: f.level ?? "",
    degree: (f.degree === "Other" ? f.degreeOther?.trim() : f.degree) ?? "",
    field: (f.field === "Other" ? f.fieldOther?.trim() : f.field) ?? "",
    institution: f.institution ?? "",
    university: f.university ?? "",
    startYear: f.startYear ?? "",
    year: f.year ?? "",
    mode: f.mode ?? "",
    grade: f.grade ?? "",
  };
}

function educationProblem(f: Declared): string | null {
  if (!f.level) return "Choose your highest level of education.";
  if (!f.degree || (f.degree === "Other" && !f.degreeOther?.trim())) return "Choose your degree.";
  if (!f.field || (f.field === "Other" && !f.fieldOther?.trim()))
    return "Choose your field of study.";
  if (!f.institution?.trim()) return "Enter the institution you studied at.";
  if (!f.year) return "Choose the year you completed it.";
  if (f.startYear && f.startYear > f.year)
    return "The start year must be before the completion year.";
  return null;
}
