/**
 * One role's ranked shortlist (C2): candidates in score order with the factor
 * breakdown, each requirement's verdict and the CV passages behind it,
 * knock-outs and the rationale. Shortlist / Reject / Hold are recorded
 * decisions only. A person with a pipeline match score for the role shows that
 * score; everyone else shows the pool ranking, labelled.
 */
import { Link, createFileRoute } from "@tanstack/react-router";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Download,
  PauseCircle,
  RefreshCw,
  Target,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";

import { EmptyState, PageHeader } from "@/components/ats";
import { CvPreviewButton } from "@/components/CvPreview";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  decideShortlistFn,
  getShortlistFn,
  evaluateShortlistFn,
  rerankFn,
  shortlistCsvFn,
  type EvaluationResult,
  type ShortlistDecision,
  type ShortlistRow,
} from "@/lib/shortlist.functions";
import { requireRouteCapability } from "@/lib/route-guard";
import { ShortlistCvExport } from "@/components/ShortlistCvExport";
import {
  HOLD_REASON_MIN,
  holdReasonRefusal,
  parseScoreFloor,
  rerankRefusal,
} from "@/lib/shortlist";
import { MatchFunnelStats, MatchFunnelStatus } from "@/components/MatchFunnel";

export const Route = createFileRoute("/shortlists/$requisitionId")({
  beforeLoad: requireRouteCapability,
  head: () => ({ meta: [{ title: "Shortlist — ATSIQ" }] }),
  component: ShortlistPage,
});

const FILTERS = [
  ["all", "All"],
  ["open", "Undecided"],
  ["shortlisted", "Shortlisted"],
  ["held", "On hold"],
  ["rejected", "Rejected"],
] as const;
type Filter = (typeof FILTERS)[number][0];
/** Every floor, "Everyone" included, asks for the same number of rows (page and CSV). */
const SHORTLIST_LIMIT = 5000;
const OVERRIDE_LABEL = { select: "select", reject: "reject", hold: "hold" } as const;

const FACTOR_LABEL: Record<string, string> = {
  must: "Must-haves",
  career: "Career progression",
  impact: "Impact",
  education: "Education",
  nice: "Nice-to-haves",
  experience: "Experience",
  sector: "Sector",
  location: "Location",
};
const VERDICT_TONE = {
  met: "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  partial: "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  missing: "border-border text-muted-foreground line-through decoration-muted-foreground/40",
} as const;

