import { createFileRoute, Link } from "@tanstack/react-router";
import { isPlaceholderEmail } from "@/lib/candidates/identity-normalise";
import { candidateEmailProblem } from "@/lib/candidates/email";
import { CvPreviewButton } from "@/components/CvPreview";
import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  AlertTriangle,
  Copy,
  Download,
  Github,
  Linkedin,
  Merge,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Sparkles,
  Upload,
  Filter,
} from "lucide-react";

import { requisitionsQuery, type Candidate, candidateQuery } from "@/lib/data";
import {
  EXP_BANDS,
  gaps,
  SAVED_VIEWS,
  type PoolFilters,
  type PoolRow,
  type ViewId,
} from "@/lib/pool-table";
import {
  poolMatches,
  poolPage,
  POOL_EXPORT_LIMIT,
  POOL_PAGE_SIZE,
  type PoolMatch,
} from "@/lib/pool.functions";
import { requireRouteCapability } from "@/lib/route-guard";
import { parseResume } from "@/lib/matching.functions";
import { verifyCandidates } from "@/lib/verification.functions";
import { createCandidate, deleteCandidates } from "@/lib/candidates.functions";
import { sourceLabel as channelSourceLabel, UPLOAD_SOURCES } from "@/lib/job-channels";
import { CvUpload } from "@/components/CvUpload";
import { normalizeExternalUrl } from "@/lib/external-links";
import { canonical, nextAction, stalledDays, STAGE_LABEL, type Stage } from "@/lib/lifecycle";
import { computeCareerMetrics, type EmploymentRow } from "@/lib/career";
import { freshness, mergeCandidates } from "@/lib/dedupe";

import { EmptyState, LoadError, PageHeader, ScoreChip, StageBadge } from "@/components/ats";
import { StageMover } from "@/components/StageMover";
import { PoolInsightsCard } from "@/components/PoolInsightsCard";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { useMe } from "@/hooks/useMe";
import { useOrg } from "@/hooks/useOrg";
import { shortAmount } from "@/lib/money";
import { poolTeam, setCandidateOwner } from "@/lib/collaboration.functions";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { metaLine } from "@/lib/meta-line";

export const Route = createFileRoute("/candidates/")({
  // ?q= opens the pool on a search (links from Aditi and the Talent Brain)
  validateSearch: (s: Record<string, unknown>): { q?: string } =>
    s["q"] === undefined || s["q"] === null || s["q"] === ""
      ? {}
      : { q: String(s["q"]).slice(0, 120) },
  beforeLoad: requireRouteCapability,
  head: () => ({
    meta: [
      { title: "Talent Pool — pipeline states, match scores & authenticity" },
      {
        name: "description",
        content:
          "Searchable candidate database in a dense table: current pipeline stage, next action, match score, authenticity verdict and stalled-candidate flags.",
      },
      {
        property: "og:title",
        content: "Talent Pool — pipeline states, match scores & authenticity",
      },
      {
        property: "og:description",
        content:
          "Filter thousands of candidates by stage, source, experience and score; move stages with an audited reason and re-verify claims in bulk.",
      },
    ],
  }),
  component: Candidates,
});

const NO_MATCHES: PoolMatch[] = [];

/** Human-friendly label for how the candidate entered the talent pool. */
const sourceLabel = channelSourceLabel;

/**
 * Excel-style column filter: a funnel icon on the header opens a checklist of
 * every distinct value in that column. Ticking values narrows the table;
 * an active filter tints the icon so it is visible at a glance.
 */
