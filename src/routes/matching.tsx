import { yearBand, yearBandLabel } from "@/lib/year-band";
import { Link, useRouter } from "@tanstack/react-router";
import { createFileRoute } from "@tanstack/react-router";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

import { requireRouteCapability } from "@/lib/route-guard";
import { useNavCtx } from "@/hooks/useNavCtx";
import { ChevronDown, Github, Linkedin, Loader2, PenLine, Target, UserPlus } from "lucide-react";
import { z } from "zod";

import {
  applicationsQuery,
  candidatesQuery,
  jdQuery,
  latestScores,
  matchScoresQuery,
  requisitionsQuery,
  socialProfilesQuery,
} from "@/lib/data";
import {
  listEnabledJobBoards,
  matchJdToCv,
  matchPipeline,
  persistMatchResult,
  saveRecruiterOverride,
  scoringInProgress,
  type MatchWire,
  type PipelineRowResult,
} from "@/lib/matching.functions";
import { persistDataFor } from "@/lib/match-persist";
import { OVERRIDE_REASON_MIN } from "@/lib/scoring-rules";
import { addApplicationsToRequisition, saveRequisitionWeights } from "@/lib/requisitions.functions";
import { getCandidate } from "@/lib/queries.functions";
import { moveStage } from "@/lib/lifecycle.functions";
import { importCandidates } from "@/lib/integrations.functions";
import { failureReasonNote, rankPool, type PoolRank } from "@/lib/shortlist";
import { getShortlistFn } from "@/lib/shortlist.functions";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { WEIGHT_NAMES, WeightGrid } from "@/components/WeightGrid";
import { MatchFunnelStats, MatchFunnelStatus } from "@/components/MatchFunnel";

import {
  EmptyState,
  PageHeader,
  ScoreBar,
  ScoreChip,
  STATUS_LABEL,
  SkillPills,
  educationLabel,
} from "@/components/ats";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { matchesSearch } from "@/lib/search-text";

/** The pool list carries only a CV preview; scoring reads the candidate's full CV. */
async function fullResumeText(candidateId: string): Promise<string | null> {
  const c = (await getCandidate({ data: { id: candidateId } })) as {
    resume_text?: string | null;
  } | null;
  return c?.resume_text ?? null;
}

export const Route = createFileRoute("/matching")({
  beforeLoad: requireRouteCapability,
  // The pool filters live in the address too, so back, forward and refresh keep them (TC-60).
  validateSearch: z.object({
    req: z.string().optional(),
    fit: z
      .union([z.literal(75), z.literal(60), z.literal(40), z.literal(0)])
      .optional()
      .catch(undefined),
    exp: z.enum(["any", "jd"]).optional().catch(undefined),
  }),
  head: () => ({
    meta: [
      { title: "JD ↔ CV Matching Engine with Social Profiling — ATS" },
      {
        name: "description",
        content:
          "Weighted JD to CV matching: semantic skill mapping, deterministic experience bands, education fit and live GitHub, LinkedIn and public-writing social scores.",
      },
      { property: "og:title", content: "JD ↔ CV Matching Engine with Social Profiling" },
      {
        property: "og:description",
        content:
          "Auditable match scores with evidence, risk flags and recruiter override on every candidate.",
      },
    ],
  }),
  component: Matching,
});

type Weights = {
  skills: number;
  experience: number;
  career: number;
  impact: number;
  education: number;
  social: number;
};

const WEIGHT_LABELS: Record<keyof Weights, string> = WEIGHT_NAMES;

/** Social signals are re-used for this many days instead of being re-fetched. */
const SOCIAL_TTL_DAYS = 14;

/** Rows sent per bulk-scoring request: progress moves and no request nears the gateway timeout. */
const SCORE_CHUNK_SIZE = 5;

/** The pool list shows this many people until "Show all" is pressed. */
const POOL_PAGE = 50;

/** Join the parts of a meta line, dropping empty ones, so no line starts or ends with " · ". */
function metaLine(parts: (string | null | undefined)[]): string {
  return parts
    .map((p) => (p ?? "").trim())
    .filter(Boolean)
    .join(" · ");
}

/** How a failed bulk-scoring request should be explained to the person. */
function runFailure(e: unknown): "auth" | "network" | "other" {
  const msg = e instanceof Error ? e.message : String(e ?? "");
  const status = (e as { status?: number } | null)?.status;
  if (status === 401 || /unauthori[sz]ed|session (has )?(expired|ended)|sign in again/i.test(msg))
    return "auth";
  if (
    (typeof navigator !== "undefined" && navigator.onLine === false) ||
    e instanceof TypeError ||
    /failed to fetch|network|load failed|fetch failed|timed? ?out|50[234]/i.test(msg)
  )
    return "network";
  return "other";
}