function ShortlistPage() {
  const { requisitionId } = Route.useParams();
  const qc = useQueryClient();
  const [filter, setFilter] = useState<Filter>("all");
  /** Minimum score; null lists everyone (unchecked people too). */
  const [floor, setFloor] = useState<number | null>(60);
  const [floorChoice, setFloorChoice] = useState("60");
  const [customFloor, setCustomFloor] = useState("");
  const customCheck = parseScoreFloor(customFloor);
  const get = useServerFn(getShortlistFn);
  const decide = useServerFn(decideShortlistFn);
  const rerank = useServerFn(rerankFn);
  const csv = useServerFn(shortlistCsvFn);
  const evaluate = useServerFn(evaluateShortlistFn);
  const [evalOpen, setEvalOpen] = useState(false);
  const [truth, setTruth] = useState("");
  const [evalResult, setEvalResult] = useState<EvaluationResult | null>(null);
  const evalM = useMutation({
    mutationFn: () =>
      evaluate({
        data: {
          requisitionId,
          entries: truth
            .split(/\n|,|;/)
            .map((x) => x.trim())
            .filter((x) => x.length >= 2),
        },
      }),
    onSuccess: setEvalResult,
    onError: (e) => toast.error(e instanceof Error ? e.message : "Failed"),
  });
  // Tabs switch instantly: every tab is fetched once up front and kept for a
  // minute; the current list stays on screen while a tab refreshes.
  // A score floor lists only people with a checked score (their pipeline score,
  // else the reviewed pool ranking) at or above it — the same people the funnel
  // counts as Probable / Strong; "Everyone" also shows the unchecked.
  const view = (min: number | null) => ({
    limit: SHORTLIST_LIMIT,
    ...(min != null ? { minScore: min } : {}),
  });
  const tab = (f: Filter, min: number | null = floor) => ({
    queryKey: ["shortlist", requisitionId, f, min],
    queryFn: () => get({ data: { requisitionId, filter: f, ...view(min) } }),
    staleTime: 60_000,
  });
  const q = useQuery({
    ...tab(filter),
    placeholderData: keepPreviousData,
    refetchInterval: (s) =>
      s.state.data?.run?.status === "queued" || s.state.data?.run?.status === "running"
        ? 10_000
        : false,
  });
  const decideM = useMutation({
    mutationFn: (v: {
      candidateId: string;
      decision: ShortlistDecision | "clear";
      note?: string;
    }) => decide({ data: { requisitionId, ...v } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["shortlist", requisitionId] }),
    onError: (e) => toast.error(e instanceof Error ? e.message : "Failed"),
  });
  const rerankM = useMutation({
    mutationFn: () => rerank({ data: { requisitionId } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["shortlist", requisitionId] }),
    onError: (e) => toast.error(e instanceof Error ? e.message : "Failed"),
  });
  async function exportCsv() {
    // The file holds the rows on screen: same tab, score floor and length.
    const { csv: text } = await csv({ data: { requisitionId, filter, ...view(floor) } });
    // BOM: Excel opens the evidence quotes as UTF-8.
    const url = URL.createObjectURL(new Blob(["\ufeff", text], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${q.data?.requisition.code ?? "shortlist"}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const shortlistedQ = useQuery(tab("shortlisted", null));
  const loaded = q.isSuccess;
  useEffect(() => {
    if (!loaded) return;
    for (const [f] of FILTERS) void qc.prefetchQuery(tab(f));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per role, after the first list
  }, [loaded, requisitionId, floor]);
  const shortlisted = (shortlistedQ.data?.rows ?? []).map((r) => ({
    candidateId: r.candidateId,
    name: r.name,
  }));

  const busy = q.data?.run?.status === "queued" || q.data?.run?.status === "running";
  /** Why this role cannot be ranked now (not approved), or null. */
  const refusal = q.data ? rerankRefusal(q.data.requisition.status) : null;
  return (
    <div className="space-y-6">
      <PageHeader
        title={q.data?.requisition.title ?? "Shortlist"}
        actions={
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={busy || rerankM.isPending || refusal != null}
              title={refusal ?? undefined}
              onClick={() => rerankM.mutate()}
            >
              <RefreshCw className={`size-4 ${busy ? "animate-spin" : ""}`} /> Re-rank
            </Button>
            <Button variant="outline" size="sm" onClick={() => void exportCsv()}>
              <Download className="size-4" /> CSV
            </Button>
            <ShortlistCvExport
              requisitionId={requisitionId}
              code={q.data?.requisition.code ?? ""}
              candidates={shortlisted}
            />
          </div>
        }
      />
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Link to="/shortlists" className="text-muted-foreground hover:underline">
          Shortlists
        </Link>
        <span className="text-muted-foreground">/</span>
        <span className="num">{q.data?.requisition.code}</span>
      </div>
      {refusal && !q.data?.run?.lastRunAt ? (
        <p className="panel p-4 text-sm text-muted-foreground">Not ranked yet. {refusal}</p>
      ) : !refusal && !busy && q.data?.run?.problem ? (
        <p role="status" className="panel border-warning/40 p-4 text-sm">
          {q.data.run.problem}
        </p>
      ) : null}
      {q.data ? (
        <div className="panel flex flex-wrap items-center justify-end gap-3 p-4">
          <MatchFunnelStatus
            funnel={q.data.funnel}
            runStatus={q.data.run?.status}
            weightsStale={q.data.run?.weightsStale}
            lastRunAt={q.data.run?.lastRunAt}
          />
          <MatchFunnelStats funnel={q.data.funnel} />
        </div>
      ) : null}
      {evalOpen ? (
        <section className="panel space-y-3 p-4">
          <Textarea
            rows={4}
            value={truth}
            onChange={(e) => setTruth(e.target.value)}
            placeholder="Emails or names, one per line"
          />
          <Button
            size="sm"
            disabled={evalM.isPending || !truth.trim()}
            onClick={() => evalM.mutate()}
          >
            Compare
          </Button>
          {evalResult ? (
            <div className="space-y-2 text-sm">
              <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {evalResult.atK.map((x) => (
                  <div key={x.k}>
                    <dt className="text-xs text-muted-foreground">Top {x.k}</dt>
                    <dd className="num">
                      P {Math.round(x.precision * 100)}% · R {Math.round(x.recall * 100)}%
                    </dd>
                  </div>
                ))}
              </dl>
              <ul className="num text-xs text-muted-foreground">
                {evalResult.positions.map((p) => (
                  <li key={p.entry}>
                    {p.entry}: {p.rank ? `#${p.rank}` : "not in the ranked pool"}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </section>
      ) : null}
      <div className="flex flex-wrap items-center gap-1">
        {FILTERS.map(([k, label]) => (
          <Button
            key={k}
            size="sm"
            variant={filter === k ? "default" : "ghost"}
            onClick={() => setFilter(k)}
            onMouseEnter={() => void qc.prefetchQuery(tab(k))}
          >
            {label}
          </Button>
        ))}
        <div className="ml-auto flex flex-wrap items-center gap-1">
          <select
            value={floorChoice}
            onChange={(e) => {
              const v = e.target.value;
              setFloorChoice(v);
              if (v === "custom") {
                if (customCheck.ok) setFloor(customCheck.value);
              } else setFloor(v === "everyone" ? null : Number(v));
            }}
            className="num h-8 rounded-md border border-input bg-background px-2 text-sm"
            aria-label="Minimum score"
          >
            <option value="75">Strong ≥ 75</option>
            <option value="60">Probable ≥ 60</option>
            <option value="40">Possible ≥ 40</option>
            <option value="everyone">Everyone</option>
            <option value="custom">Custom…</option>
          </select>
          {floorChoice === "custom" ? (
            <form
              className="flex items-center gap-1"
              onSubmit={(e) => {
                e.preventDefault();
                if (customCheck.ok) setFloor(customCheck.value);
              }}
            >
              <span className="text-xs text-muted-foreground">≥</span>
              <Input
                inputMode="numeric"
                value={customFloor}
                onChange={(e) => setCustomFloor(e.target.value)}
                placeholder="0–100"
                aria-label="Custom minimum score"
                aria-invalid={!customCheck.ok}
                className="num h-8 w-20"
              />
              <Button type="submit" size="sm" variant="outline" disabled={!customCheck.ok}>
                Apply
              </Button>
            </form>
          ) : null}
        </div>
      </div>
      {floorChoice === "custom" && !customCheck.ok ? (
        <p role="alert" className="text-right text-xs text-destructive">
          {customCheck.error}
        </p>
      ) : null}
      <p className="text-xs text-muted-foreground">
        Shortlisting adds the person to the role&apos;s pipeline. Nothing is sent to the candidate.
      </p>
      {q.data?.rows.length ? (
        <ol className={`space-y-3 transition-opacity ${q.isPlaceholderData ? "opacity-60" : ""}`}>
          {q.data.rows.map((r) => (
            <CandidateRow
              key={r.candidateId}
              row={r}
              versionNames={q.data!.versionNames}
              busy={decideM.isPending}
              onDecide={(decision, note) =>
                decideM.mutate({ candidateId: r.candidateId, decision, ...(note ? { note } : {}) })
              }
            />
          ))}
        </ol>
      ) : q.isLoading ? null : (
        <EmptyState title={busy ? "Ranking…" : "No candidates"} />
      )}
    </div>
  );
}

function CandidateRow({
  row,
  versionNames,
  busy,
  onDecide,
}: {
  row: ShortlistRow;
  versionNames: Record<string, string>;
  busy: boolean;
  onDecide: (d: ShortlistDecision | "clear", note?: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [holding, setHolding] = useState(false);
  const [reason, setReason] = useState("");
  const holdRefusal = holdReasonRefusal("held", reason);
  return (
    <li
      className={`panel p-4 ${
        row.decision === "shortlisted"
          ? "border-emerald-500/50"
          : row.decision === "rejected"
            ? "opacity-60"
            : row.decision === "held"
              ? "border-amber-500/50"
              : ""
      }`}
    >
      <div className="flex flex-wrap items-start gap-4">
        <div className="num w-8 pt-1 text-sm text-muted-foreground">{row.rank}</div>
        <div className="w-14 text-center">
          <div
            className={`num text-2xl font-semibold ${row.reviewed ? "" : "text-muted-foreground"}`}
          >
            {row.score}
          </div>
          {row.scoreSource === "pipeline" ? (
            row.override ? (
              <div
                className="text-[10px] text-muted-foreground"
                title="The recruiter's verdict on this score"
              >
                override: {OVERRIDE_LABEL[row.override]}
              </div>
            ) : null
          ) : (
            <div
              className="text-[10px] text-muted-foreground"
              title="No match score in the role's pipeline yet; this is the talent pool ranking."
            >
              pool ranking
              {row.reviewed ? null : (
                <>
                  <br />
                  not yet checked
                </>
              )}
            </div>
          )}
        </div>
        {/* basis-64: on a narrow screen the details take their own full-width
            line and the actions wrap below, instead of squeezing the summary
            into a one-word column beside the buttons (NEW-R20, TC-61). */}
        <div className="min-w-0 flex-1 basis-64 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <Link
              to="/candidates/$id"
              params={{ id: row.candidateId }}
              className="font-medium hover:underline"
            >
              {row.name}
            </Link>
            <CvPreviewButton candidateId={row.candidateId} candidateName={row.name} size="xs" />
            <span className="text-xs text-muted-foreground">
              {[
                row.currentRole,
                row.location,
                row.experienceYears ? `${row.experienceYears} yrs` : null,
              ]
                .map((part) => (typeof part === "string" ? part.trim() : part))
                .filter(Boolean)
                .join(" · ")}
            </span>
            {row.knockouts.map((k) => (
              <Badge
                key={k.kind}
                variant="outline"
                className="gap-1 border-amber-500/50 text-amber-700"
              >
                <AlertTriangle className="size-3" /> {k.detail}
              </Badge>
            ))}
          </div>
          {row.rationale ? <p className="text-sm">{row.rationale}</p> : null}
          {row.requirements.length ? (
            <div className="flex flex-wrap gap-1.5">
              {row.requirements.map((q, i) => (
                <span
                  key={i}
                  title={q.requirement}
                  className={`max-w-[18rem] truncate rounded-md border px-2 py-0.5 text-xs ${VERDICT_TONE[q.verdict]}`}
                >
                  {q.kind === "nice" ? "+ " : ""}
                  {q.requirement}
                </span>
              ))}
            </div>
          ) : null}
          <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
            {row.factors.map((f) => (
              <span key={f.key} className="num">
                {f.label ?? FACTOR_LABEL[f.key] ?? f.key} {Math.round(f.score * 100)}
              </span>
            ))}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {row.decision === "held" ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => onDecide("clear")}
              className="h-auto max-w-[18rem] whitespace-normal text-left"
            >
              On hold · {row.decisionNote} · Undo
            </Button>
          ) : row.decision ? (
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => onDecide("clear")}>
              {row.decision === "shortlisted" ? "Shortlisted" : "Rejected"} · Undo
            </Button>
          ) : (
            <>
              <Button size="sm" disabled={busy} onClick={() => onDecide("shortlisted")}>
                <Check className="size-4" /> Shortlist
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => onDecide("rejected")}
              >
                <X className="size-4" /> Reject
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => setHolding(!holding)}
                aria-expanded={holding}
              >
                <PauseCircle className="size-4" /> Hold
              </Button>
            </>
          )}
          {row.requirements.length ? (
            <Button
              size="icon"
              variant="ghost"
              onClick={() => setOpen(!open)}
              aria-label="Evidence"
            >
              <ChevronDown className={`size-4 transition ${open ? "rotate-180" : ""}`} />
            </Button>
          ) : null}
        </div>
      </div>
      {holding && !row.decision ? (
        <form
          className="mt-3 space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (holdRefusal) return;
            onDecide("held", reason.trim());
            setHolding(false);
            setReason("");
          }}
        >
          <Textarea
            rows={2}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder={`Why is this person on hold? (at least ${HOLD_REASON_MIN} characters)`}
            aria-label="Reason for hold"
            maxLength={1000}
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" size="sm" disabled={busy || holdRefusal != null}>
              Put on hold
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setHolding(false)}>
              Cancel
            </Button>
            {reason && holdRefusal ? (
              <span className="text-xs text-muted-foreground">{holdRefusal}</span>
            ) : null}
          </div>
        </form>
      ) : null}
      {open ? (
        <table className="mt-4 w-full text-sm">
          <tbody className="divide-y">
            {row.requirements.map((q, i) => (
              <tr key={i} className="align-top">
                <td className="w-1/3 py-2 pr-3">
                  <span
                    className={`mr-2 rounded border px-1.5 text-[10px] uppercase ${VERDICT_TONE[q.verdict]}`}
                  >
                    {q.verdict}
                  </span>
                  {q.requirement}
                </td>
                <td className="py-2 text-xs text-muted-foreground">
                  {q.evidence.length
                    ? q.evidence.map((e) => (
                        <blockquote
                          key={e.claimId}
                          className="mb-1 border-l-2 border-primary/40 pl-2"
                        >
                          “{e.passage}”
                          <span className="ml-1 not-italic opacity-70">
                            — {versionNames[e.versionId] ?? "CV"}
                            {q.strength ? ` · ${q.strength}` : ""}
                          </span>
                        </blockquote>
                      ))
                    : (q.note ?? "—")}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </li>
  );
}