function ColumnFilter({
  title,
  options,
  selected,
  onChange,
}: {
  title: string;
  options: string[];
  selected: Set<string>;
  onChange: (next: Set<string>) => void;
}) {
  const [search, setSearch] = useState("");
  const active = selected.size > 0;
  const shown = options.filter((o) => o.toLowerCase().includes(search.toLowerCase().trim()));

  const toggle = (value: string) => {
    const next = new Set(selected);
    if (next.has(value)) next.delete(value);
    else next.add(value);
    onChange(next);
  };

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          title={active ? `Filtered by ${title} — click to change` : `Filter by ${title}`}
          className={`inline-flex size-5 items-center justify-center rounded transition-colors ${
            active
              ? "bg-primary text-primary-foreground"
              : "text-muted-foreground hover:bg-muted hover:text-foreground"
          }`}
        >
          <Filter className="size-3" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-60 p-2">
        <div className="mb-1 flex items-center justify-between px-1">
          <p className="text-[0.6875rem] font-semibold uppercase tracking-wide text-muted-foreground">
            Filter: {title}
          </p>
          {active && (
            <button
              type="button"
              className="text-[0.6875rem] font-medium text-primary hover:underline"
              onClick={() => onChange(new Set())}
            >
              Clear
            </button>
          )}
        </div>
        {options.length > 8 && (
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search values…"
            className="mb-1 h-7 text-xs"
          />
        )}
        <div className="max-h-56 overflow-y-auto">
          {shown.length === 0 && (
            <p className="px-1 py-2 text-xs text-muted-foreground">No values match.</p>
          )}
          {shown.map((value) => (
            <label
              key={value}
              className="flex cursor-pointer items-center gap-2 rounded px-1 py-1 text-xs hover:bg-muted"
            >
              <Checkbox
                checked={selected.has(value)}
                onCheckedChange={() => toggle(value)}
                className="size-3.5"
              />
              <span className="truncate">{value}</span>
            </label>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** Education arrives either as prose or as raw parsed JSON — always show readable text. */
function educationLabel(raw: string | null | undefined) {
  const value = (raw ?? "").trim();
  if (!value) return "";
  if (!(value.startsWith("[") || value.startsWith("{"))) return value;
  try {
    const parsed = JSON.parse(value);
    const rows = Array.isArray(parsed) ? parsed : [parsed];
    const parts = rows
      .map((r: Record<string, unknown>) =>
        [r?.["degree"], r?.["institution"], r?.["end_date"] ?? r?.["year"]]
          .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
          .join(", "),
      )
      .filter((s) => s.length > 0);
    return metaLine(parts);
  } catch {
    return value;
  }
}

/** What each search notice tells the person (src/server/thesaurus/pool-search.server.ts). */
const SEARCH_NOTICE_TEXT = {
  boolean_search_failed:
    "Search by CV content is unavailable right now, so this AND / OR / NOT search could not be run and matched no one. Try again in a moment, or search a single word to match names, employers, places and skills.",
  search_failed:
    "Search by CV content is unavailable right now, so only names, employers, places and listed skills were matched. Some candidates may be missing.",
  meaning_unavailable:
    "Meaning search is unavailable right now, so only exact terms and thesaurus matches were found. Some candidates may be missing.",
  thesaurus_unavailable:
    "The thesaurus could not be read right now, so related terms were not included. Some candidates may be missing.",
} as const;

function Candidates() {
  const { currency, roles: myRoles, isOwner } = useOrg();
  // Mirrors deleteCandidates (candidates.functions.ts): HR head, CBO or the owner.
  const canDelete = isOwner || myRoles.includes("hr_head") || myRoles.includes("president_cbo");
  const money = (v: number | null) => shortAmount(v, currency);
  const qc = useQueryClient();
  const reqs = useQuery(requisitionsQuery);
  const fetchPoolPage = useServerFn(poolPage);
  const fetchPoolMatches = useServerFn(poolMatches);
  const parse = useServerFn(parseResume);
  const reverify = useServerFn(verifyCandidates);
  const removeCandidates = useServerFn(deleteCandidates);
  const assignOwner = useServerFn(setCandidateOwner);
  const fetchTeam = useServerFn(poolTeam);
  const me = useMe();
  const team = useQuery({
    queryKey: ["pool_team"],
    queryFn: () => fetchTeam({}),
    staleTime: 300_000,
  });

  const linked = Route.useSearch();
  const [q, setQ] = useState(linked.q ?? "");
  useEffect(() => {
    if (linked.q !== undefined) setQ(linked.q);
  }, [linked.q]);
  const [view, setView] = useState<ViewId>("all");
  const [sourceFilter, setSourceFilter] = useState("all");
  const [reqFilter, setReqFilter] = useState("all");
  const [minScore, setMinScore] = useState("0");
  const [expBand, setExpBand] = useState("all");
  const [activeId, setActiveId] = useState<string | null>(null);
  const [ownerFilter, setOwnerFilter] = useState<"all" | "mine" | "unassigned">("all");
  // Excel-style column filters — empty set means "no filter".
  const [fSource, setFSource] = useState<Set<string>>(new Set());
  const [fEmployer, setFEmployer] = useState<Set<string>>(new Set());
  const [fExp, setFExp] = useState<Set<string>>(new Set());
  const [fStage, setFStage] = useState<Set<string>>(new Set());

  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [moverIds, setMoverIds] = useState<string[] | null>(null);
  const [moverStage, setMoverStage] = useState<Stage | undefined>(undefined);
  const [syncing, setSyncing] = useState(false);
  const [merging, setMerging] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [resume, setResume] = useState("");
  const [reqId, setReqId] = useState("");
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkReqId, setBulkReqId] = useState("");
  const [bulkSource, setBulkSource] = useState("direct");
  const [form, setForm] = useState({
    full_name: "",
    email: "",
    location: "",
    experience_years: "0",
    education: "",
    skills: "",
    linkedin_url: "",
    github_url: "",
    website_url: "",
    x_url: "",
    current_employer: "",
    notice_period_days: "",
    current_ctc: "",
    expected_ctc: "",
    work_authorization: "",
    source: "direct",
  });
  const [willingToRelocate, setWillingToRelocate] = useState<"yes" | "no" | "unknown">("unknown");

  // The server filters and pages the pool (perf plan, Phase 2): the browser
  // holds only the pages it has shown, plus the ids of every match for bulk actions.
  const [debouncedQ, setDebouncedQ] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q), 250);
    return () => clearTimeout(t);
  }, [q]);
  const filters: PoolFilters = {
    q: debouncedQ,
    view,
    source: sourceFilter,
    owner: ownerFilter,
    requisitionId: reqFilter,
    minScore: Number(minScore) || 0,
    expBand,
    fSource: [...fSource],
    fEmployer: [...fEmployer],
    fExp: [...fExp],
    fStage: [...fStage],
  };
  const pool = useInfiniteQuery({
    queryKey: ["candidates", "pool-page", filters],
    queryFn: ({ pageParam }) =>
      fetchPoolPage({ data: { filters, offset: pageParam, limit: POOL_PAGE_SIZE } }),
    initialPageParam: 0,
    getNextPageParam: (last, all) => {
      const loaded = all.reduce((n, p) => n + p.rows.length, 0);
      return loaded < last.matched ? loaded : undefined;
    },
    placeholderData: keepPreviousData,
  });
  const firstPage = pool.data?.pages[0];
  const filtered = useMemo<PoolRow[]>(
    () => (pool.data?.pages ?? []).flatMap((p) => p.rows),
    [pool.data],
  );
  const total = firstPage?.total ?? 0;
  const matchedCount = firstPage?.matched ?? 0;
  const roleOnlyCount = firstPage?.roleOnly ?? 0;
  // The full match list (bulk select across pages) loads only once a row is selected.
  const matchesQuery = {
    queryKey: ["candidates", "pool-matches", filters],
    queryFn: () => fetchPoolMatches({ data: { filters } }),
  };
  const matches = useQuery({ ...matchesQuery, enabled: selected.size > 0 });
  const matchedIds = matches.data ?? NO_MATCHES;
  const colOptions = firstPage?.options ?? {
    rawSources: [],
    sources: [],
    employers: [],
    exps: [],
    stages: [],
  };
  const matchIndex = useMemo(
    () => new Map(matchedIds.map(([id, primary, created]) => [id, { primary, created }])),
    [matchedIds],
  );
  const nameOf = useMemo(
    () => new Map(filtered.map((r) => [r.candidate.id, r.candidate.full_name])),
    [filtered],
  );

  // Selection is by id and may span pages; only ids still matching the filters count.
  const selectedIds = matches.data
    ? [...selected].filter((id) => matchIndex.has(id))
    : [...selected];
  const selectedAppIds = selectedIds.flatMap((id) => {
    const p = matchIndex.get(id)?.primary;
    return p ? [p] : [];
  });
  const allChecked = matchedIds.length > 0 && matchedIds.every(([id]) => selected.has(id));

  async function toggleAll() {
    if (allChecked) return setSelected(new Set());
    const all = matches.data ?? (await qc.fetchQuery(matchesQuery));
    setSelected(new Set((all ?? []).map(([id]) => id)));
  }

  function toggleOne(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function resyncSelected() {
    if (selectedIds.length === 0) return;
    setSyncing(true);
    try {
      const out = await reverify({
        data: { candidateIds: selectedIds.slice(0, 50) },
      });
      await qc.invalidateQueries({ queryKey: ["candidate_verifications"] });
      await qc.invalidateQueries({ queryKey: ["candidates"] });
      if (out.failed) toast.warning(`${out.ok} verified · ${out.failed} failed`);
      else toast.success(`${out.ok} candidate${out.ok === 1 ? "" : "s"} re-verified`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Re-verification failed");
    } finally {
      setSyncing(false);
    }
  }

  /** Merge the selected rows into the oldest record, keeping every field and application. */
  async function mergeSelected() {
    if (selectedIds.length < 2) return;
    const members = selectedIds
      .map((id) => ({
        id,
        full_name: nameOf.get(id) ?? "the oldest record",
        created_at: matchIndex.get(id)?.created ?? "",
      }))
      .sort(
        (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime(),
      ) as Candidate[];
    const survivor = members[0]!;
    setMerging(true);
    try {
      const out = await mergeCandidates(survivor, members.slice(1));
      await qc.invalidateQueries({ queryKey: ["candidates"] });
      await qc.invalidateQueries({ queryKey: ["applications"] });
      setSelected(new Set());
      toast.success(
        `Merged ${out.merged} duplicate${out.merged === 1 ? "" : "s"} into ${survivor.full_name}` +
          (out.movedApplications ? ` · ${out.movedApplications} application(s) moved` : ""),
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Merge failed");
    } finally {
      setMerging(false);
    }
  }

  /** Permanent removal: the candidate and every application, score and file attached. */
  async function removeSelected() {
    if (selectedIds.length === 0) return;
    setDeleting(true);
    try {
      const out = await removeCandidates({
        data: { candidateIds: selectedIds.slice(0, 100) },
      });
      await qc.invalidateQueries();
      setSelected(new Set());
      setDeleteOpen(false);
      toast.success(`Deleted ${out.deleted} candidate${out.deleted === 1 ? "" : "s"}`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Delete failed");
    } finally {
      setDeleting(false);
    }
  }

  async function autofill() {
    if (resume.trim().length < 20) {
      toast.error("Paste the resume text first");
      return;
    }
    setBusy(true);
    try {
      const p = await parse({ data: { resumeText: resume } });
      setForm((prev) => ({
        ...prev,
        full_name: p.full_name ?? "",
        email: p.email ?? "",
        location: p.location ?? "",
        experience_years: String(p.experience_years ?? 0),
        education: p.education ?? "",
        skills: (p.skills ?? []).join(", "),
        linkedin_url: p.linkedin_url ?? "",
        github_url: p.github_url ?? "",
        website_url: p.website_url ?? "",
        x_url: "",
        source: "direct",
      }));

      toast.success("Resume parsed — review the extracted fields");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Parsing failed");
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (!form.full_name.trim() || !form.email.trim()) {
      toast.error("Name and email are required");
      return;
    }
    const emailProblem = candidateEmailProblem(form.email);
    if (emailProblem) {
      toast.error(emailProblem);
      return;
    }
    setBusy(true);
    try {
      await createCandidate({
        data: {
          fullName: form.full_name,
          email: form.email,
          location: form.location,
          experienceYears: form.experience_years,
          education: form.education,
          skills: form.skills,
          linkedinUrl: form.linkedin_url,
          githubUrl: form.github_url,
          websiteUrl: form.website_url,
          xUrl: form.x_url,
          source: form.source,
          currentEmployer: form.current_employer,
          noticePeriodDays: form.notice_period_days,
          currentCtc: form.current_ctc,
          expectedCtc: form.expected_ctc,
          workAuthorization: form.work_authorization,
          willingToRelocate,
          resumeText: resume,
          requisitionId: reqId || null,
        },
      });
    } catch (e) {
      setBusy(false);
      toast.error(e instanceof Error ? e.message : "Could not save candidate");
      return;
    }
    setBusy(false);
    setOpen(false);
    setResume("");
    toast.success("Candidate added to the talent pool");
    qc.invalidateQueries({ queryKey: ["candidates"] });
    qc.invalidateQueries({ queryKey: ["applications"] });
  }

  const sources = colOptions.rawSources;

  /** Master-detail: the dossier follows the selected row, defaulting to the first match. */
  const activeRow = filtered.find((r) => r.candidate.id === activeId) ?? filtered[0] ?? null;
  // The list is slim (no work history, CV preview only); the open dossier loads
  // the selected candidate in full.
  const activeFull = useQuery({
    ...candidateQuery(activeRow?.candidate.id ?? ""),
    enabled: Boolean(activeRow),
  });

  /** Download the current filtered view as CSV for offline slicing. */
  async function exportCsv() {
    let all: PoolRow[];
    try {
      const out = await fetchPoolPage({ data: { filters, offset: 0, limit: POOL_EXPORT_LIMIT } });
      all = out.rows;
      // Never cut a large export silently: say how many were left out and which were kept.
      if (out.matched > out.rows.length)
        toast.warning(
          `Exported ${out.rows.length.toLocaleString()} of ${out.matched.toLocaleString()} candidates, the export limit. ${
            out.search
              ? "These are the most relevant to your search."
              : "Narrow the filters to export the rest."
          }`,
        );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Export failed");
      return;
    }
    const head = [
      "Name",
      "Email",
      "Phone",
      "Location",
      "Source",
      "Added",
      "Stage",
      "Best match score",
      "Best match role",
      "Authenticity",
      "Experience (yrs)",
      "Employer",
      "Skills",
    ];
    const cell = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const lines = all.map((r) => {
      const c = r.candidate;
      const v = r.verification;
      return [
        c.full_name,
        isPlaceholderEmail(c.email) ? "" : c.email,
        c.phone ?? "",
        c.location ?? "",
        sourceLabel(c.source),
        new Date(c.created_at).toLocaleDateString(),
        r.stage ? STAGE_LABEL[canonical(r.stage)] : "Pool only",
        r.score ?? "",
        r.scoreRole ?? "",
        v ? v.authenticity_score : "",
        c.experience_years,
        c.current_employer ?? "",
        c.skills.join("; "),
      ]
        .map(cell)
        .join(",");
    });
    const blob = new Blob([[head.map(cell).join(","), ...lines].join("\n")], {
      type: "text/csv",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "talent-pool.csv";
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <>
      <PageHeader
        eyebrow="Candidate database"
        title="Talent pool"
        description="Every candidate, their live pipeline state, next action, match score and authenticity verdict — one table that scales past thousands of rows."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" onClick={exportCsv} disabled={matchedCount === 0}>
              <Download className="size-4" /> Export CSV
            </Button>
            <Dialog open={bulkOpen} onOpenChange={setBulkOpen}>
              <DialogTrigger asChild>
                <Button variant="outline">
                  <Upload className="size-4" /> Bulk upload CVs
                </Button>
              </DialogTrigger>
              <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
                <DialogHeader>
                  <DialogTitle>Bulk upload CVs</DialogTitle>
                  <DialogDescription>
                    Drop in up to a few dozen PDF, DOCX or TXT resumes — each one is read, AI-parsed
                    and added to the talent pool automatically. No typing.
                  </DialogDescription>
                </DialogHeader>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <Label className="mb-1.5 block text-xs text-muted-foreground">
                      Open to relocation
                    </Label>
                    <Select
                      value={willingToRelocate}
                      onValueChange={(v) => setWillingToRelocate(v as "yes" | "no" | "unknown")}
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="unknown">Not asked yet</SelectItem>
                        <SelectItem value="yes">Yes</SelectItem>
                        <SelectItem value="no">No</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label className="mb-1.5 block text-xs text-muted-foreground">Source</Label>
                    <Select value={bulkSource} onValueChange={setBulkSource}>
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {UPLOAD_SOURCES.map((s) => (
                          <SelectItem key={s} value={s}>
                            {sourceLabel(s)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label className="mb-1.5 block text-xs text-muted-foreground">
                      Apply all to requisition
                    </Label>
                    <Select value={bulkReqId} onValueChange={setBulkReqId}>
                      <SelectTrigger>
                        <SelectValue placeholder="Optional" />
                      </SelectTrigger>
                      <SelectContent>
                        {(reqs.data ?? []).map((r) => (
                          <SelectItem key={r.id} value={r.id}>
                            {r.code} — {r.title}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                <CvUpload
                  label="Resume files"
                  source={bulkSource}
                  requisitionId={bulkReqId || null}
                  destination="the talent pool"
                />

                <DialogFooter>
                  <Button variant="outline" onClick={() => setBulkOpen(false)}>
                    Done
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>

            <Dialog open={open} onOpenChange={setOpen}>
              <DialogTrigger asChild>
                <Button>Add candidate</Button>
              </DialogTrigger>

              <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
                <DialogHeader>
                  <DialogTitle>Add candidate</DialogTitle>
                  <DialogDescription>
                    Paste a resume and let AI extract the structured fields, then attach the
                    candidate to a requisition.
                  </DialogDescription>
                </DialogHeader>

                <div className="space-y-2">
                  <Label className="text-xs text-muted-foreground">Resume text</Label>
                  <Textarea rows={6} value={resume} onChange={(e) => setResume(e.target.value)} />
                  <Button variant="outline" size="sm" onClick={autofill} disabled={busy}>
                    <Sparkles className="size-4" /> Parse with AI
                  </Button>
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  {(
                    [
                      ["full_name", "Full name"],
                      ["email", "Email"],
                      ["location", "Location"],
                      ["experience_years", "Experience (yrs)"],
                      ["education", "Education"],
                      ["skills", "Skills (comma separated)"],
                      ["linkedin_url", "LinkedIn URL"],
                      ["github_url", "GitHub URL"],
                      ["website_url", "Portfolio / blog URL"],
                      ["x_url", "X profile URL"],
                      ["current_employer", "Current employer"],
                      ["notice_period_days", "Notice period (days)"],
                      ["current_ctc", `Current CTC (${currency})`],
                      ["expected_ctc", `Expected CTC (${currency})`],
                      ["work_authorization", "Work authorisation"],
                    ] as const
                  ).map(([key, label]) => (
                    <div key={key} className={key === "skills" ? "sm:col-span-2" : undefined}>
                      <Label className="mb-1.5 block text-xs text-muted-foreground">{label}</Label>
                      <Input
                        value={form[key]}
                        onChange={(e) => setForm({ ...form, [key]: e.target.value })}
                      />
                    </div>
                  ))}
                  <div>
                    <Label className="mb-1.5 block text-xs text-muted-foreground">Source</Label>
                    <Select
                      value={form.source}
                      onValueChange={(v) => setForm({ ...form, source: v })}
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {UPLOAD_SOURCES.map((s) => (
                          <SelectItem key={s} value={s}>
                            {sourceLabel(s)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label className="mb-1.5 block text-xs text-muted-foreground">
                      Apply to requisition
                    </Label>
                    <Select value={reqId} onValueChange={setReqId}>
                      <SelectTrigger>
                        <SelectValue placeholder="Optional" />
                      </SelectTrigger>
                      <SelectContent>
                        {(reqs.data ?? []).map((r) => (
                          <SelectItem key={r.id} value={r.id}>
                            {r.code} — {r.title}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                <DialogFooter>
                  <Button variant="outline" onClick={() => setOpen(false)}>
                    Cancel
                  </Button>
                  <Button onClick={save} disabled={busy}>
                    {busy ? "Saving…" : "Save candidate"}
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </div>
        }
      />

      <PoolInsightsCard />

      {/* Saved views */}
      <div className="flex gap-1.5 overflow-x-auto pb-1">
        {SAVED_VIEWS.map((v) => (
          <button
            key={v.id}
            onClick={() => setView(v.id)}
            className={
              "shrink-0 rounded-full px-3 py-1 text-xs font-medium transition-colors " +
              (view === v.id
                ? "bg-foreground text-background"
                : "bg-muted text-muted-foreground hover:text-foreground")
            }
          >
            {v.label}
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-3 text-sm">
        <span className="num text-muted-foreground">
          {matchedCount} of {total} candidates
          {roleOnlyCount > 0 ? (
            <span
              title="A job portal's terms limit these CVs to the role they came for. They are listed here, but Aditi's counts and matching for other roles leave them out."
              className="cursor-help underline decoration-dotted"
            >
              {` · ${roleOnlyCount} role only`}
            </span>
          ) : null}
          {firstPage?.search ? " · ranked by relevance" : ""}
          {selectedIds.length > 0 ? ` · ${selectedIds.length} selected` : ""}
        </span>
        {selectedIds.length > 0 ? (
          <>
            <Button
              size="sm"
              variant="outline"
              disabled={selectedAppIds.length === 0}
              onClick={() => {
                setMoverStage(undefined);
                setMoverIds(selectedAppIds);
              }}
            >
              Move stage ({selectedAppIds.length})
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={selectedIds.length < 2 || merging}
              onClick={mergeSelected}
              title="Merge the selected rows into the oldest record"
            >
              <Merge className="size-4" /> Merge ({selectedIds.length})
            </Button>
            <Button size="sm" variant="outline" onClick={resyncSelected} disabled={syncing}>
              <RefreshCw className={"size-4" + (syncing ? " animate-spin" : "")} /> Re-verify
            </Button>
            {canDelete ? (
              <Button
                size="sm"
                variant="outline"
                className="text-destructive hover:text-destructive"
                onClick={() => setDeleteOpen(true)}
                title="Permanently delete the selected candidates"
              >
                <Trash2 className="size-4" /> Delete ({selectedIds.length})
              </Button>
            ) : null}
            <select
              className="h-8 rounded-md border border-input bg-background px-2 text-xs"
              value=""
              onChange={async (e) => {
                const v = e.target.value;
                if (!v) return;
                try {
                  await assignOwner({
                    data: {
                      candidateIds: selectedIds,
                      ownerId: v === "none" ? null : v,
                      reason: "Bulk assignment from the talent pool",
                    },
                  });
                  toast.success("Ownership updated");
                  qc.invalidateQueries({ queryKey: ["candidates"] });
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : "Could not change ownership");
                }
              }}
            >
              <option value="">Assign owner…</option>
              <option value="none">Unassign (shared pool)</option>
              {(team.data ?? []).map((m) => (
                <option key={m.userId} value={m.userId}>
                  {m.name}
                  {m.userId === me.userId ? " (you)" : ""}
                </option>
              ))}
            </select>
            <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
              Clear
            </Button>
          </>
        ) : null}
      </div>

      {firstPage?.search?.notices.length ? (
        <div
          role="status"
          className="flex items-start gap-2 rounded-lg border border-amber-500/50 bg-amber-500/10 p-3 text-sm"
        >
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-600" />
          <div className="space-y-0.5">
            {firstPage.search.notices.map((n) => (
              <p key={n}>{SEARCH_NOTICE_TEXT[n]}</p>
            ))}
          </div>
        </div>
      ) : null}

      {pool.isError && !firstPage ? (
        <LoadError onRetry={() => pool.refetch()} />
      ) : pool.isPending ? (
        <p className="p-6 text-sm text-muted-foreground">Loading the talent pool…</p>
      ) : filtered.length === 0 ? (
        q ? (
          <div className="panel flex flex-col items-center gap-2 p-10 text-center">
            <p className="font-medium">No candidates match “{q}”</p>
            <Button size="sm" variant="outline" onClick={() => setQ("")}>
              Clear search
            </Button>
          </div>
        ) : (
          <EmptyState title="No candidates match" hint="Change the view or clear the filters." />
        )
      ) : (
        <div className="panel flex flex-col overflow-hidden lg:h-[calc(100dvh-15rem)] lg:min-h-[540px] lg:flex-row">
          {/* Left: focused candidate list */}
          <div className="flex w-full flex-col border-b border-border bg-muted/30 lg:w-96 lg:shrink-0 lg:border-b-0 lg:border-r">
            <div className="space-y-2 border-b border-border bg-card p-3">
              <Input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search name, email, skill or location…"
                className="h-8 text-sm"
              />
              <div className="grid grid-cols-2 gap-2">
                <Select value={sourceFilter} onValueChange={setSourceFilter}>
                  <SelectTrigger className="h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All sources</SelectItem>
                    {sources.map((s) => (
                      <SelectItem key={s} value={s}>
                        {sourceLabel(s)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Select value={minScore} onValueChange={setMinScore}>
                  <SelectTrigger className="h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {["0", "50", "60", "70", "80"].map((s) => (
                      <SelectItem key={s} value={s}>
                        {s === "0" ? "Any best match score" : `Best match ${s}+`}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Select value={reqFilter} onValueChange={setReqFilter}>
                  <SelectTrigger className="h-8 text-xs">
                    <SelectValue placeholder="Any requisition" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">Any requisition</SelectItem>
                    {(reqs.data ?? []).map((r) => (
                      <SelectItem key={r.id} value={r.id}>
                        {r.code} — {r.title}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Select value={expBand} onValueChange={setExpBand}>
                  <SelectTrigger className="h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {EXP_BANDS.map((b) => (
                      <SelectItem key={b.id} value={b.id}>
                        {b.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="flex items-center gap-1.5 text-[0.6875rem] text-muted-foreground">
                <Filter className="size-3" />
                <span>Value filters:</span>
                <ColumnFilter
                  title="Source"
                  options={colOptions.sources}
                  selected={fSource}
                  onChange={setFSource}
                />
                <ColumnFilter
                  title="Employer"
                  options={colOptions.employers}
                  selected={fEmployer}
                  onChange={setFEmployer}
                />
                <ColumnFilter
                  title="Experience"
                  options={colOptions.exps}
                  selected={fExp}
                  onChange={setFExp}
                />
                <ColumnFilter
                  title="Stage"
                  options={colOptions.stages}
                  selected={fStage}
                  onChange={setFStage}
                />
              </div>
            </div>

            <div className="max-h-96 flex-1 overflow-y-auto lg:max-h-none">
              <div className="flex items-center gap-2 border-b border-border px-3 py-1.5 text-[0.6875rem] text-muted-foreground">
                <Checkbox
                  checked={allChecked}
                  onCheckedChange={toggleAll}
                  aria-label="Select all"
                  className="size-3.5"
                />
                <span className="num">
                  {matchedCount} of {total} candidates
                </span>
              </div>
              {filtered.map((r) => {
                const c = r.candidate;
                const v = r.verification;
                const isActive = activeRow?.candidate.id === c.id;
                const dup = r.dup;
                return (
                  <div
                    key={c.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => setActiveId(c.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") setActiveId(c.id);
                    }}
                    className={
                      "w-full cursor-pointer border-b border-border py-3 pl-3 pr-3 text-left transition-colors hover:bg-card " +
                      (isActive
                        ? "border-l-4 border-l-primary bg-card"
                        : "border-l-4 border-l-transparent")
                    }
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <Checkbox
                          checked={selected.has(c.id)}
                          onCheckedChange={() => toggleOne(c.id)}
                          onClick={(e) => e.stopPropagation()}
                          aria-label={`Select ${c.full_name}`}
                          className="size-3.5 shrink-0"
                        />
                        <span className="truncate text-sm font-semibold">{c.full_name}</span>
                      </div>
                      {r.score !== null ? (
                        <span title={`Best match score${r.scoreRole ? ` · ${r.scoreRole}` : ""}`}>
                          <ScoreChip score={r.score} size="sm" />
                        </span>
                      ) : (
                        <span className="num text-xs text-muted-foreground">—</span>
                      )}
                    </div>
                    <div className="mt-0.5 truncate pl-6 text-xs text-muted-foreground">
                      {metaLine([
                        c.current_employer?.trim() || "employer unknown",
                        c.experience_years != null ? `${c.experience_years} yrs` : null,
                      ])}
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5 pl-6">
                      {r.stage ? (
                        <StageBadge stage={r.stage} />
                      ) : (
                        <span className="rounded-md border border-border px-1.5 py-0.5 text-[0.625rem] font-medium text-muted-foreground">
                          Pool only
                        </span>
                      )}
                      <span className="text-[0.6875rem] text-muted-foreground">
                        {sourceLabel(c.source)}
                      </span>
                      {c.pool_use === "role_only" ? (
                        <span
                          className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[0.625rem] font-medium text-amber-700 dark:text-amber-400"
                          title="This CV may be used only for the role it came for, so Aditi's counts leave it out."
                        >
                          Role only
                        </span>
                      ) : null}
                      {v ? (
                        <span
                          className={
                            "num inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[0.625rem] font-semibold " +
                            (v.authenticity_score >= 70
                              ? "bg-emerald-500/10 text-emerald-600"
                              : v.authenticity_score >= 45
                                ? "bg-amber-500/10 text-amber-600"
                                : "bg-destructive/10 text-destructive")
                          }
                        >
                          <ShieldCheck className="size-3" /> {v.authenticity_score}
                        </span>
                      ) : null}
                      {dup ? (
                        <span
                          className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-[0.625rem] text-amber-700 dark:text-amber-400"
                          title={`Possible duplicate (${dup.confidence}) — matched on ${dup.reasons.join(", ")}`}
                        >
                          <Copy className="size-3" /> dup ×{dup.count}
                        </span>
                      ) : null}
                      {r.stalled !== null ? (
                        <span className="inline-flex items-center gap-1 text-[0.6875rem] text-amber-600">
                          <AlertTriangle className="size-3" /> stalled {r.stalled}d
                        </span>
                      ) : null}
                    </div>
                  </div>
                );
              })}
              {pool.hasNextPage ? (
                <div className="p-3 text-center">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => pool.fetchNextPage()}
                    disabled={pool.isFetchingNextPage}
                  >
                    {pool.isFetchingNextPage
                      ? "Loading…"
                      : `Show more (${filtered.length} of ${matchedCount})`}
                  </Button>
                </div>
              ) : null}
            </div>
          </div>

          {/* Right: candidate dossier */}
          <div className="flex-1 overflow-y-auto">
            {activeRow ? (
              (() => {
                const c =
                  activeFull.data?.id === activeRow.candidate.id
                    ? { ...activeRow.candidate, ...activeFull.data }
                    : activeRow.candidate;
                const v = activeRow.verification;
                const flags = (v?.red_flags ?? []).length;
                const missing = gaps(c);
                const history = (
                  Array.isArray(c.employment_history) ? c.employment_history : []
                ) as EmploymentRow[];
                const metrics = history.length ? computeCareerMetrics(history) : null;
                const fresh = freshness(c);
                const linkedInUrl = normalizeExternalUrl(c.linkedin_url);
                const githubUrl = normalizeExternalUrl(c.github_url);
                return (
                  <div className="mx-auto max-w-3xl p-6 lg:p-8">
                    {/* Dossier header */}
                    <div className="flex flex-wrap items-start justify-between gap-4 border-b border-border pb-6">
                      <div className="min-w-0">
                        <h2 className="text-2xl font-semibold tracking-tight">{c.full_name}</h2>
                        <p className="mt-1 text-sm text-muted-foreground">
                          {metaLine([
                            history[0]?.title?.trim() || "Role unknown",
                            c.location?.trim() || "location unknown",
                          ])}
                        </p>
                        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                          {linkedInUrl ? (
                            <a
                              href={linkedInUrl}
                              target="_blank"
                              rel="noreferrer noopener"
                              className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                            >
                              <Linkedin className="size-3.5" /> LinkedIn profile
                            </a>
                          ) : null}
                          {githubUrl ? (
                            <a
                              href={githubUrl}
                              target="_blank"
                              rel="noreferrer noopener"
                              className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground"
                            >
                              <Github className="size-3.5" /> GitHub
                            </a>
                          ) : null}
                          <span className="text-muted-foreground">
                            Added via{" "}
                            <span className="font-medium text-foreground">
                              {sourceLabel(c.source)}
                            </span>{" "}
                            on {new Date(c.created_at).toLocaleDateString()}
                          </span>
                          {c.pool_use === "role_only" ? (
                            <span
                              className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[0.625rem] font-medium text-amber-700 dark:text-amber-400"
                              title={`${sourceLabel(c.pool_use_source)}'s terms limit this CV to the role it came for: it is not offered for other roles or shared, and it is erased (with the HR head's approval) once that role is over.`}
                            >
                              Role only
                            </span>
                          ) : null}
                          <span
                            className={
                              fresh.tier === "stale"
                                ? "text-destructive"
                                : fresh.tier === "aging"
                                  ? "text-amber-600"
                                  : "text-muted-foreground"
                            }
                            title={`Profile data last refreshed ${fresh.days} days ago`}
                          >
                            CV {fresh.label}
                          </span>
                          <span className="text-muted-foreground">
                            Owner:{" "}
                            <span className="font-medium text-foreground">
                              {c.owner_id
                                ? c.owner_id === me.userId
                                  ? "you"
                                  : ((team.data ?? []).find((m) => m.userId === c.owner_id)?.name ??
                                    "a colleague")
                                : "unassigned"}
                            </span>
                          </span>
                        </div>
                        <div className="mt-4 flex flex-wrap gap-2">
                          <Link to="/candidates/$id" params={{ id: c.id }}>
                            <Button size="sm">Full profile</Button>
                          </Link>
                          {activeRow.primary ? (
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => {
                                setMoverStage(activeRow.stage ?? undefined);
                                if (activeRow.primary) setMoverIds([activeRow.primary.id]);
                              }}
                            >
                              Move stage
                            </Button>
                          ) : (
                            <Link to="/matching">
                              <Button size="sm" variant="outline">
                                Match against a role
                              </Button>
                            </Link>
                          )}
                          {c.resume_file_path ? (
                            <CvPreviewButton candidateId={c.id} candidateName={c.full_name} />
                          ) : null}
                        </div>
                      </div>
                      <div className="flex flex-col items-end gap-2">
                        <div className="flex items-center gap-2">
                          <span className="text-[0.6875rem] font-semibold uppercase tracking-wider text-muted-foreground">
                            Best match
                          </span>
                          {activeRow.score !== null ? (
                            <span
                              className="num text-3xl font-bold text-primary"
                              title={activeRow.scoreRole ?? undefined}
                            >
                              {activeRow.score}%
                            </span>
                          ) : (
                            <span className="text-sm text-muted-foreground">not scored</span>
                          )}
                        </div>
                        {activeRow.scoreRole ? (
                          <span className="text-xs text-muted-foreground">
                            for {activeRow.scoreRole}
                          </span>
                        ) : null}
                        {v ? (
                          <span
                            className={
                              "inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-semibold " +
                              (v.authenticity_score >= 70
                                ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-600"
                                : v.authenticity_score >= 45
                                  ? "border-amber-500/30 bg-amber-500/10 text-amber-600"
                                  : "border-destructive/30 bg-destructive/10 text-destructive")
                            }
                          >
                            <ShieldCheck className="size-3.5" /> Authenticity {v.authenticity_score}
                            {flags ? ` · ${flags} flag${flags === 1 ? "" : "s"}` : ""}
                          </span>
                        ) : (
                          <span className="text-xs text-muted-foreground">
                            verification not run
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="mt-6 grid gap-x-10 gap-y-8 sm:grid-cols-2">
                      {/* Experience */}
                      <section>
                        <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                          Experience
                        </h3>
                        {history.length ? (
                          <ul className="space-y-3">
                            {history.map((h, i) => (
                              <li
                                key={`${h.company}-${i}`}
                                className="border-l-2 border-border pl-3"
                              >
                                <div className="text-sm font-medium">
                                  {metaLine([
                                    h.title?.trim() || "role",
                                    h.company?.trim() || "employer",
                                  ])}
                                </div>
                                <div className="num text-xs text-muted-foreground">
                                  {h.start ?? "?"} – {h.end ?? "present"}
                                </div>
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p className="text-sm text-muted-foreground">
                            No work history parsed — run matching to extract it from the CV.
                          </p>
                        )}
                        {metrics ? (
                          <p className="num mt-3 text-xs text-muted-foreground">
                            {metrics.current_tenure_years !== null
                              ? `${metrics.current_tenure_years.toFixed(1)}y in current role`
                              : "tenure n/a"}{" "}
                            · {metrics.employers} employers · avg{" "}
                            {metrics.avg_tenure_years.toFixed(1)}y
                            {metrics.jobs_last_5y > 2 ? ` · ${metrics.jobs_last_5y} jobs / 5y` : ""}
                            {metrics.longest_gap_months >= 6
                              ? ` · ${metrics.longest_gap_months}m gap`
                              : ""}
                          </p>
                        ) : null}
                      </section>

                      {/* Skills & education */}
                      <section>
                        <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                          Skills &amp; education
                        </h3>
                        <div className="flex flex-wrap gap-1.5">
                          {c.skills.length ? (
                            c.skills.map((s) => (
                              <span
                                key={s}
                                className="rounded-md border border-border bg-secondary px-2 py-0.5 text-xs font-medium text-secondary-foreground"
                              >
                                {s}
                              </span>
                            ))
                          ) : (
                            <span className="text-sm text-muted-foreground">no skills parsed</span>
                          )}
                        </div>
                        <p className="mt-3 text-sm text-muted-foreground">
                          {educationLabel(c.education) || "education unknown"}
                        </p>
                        {metaLine(c.preferred_locations ?? []) ? (
                          <p className="mt-2 text-xs text-muted-foreground">
                            Prefers: {metaLine(c.preferred_locations ?? [])}
                          </p>
                        ) : null}
                      </section>

                      {/* Compensation & availability */}
                      <section>
                        <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                          Compensation &amp; availability
                        </h3>
                        <dl className="grid grid-cols-2 gap-3 text-sm">
                          <div>
                            <dt className="text-[0.6875rem] uppercase text-muted-foreground">
                              Current CTC
                            </dt>
                            <dd className="num">{money(c.current_ctc as number | null)}</dd>
                          </div>
                          <div>
                            <dt className="text-[0.6875rem] uppercase text-muted-foreground">
                              Expected
                            </dt>
                            <dd className="num">{money(c.expected_ctc as number | null)}</dd>
                          </div>
                          <div>
                            <dt className="text-[0.6875rem] uppercase text-muted-foreground">
                              Notice
                            </dt>
                            <dd className="num">
                              {c.notice_period_days !== null ? `${c.notice_period_days} days` : "—"}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-[0.6875rem] uppercase text-muted-foreground">
                              Relocation
                            </dt>
                            <dd>
                              {c.willing_to_relocate === null
                                ? "not asked"
                                : c.willing_to_relocate
                                  ? "yes"
                                  : "no"}
                            </dd>
                          </div>
                        </dl>
                        {c.work_authorization ? (
                          <p className="mt-2 text-xs text-muted-foreground">
                            Work authorisation: {c.work_authorization}
                          </p>
                        ) : null}
                      </section>

                      {/* Contact & record health */}
                      <section>
                        <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                          Contact &amp; record
                        </h3>
                        <div className="space-y-1.5 text-sm">
                          {c.email && !isPlaceholderEmail(c.email) ? (
                            <a
                              href={`mailto:${c.email}`}
                              className="block break-all hover:underline"
                            >
                              {c.email}
                            </a>
                          ) : (
                            <span className="block text-destructive">no email parsed</span>
                          )}
                          <span className="num block text-muted-foreground">
                            {c.phone || "no phone"}
                          </span>
                          <span className="block text-muted-foreground">
                            {c.location || "location unknown"}
                          </span>
                        </div>
                        <p className="mt-3 text-xs">
                          {missing.length === 0 ? (
                            <span className="text-emerald-600">Parse complete</span>
                          ) : (
                            <span className="text-amber-600">Missing: {missing.join(", ")}</span>
                          )}
                        </p>
                        <p className="mt-1 text-xs text-muted-foreground">
                          {c.resume_file_path
                            ? "Original CV secured in the vault"
                            : c.resume_text
                              ? "text only — no original file"
                              : "no CV on file"}
                        </p>
                      </section>
                    </div>

                    {/* Pipeline */}
                    <section className="mt-8 rounded-md border border-border bg-muted/30 p-4">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                            Pipeline
                          </h3>
                          <div className="mt-2 flex flex-wrap items-center gap-2">
                            {activeRow.stage ? (
                              <StageBadge stage={activeRow.stage} />
                            ) : (
                              <span className="text-sm text-muted-foreground">
                                Pool only — not attached to a requisition
                              </span>
                            )}
                            {activeRow.apps.length > 1 ? (
                              <span className="num text-xs text-muted-foreground">
                                +{activeRow.apps.length - 1} more pipeline
                                {activeRow.apps.length === 2 ? "" : "s"}
                              </span>
                            ) : null}
                          </div>
                          <p className="mt-1.5 text-sm text-muted-foreground">
                            Next:{" "}
                            {activeRow.stage
                              ? nextAction(activeRow.stage)
                              : "match against an open requisition"}
                            {activeRow.primary ? (
                              <span className="num">
                                {" "}
                                · last activity{" "}
                                {new Date(activeRow.primary.last_activity_at).toLocaleDateString()}
                              </span>
                            ) : null}
                          </p>
                        </div>
                        {activeRow.primary ? (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => {
                              setMoverStage(activeRow.stage ?? undefined);
                              if (activeRow.primary) setMoverIds([activeRow.primary.id]);
                            }}
                          >
                            Move stage
                          </Button>
                        ) : null}
                      </div>
                    </section>

                    {/* Authenticity verdict */}
                    <section className="mt-6">
                      <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                        Authenticity verdict
                      </h3>
                      <p className="text-sm text-muted-foreground">
                        {v
                          ? v.summary || `Authenticity ${v.authenticity_score}/100`
                          : "not run yet — select the candidate and use Re-verify"}
                      </p>
                    </section>
                  </div>
                );
              })()
            ) : (
              <div className="flex h-full items-center justify-center p-10 text-sm text-muted-foreground">
                Select a candidate from the list.
              </div>
            )}
          </div>
        </div>
      )}

      <StageMover
        open={moverIds !== null}
        onOpenChange={(v) => !v && setMoverIds(null)}
        applicationIds={moverIds ?? []}
        {...(moverStage ? { currentStage: moverStage } : {})}
        onDone={() => {
          setSelected(new Set());
          qc.invalidateQueries({ queryKey: ["applications"] });
          qc.invalidateQueries({ queryKey: ["candidates", "pool-page"] });
          qc.invalidateQueries({ queryKey: ["stage_events"] });
        }}
      />

      <Dialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete {selectedIds.length} candidate(s)?</DialogTitle>
            <DialogDescription>
              This permanently removes the candidate records along with their applications,
              interviews, scores, assessments and stored CVs. It cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <ul className="max-h-40 overflow-y-auto text-sm text-muted-foreground">
            {selectedIds
              .filter((id) => nameOf.has(id))
              .slice(0, 20)
              .map((id) => (
                <li key={id}>{nameOf.get(id)}</li>
              ))}
            {selectedIds.length >
            Math.min(20, selectedIds.filter((id) => nameOf.has(id)).length) ? (
              <li>
                +
                {selectedIds.length -
                  Math.min(20, selectedIds.filter((id) => nameOf.has(id)).length)}{" "}
                more
              </li>
            ) : null}
          </ul>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDeleteOpen(false)} disabled={deleting}>
              Cancel
            </Button>
            <Button variant="destructive" onClick={removeSelected} disabled={deleting}>
              {deleting ? "Deleting…" : "Delete permanently"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <p className="text-xs text-muted-foreground">
        Stage labels come from the pipeline state machine, so only legal transitions are offered and
        every change is written to the audit trail with a reason. Authenticity is produced by the
        verification agent — an <span className="font-medium">unverified</span> claim means no
        public trace was found, not that the claim is false.
      </p>
    </>
  );
}