function Matching() {
  const router = useRouter();
  const { req, fit, exp } = Route.useSearch();
  const navigate = Route.useNavigate();
  const { leadership } = useNavCtx();
  const qc = useQueryClient();

  // A role raised after this page loaded must appear in the picker (TC-22):
  // refetch on focus and whenever the picker opens.
  const reqs = useQuery({ ...requisitionsQuery, refetchOnWindowFocus: true });
  const apps = useQuery(applicationsQuery);
  const cands = useQuery(candidatesQuery);
  const scores = useQuery(matchScoresQuery);
  const socials = useQuery(socialProfilesQuery);
  const runMatch = useServerFn(matchJdToCv);
  const runPipeline = useServerFn(matchPipeline);
  const runImport = useServerFn(importCandidates);
  const boards = useQuery({
    queryKey: ["source_integrations", "enabled"],
    queryFn: async () => (await listEnabledJobBoards()) ?? [],
  });

  const requisitions = reqs.data ?? [];
  const activeId = req ?? requisitions[0]?.id ?? "";
  const requisition = requisitions.find((r) => r.id === activeId);
  const jds = useQuery({ ...jdQuery(activeId), enabled: Boolean(activeId) });
  const jd = (jds.data ?? [])[0];

  const [weightsState, setWeightsState] = useState<{
    reqId: string;
    w: Record<string, number>;
  } | null>(null);
  const [includeSocial, setIncludeSocial] = useState(true);
  const [running, setRunning] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, MatchWire>>({});
  const [overrideReason, setOverrideReason] = useState("");
  const [bulk, setBulk] = useState<{ done: number; total: number } | null>(null);
  const [rescoreAll, setRescoreAll] = useState(false);
  const [board, setBoard] = useState("");
  const [importing, setImporting] = useState(false);
  const [addingFromPool, setAddingFromPool] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [poolQuery, setPoolQuery] = useState("");
  const [minFit, setMinFitState] = useState<string>(fit === undefined ? "60" : String(fit));
  const [expMode, setExpModeState] = useState<"any" | "jd" | "custom">(exp ?? "any");
  const setMinFit = (v: string) => {
    setMinFitState(v);
    void navigate({ search: (s) => ({ ...s, fit: Number(v) as 75 | 60 | 40 | 0 }), replace: true });
  };
  const setExpMode = (v: "any" | "jd" | "custom") => {
    setExpModeState(v);
    void navigate({
      search: (s) => ({ ...s, exp: v === "custom" ? undefined : v }),
      replace: true,
    });
  };
  const [expMin, setExpMin] = useState("");
  const [expMax, setExpMax] = useState("");
  const [skillFilter, setSkillFilter] = useState<string[]>([]);
  const [showAllPool, setShowAllPool] = useState(false);
  const [savingWeights, setSavingWeights] = useState(false);
  /** How the last bulk run stopped early, if it did (kept on screen, not only a toast). */
  const [runStop, setRunStop] = useState<{ kind: "auth" | "network"; message: string } | null>(
    null,
  );

  /**
   * Applications of this role a scoring run holds right now — another person's
   * run, or this page's own run from before the person left (TC-14). Polled
   * every 5 s only while there are some.
   */
  const checkScoring = useServerFn(scoringInProgress);
  const inProgress = useQuery({
    queryKey: ["scoring-in-progress", activeId],
    queryFn: () => checkScoring({ data: { requisitionId: activeId } }),
    enabled: Boolean(activeId),
    staleTime: 0,
    retry: false,
    refetchInterval: (q) => ((q.state.data?.count ?? 0) > 0 ? 5000 : false),
  });
  // While this page runs, the claims it holds are its own.
  const scoringElsewhere = bulk || running ? 0 : (inProgress.data?.count ?? 0);
  // When a run this page did not drive finishes, show the scores it saved.
  const [sawScoringElsewhere, setSawScoringElsewhere] = useState(false);
  useEffect(() => {
    if (scoringElsewhere > 0) setSawScoringElsewhere(true);
    else if (sawScoringElsewhere) {
      setSawScoringElsewhere(false);
      void qc.invalidateQueries({ queryKey: ["match_scores"] });
      void qc.invalidateQueries({ queryKey: ["applications"] });
    }
  }, [scoringElsewhere, sawScoringElsewhere, qc]);
  const roleClosed = requisition?.status === "closed";

  function toggleSelected(applicationId: string, on: boolean) {
    setSelected((prev) =>
      on ? [...new Set([...prev, applicationId])] : prev.filter((id) => id !== applicationId),
    );
  }

  /** The requisition's own dimensions, defined with its weights (or the organisation template). */
  const reqCustomDimensions =
    (
      requisition as {
        custom_weights?: { key: string; label: string; hint: string; weight: number }[];
      }
    )?.custom_weights ?? [];
  // Edits belong to one requisition; switching requisitions falls back to its own weights.
  const edited = weightsState?.reqId === activeId ? weightsState.w : null;
  /** Built-in and custom weights share one 100-point budget; custom ones are keyed `custom:<key>`. */
  const allWeights: Record<string, number> = edited ?? {
    skills: requisition?.weight_skills ?? 40,
    experience: requisition?.weight_experience ?? 15,
    career: requisition?.weight_career ?? 10,
    impact: requisition?.weight_impact ?? 10,
    education: requisition?.weight_education ?? 10,
    social: requisition?.weight_social ?? 15,
    ...Object.fromEntries(reqCustomDimensions.map((d) => [`custom:${d.key}`, d.weight])),
  };
  const effWeights: Weights = {
    skills: allWeights["skills"] ?? 0,
    experience: allWeights["experience"] ?? 0,
    career: allWeights["career"] ?? 0,
    impact: allWeights["impact"] ?? 0,
    education: allWeights["education"] ?? 0,
    social: allWeights["social"] ?? 0,
  };
  const customDimensions = reqCustomDimensions.map((d) => ({
    ...d,
    weight: allWeights[`custom:${d.key}`] ?? d.weight,
  }));
  const weightRows: { key: string; label: string }[] = [
    ...(Object.keys(WEIGHT_LABELS) as (keyof Weights)[]).map((k) => ({
      key: k as string,
      label: WEIGHT_LABELS[k],
    })),
    ...reqCustomDimensions.map((d) => ({ key: `custom:${d.key}`, label: d.label })),
  ];
  /** Live social profiling runs only while Social carries weight. */
  const socialOn = includeSocial && (allWeights["social"] ?? 0) > 0;
  const weightTotal = Object.values(allWeights).reduce((s, n) => s + n, 0);
  const setWeights = (w: Record<string, number> | null) =>
    setWeightsState(w ? { reqId: activeId, w } : null);

  /** Scale every weight so the total is exactly 100. */
  function balanceAll(w: Record<string, number>): Record<string, number> {
    const keys = Object.keys(w);
    const total = keys.reduce((s, k) => s + w[k]!, 0);
    if (keys.length === 0) return w;
    const next: Record<string, number> = {};
    let assigned = 0;
    keys.forEach((k, i) => {
      const v =
        i === keys.length - 1
          ? 100 - assigned
          : total === 0
            ? Math.floor(100 / keys.length)
            : Math.round((w[k]! / total) * 100);
      next[k] = Math.max(0, v);
      assigned += next[k]!;
    });
    return next;
  }

  /** Set one weight and spread the remaining points across the others, keeping the total at 100. */
  function setWeight(key: string, raw: number) {
    const value = Math.max(0, Math.min(100, Math.round(Number.isFinite(raw) ? raw : 0)));
    const others = Object.keys(allWeights).filter((k) => k !== key);
    const otherTotal = others.reduce((s, k) => s + allWeights[k]!, 0);
    const remaining = 100 - value;
    const next: Record<string, number> = { ...allWeights, [key]: value };

    if (otherTotal === 0) {
      const n = others.length;
      others.forEach((k, i) => (next[k] = Math.floor(remaining / n) + (i < remaining % n ? 1 : 0)));
    } else {
      let assigned = 0;
      others.forEach((k, i) => {
        const v =
          i === others.length - 1
            ? remaining - assigned
            : Math.round((allWeights[k]! / otherTotal) * remaining);
        next[k] = Math.max(0, v);
        assigned += next[k]!;
      });
    }
    setWeights(next);
  }

  const scoreMap = latestScores(scores.data ?? []);
  const pipeline = useMemo(() => {
    const rows = (apps.data ?? [])
      .filter((a) => a.requisition_id === activeId)
      .map((a) => ({
        app: a,
        candidate: (cands.data ?? []).find((c) => c.id === a.candidate_id),
        stored: scoreMap.get(a.id),
        live: results[a.id],
      }));
    return rows.sort((x, y) => {
      const xs = x.live?.overall_score ?? x.stored?.overall_score ?? -1;
      const ys = y.live?.overall_score ?? y.stored?.overall_score ?? -1;
      return ys - xs;
    });
  }, [apps.data, cands.data, scoreMap, results, activeId]);

  // A stored score computed before the latest JD version was filed was judged
  // against an earlier JD: it is labelled, and plain Score runs it again (NEW-R4).
  const jdFiledAt = jd?.created_at ? Date.parse(jd.created_at) : null;
  const outdated = (stored: { computed_at: string } | undefined, live: unknown) =>
    Boolean(stored && !live && jdFiledAt && Date.parse(stored.computed_at) < jdFiledAt);
  const outdatedCount = pipeline.filter((r) => outdated(r.stored, r.live)).length;

  /**
   * The evidence ranking for this role (the same scores as its shortlist, from
   * the requisition's weights). Absent when the role is not ranked yet or the
   * organisation does not use the ranked shortlist.
   */
  const getShortlist = useServerFn(getShortlistFn);
  // Everyone at or above the floor, AI-checked only (no row cap) — the same
  // people the role's funnel counts; "Everyone" also lists the unchecked.
  const evidence = useQuery({
    queryKey: ["shortlist", activeId, "all", "pool", minFit],
    queryFn: () =>
      getShortlist({
        data: {
          requisitionId: activeId,
          filter: "all",
          limit: 5000,
          ...(Number(minFit) > 0 ? { minScore: Number(minFit) } : {}),
        },
      }),
    enabled: Boolean(activeId),
    retry: false,
    placeholderData: keepPreviousData,
  });

  /** Every unattached person in the pool, ranked against this JD. */
  const poolRanked = useMemo((): (PoolRank & { mustTotal: number; reviewed: boolean })[] => {
    if (!requisition) return [];
    const attached = new Set(pipeline.map((row) => row.app.candidate_id));
    const byId = new Map((cands.data ?? []).map((c) => [c.id, c]));
    const ranked = evidence.data?.rows ?? [];
    // Ranked role: only the ranking's people (never a keyword guess beside them).
    if (evidence.data?.run) {
      return ranked.flatMap((row) => {
        const candidate = byId.get(row.candidateId);
        if (!candidate || attached.has(row.candidateId)) return [];
        const must = row.requirements.filter((q) => q.kind === "must");
        return [
          {
            candidate,
            fit: row.score,
            mustHits: must.filter((q) => q.verdict !== "missing").map((q) => q.requirement),
            mustMisses: must.filter((q) => q.verdict === "missing").map((q) => q.requirement),
            goodHits: row.requirements
              .filter((q) => q.kind === "nice" && q.verdict !== "missing")
              .map((q) => q.requirement),
            experienceOk: true,
            locationOk: !row.knockouts.some((k) => k.kind === "location"),
            mustTotal: must.length,
            reviewed: row.reviewed,
          },
        ];
      });
    }
    // Not ranked yet: the quick keyword pre-rank.
    return rankPool(
      (cands.data ?? []).filter((candidate) => !attached.has(candidate.id)),
      requisition,
    ).map((row) => ({
      ...row,
      mustTotal: requisition.must_have_skills.length,
      reviewed: false,
    }));
  }, [cands.data, pipeline, requisition, evidence.data]);

  /** The experience band chosen in the pool panel, in years. */
  const expBand = useMemo((): [number, number] => {
    if (expMode === "jd" && requisition)
      return yearBand(requisition.experience_min, requisition.experience_max);
    if (expMode === "custom")
      return [expMin === "" ? 0 : Number(expMin), expMax === "" ? Infinity : Number(expMax)];
    return [0, Infinity];
  }, [expMode, expMin, expMax, requisition]);

  /**
   * The pipeline narrowed to the pool panel's fit and experience filters — one
   * filter, one view. Ranked or not, the fit floor is read from the match score
   * each row shows (live, else saved), so the rows, their chips and the header
   * counters agree (TC-3, TC-16). The name/skill filters narrow the pool only.
   */
  const shownPipeline = useMemo(() => {
    const floor = Number(minFit) || 0;
    const [lo, hi] = expBand;
    return pipeline.filter((row) => {
      // Not scored yet: there is no score to hold against the floor, so the
      // applicant stays listed (with Score) rather than vanishing.
      const shown = row.live?.overall_score ?? row.stored?.overall_score;
      if (floor && shown != null && shown < floor) return false;
      if (lo === 0 && hi === Infinity) return true;
      const years = Number(row.candidate?.experience_years) || 0;
      return years >= lo && years <= hi;
    });
  }, [pipeline, minFit, expBand]);

  /**
   * The applicants' own match scores (the "In pipeline" list). The pool funnel
   * counts the role's ranking, which only exists once the role is approved and
   * ranked; these count what was scored here, so the two never look like one
   * number that disagrees (recruiter test TC-31).
   */
  const pipelineCounts = useMemo(() => {
    const scores = pipeline
      .map((row) => row.live?.overall_score ?? row.stored?.overall_score)
      .filter((v): v is number => typeof v === "number");
    return {
      scored: scores.length,
      probable: scores.filter((v) => v >= 60).length,
      strong: scores.filter((v) => v >= 75).length,
    };
  }, [pipeline]);

  /** Probable people (at this floor) already in the role's pipeline. */
  const inPipeline = useMemo(() => {
    const attached = new Set(pipeline.map((row) => row.app.candidate_id));
    return (evidence.data?.rows ?? []).filter((r) => attached.has(r.candidateId)).length;
  }, [pipeline, evidence.data]);

  /** Skill filter options: a ranked role's own requirements (what it judged), else the role's skills. */
  const poolSkills = useMemo(() => {
    if (evidence.data?.run) {
      const must = new Set<string>();
      const nice = new Set<string>();
      for (const row of evidence.data.rows)
        for (const q of row.requirements)
          if (q.kind === "must") must.add(q.requirement);
          else if (q.kind === "nice") nice.add(q.requirement);
      return [...must, ...[...nice].filter((n) => !must.has(n))];
    }
    return [
      ...new Set(
        [
          ...(requisition?.must_have_skills ?? []),
          ...(requisition?.good_to_have_skills ?? []),
        ].filter(Boolean),
      ),
    ];
  }, [requisition, evidence.data]);

  /** Only the probable CVs: above the fit floor, optionally narrowed by a keyword. */
  const poolMatches = useMemo(() => {
    const floor = Number(minFit) || 0;
    const [lo, hi] = expBand;
    return poolRanked
      .filter((row) => Boolean(evidence.data?.run) || row.fit >= floor)
      .filter((row) => {
        const years = Number(row.candidate.experience_years) || 0;
        return years >= lo && years <= hi;
      })
      .filter((row) =>
        skillFilter
          .filter((s) => poolSkills.includes(s))
          .every((s) => row.mustHits.includes(s) || row.goodHits.includes(s)),
      )
      .filter((row) =>
        matchesSearch(poolQuery, [
          row.candidate.full_name,
          row.candidate.location,
          ...(row.candidate.skills ?? []),
        ]),
      );
  }, [poolRanked, poolQuery, minFit, expBand, skillFilter, poolSkills, evidence.data]);
  /** The list shows the first POOL_PAGE until "Show all"; the counter counts everyone. */
  const suggestedPool = showAllPool ? poolMatches : poolMatches.slice(0, POOL_PAGE);
  /** "Add top N" adds exactly this many: the label and the confirmation use it. */
  const topN = Math.min(10, poolMatches.length);

  async function addFromTalentPool(candidateIds: string[], opts: { confirm?: boolean } = {}) {
    if (!requisition || candidateIds.length === 0) return;
    const n = candidateIds.length;
    if (
      opts.confirm &&
      !window.confirm(
        `Add ${n} candidate${n === 1 ? "" : "s"} to this role's pipeline? Nothing is sent to them.`,
      )
    )
      return;
    setAddingFromPool(true);
    try {
      const out = await addApplicationsToRequisition({
        data: { requisitionId: requisition.id, candidateIds, source: "talent_pool" },
      });
      await qc.invalidateQueries({ queryKey: ["applications"] });
      // Report what the server added, not what was asked for (TC-17).
      const skipped = n - out.added;
      toast.success(
        `${out.added} candidate${out.added === 1 ? "" : "s"} added to the pipeline` +
          (skipped > 0 ? ` · ${skipped} already there` : ""),
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not add candidates");
    } finally {
      setAddingFromPool(false);
    }
  }

  async function score(applicationId: string) {
    const row = pipeline.find((p) => p.app.id === applicationId);
    if (!row?.candidate || !requisition) return;
    if (weightTotal !== 100) {
      toast.error("Weights must total 100 before scoring");
      return;
    }
    setRunning(applicationId);
    try {
      const resumeText = await fullResumeText(row.candidate.id);
      const result = await runMatch({
        data: {
          jd: {
            title: requisition.title,
            mustHave: jd?.must_have?.length ? jd.must_have : requisition.must_have_skills,
            goodToHave: jd?.good_to_have?.length
              ? jd.good_to_have
              : requisition.good_to_have_skills,
            responsibilities: jd?.responsibilities ?? requisition.responsibilities,
            education: requisition.education_requirement,
            experienceMin: requisition.experience_min,
            experienceMax: requisition.experience_max,
            jdText: jd?.full_text ?? null,
            constraints: {
              ctcBandMin: requisition.ctc_band_min ? Number(requisition.ctc_band_min) : null,
              ctcBandMax: requisition.ctc_band_max ? Number(requisition.ctc_band_max) : null,
              maxNoticePeriodDays: requisition.max_notice_period_days,
              locations: requisition.location ? [requisition.location] : null,
              workAuthorizationRequired: requisition.work_authorization_required,
            },
          },
          candidate: {
            name: row.candidate.full_name,
            skills: row.candidate.skills,
            experienceYears: Number(row.candidate.experience_years),
            education: row.candidate.education,
            resumeText,
            linkedinUrl: row.candidate.linkedin_url,
            githubUrl: row.candidate.github_url,
            websiteUrl: row.candidate.website_url,
            xUrl: row.candidate.x_url,
            noticePeriodDays: row.candidate.notice_period_days,
            currentCtc: row.candidate.current_ctc ? Number(row.candidate.current_ctc) : null,
            expectedCtc: row.candidate.expected_ctc ? Number(row.candidate.expected_ctc) : null,
            location: row.candidate.location,
            preferredLocations: row.candidate.preferred_locations ?? null,
            willingToRelocate: row.candidate.willing_to_relocate,
            workAuthorization: row.candidate.work_authorization,
          },
          weights: effWeights,
          // The server refuses a second run on this application while this one runs.
          applicationId,
          // The server loads the dimensions' text itself (org-scoped); only weights travel.
          requisitionId: requisition.id,
          customWeights: Object.fromEntries(customDimensions.map((d) => [d.key, d.weight])),
          includeSocial: socialOn,
        },
      });

      setResults((prev) => ({ ...prev, [applicationId]: result }));
      setExpanded(applicationId);

      // A kept score that is already the one on record has nothing new to save.
      const saved = result.current
        ? null
        : await persistMatchResult({
            data: persistDataFor(applicationId, result, result.fingerprint, {
              freshSocialOnly: false,
            }),
          });
      if (saved?.overrideKept)
        toast.info(
          `${row.candidate.full_name}: the recruiter override was kept from the previous score — review it.`,
        );

      qc.invalidateQueries({ queryKey: ["match_scores"] });
      qc.invalidateQueries({ queryKey: ["social_profiles"] });
      qc.invalidateQueries({ queryKey: ["applications"] });
      toast.success(
        result.reused
          ? `${row.candidate.full_name}: nothing changed since the last score — kept ${result.overall_score}/100`
          : `${row.candidate.full_name} scored ${result.overall_score}/100`,
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Matching failed");
    } finally {
      setRunning(null);
      void qc.invalidateQueries({ queryKey: ["scoring-in-progress", activeId] });
    }
  }

  async function importApplicants() {
    if (!board || !requisition) return;
    setImporting(true);
    try {
      const res = await runImport({
        data: {
          provider: board as "naukri" | "indeed" | "linkedin",
          requisitionId: requisition.id,
          limit: 10,
        },
      });
      toast.success(`${res.imported} of ${res.found} candidates imported from ${board}.`);
      qc.invalidateQueries({ queryKey: ["candidates"] });
      qc.invalidateQueries({ queryKey: ["applications"] });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Import failed");
    } finally {
      setImporting(false);
    }
  }

  /** Reuse a social signal we already fetched for this candidate if it is fresh. */
  function cachedSocialFor(candidateId: string) {
    const ttl = SOCIAL_TTL_DAYS * 86_400_000;
    return (socials.data ?? [])
      .filter(
        (s) =>
          s.candidate_id === candidateId &&
          s.status === "ok" &&
          Date.now() - new Date(s.fetched_at).getTime() < ttl,
      )
      .map((s) => ({
        provider: s.provider,
        profile_url: s.profile_url,
        handle: s.handle,
        score: s.score,
        signals: s.signals,
        rationale: s.rationale,
        status: s.status,
      }));
  }

  /** One JD vs many CVs: bounded concurrency, cached social signals, per-row error isolation. */
  async function scoreAll(applicationIds?: string[]) {
    if (!requisition) return;
    if (weightTotal !== 100) {
      toast.error("Weights must total 100 before scoring");
      return;
    }
    const explicit = applicationIds?.length ? new Set(applicationIds) : null;
    const targets = pipeline.filter(
      (r) =>
        r.candidate &&
        (explicit
          ? explicit.has(r.app.id)
          : rescoreAll || (!r.live && !r.stored) || outdated(r.stored, r.live)),
    );
    if (!targets.length) {
      toast.info(
        explicit
          ? "Select at least one candidate to score."
          : "Every applicant already has a score — switch on re-score to run them again.",
      );
      return;
    }

    setRunStop(null);
    setBulk({ done: 0, total: targets.length });
    const jdInput = {
      title: requisition.title,
      mustHave: jd?.must_have?.length ? jd.must_have : requisition.must_have_skills,
      goodToHave: jd?.good_to_have?.length ? jd.good_to_have : requisition.good_to_have_skills,
      responsibilities: jd?.responsibilities ?? requisition.responsibilities,
      education: requisition.education_requirement,
      experienceMin: requisition.experience_min,
      experienceMax: requisition.experience_max,
      jdText: jd?.full_text ?? null,
      constraints: {
        ctcBandMin: requisition.ctc_band_min ? Number(requisition.ctc_band_min) : null,
        ctcBandMax: requisition.ctc_band_max ? Number(requisition.ctc_band_max) : null,
        maxNoticePeriodDays: requisition.max_notice_period_days,
        locations: requisition.location ? [requisition.location] : null,
        workAuthorizationRequired: requisition.work_authorization_required,
      },
    };
    // The server scores AND saves each row; the page sends the pipeline a few
    // rows at a time so "Scoring k/N" moves and no request nears the gateway
    // timeout, whatever the pipeline's size. A stop part-way loses nothing:
    // every finished row is already saved, so a re-run only does the rest.
    const total = targets.length;
    let saved = 0;
    let kept = 0;
    let failures = 0;
    const failReasons: string[] = [];
    let busy = 0;
    let overridesKept = 0;
    let stopped: "auth" | "network" | null = null;
    try {
      for (let i = 0; i < targets.length; i += SCORE_CHUNK_SIZE) {
        const chunk = targets.slice(i, i + SCORE_CHUNK_SIZE);
        let rows: PipelineRowResult[];
        try {
          const fullTexts = new Map<string, string | null>();
          for (const r of chunk)
            fullTexts.set(r.candidate!.id, await fullResumeText(r.candidate!.id));
          rows = await runPipeline({
            data: {
              jd: jdInput,
              weights: effWeights,
              // The server loads the dimensions' text itself (org-scoped); only weights travel.
              requisitionId: requisition.id,
              customWeights: Object.fromEntries(customDimensions.map((d) => [d.key, d.weight])),
              includeSocial: socialOn,
              concurrency: 3,
              rows: chunk.map((r) => ({
                applicationId: r.app.id,
                candidate: {
                  name: r.candidate!.full_name,
                  skills: r.candidate!.skills,
                  experienceYears: Number(r.candidate!.experience_years),
                  education: r.candidate!.education,
                  resumeText: fullTexts.get(r.candidate!.id) ?? r.candidate!.resume_text,
                  linkedinUrl: r.candidate!.linkedin_url,
                  githubUrl: r.candidate!.github_url,
                  websiteUrl: r.candidate!.website_url,
                  xUrl: r.candidate!.x_url,
                  noticePeriodDays: r.candidate!.notice_period_days,
                  currentCtc: r.candidate!.current_ctc ? Number(r.candidate!.current_ctc) : null,
                  expectedCtc: r.candidate!.expected_ctc ? Number(r.candidate!.expected_ctc) : null,
                  location: r.candidate!.location,
                  preferredLocations: r.candidate!.preferred_locations ?? null,
                  willingToRelocate: r.candidate!.willing_to_relocate,
                  workAuthorization: r.candidate!.work_authorization,
                  cachedSocial: socialOn ? cachedSocialFor(r.candidate!.id) : [],
                },
              })),
            },
          });
        } catch (e) {
          const kind = runFailure(e);
          if (kind === "other") throw e;
          stopped = kind;
          break;
        }
        for (const row of rows) {
          if (!row.ok) {
            if (row.busy) busy += 1;
            else {
              failures += 1;
              failReasons.push(row.message);
            }
            continue;
          }
          saved += 1;
          if (row.reused) kept += 1;
          if (row.overrideKept) overridesKept += 1;
          setResults((prev) => ({ ...prev, [row.applicationId]: row.result }));
        }
        setBulk((b) => (b ? { ...b, done: Math.min(total, i + chunk.length) } : b));
        // Show each chunk's saved scores as they land.
        void qc.invalidateQueries({ queryKey: ["match_scores"] });
      }

      qc.invalidateQueries({ queryKey: ["match_scores"] });
      qc.invalidateQueries({ queryKey: ["social_profiles"] });
      qc.invalidateQueries({ queryKey: ["applications"] });
      const busyNote = busy ? ` ${busy} are being scored by another run.` : "";
      const overrideNote = overridesKept
        ? ` ${overridesKept} recruiter override${overridesKept === 1 ? " was" : "s were"} kept from the previous score — review ${overridesKept === 1 ? "it" : "them"}.`
        : "";
      if (stopped === "auth") {
        const message = `Your session expired — sign in again; ${saved} of ${total} were saved.`;
        setRunStop({ kind: "auth", message });
        toast.error(message, {
          action: { label: "Sign in", onClick: () => window.location.assign("/") },
        });
      } else if (stopped === "network") {
        const message = `Connection lost — ${saved} of ${total} were scored and saved; run again to finish the rest.`;
        setRunStop({ kind: "network", message });
        toast.error(message);
      } else if (failures)
        toast.warning(
          `Scored and saved ${saved} of ${total} — ${failures} failed.${failureReasonNote(failReasons)}${busyNote}${overrideNote}`,
        );
      else if (busy) toast.info(`Scored and saved ${saved} of ${total}.${busyNote}${overrideNote}`);
      else
        toast.success(
          `Scored ${saved} candidate${saved === 1 ? "" : "s"} against this JD.` +
            (kept
              ? ` ${kept} had nothing changed since their last score and kept it (same JD, CV and weights).`
              : "") +
            overrideNote,
        );
    } catch (e) {
      const why = e instanceof Error ? e.message : "Pipeline run failed";
      toast.error(saved ? `${why} — ${saved} of ${total} were scored and saved.` : why);
    } finally {
      setBulk(null);
      void qc.invalidateQueries({ queryKey: ["scoring-in-progress", activeId] });
    }
  }

  /**
   * Keep this page's weights as the requisition's own. The server decides who
   * may change them and that they total 100; its refusal is shown as it is.
   */
  async function saveAsRequisitionWeights() {
    if (!requisition) return;
    setSavingWeights(true);
    try {
      const out = await saveRequisitionWeights({
        data: {
          id: requisition.id,
          weights: effWeights,
          custom: customDimensions.map((d) => ({
            key: d.key,
            label: d.label,
            hint: d.hint,
            weight: d.weight,
          })),
        },
      });
      toast.success(
        out.status === "approved" && out.changed
          ? "Saved as this requisition's weights. Its pool ranking shows as outdated until it is re-ranked."
          : "Saved as this requisition's weights.",
      );
      // The page now reads the saved weights from the requisition list.
      await qc.invalidateQueries({ queryKey: ["requisitions"] });
      await qc.invalidateQueries({ queryKey: ["requisition", requisition.id] });
      setWeights(null);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not save the weights");
    } finally {
      setSavingWeights(false);
    }
  }

  async function saveOverride(applicationId: string, verdict: "select" | "reject" | "hold") {
    const stored = scoreMap.get(applicationId);
    if (!stored) return;
    try {
      await saveRecruiterOverride({
        data: { id: stored.id, verdict, reason: overrideReason.trim() },
      });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not record the override");
      return;
    }

    // Overriding a parked/closed candidate to "select" means "I want to
    // interview them" — return them to Shortlisted in the same action instead
    // of making the recruiter hunt for the stage mover. Goes through the
    // audited moveStage path, so the trail stays honest.
    let returned = false;
    if (verdict === "select") {
      const row = pipeline.find((r) => r.app.id === applicationId);
      const stage = row?.app.stage as string | undefined;
      if (
        stage &&
        !["shortlisted", "ai_screened", "l1", "l2", "l3", "offer", "offer_pending"].includes(stage)
      ) {
        try {
          await moveStage({
            data: {
              applicationId,
              toStage: "shortlisted",
              reason: overrideReason.trim(),
            },
          });
          returned = true;
          qc.invalidateQueries({ queryKey: ["applications"] });
        } catch (e) {
          toast.warning(
            e instanceof Error
              ? `Override saved, but returning to Shortlisted failed: ${e.message}`
              : "Override saved, but returning to Shortlisted failed — move the stage manually.",
          );
        }
      }
    }

    setOverrideReason("");
    if (returned) {
      toast.success("Override recorded — candidate moved to Shortlisted", {
        action: {
          label: "Schedule interview",
          onClick: () => router.navigate({ to: "/interviews" }),
        },
      });
    } else {
      toast.success("Recruiter override recorded");
    }
    qc.invalidateQueries({ queryKey: ["match_scores"] });
  }

  return (
    <>
      <PageHeader
        eyebrow="Screening"
        title="JD ↔ CV matching engine"
        description="Every score is a weighted roll-up of semantic skill mapping, a deterministic experience band, education fit and live social profiling — with the evidence behind each number."
        actions={
          <div className="flex flex-wrap items-center gap-3">
            {leadership ? (
              <Link
                to="/brain"
                className="rounded-md border px-3 py-1.5 text-xs text-muted-foreground hover:border-primary hover:text-primary"
              >
                Talent Brain — skill gaps
              </Link>
            ) : null}
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <Switch checked={rescoreAll} onCheckedChange={setRescoreAll} />
              Re-score already scored
            </label>
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <Checkbox
                checked={selected.length > 0 && selected.length === shownPipeline.length}
                onCheckedChange={(v) => setSelected(v ? shownPipeline.map((r) => r.app.id) : [])}
              />
              Select all
            </label>
            {selected.length > 0 && (
              <Button
                variant="outline"
                onClick={() => scoreAll(selected)}
                disabled={Boolean(running) || Boolean(bulk) || scoringElsewhere > 0}
              >
                {bulk ? <Loader2 className="size-4 animate-spin" /> : <Target className="size-4" />}
                Score selected ({selected.length})
              </Button>
            )}
            <Button
              onClick={() => scoreAll()}
              disabled={
                Boolean(running) || Boolean(bulk) || scoringElsewhere > 0 || pipeline.length === 0
              }
            >
              {bulk ? <Loader2 className="size-4 animate-spin" /> : <Target className="size-4" />}
              {bulk ? `Scoring ${bulk.done}/${bulk.total}` : "Score whole pipeline"}
            </Button>
          </div>
        }
      />

      {scoringElsewhere > 0 ? (
        <p className="mb-4 flex items-center gap-2 rounded-md border border-border bg-muted/40 p-3 text-sm">
          <Loader2 className="size-4 animate-spin" />
          Scoring is in progress for {scoringElsewhere} applicant
          {scoringElsewhere === 1 ? "" : "s"} (started by another run or before you left). Score
          buttons come back when it finishes.
        </p>
      ) : null}
      {runStop ? (
        <p className="mb-4 rounded-md border border-border bg-muted/40 p-3 text-sm">
          {runStop.message}{" "}
          {runStop.kind === "auth" ? (
            <a href="/" className="font-medium text-primary underline">
              Sign in
            </a>
          ) : null}
        </p>
      ) : null}

      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[22rem_minmax(0,1fr)]">
        <aside className="space-y-6">
          <section className="panel p-5">
            <Label className="mb-1.5 block text-xs text-muted-foreground">Requisition</Label>
            <Select
              value={activeId}
              onValueChange={(v) => navigate({ search: (s) => ({ ...s, req: v }) })}
              onOpenChange={(open) => {
                if (open) void reqs.refetch();
              }}
            >
              <SelectTrigger>
                <SelectValue placeholder="Select requisition" />
              </SelectTrigger>
              <SelectContent>
                {requisitions.map((r) => (
                  <SelectItem key={r.id} value={r.id}>
                    {r.code} — {r.title}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {requisition ? (
              <div className="mt-4 space-y-3 text-sm">
                <div className="num text-xs text-muted-foreground">
                  {yearBandLabel(requisition.experience_min, requisition.experience_max, "yrs")} ·{" "}
                  {requisition.location}
                </div>
                <details className="group">
                  <summary className="cursor-pointer list-none text-xs text-muted-foreground hover:text-foreground">
                    <span className="group-open:hidden">▸</span>
                    <span className="hidden group-open:inline">▾</span> Must-haves (
                    {(jd?.must_have?.length ? jd.must_have : requisition.must_have_skills).length})
                  </summary>
                  <div className="mt-1.5">
                    <SkillPills
                      skills={(jd?.must_have?.length
                        ? jd.must_have
                        : requisition.must_have_skills
                      ).slice(0, 10)}
                      tone="match"
                    />
                  </div>
                </details>
                <p className="text-xs text-muted-foreground">
                  {jd
                    ? `Scoring against JD v${jd.version} (${STATUS_LABEL[jd.status] ?? jd.status.replace(/_/g, " ")})`
                    : "No JD drafted — scoring against requisition inputs"}
                </p>
                {outdatedCount > 0 && jd ? (
                  <p className="text-xs text-amber-700 dark:text-amber-400">
                    {`${outdatedCount} ${outdatedCount === 1 ? "score was" : "scores were"} made against an earlier JD version. Score whole pipeline judges them again against v${jd.version}.`}
                  </p>
                ) : null}
              </div>
            ) : null}
          </section>

          <section className="panel p-5">
            <h2 className="font-semibold">Probable CVs from the pool</h2>
            {evidence.data && !evidence.data.run ? (
              <p className="mt-3 rounded-md bg-muted/40 p-2 text-xs text-muted-foreground">
                {requisition?.status === "approved"
                  ? "Not ranked yet: the pool ranking for this role has not run, so its counters are empty."
                  : requisition?.status === "closed" || requisition?.status === "rejected"
                    ? "Not ranked: this role is closed, so the pool is not ranked for it."
                    : "Not ranked yet: the pool ranking runs once this role is approved, so its counters are empty."}{" "}
                Applicants scored here are counted under In pipeline.
              </p>
            ) : evidence.data ? (
              <div className="mt-3 space-y-2">
                <MatchFunnelStatus
                  funnel={evidence.data.funnel}
                  runStatus={evidence.data.run?.status}
                  weightsStale={evidence.data.run?.weightsStale}
                  lastRunAt={evidence.data.run?.lastRunAt}
                />
                <MatchFunnelStats funnel={evidence.data.funnel} compact />
              </div>
            ) : null}
            {!requisition ? (
              <p className="mt-3 text-xs text-muted-foreground">Select a requisition first.</p>
            ) : !evidence.data?.run && poolRanked.length === 0 ? (
              <p className="mt-3 text-xs text-muted-foreground">
                Everyone in the talent pool is already attached.
              </p>
            ) : (
              <div className="mt-3 space-y-2.5">
                <Input
                  value={poolQuery}
                  onChange={(e) => setPoolQuery(e.target.value)}
                  placeholder="Filter by name, skill or location"
                  className="h-9"
                />
                <div className="grid grid-cols-2 gap-2">
                  <Select value={minFit} onValueChange={setMinFit}>
                    <SelectTrigger className="h-9 w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="75">Strong ≥ 75</SelectItem>
                      <SelectItem value="60">Probable ≥ 60</SelectItem>
                      <SelectItem value="40">Possible ≥ 40</SelectItem>
                      <SelectItem value="0">Everyone</SelectItem>
                    </SelectContent>
                  </Select>
                  <Select
                    value={expMode}
                    onValueChange={(v) => setExpMode(v as "any" | "jd" | "custom")}
                  >
                    <SelectTrigger className="h-9 w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="any">Any experience</SelectItem>
                      <SelectItem value="jd">
                        JD{" "}
                        {yearBandLabel(
                          requisition.experience_min,
                          requisition.experience_max,
                          "yrs",
                        )}
                      </SelectItem>
                      <SelectItem value="custom">Custom years</SelectItem>
                    </SelectContent>
                  </Select>
                  {expMode === "custom" ? (
                    <>
                      <Input
                        type="number"
                        min={0}
                        value={expMin}
                        onChange={(e) => setExpMin(e.target.value)}
                        placeholder="Min yrs"
                        aria-label="Minimum years"
                        className="h-9"
                      />
                      <Input
                        type="number"
                        min={0}
                        value={expMax}
                        onChange={(e) => setExpMax(e.target.value)}
                        placeholder="Max yrs"
                        aria-label="Maximum years"
                        className="h-9"
                      />
                    </>
                  ) : null}
                </div>
                {poolSkills.length > 0 ? (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-9 w-full justify-between font-normal"
                      >
                        <span className="truncate">
                          {skillFilter.length
                            ? `Skills · ${skillFilter.length} selected`
                            : "Skills"}
                        </span>
                        <ChevronDown className="size-4 opacity-50" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent
                      align="start"
                      className="max-h-80 w-[min(22rem,calc(100vw-2rem))] overflow-y-auto"
                    >
                      {poolSkills.map((skill) => (
                        <DropdownMenuCheckboxItem
                          key={skill}
                          checked={skillFilter.includes(skill)}
                          onSelect={(e) => e.preventDefault()}
                          onCheckedChange={(on) =>
                            setSkillFilter((prev) =>
                              on ? [...prev, skill] : prev.filter((s) => s !== skill),
                            )
                          }
                          className="text-xs"
                        >
                          <span className="line-clamp-2">{skill}</span>
                        </DropdownMenuCheckboxItem>
                      ))}
                      {skillFilter.length ? (
                        <>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem onSelect={() => setSkillFilter([])} className="text-xs">
                            Clear
                          </DropdownMenuItem>
                        </>
                      ) : null}
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : null}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="num min-w-0 text-xs text-muted-foreground">
                    {poolMatches.length} to add
                    {inPipeline ? ` · ${inPipeline} already in pipeline` : ""}
                  </span>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      addFromTalentPool(
                        poolMatches.slice(0, topN).map((row) => row.candidate.id),
                        { confirm: true },
                      )
                    }
                    disabled={addingFromPool || topN === 0 || roleClosed}
                  >
                    {addingFromPool ? (
                      <Loader2 className="size-4 animate-spin" />
                    ) : (
                      <UserPlus className="size-4" />
                    )}
                    Add top {topN}
                  </Button>
                </div>
                {roleClosed ? (
                  <p className="text-xs text-muted-foreground">
                    This role is closed, so no one can be added. Reopen it to add candidates.
                  </p>
                ) : null}
                {suggestedPool.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    Nobody matches these filters. Loosen them, or source externally below.
                  </p>
                ) : (
                  <ul className="max-h-72 divide-y divide-border overflow-y-auto rounded-md border border-border">
                    {suggestedPool.map((row) => (
                      <li key={row.candidate.id} className="flex items-center gap-2 p-2.5">
                        <ScoreChip score={row.fit} size="sm" />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-xs font-medium">
                            {row.candidate.full_name}
                          </div>
                          <div className="num truncate text-xs text-muted-foreground">
                            {metaLine([
                              !row.reviewed
                                ? "not yet checked"
                                : row.mustTotal
                                  ? `${row.mustHits.length}/${row.mustTotal} must-haves`
                                  : "checked",
                              row.candidate.experience_years != null
                                ? `${row.candidate.experience_years} yrs`
                                : null,
                              row.candidate.location,
                            ])}
                          </div>
                        </div>
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={`Add ${row.candidate.full_name} to pipeline`}
                          onClick={() => addFromTalentPool([row.candidate.id])}
                          disabled={addingFromPool || roleClosed}
                        >
                          <UserPlus className="size-4" />
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
                {poolMatches.length > POOL_PAGE ? (
                  <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                    <span className="num">
                      Showing {suggestedPool.length} of {poolMatches.length}
                    </span>
                    <Button variant="ghost" size="sm" onClick={() => setShowAllPool((v) => !v)}>
                      {showAllPool ? `Show first ${POOL_PAGE}` : "Show all"}
                    </Button>
                  </div>
                ) : null}
              </div>
            )}

            <div className="mt-4 border-t border-border pt-4">
              <p className="text-xs font-medium">External job boards</p>
              {(boards.data ?? []).length === 0 ? (
                <p className="mt-1 text-xs text-muted-foreground">
                  Optional: connect a licensed LinkedIn, Naukri or Indeed recruiter API to import
                  external applicants.
                </p>
              ) : (
                <div className="mt-2 space-y-2">
                  <Select value={board} onValueChange={setBoard}>
                    <SelectTrigger>
                      <SelectValue placeholder="Choose board" />
                    </SelectTrigger>
                    <SelectContent>
                      {(boards.data ?? []).map((b) => (
                        <SelectItem key={b.provider} value={b.provider}>
                          {b.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Button
                    variant="outline"
                    size="sm"
                    className="w-full"
                    onClick={importApplicants}
                    disabled={!board || importing}
                  >
                    {importing ? <Loader2 className="size-4 animate-spin" /> : null} Import 10
                    matching CVs
                  </Button>
                </div>
              )}
            </div>
          </section>

          <section className="panel p-5">
            <h2 className="mb-1 font-semibold">Scoring weights</h2>
            <p className="mb-3 text-xs text-muted-foreground">
              These weights apply to scoring runs on this page only; the requisition keeps its saved
              weights.
            </p>
            <div className="space-y-4">
              <WeightGrid
                rows={weightRows.map(({ key, label }) => ({
                  key,
                  label,
                  value: allWeights[key] ?? 0,
                }))}
                onChange={setWeight}
                actions={
                  <>
                    {weightTotal !== 100 && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setWeights(balanceAll(allWeights))}
                      >
                        Balance to 100
                      </Button>
                    )}
                    {edited ? (
                      <Button size="sm" variant="ghost" onClick={() => setWeights(null)}>
                        Reset
                      </Button>
                    ) : null}
                    {edited && requisition ? (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={saveAsRequisitionWeights}
                        disabled={savingWeights || weightTotal !== 100}
                      >
                        {savingWeights ? <Loader2 className="size-4 animate-spin" /> : null}
                        Save as this requisition's weights
                      </Button>
                    ) : null}
                  </>
                }
              />

              {(allWeights["social"] ?? 0) > 0 ? (
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4">
                  <div>
                    <div className="text-sm">Live social profiling</div>
                    <p className="text-xs text-muted-foreground">
                      Fetches GitHub, LinkedIn & writing signals
                    </p>
                  </div>
                  <Switch checked={includeSocial} onCheckedChange={setIncludeSocial} />
                </div>
              ) : null}
            </div>
          </section>
        </aside>

        <section className="min-w-0 space-y-4">
          {pipeline.length === 0 ? (
            <EmptyState
              title="No applicants on this requisition"
              hint="Add candidates from the talent pool and attach them to this requisition."
            />
          ) : (
            <>
              <h2 className="font-semibold">
                In pipeline{" "}
                <span className="num font-normal text-muted-foreground">
                  {shownPipeline.length === pipeline.length
                    ? pipeline.length
                    : `${shownPipeline.length} of ${pipeline.length}`}
                </span>
                {pipelineCounts.scored ? (
                  <span className="num ml-2 text-xs font-normal text-muted-foreground">
                    · {pipelineCounts.scored} scored · {pipelineCounts.probable} probable 60+ ·{" "}
                    {pipelineCounts.strong} strong 75+
                  </span>
                ) : null}
              </h2>
              {shownPipeline.length !== pipeline.length ? (
                <p className="text-xs text-muted-foreground">
                  Filtered by the pool panel's fit floor (match score shown on each row) and
                  experience band; the name and skill filters narrow the pool only.
                </p>
              ) : null}
              {shownPipeline.map(({ app, candidate, stored, live }) => {
                const result = live;
                const overall = result?.overall_score ?? stored?.overall_score;
                const isOpen = expanded === app.id;
                const social = (socials.data ?? []).filter(
                  (s) => s.candidate_id === app.candidate_id,
                );
                return (
                  <article key={app.id} className="panel overflow-hidden">
                    <div className="flex flex-wrap items-center gap-4 p-5">
                      <Checkbox
                        checked={selected.includes(app.id)}
                        onCheckedChange={(v) => toggleSelected(app.id, Boolean(v))}
                        aria-label={`Select ${candidate?.full_name ?? "candidate"} for matching`}
                      />
                      {overall !== undefined ? (
                        <ScoreChip score={overall} size="lg" />
                      ) : (
                        <div className="num flex size-14 items-center justify-center rounded-lg border border-dashed border-border text-xs text-muted-foreground">
                          —
                        </div>
                      )}
                      {/* min width: on a phone the buttons wrap below rather than
                          squeezing the name to one letter (TC-61). */}
                      <div className="min-w-[9rem] flex-1">
                        <h3 className="truncate font-semibold">
                          {candidate?.full_name ?? "Unknown candidate"}
                        </h3>
                        <p className="num line-clamp-2 text-xs text-muted-foreground">
                          {candidate?.experience_years} yrs ·{" "}
                          {educationLabel(candidate?.education) || "education not captured"}
                        </p>
                        {outdated(stored, live) ? (
                          <p className="text-xs text-amber-700 dark:text-amber-400">
                            Scored against an earlier JD version
                          </p>
                        ) : null}

                        <div className="mt-2 flex items-center gap-3 text-muted-foreground">
                          {candidate?.linkedin_url ? <Linkedin className="size-4" /> : null}
                          {candidate?.github_url ? <Github className="size-4" /> : null}
                          {candidate?.website_url || candidate?.x_url ? (
                            <PenLine className="size-4" />
                          ) : null}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => score(app.id)}
                          disabled={running === app.id || Boolean(bulk) || scoringElsewhere > 0}
                        >
                          {running === app.id ? <Loader2 className="size-4 animate-spin" /> : null}
                          {overall === undefined ? "Run match" : "Re-score"}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setExpanded(isOpen ? null : app.id)}
                          disabled={!result && !stored}
                        >
                          Detail <ChevronDown className={isOpen ? "size-4 rotate-180" : "size-4"} />
                        </Button>
                      </div>
                    </div>

                    {(result || stored) && (
                      <div className="grid grid-cols-[repeat(auto-fit,minmax(9rem,1fr))] gap-x-6 gap-y-4 border-t border-border bg-surface-2 p-5">
                        <ScoreBar
                          label="Skills"
                          score={result?.skills_score ?? stored!.skills_score}
                          weight={effWeights.skills}
                        />
                        <ScoreBar
                          label="Experience"
                          score={result?.experience_score ?? stored!.experience_score}
                          weight={effWeights.experience}
                        />
                        <ScoreBar
                          label="Career history"
                          score={result?.career_score ?? stored!.career_score}
                          weight={effWeights.career}
                        />
                        <ScoreBar
                          label="Impact & innov."
                          score={
                            result?.impact_innovation_score ??
                            Math.round(stored!.impact_score * 0.6 + stored!.innovation_score * 0.4)
                          }
                          weight={effWeights.impact}
                        />
                        <ScoreBar
                          label="Education"
                          score={result?.education_score ?? stored!.education_score}
                          weight={effWeights.education}
                        />
                        <ScoreBar
                          label="Social"
                          score={result?.social_score ?? stored!.social_score}
                          weight={effWeights.social}
                        />
                      </div>
                    )}

                    {isOpen && (result || stored) && (
                      <div className="space-y-6 border-t border-border p-5">
                        <div className="grid gap-4 sm:grid-cols-2">
                          <div>
                            <Label className="text-xs text-muted-foreground">
                              Evidenced skills
                            </Label>
                            <div className="mt-1.5">
                              <SkillPills
                                skills={result?.matched_skills ?? stored!.matched_skills}
                                tone="match"
                              />
                            </div>
                          </div>
                          <div>
                            <Label className="text-xs text-muted-foreground">Gaps</Label>
                            <div className="mt-1.5">
                              <SkillPills
                                skills={result?.missing_skills ?? stored!.missing_skills}
                                tone="miss"
                              />
                            </div>
                          </div>
                          {result?.transferable_skills?.length ? (
                            <div className="sm:col-span-2">
                              <Label className="text-xs text-muted-foreground">
                                Transferable / adjacent
                              </Label>
                              <div className="mt-1.5">
                                <SkillPills skills={result.transferable_skills} />
                              </div>
                            </div>
                          ) : null}
                        </div>

                        {result?.contributions ? (
                          <div>
                            <Label className="text-xs text-muted-foreground">
                              Weighted contribution
                            </Label>
                            <table className="num mt-2 w-full text-sm">
                              <thead className="text-xs text-muted-foreground">
                                <tr>
                                  <th className="py-1 text-left font-normal">Dimension</th>
                                  <th className="py-1 text-right font-normal">Raw</th>
                                  <th className="py-1 text-right font-normal">Weight</th>
                                  <th className="py-1 text-right font-normal">Points</th>
                                </tr>
                              </thead>
                              <tbody>
                                {result.contributions.map((c) => (
                                  <tr key={c.label} className="border-t border-border">
                                    <td className="py-1.5 text-left">{c.label}</td>
                                    <td className="py-1.5 text-right">{c.raw}</td>
                                    <td className="py-1.5 text-right text-muted-foreground">
                                      {c.weight}%
                                    </td>
                                    <td className="py-1.5 text-right font-semibold">
                                      {c.weighted}
                                    </td>
                                  </tr>
                                ))}
                                <tr className="border-t border-border">
                                  <td className="py-1.5 font-medium">Overall</td>
                                  <td />
                                  <td />
                                  <td className="py-1.5 text-right font-semibold">
                                    {result.overall_score}
                                  </td>
                                </tr>
                              </tbody>
                            </table>
                          </div>
                        ) : null}

                        {result?.career ? (
                          <div className="grid gap-4 sm:grid-cols-2">
                            <div>
                              <Label className="text-xs text-muted-foreground">
                                Career history (measured, not guessed)
                              </Label>
                              <dl className="num mt-2 space-y-1 text-sm">
                                {(
                                  [
                                    ["Employers", String(result.career.metrics.employers)],
                                    ["Avg tenure", `${result.career.metrics.avg_tenure_years} yrs`],
                                    [
                                      "Current tenure",
                                      result.career.metrics.current_tenure_years === null
                                        ? "—"
                                        : `${result.career.metrics.current_tenure_years} yrs`,
                                    ],
                                    [
                                      "Jobs in last 5 yrs",
                                      String(result.career.metrics.jobs_last_5y),
                                    ],
                                    [
                                      "Longest gap",
                                      `${result.career.metrics.longest_gap_months} mo`,
                                    ],
                                    ["Progression", result.career.metrics.progression],
                                  ] as const
                                ).map(([k, v]) => (
                                  <div
                                    key={k}
                                    className="flex justify-between border-b border-border pb-1"
                                  >
                                    <dt className="text-muted-foreground">{k}</dt>
                                    <dd>{v}</dd>
                                  </div>
                                ))}
                              </dl>
                              {result.career.assessment.notes.length ? (
                                <ul className="mt-2 space-y-0.5 text-xs text-muted-foreground">
                                  {result.career.assessment.notes.map((n) => (
                                    <li key={n}>{n}</li>
                                  ))}
                                </ul>
                              ) : null}
                            </div>
                            <div className="space-y-3">
                              <div>
                                <Label className="text-xs text-muted-foreground">
                                  Impact {result.impact_score} · Innovation{" "}
                                  {result.innovation_score}
                                </Label>
                                <ul className="mt-1.5 space-y-1 text-sm">
                                  {[
                                    ...result.impact.highlights,
                                    ...result.impact.innovation_signals,
                                  ].map((h) => (
                                    <li key={h} className="text-muted-foreground">
                                      • {h}
                                    </li>
                                  ))}
                                </ul>
                                {result.impact.rationale ? (
                                  <p className="mt-1.5 text-xs text-muted-foreground">
                                    {result.impact.rationale}
                                  </p>
                                ) : null}
                              </div>
                              {result.logistics ? (
                                <div>
                                  <Label className="text-xs text-muted-foreground">
                                    Logistics — joining risk: {result.logistics.join_risk} (never
                                    affects the score)
                                  </Label>
                                  <ul className="mt-1.5 space-y-1 text-sm">
                                    {result.logistics.blockers.map((b) => (
                                      <li key={b} className="text-destructive">
                                        ✕ {b}
                                      </li>
                                    ))}
                                    {result.logistics.flags.map((f) => (
                                      <li key={f} className="text-muted-foreground">
                                        ! {f}
                                      </li>
                                    ))}
                                    {!result.logistics.blockers.length &&
                                    !result.logistics.flags.length ? (
                                      <li className="text-muted-foreground">
                                        No compensation, notice or location issues.
                                      </li>
                                    ) : null}
                                  </ul>
                                  {result.logistics.missing.length ? (
                                    <p className="mt-1 text-xs text-muted-foreground">
                                      Not captured yet: {result.logistics.missing.join(", ")}
                                    </p>
                                  ) : null}
                                </div>
                              ) : null}
                            </div>
                          </div>
                        ) : null}

                        <div>
                          <Label className="text-xs text-muted-foreground">Social profiling</Label>
                          <p className="mb-2 text-xs text-muted-foreground">
                            {result?.social.basis ?? "Stored from the last scoring run"}
                          </p>
                          <div className="grid gap-3 sm:grid-cols-3">
                            {(result?.social.signals ?? []).map((s) => (
                              <div key={s.provider} className="rounded-lg border border-border p-3">
                                <div className="flex items-center justify-between">
                                  <span className="text-sm font-medium capitalize">
                                    {s.provider}
                                  </span>
                                  <span className="num text-sm font-semibold">
                                    {s.status === "ok" ? s.score : "n/a"}
                                  </span>
                                </div>
                                <p className="mt-1 text-xs text-muted-foreground">{s.rationale}</p>
                                {s.status === "ok" ? (
                                  <dl className="num mt-2 space-y-0.5 text-xs text-muted-foreground">
                                    {Object.entries(s.signals)
                                      .slice(0, 5)
                                      .map(([k, v]) => (
                                        <div key={k} className="flex justify-between gap-2">
                                          <dt className="truncate">{k.replace(/_/g, " ")}</dt>
                                          <dd>
                                            {typeof v === "object" ? JSON.stringify(v) : String(v)}
                                          </dd>
                                        </div>
                                      ))}
                                  </dl>
                                ) : null}
                              </div>
                            ))}
                            {!result &&
                              social.map((s) => (
                                <div key={s.id} className="rounded-lg border border-border p-3">
                                  <div className="flex items-center justify-between">
                                    <span className="text-sm font-medium capitalize">
                                      {s.provider}
                                    </span>
                                    <span className="num text-sm font-semibold">{s.score}</span>
                                  </div>
                                  <p className="mt-1 text-xs text-muted-foreground">
                                    {s.rationale}
                                  </p>
                                </div>
                              ))}
                            {!result && social.length === 0 ? (
                              <p className="text-xs text-muted-foreground">
                                No social signals captured yet.
                              </p>
                            ) : null}
                          </div>
                        </div>

                        <div>
                          <Label className="text-xs text-muted-foreground">Rationale</Label>
                          <p className="mt-1 text-sm">{result?.rationale ?? stored?.rationale}</p>
                        </div>

                        {(result?.risk_flags ?? stored?.risk_flags ?? []).length > 0 ? (
                          <div>
                            <Label className="text-xs text-muted-foreground">Risk flags</Label>
                            <ul className="mt-1 space-y-1 text-sm text-destructive">
                              {(result?.risk_flags ?? stored!.risk_flags).map((f) => (
                                <li key={f}>· {f}</li>
                              ))}
                            </ul>
                          </div>
                        ) : null}

                        <div className="rounded-lg border border-border p-4">
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <div>
                              <Label className="text-xs text-muted-foreground">
                                AI recommendation
                              </Label>
                              <p className="text-sm font-semibold capitalize">
                                {result?.recommendation ?? stored?.recommendation ?? "—"}
                              </p>
                              {stored?.recruiter_override ? (
                                <p className="text-xs text-muted-foreground">
                                  Recruiter override: {stored.recruiter_override}
                                  {stored.override_reason ? ` — ${stored.override_reason}` : ""}
                                </p>
                              ) : null}
                              {stored?.recruiter_override && stored.override_kept ? (
                                <p className="text-xs font-medium text-amber-700 dark:text-amber-400">
                                  Override kept from the previous score — review it.
                                </p>
                              ) : null}
                            </div>
                            <div className="flex flex-wrap gap-2">
                              {(["select", "hold", "reject"] as const).map((v) => (
                                <Button
                                  key={v}
                                  size="sm"
                                  variant="outline"
                                  disabled={overrideReason.trim().length < OVERRIDE_REASON_MIN}
                                  onClick={() => saveOverride(app.id, v)}
                                >
                                  Override: {v}
                                </Button>
                              ))}
                            </div>
                          </div>
                          <Textarea
                            className="mt-3"
                            rows={2}
                            placeholder="Reason for override (required, kept on the audit trail)"
                            value={overrideReason}
                            onChange={(e) => setOverrideReason(e.target.value)}
                          />
                          {overrideReason.trim().length < OVERRIDE_REASON_MIN ? (
                            <p className="mt-1 text-xs text-muted-foreground">
                              Write a reason of at least {OVERRIDE_REASON_MIN} characters to
                              override.
                            </p>
                          ) : null}
                          <p className="mt-1 text-xs text-muted-foreground">
                            Select moves the candidate to Shortlisted, which e-mails them a stage
                            update when stage e-mails are on. Hold and reject send nothing.
                          </p>
                        </div>
                      </div>
                    )}
                  </article>
                );
              })}
              {shownPipeline.length === 0 ? (
                <p className="panel p-5 text-sm text-muted-foreground">
                  No one in the pipeline at this score.
                </p>
              ) : null}
            </>
          )}
        </section>
      </div>
    </>
  );
}
