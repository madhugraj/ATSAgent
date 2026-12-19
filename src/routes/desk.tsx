import { yearBandLabel } from "@/lib/year-band";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { requireRouteCapability } from "@/lib/route-guard";
import {
  RECENT_MESSAGES,
  SCREENABLE,
  decisionsByStep,
  foldText,
  reportLine,
  supersededMessages,
} from "@/lib/desk-view";
import { AgentMarkdown } from "@/components/AgentMarkdown";
import { ScreeningResultSummary, WhyThisScore } from "@/components/ScreeningRationale";
import { z } from "zod";
import {
  Bot,
  CheckCircle2,
  Circle,
  CircleDot,
  Columns2,
  Loader2,
  Maximize2,
  MessageSquarePlus,
  Paperclip,
  RotateCcw,
  Send,
  Sparkles,
  Trash2,
  UserRound,
  Workflow,
  X,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
} from "lucide-react";

import { EmptyState, PageHeader } from "@/components/ats";
import { WorkflowJourney, type JourneySubstep } from "@/components/agents/WorkflowApp";
import { WorkflowRunRequests } from "@/components/agents/AgentTaskCard";
import { StoppedStepActions } from "@/components/agents/StoppedStepActions";
import { useRoles } from "@/hooks/useRoles";
import {
  advanceRequisition,
  editRequisitionInApproval,
  sendBackRequisition,
} from "@/lib/requisitions.functions";
import { getRequisition } from "@/lib/queries.functions";
import { errorToastMessage } from "@/lib/errors";
import { titleProblem } from "@/components/RequisitionCorrectCard";
import { PAY_HIDDEN_NOTE, payHidden } from "@/lib/pay-visibility";
import {
  deskWorkflows,
  orgWorkflowApp,
  workflowRunCandidates,
  deleteWorkflowRun,
  myHiringMode,
  startOrgWorkflowRun,
  type AppRun,
} from "@/lib/org-workflows.functions";
import type { WorkflowGraph as WfGraph } from "@db/schema";
import { OrgProfileNotice } from "@/components/OrgProfileNotice";
import { CvUpload } from "@/components/CvUpload";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { AGENT_READY_STATUSES } from "@/lib/desk-agent-ready";
import { requisitionsQuery } from "@/lib/data";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { HiringManagerPicker } from "@/components/HiringManagerPicker";
import { InterviewPlanCard } from "@/components/InterviewPlanCard";
import { getInterviewPlan } from "@/lib/interview-plan.functions";
import { RolePanelsEditor } from "@/components/RolePanelsEditor";
import { getPanelChoices } from "@/lib/panels.functions";
import { AGENT_LABEL, stepDisplayName } from "@/lib/agents.catalog";
import {
  AboutChip,
  CandidateFilter,
  GroupedMessages,
  threadCandidates,
  type CandidateFilterValue,
} from "@/components/desk/CandidateThreads";
import {
  decideAgentTask,
  listWorkflowRunTasks,
  getWorkflowRunActivity,
  type AgentDecisionInput,
} from "@/lib/agents.functions";
import { withStepUp } from "@/lib/step-up-client";
import { RejectionBatch } from "@/components/agents/RejectionBatch";
import { ShortlistBatch } from "@/components/agents/ShortlistBatch";
import { CandidatePick, pickedArgs } from "@/components/agents/CandidatePick";
import { extractResumeText } from "@/lib/cv-extract";
import { metaLine } from "@/lib/meta-line";
import {
  acceptDeskProposal,
  attachDeskJd,
  enableDeskAgent,
  raiseDeskAgentBudget,
  rescoreDeskCandidates,
  startDeskSourcing,
  startDeskDistribution,
  startDeskExpertInterview,
  chooseDeskRole,
  chooseHiringManagerOption,
  closeDeskRole,
  deleteDeskConversation,
  getDeskConversation,
  getDeskThreads,
  listDeletedDeskConversations,
  restoreDeskConversation,
  listDeskConversations,
  publishDeskRole,
  researchDeskRole,
  retryDeskRun,
  scoreDeskCandidates,
  startDeskStage,
  screenDeskCandidates,
  addDeskPoolCandidates,
  sendDeskMessage,
  startDeskConversation,
  startDeskFromRequisition,
  type DeskCardView,
  type DeskConversationSummary,
  type DeskConversationView,
  type DeskMessageView,
  confirmDeskHiringPlan,
} from "@/lib/hiring-desk.functions";

export const Route = createFileRoute("/desk")({
  beforeLoad: requireRouteCapability,
  validateSearch: z.object({
    c: z.string().optional(),
    split: z.string().optional(),
    workflow: z.string().uuid().optional(),
    run: z.string().uuid().optional(),
  }),
  head: () => ({
    meta: [
      { title: "Hiring desk — ATSIQ" },
      {
        name: "description",
        content:
          "Describe who you need in plain words; the hiring agents gather the details, find candidates and line up screening.",
      },
    ],
  }),
  component: DeskPage,
});

const EXAMPLES = [
  "I need a Full stack developer in Chennai",
  "Two senior Java engineers for Bengaluru, 6–9 years",
  "A data analyst in Pune, SQL and Power BI, immediate joiner",
];

/** A panel's open/closed state, kept in this browser between visits. */
function usePersistedFlag(key: string, initial: boolean): [boolean, (v: boolean) => void] {
  const [value, setValue] = useState(initial);
  useEffect(() => {
    try {
      const v = window.localStorage.getItem(key);
      if (v !== null) setValue(v === "1");
    } catch {
      /* storage off: keep the default */
    }
  }, [key]);
  const set = (v: boolean) => {
    setValue(v);
    try {
      window.localStorage.setItem(key, v ? "1" : "0");
    } catch {
      /* storage off: this visit only */
    }
  };
  return [value, set];
}

function DeskPage() {
  const { c, split, workflow, run } = Route.useSearch();
  const navigate = useNavigate({ from: "/desk" });
  const splitIds = (split ?? "")
    .split(",")
    .filter((s: string) => /^[-0-9a-f]{36}$/.test(s))
    .slice(0, 3);
  // Workflows only (set by the platform): the organisation hires through its
  // workflow alone — no free conversations, the workflow is the desk's home.
  const profile = useQuery({
    queryKey: ["my_hiring_mode"],
    queryFn: () => myHiringMode(),
    staleTime: 60_000,
  });
  const wfOnly = profile.data?.workflowsOnly === true;
  const homeWorkflow = wfOnly ? (profile.data?.workflowId ?? undefined) : undefined;
  const list = useQuery({
    queryKey: ["desk_list"],
    queryFn: () => listDeskConversations(),
    refetchInterval: 15_000,
    enabled: !profile.isPending && !wfOnly,
  });
  const select = (id: string | undefined) => navigate({ search: id ? { c: id } : {} });
  // The conversation list folds away for more room to work with the agents.
  const [listOpen, setListOpen] = usePersistedFlag("desk.listOpen", true);

  return (
    <>
      <PageHeader
        eyebrow="Agents"
        title="Hiring desk"
        actions={
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="ghost"
              title={listOpen ? "Hide the conversations" : "Show the conversations"}
              onClick={() => setListOpen(!listOpen)}
            >
              {listOpen ? (
                <PanelLeftClose className="size-4" />
              ) : (
                <PanelLeftOpen className="size-4" />
              )}
              {listOpen ? "Hide conversations" : "Conversations"}
            </Button>
            {wfOnly ? (
              homeWorkflow ? (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void navigate({ search: { workflow: homeWorkflow } })}
                >
                  <MessageSquarePlus className="size-4" /> New hiring need
                </Button>
              ) : null
            ) : (
              <Button size="sm" variant="outline" onClick={() => select(undefined)}>
                <MessageSquarePlus className="size-4" /> New hiring need
              </Button>
            )}
          </div>
        }
      />
      <OrgProfileNotice />
      {splitIds.length >= 2 ? (
        <SplitDesk ids={splitIds} />
      ) : (
        <div className={`grid gap-4 ${listOpen ? "lg:grid-cols-[260px_1fr]" : ""}`}>
          <aside
            className={`panel h-fit max-h-[70vh] overflow-y-auto p-2 ${listOpen ? "" : "hidden"}`}
          >
            <DeskWorkflowList
              current={workflow}
              currentRun={run}
              onSelect={(id, r) =>
                void navigate({ search: r ? { workflow: id, run: r } : { workflow: id } })
              }
            />
            {wfOnly ? null : (
              <>
                {list.isLoading ? (
                  <p className="p-3 text-sm text-muted-foreground">Loading…</p>
                ) : !list.data?.length ? (
                  <p className="p-3 text-sm text-muted-foreground">No conversations yet.</p>
                ) : (
                  <ThreadList
                    rows={list.data}
                    current={c}
                    onSelect={(id) => select(id)}
                    onSideBySide={(ids) => void navigate({ search: { split: ids.join(",") } })}
                  />
                )}
                <RecentlyDeleted onRestored={(id) => select(id)} />
              </>
            )}
          </aside>
          {(workflow ?? homeWorkflow) ? (
            run ? (
              <DeskWorkflowRun workflowId={(workflow ?? homeWorkflow)!} runId={run} />
            ) : (
              <DeskWorkflowStart
                workflowId={(workflow ?? homeWorkflow)!}
                onStarted={(id) =>
                  void navigate({ search: { workflow: workflow ?? homeWorkflow, run: id } })
                }
              />
            )
          ) : wfOnly || profile.isPending ? null : c ? (
            <Thread id={c} onDeleted={() => select(undefined)} />
          ) : (
            <NewThread onStarted={(id) => select(id)} />
          )}
        </div>
      )}
    </>
  );
}

/** Workflows the platform shared with this organisation; the open one lists its runs like conversations. */
function DeskWorkflowList({
  current,
  currentRun,
  onSelect,
}: {
  current: string | undefined;
  currentRun: string | undefined;
  onSelect: (id: string, run?: string) => void;
}) {
  const q = useQuery({
    queryKey: ["desk_workflows"],
    queryFn: () => deskWorkflows(),
    refetchInterval: 30_000,
  });
  const app = useWorkflowApp(current);
  if (!q.data?.length) return null;
  return (
    <div className="mb-2 border-b pb-2">
      <div className="px-2 py-1 text-xs font-medium text-muted-foreground">Workflows</div>
      {q.data.map((w) => (
        <div key={w.id}>
          <button
            type="button"
            onClick={() => onSelect(w.id)}
            className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted ${current === w.id && !currentRun ? "bg-muted font-medium" : ""}`}
          >
            <Workflow className="size-4 shrink-0 text-muted-foreground" />
            <span className="flex-1 truncate">{w.name}</span>
            {w.needsYou ? (
              <span className="inline-block size-2 rounded-full bg-amber-500" />
            ) : !w.ready ? (
              <Badge variant="outline">Not ready</Badge>
            ) : null}
          </button>
          {current === w.id && app.data?.runs.length ? (
            <ul className="ml-4 border-l pl-1">
              {app.data.runs.map((r) => (
                <li key={r.id}>
                  <button
                    type="button"
                    onClick={() => onSelect(w.id, r.id)}
                    className={`w-full rounded-md px-2 py-1.5 text-left hover:bg-muted ${currentRun === r.id ? "bg-muted" : ""}`}
                  >
                    <span className="flex items-center gap-2 text-sm">
                      <span className="flex-1 truncate">{r.need ?? "Run"}</span>
                      {r.waitingOn?.kind === "person" || r.waitingOn?.kind === "stopped" ? (
                        <span className="inline-block size-2 shrink-0 rounded-full bg-amber-500" />
                      ) : null}
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      {runOutcome(r)} · {new Date(r.createdAt).toLocaleDateString()}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ))}
    </div>
  );
}

/** The run's role's candidates, best match first — what the matching step produced. */
function WorkflowCandidates({ requisitionId, ended }: { requisitionId: string; ended: boolean }) {
  const q = useQuery({
    queryKey: ["workflow_candidates", requisitionId],
    queryFn: () => workflowRunCandidates({ data: { requisitionId } }),
    refetchInterval: 20_000,
  });
  const rows = q.data ?? [];
  const live = rows.filter((c) => !c.rejected);
  const out = rows.filter((c) => c.rejected);
  if (!rows.length)
    return ended && q.isSuccess ? (
      <p className="rounded-lg border border-border p-3 text-sm text-muted-foreground">
        No candidates matched this role.
      </p>
    ) : null;
  const table = (list: typeof rows, from: number) => (
    <table className="w-full text-sm">
      <tbody>
        {list.map((c, i) => (
          <tr key={c.applicationId} className="border-b border-border last:border-0 align-top">
            <td className="px-2 py-2 text-xs text-muted-foreground">{from + i}</td>
            <td className="px-2 py-2">
              <Link
                to="/candidates/$id"
                params={{ id: c.candidateId }}
                className="font-medium text-primary hover:underline"
              >
                {c.name}
              </Link>
              <span className="ml-2 text-xs text-muted-foreground">{c.stage}</span>
              {c.why ? <p className="mt-0.5 text-xs text-muted-foreground">{c.why}</p> : null}
            </td>
            <td className="px-2 py-2 text-xs">
              {c.matched.length ? <p className="text-emerald-700">{c.matched.join(", ")}</p> : null}
              {c.missing.length ? <p className="text-amber-700">{c.missing.join(", ")}</p> : null}
            </td>
            <td className="num px-2 py-2 text-right font-semibold">{c.score ?? "—"}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
  return (
    <div className="rounded-lg border border-border">
      <div className="border-b border-border px-3 py-2 text-sm font-medium">
        Matched candidates ({live.length})
      </div>
      {live.length ? table(live, 1) : null}
      {out.length ? (
        <details className="border-t border-border">
          <summary className="cursor-pointer px-3 py-2 text-xs text-muted-foreground">
            Rejected ({out.length})
          </summary>
          {table(out, live.length + 1)}
        </details>
      ) : null}
    </div>
  );
}

function useWorkflowApp(workflowId: string | undefined) {
  return useQuery({
    queryKey: ["workflow_app", workflowId],
    queryFn: () => orgWorkflowApp({ data: { workflowId: workflowId! } }),
    enabled: Boolean(workflowId),
    retry: false,
    refetchInterval: (query) =>
      query.state.data?.runs.some((r) => r.status === "waiting" || r.status === "running")
        ? 10_000
        : false,
  });
}

const stepName = (graph: WfGraph | null, id: string) => {
  const n = graph?.nodes.find((x) => x.id === id);
  return stepDisplayName(n);
};

function runOutcome(r: AppRun): string {
  if (r.status === "running" || r.status === "waiting") return "In progress";
  if (r.status === "failed") return "Failed";
  const last = r.history.at(-1);
  return last?.note === "Ended." ? stepName(r.graph, last.node) : "Done";
}

/** A new workflow run, started like a new desk conversation. */
function DeskWorkflowStart({
  workflowId,
  onStarted,
}: {
  workflowId: string;
  onStarted: (runId: string) => void;
}) {
  const qc = useQueryClient();
  const app = useWorkflowApp(workflowId);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const v = app.data;
  async function start() {
    if (text.trim().length < 5) return;
    setBusy(true);
    try {
      const { runId } = await startOrgWorkflowRun({ data: { workflowId, need: text.trim() } });
      await qc.invalidateQueries({ queryKey: ["workflow_app", workflowId] });
      onStarted(runId);
    } catch (e) {
      toast.error(errorToastMessage(e, "Could not start"));
    } finally {
      setBusy(false);
    }
  }
  if (app.error)
    return (
      <section className="panel p-6 text-sm text-muted-foreground">
        {app.error instanceof Error ? app.error.message : "This workflow is not available."}
      </section>
    );
  if (!v) return <section className="panel p-6 text-sm text-muted-foreground">Loading…</section>;
  const canStart = v.canStart && v.ready && v.workflow.trigger === "manual";
  return (
    <section className="panel flex flex-col items-center justify-center gap-4 p-8 text-center">
      <Workflow className="size-8 text-primary" aria-hidden />
      <div>
        <h2 className="text-lg font-semibold">{v.workflow.name}</h2>
        <p className="mt-1 max-w-xl text-sm text-muted-foreground">{v.workflow.description}</p>
      </div>
      {!v.ready ? (
        <p className="text-sm text-destructive">
          {v.items
            .filter((i) => !i.ok)
            .map((i) => i.label)
            .join(" · ")}
        </p>
      ) : null}
      {canStart ? (
        <Composer
          value={text}
          onChange={setText}
          busy={busy}
          onSend={start}
          placeholder="Who do you need? e.g. Two AI engineers in Chennai, hybrid, by March"
        />
      ) : null}
    </section>
  );
}

/** One workflow run, shown like a desk conversation with its journey alongside. */
function DeskWorkflowRun({ workflowId, runId }: { workflowId: string; runId: string }) {
  const qc = useQueryClient();
  const navigateDesk = useNavigate({ from: "/desk" });
  const { canApprove, roles, isAdmin } = useRoles();
  const app = useWorkflowApp(workflowId);
  const v = app.data;
  const r = v?.runs.find((x) => x.id === runId);
  const reqId = r?.requisition?.id;
  const reqFull = useQuery({
    queryKey: ["requisition", reqId],
    queryFn: () => getRequisition({ data: { id: reqId! } }),
    enabled: !!reqId,
    refetchInterval: 15_000,
  });
  // Same query the request cards use: open questions and approvals from agents.
  const openTasks = useQuery({
    queryKey: ["workflow_run_tasks", runId],
    queryFn: () => listWorkflowRunTasks({ data: { workflowRunId: runId } }),
    refetchInterval: 15_000,
  });
  const agentAsking = (openTasks.data?.length ?? 0) > 0;
  const runLive = r?.status === "running" || r?.status === "waiting";
  const activity = useQuery({
    queryKey: ["workflow_run_activity", runId],
    queryFn: () => getWorkflowRunActivity({ data: { workflowRunId: runId } }),
    enabled: runLive,
    refetchInterval: runLive ? 5_000 : false,
  });
  if (!v) return <section className="panel p-6 text-sm text-muted-foreground">Loading…</section>;
  if (!r)
    return <section className="panel p-6 text-sm text-muted-foreground">Run not found.</section>;
  const graph = r.graph ?? v.workflow.graph;
  const kind = (id: string) => graph.nodes.find((n) => n.id === id)?.kind;
  // One update per step, in plain words; checks and the start are left out.
  const updates: { node: string; at: string; text: string }[] = [];
  for (const h of r.history) {
    const k = kind(h.node);
    if (k !== "agent" && k !== "wait" && k !== "report" && k !== "end") continue;
    const text =
      h.note === "Agent started." ||
      h.note === "Linked to its role." ||
      h.note.startsWith("Joined the run")
        ? "Working on it."
        : h.note === "Agent done."
          ? "Done."
          : h.note === "Ended."
            ? "This workflow has ended."
            : h.note.startsWith("Waiting for")
              ? "Waiting for the approvals."
              : h.note.endsWith(" happened.")
                ? "Approved — moving on."
                : h.note;
    const prev = updates.at(-1);
    if (prev && prev.node === h.node) prev.text = text;
    else updates.push({ node: h.node, at: h.at, text });
  }
  // What people did on the requisition since the run began, as thread messages.
  const trail = (
    Array.isArray((reqFull.data as Record<string, unknown> | null)?.["approval_trail"])
      ? ((reqFull.data as Record<string, unknown>)["approval_trail"] as {
          at?: string;
          to?: string;
          from?: string;
          actor?: string;
          decision?: string;
          by?: string;
          comment?: string | null;
        }[])
      : []
  ).filter((t) => t.at && t.at >= r.createdAt);
  const WHO: Record<string, string> = {
    pending_dh: "Department head",
    pending_hr: "HR head",
    pending_cbo: "CBO",
  };
  const trailText = (t: (typeof trail)[number]) => {
    const by = t.actor ? ` (${t.actor})` : "";
    const note = t.comment ? ` — “${t.comment}”` : "";
    if (t.decision === "edited")
      return t.by === "creator"
        ? `Corrected by the person who raised it${by}${note}`
        : `Corrected by ${WHO[t.from ?? ""] ?? "a person"}${by}${note}`;
    if (t.decision === "reopened") return `Reopened with changes${by}${note}`;
    if (t.to === "rejected")
      return `Declined by the ${WHO[t.from ?? ""] ?? "approver"}${by}${note}`;
    if (t.to === "draft") return `Sent back by the ${WHO[t.from ?? ""] ?? "approver"}${by}${note}`;
    // Name the approver by where it came from: at one level the department head approves.
    if (t.to === "approved") return `Approved by the ${WHO[t.from ?? ""] ?? "CBO"}${by}${note}`;
    if (t.from === "draft") return `Submitted for approval${by}${note}`;
    if (t.from === "rejected" || t.from === "on_hold")
      return `Corrected and resubmitted${by}${note}`;
    return `Approved by the ${WHO[t.from ?? ""] ?? "approver"}${by}${note}`;
  };
  const reqStatus = r.requisition?.status;
  const returned =
    r.status === "waiting" &&
    !!r.requisition &&
    (reqStatus === "rejected" || reqStatus === "draft" || reqStatus === "on_hold");
  // Just sent back or reopened: the agent is being handed it — no resubmit race.
  const last = trail.at(-1);
  const handingOff =
    !!last &&
    (last.decision === "sent_back" || last.decision === "reopened") &&
    Date.now() - new Date(last.at ?? 0).getTime() < 2 * 60_000;
  const agentFixing = returned && (!!r.requisition?.agentBusy || handingOff);
  const canFix =
    returned &&
    !agentFixing &&
    !agentAsking &&
    (isAdmin || roles.includes("hr_head") || roles.includes("president_cbo") || !!v.canStart);
  // A requisition waiting for an approval this person can give is answered
  // here, in the thread, like every other desk decision.
  const reqPending =
    r.status === "waiting" && r.requisition && REQ_NEXT[r.requisition.status]
      ? r.requisition
      : null;
  const reqApprovable =
    !!reqPending && canApprove(reqPending.status) && !agentAsking && !r.requisition?.agentBusy;
  const needsYou =
    agentAsking ||
    r.waitingOn?.kind === "person" ||
    r.waitingOn?.kind === "stopped" ||
    reqApprovable ||
    canFix;
  const waitWords = agentAsking
    ? "An agent needs your decision below before this can move on."
    : agentFixing
      ? `The requisition agent is applying the change to ${r.requisition!.code} and will resubmit it.`
      : returned
        ? `${r.requisition!.code} was sent back — waiting for it to be corrected and resubmitted.`
        : reqPending
          ? `Waiting for the ${REQ_NEXT[reqPending.status]!.who} to approve ${reqPending.code}.`
          : r.waitingOn?.text.replace(/^Waiting for (.+?) (\(until .*\))?$/, "Waiting — $1.");
  // Inside the requisition step: the approval chain this round, send-backs and
  // the agent's open question — the journey mirrors the thread.
  const substeps: JourneySubstep[] = [];
  if (r.requisition && r.status === "waiting" && kind(r.currentNode ?? "") === "wait") {
    const st = r.requisition.status;
    const backs = trail.filter(
      (t) => t.decision === "sent_back" || t.decision === "reopened" || t.to === "rejected",
    );
    const lastBack = backs.at(-1);
    const fixing = st === "draft" || st === "rejected" || st === "on_hold";
    if (backs.length)
      substeps.push({
        label: `Returned for changes ${backs.length === 1 ? "once" : `${backs.length} times`}`,
        state: fixing ? "back" : "done",
        ...(lastBack?.comment ? { note: `Last: “${lastBack.comment}”` } : {}),
      });
    if (fixing)
      substeps.push({
        label: agentAsking
          ? "Requisition agent is asking you a question"
          : agentFixing
            ? "Requisition agent is making the change"
            : st === "rejected"
              ? "Declined — reopen with changes"
              : "Waiting to be corrected and resubmitted",
        state: "now",
      });
    const order = ["pending_dh", "pending_hr", "pending_cbo"] as const;
    const at = order.indexOf(st as (typeof order)[number]);
    for (const [i, s2] of order.entries())
      substeps.push({
        label: `${WHO[s2]} approval`,
        state: st === "approved" || (at >= 0 && i < at) ? "done" : i === at ? "now" : "todo",
      });
  }
  const showAction = () => {
    const el = document.getElementById(`wf-action-${r.id}`);
    el?.scrollIntoView({ behavior: "smooth", block: "start" });
    el?.classList.add("ring-2", "ring-primary");
    window.setTimeout(() => el?.classList.remove("ring-2", "ring-primary"), 1600);
  };
  const journeyEl = (
    <WorkflowJourney
      substeps={substeps}
      needsYou={needsYou}
      run={r.waitingOn && waitWords ? { ...r, waitingOn: { ...r.waitingOn, text: waitWords } } : r}
      graph={graph}
      onReview={showAction}
      activity={runLive ? activity.data : null}
    />
  );
  const headerEl = (
    <header className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-3">
      <h2 className="font-semibold">{v.workflow.name}</h2>
      <Badge variant="outline">{runOutcome(r)}</Badge>
      {needsYou ? <span className="inline-block size-2 rounded-full bg-amber-500" /> : null}
      {r.requisition ? (
        <Link
          to="/requisitions/$id"
          params={{ id: r.requisition.id }}
          className="ml-auto text-xs text-primary underline"
        >
          {r.requisition.code} · {r.requisition.status.replace(/_/g, " ")}
        </Link>
      ) : null}
      {v.canManage ? (
        <Button
          size="sm"
          variant="ghost"
          className={r.requisition ? "" : "ml-auto"}
          aria-label="Delete this run"
          title="Delete this run"
          onClick={async () => {
            const live = r.status === "running" || r.status === "waiting";
            if (!window.confirm(live ? "Stop and delete this run?" : "Delete this run?")) return;
            try {
              await deleteWorkflowRun({ data: { workflowRunId: r.id } });
              toast.success("Run deleted");
              await qc.invalidateQueries({ queryKey: ["workflow_app", workflowId] });
              void qc.invalidateQueries({ queryKey: ["desk_workflows"] });
              void navigateDesk({ search: { workflow: workflowId } });
            } catch (e) {
              toast.error(errorToastMessage(e, "Could not delete the run"));
            }
          }}
        >
          <Trash2 className="size-4" />
        </Button>
      ) : null}
    </header>
  );
  const extraEl = (
    <>
      {needsYou && !agentAsking ? (
        <div id={`wf-action-${r.id}`} className="rounded-lg transition-shadow">
          {canFix ? (
            <RequisitionApprovalCard
              requisition={r.requisition!}
              returned
              onDone={() => void qc.invalidateQueries({ queryKey: ["workflow_app", workflowId] })}
            />
          ) : null}
          {reqApprovable && reqPending ? (
            <RequisitionApprovalCard
              key={reqPending.status}
              requisition={reqPending}
              onDone={() => void qc.invalidateQueries({ queryKey: ["workflow_app", workflowId] })}
            />
          ) : null}
          {r.waitingOn?.kind === "stopped" ? (
            <div className="space-y-2 rounded-lg border border-amber-500/50 bg-amber-500/10 p-3 text-sm">
              <p>{r.waitingOn.text}</p>
              {v.canStart ? (
                <StoppedStepActions
                  workflowRunId={r.id}
                  invalidate={["workflow_app", workflowId]}
                />
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </>
  );
  const footerEl = (
    <>
      {needsYou ? (
        <button
          type="button"
          onClick={showAction}
          className="w-full rounded-md border border-primary/30 bg-primary/5 px-3 py-2 text-left text-sm text-primary"
        >
          {agentAsking
            ? `${openTasks.data!.length === 1 ? "1 request" : `${openTasks.data!.length} requests`} from an agent waiting for you — show`
            : r.waitingOn?.kind === "stopped"
              ? "A step stopped in this run — show"
              : canFix && r.waitingOn?.kind !== "person"
                ? "A requisition to correct and resubmit — show"
                : reqApprovable && r.waitingOn?.kind !== "person"
                  ? "1 approval waiting for you in this run — show"
                  : `${r.waitingOn?.text.replace(/^.* — /, "") ?? "Requests"} waiting for you in this run — show`}
        </button>
      ) : waitWords ? (
        <p className="px-1 text-sm text-muted-foreground">{waitWords}</p>
      ) : null}
    </>
  );
  // The run's own thread: the chat's messages, cards and ranked shortlist.
  if (r.conversationId)
    return (
      <Thread
        id={r.conversationId}
        onDeleted={() => void navigateDesk({ search: { workflow: workflowId } })}
        workflow={{ side: journeyEl, header: headerEl, extra: extraEl, footer: footerEl }}
      />
    );
  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_300px]">
      <div className="xl:order-2">
        <WorkflowJourney
          substeps={substeps}
          needsYou={needsYou}
          run={
            r.waitingOn && waitWords ? { ...r, waitingOn: { ...r.waitingOn, text: waitWords } } : r
          }
          graph={graph}
          onReview={showAction}
        />
      </div>
      <section className="panel flex h-[calc(100vh-9.5rem)] min-h-[460px] flex-col xl:order-1">
        <header className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-3">
          <h2 className="font-semibold">{v.workflow.name}</h2>
          <Badge variant="outline">{runOutcome(r)}</Badge>
          {needsYou ? <span className="inline-block size-2 rounded-full bg-amber-500" /> : null}
          {r.requisition ? (
            <Link
              to="/requisitions/$id"
              params={{ id: r.requisition.id }}
              className="ml-auto text-xs text-primary underline"
            >
              {r.requisition.code} · {r.requisition.status.replace(/_/g, " ")}
            </Link>
          ) : null}
          {v.canManage ? (
            <Button
              size="sm"
              variant="ghost"
              className={r.requisition ? "" : "ml-auto"}
              aria-label="Delete this run"
              title="Delete this run"
              onClick={async () => {
                const live = r.status === "running" || r.status === "waiting";
                if (!window.confirm(live ? "Stop and delete this run?" : "Delete this run?"))
                  return;
                try {
                  await deleteWorkflowRun({ data: { workflowRunId: r.id } });
                  toast.success("Run deleted");
                  await qc.invalidateQueries({ queryKey: ["workflow_app", workflowId] });
                  void qc.invalidateQueries({ queryKey: ["desk_workflows"] });
                  void navigateDesk({ search: { workflow: workflowId } });
                } catch (e) {
                  toast.error(errorToastMessage(e, "Could not delete the run"));
                }
              }}
            >
              <Trash2 className="size-4" />
            </Button>
          ) : null}
        </header>
        <div className="flex-1 space-y-3 overflow-y-auto p-4">
          {r.need ? <Bubble role="user" body={r.need} at={r.createdAt} /> : null}
          {updates.map((u, i) => (
            <Bubble
              key={i}
              role="agent"
              {...(kind(u.node) === "end" ? {} : { who: stepName(graph, u.node) })}
              body={u.text}
              at={u.at}
            />
          ))}
          {trail.map((t, i) => (
            <Bubble
              key={`t${i}`}
              role="agent"
              who={r.requisition!.code}
              body={trailText(t)}
              at={t.at}
            />
          ))}
          {reqId ? (
            <WorkflowCandidates requisitionId={reqId} ended={r.status !== "waiting"} />
          ) : null}
          {r.error ? <p className="text-xs text-destructive">{r.error}</p> : null}
          {needsYou && !agentAsking ? (
            <div id={`wf-action-${r.id}`} className="rounded-lg transition-shadow">
              {canFix ? (
                <RequisitionApprovalCard
                  requisition={r.requisition!}
                  returned
                  onDone={() =>
                    void qc.invalidateQueries({ queryKey: ["workflow_app", workflowId] })
                  }
                />
              ) : null}
              {reqApprovable && reqPending ? (
                <RequisitionApprovalCard
                  key={reqPending.status}
                  requisition={reqPending}
                  onDone={() =>
                    void qc.invalidateQueries({ queryKey: ["workflow_app", workflowId] })
                  }
                />
              ) : null}
              {r.waitingOn?.kind === "stopped" ? (
                <div className="space-y-2 rounded-lg border border-amber-500/50 bg-amber-500/10 p-3 text-sm">
                  <p>{r.waitingOn.text}</p>
                  {v.canStart ? (
                    <StoppedStepActions
                      workflowRunId={r.id}
                      invalidate={["workflow_app", workflowId]}
                    />
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}
          {/* Questions from agents on this run or its requisition, whatever the run waits on. */}
          {r.status === "waiting" && agentAsking ? (
            <div id={`wf-action-${r.id}`}>
              <WorkflowRunRequests
                workflowRunId={r.id}
                onDecided={() =>
                  void qc.invalidateQueries({ queryKey: ["workflow_app", workflowId] })
                }
              />
            </div>
          ) : null}
        </div>
        <footer className="space-y-2 border-t border-border p-3">
          {needsYou ? (
            <button
              type="button"
              onClick={showAction}
              className="w-full rounded-md border border-primary/30 bg-primary/5 px-3 py-2 text-left text-sm text-primary"
            >
              {agentAsking
                ? `${openTasks.data!.length === 1 ? "1 request" : `${openTasks.data!.length} requests`} from an agent waiting for you — show`
                : r.waitingOn?.kind === "stopped"
                  ? "A step stopped in this run — show"
                  : canFix && r.waitingOn?.kind !== "person"
                    ? "A requisition to correct and resubmit — show"
                    : reqApprovable && r.waitingOn?.kind !== "person"
                      ? "1 approval waiting for you in this run — show"
                      : `${r.waitingOn?.text.replace(/^.* — /, "") ?? "Requests"} waiting for you in this run — show`}
            </button>
          ) : waitWords ? (
            <p className="px-1 text-sm text-muted-foreground">{waitWords}</p>
          ) : null}
        </footer>
      </section>
    </div>
  );
}

const REQ_NEXT: Record<string, { next: "pending_hr" | "pending_cbo" | "approved"; who: string }> = {
  pending_dh: { next: "pending_hr", who: "Department head" },
  pending_hr: { next: "pending_cbo", who: "HR head" },
  pending_cbo: { next: "approved", who: "CBO" },
};

/** A requisition approval answered in the thread; the server checks the role and writes the trail. */
function RequisitionApprovalCard({
  requisition,
  onDone,
  returned = false,
}: {
  requisition: { id: string; code: string; status: string };
  onDone: () => void;
  returned?: boolean;
}) {
  const qc = useQueryClient();
  const step = REQ_NEXT[requisition.status] ?? { next: "approved" as const, who: "" };
  const full = useQuery({
    queryKey: ["requisition", requisition.id],
    queryFn: () => getRequisition({ data: { id: requisition.id } }),
  });
  const q = (full.data ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (v == null ? "" : String(v));
  const arr = (v: unknown) => (Array.isArray(v) ? v.map(String).filter(Boolean) : []);
  const money = (v: unknown) =>
    v == null || v === "" ? "" : Number(v).toLocaleString("en-IN", { maximumFractionDigits: 0 });
  const facts: [string, string][] = (
    [
      ["Role", str(q["title"])],
      ["Type", str(q["req_type"]).replace(/_/g, " ")],
      ["Openings", str(q["openings"])],
      ["Location", [str(q["location"]), str(q["work_mode"])].filter(Boolean).join(" · ")],
      [
        "Experience",
        str(q["experience_min"]) === ""
          ? "—"
          : yearBandLabel(
              Number(q["experience_min"]) || 0,
              Number(q["experience_max"]) || 0,
              "yrs",
            ),
      ],
      [
        "CTC band",
        payHidden(q)
          ? PAY_HIDDEN_NOTE
          : q["ctc_band_min"] || q["ctc_band_max"]
            ? `${money(q["ctc_band_min"])} – ${money(q["ctc_band_max"])} ${str(q["pay_currency"]) || "INR"}${q["pay_basis"] ? ` · ${str(q["pay_basis"])}` : ""}`
            : "",
      ],
      ["Hiring manager", str(q["hiring_manager"])],
      ["Needed by", q["needed_by"] ? new Date(String(q["needed_by"])).toLocaleDateString() : ""],
      ["Must-have skills", arr(q["must_have_skills"]).join(", ")],
      ["Good to have", arr(q["good_to_have_skills"]).join(", ")],
      ["Responsibilities", str(q["responsibilities"])],
    ] as [string, string][]
  ).filter(([, v]) => v && v !== "–  yrs");
  const trail = (Array.isArray(q["approval_trail"]) ? q["approval_trail"] : []) as {
    actor?: string;
    comment?: string | null;
  }[];
  const notes = trail.filter((t) => t.comment);
  const [mode, setMode] = useState<"view" | "edit" | "changes" | "reopen">("view");
  const [comment, setComment] = useState("");
  const [f, setF] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  function startEdit() {
    setF({
      title: str(q["title"]),
      openings: str(q["openings"]),
      location: str(q["location"]),
      workMode: str(q["work_mode"]),
      experienceMin: str(q["experience_min"]),
      experienceMax: str(q["experience_max"]),
      ctcBandMin: q["ctc_band_min"] == null ? "" : String(Number(q["ctc_band_min"])),
      ctcBandMax: q["ctc_band_max"] == null ? "" : String(Number(q["ctc_band_max"])),
      mustHaveSkills: arr(q["must_have_skills"]).join(", "),
      goodToHaveSkills: arr(q["good_to_have_skills"]).join(", "),
      responsibilities: str(q["responsibilities"]),
    });
    setMode("edit");
  }
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["requisition", requisition.id] });
    onDone();
  };
  async function run<T>(fn: () => Promise<T>, ok: string | ((result: T) => string)) {
    setBusy(true);
    try {
      const result = await withStepUp(fn);
      toast.success(typeof ok === "function" ? ok(result) : ok);
      setComment("");
      setMode("view");
      refresh();
    } catch (e) {
      toast.error(errorToastMessage(e, "Could not save"));
    } finally {
      setBusy(false);
    }
  }
  const list = (v: string | undefined) =>
    (v ?? "")
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean);
  const num = (v: string | undefined) => (v && v.trim() ? Number(v) : null);
  const saveEdit = () => {
    const title = (f["title"] ?? "").trim();
    const problem = titleProblem(title);
    if (problem) {
      toast.error(problem);
      return;
    }
    // A band withheld from this person is never sent, so saving cannot blank it.
    const band = payHidden(q)
      ? {}
      : { ctcBandMin: num(f["ctcBandMin"]), ctcBandMax: num(f["ctcBandMax"]) };
    return run(
      () =>
        editRequisitionInApproval({
          data: {
            id: requisition.id,
            title,
            openings: Number(f["openings"]) || 1,
            location: f["location"] ?? "",
            ...(f["workMode"] === "onsite" ||
            f["workMode"] === "hybrid" ||
            f["workMode"] === "remote"
              ? { workMode: f["workMode"] }
              : {}),
            experienceMin: Number(f["experienceMin"]) || 0,
            experienceMax: Number(f["experienceMax"]) || 0,
            ...band,
            mustHaveSkills: list(f["mustHaveSkills"]),
            goodToHaveSkills: list(f["goodToHaveSkills"]),
            responsibilities: f["responsibilities"] ?? "",
          },
        }),
      "Requisition corrected",
    );
  };
  const field = (k: string, label: string, opts?: { type?: string; long?: boolean }) => (
    <label className="grid gap-1 text-xs">
      <span className="text-muted-foreground">{label}</span>
      {opts?.long ? (
        <Textarea
          rows={3}
          value={f[k] ?? ""}
          onChange={(e) => setF({ ...f, [k]: e.target.value })}
        />
      ) : (
        <input
          type={opts?.type ?? "text"}
          className="h-8 rounded-md border border-input bg-background px-2 text-sm"
          value={f[k] ?? ""}
          onChange={(e) => setF({ ...f, [k]: e.target.value })}
        />
      )}
    </label>
  );
  return (
    <div className="rounded-lg border border-primary/40 p-3 text-sm">
      <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-primary">
        {returned ? "Sent back" : `${step.who} approval`}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <p className="font-medium">
          {returned
            ? `Correct and resubmit ${requisition.code}`
            : `Approve requisition ${requisition.code}`}
        </p>
        <Badge className="ml-auto">Waiting for you</Badge>
      </div>
      {full.isLoading ? (
        <p className="mt-2 text-xs text-muted-foreground">Loading…</p>
      ) : mode === "edit" ? (
        <div className="mt-2 grid gap-2 rounded-md bg-muted/40 p-2 sm:grid-cols-2">
          {field("title", "Role")}
          {field("openings", "Openings", { type: "number" })}
          {field("location", "Location")}
          <label className="grid gap-1 text-xs">
            <span className="text-muted-foreground">Work mode</span>
            <select
              className="h-8 rounded-md border border-input bg-background px-2 text-sm"
              value={f["workMode"] ?? ""}
              onChange={(e) => setF({ ...f, workMode: e.target.value })}
            >
              <option value="onsite">Onsite</option>
              <option value="hybrid">Hybrid</option>
              <option value="remote">Remote</option>
            </select>
          </label>
          {field("experienceMin", "Experience from (yrs)", { type: "number" })}
          {field("experienceMax", "Experience to (yrs)", { type: "number" })}
          {payHidden(q) ? (
            <p className="text-xs text-muted-foreground sm:col-span-2">{PAY_HIDDEN_NOTE}.</p>
          ) : (
            <>
              {field("ctcBandMin", `CTC band from (${str(q["pay_currency"]) || "INR"})`, {
                type: "number",
              })}
              {field("ctcBandMax", `CTC band to (${str(q["pay_currency"]) || "INR"})`, {
                type: "number",
              })}
            </>
          )}
          <div className="sm:col-span-2">{field("mustHaveSkills", "Must-have skills")}</div>
          <div className="sm:col-span-2">{field("goodToHaveSkills", "Good to have")}</div>
          <div className="sm:col-span-2">
            {field("responsibilities", "Responsibilities", { long: true })}
          </div>
        </div>
      ) : (
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-md bg-muted/40 p-2 text-xs">
          {facts.map(([k, v]) => (
            <Fragment key={k}>
              <dt className="text-muted-foreground">{k}</dt>
              <dd className="whitespace-pre-wrap">{v}</dd>
            </Fragment>
          ))}
        </dl>
      )}
      {notes.length && mode !== "edit" ? (
        <ul className="mt-2 space-y-1 text-xs">
          {notes.map((t, i) => (
            <li key={i}>
              <span className="text-muted-foreground">{t.actor ?? "Approver"}:</span> {t.comment}
            </li>
          ))}
        </ul>
      ) : null}
      {mode !== "edit" && (!returned || mode === "reopen") ? (
        <Textarea
          className="mt-2"
          rows={2}
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          placeholder={
            mode === "changes" || mode === "reopen"
              ? "What should change? The requisition agent makes it and resubmits."
              : "Comment (optional)"
          }
        />
      ) : null}
      <div className="mt-2 flex flex-wrap gap-2">
        {mode === "edit" ? (
          <>
            <Button size="sm" disabled={busy} onClick={() => void saveEdit()}>
              Save changes
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setMode("view")}>
              Cancel
            </Button>
          </>
        ) : mode === "changes" ? (
          <>
            <Button
              size="sm"
              disabled={busy || comment.trim().length < 3}
              onClick={() =>
                void run(
                  () =>
                    sendBackRequisition({ data: { id: requisition.id, reason: comment.trim() } }),
                  "Sent back for changes",
                )
              }
            >
              Send back
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setMode("view")}>
              Cancel
            </Button>
          </>
        ) : returned && mode === "reopen" ? (
          <>
            <Button
              size="sm"
              disabled={busy || comment.trim().length < 3}
              onClick={() =>
                void run(
                  () =>
                    sendBackRequisition({
                      data: { id: requisition.id, reason: comment.trim(), reopen: true },
                    }),
                  "Reopened — the requisition agent is making the change",
                )
              }
            >
              Reopen
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setMode("view")}>
              Cancel
            </Button>
          </>
        ) : returned ? (
          <>
            {requisition.status !== "draft" ? (
              <Button size="sm" disabled={busy} onClick={() => setMode("reopen")}>
                Reopen with changes
              </Button>
            ) : null}
            <Button size="sm" variant="outline" disabled={busy} onClick={startEdit}>
              Edit
            </Button>
            <Button
              size="sm"
              disabled={busy}
              onClick={() =>
                void run(
                  () =>
                    advanceRequisition({
                      data: { id: requisition.id, status: "pending_dh", comment: null },
                    }),
                  "Resubmitted for approval",
                )
              }
            >
              Resubmit for approval
            </Button>
          </>
        ) : (
          <>
            <Button
              size="sm"
              disabled={busy}
              onClick={() =>
                void run(
                  () =>
                    advanceRequisition({
                      data: {
                        id: requisition.id,
                        status: step.next,
                        comment: comment.trim() || null,
                      },
                    }),
                  // The server decides the hop (one-level approval): say where it landed.
                  (r) =>
                    `Approved as ${step.who} — next: ${r.to === "approved" ? "done" : (REQ_NEXT[r.to]?.who ?? "")}`,
                )
              }
            >
              Approve as {step.who}
            </Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={startEdit}>
              Edit
            </Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => setMode("changes")}>
              Ask for changes
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

/**
 * The conversation list. The threads of one fan-out sit together under one
 * heading with a "Side by side" action — listed loose, a few splits made a
 * wall of near-identical titles with no way to tell which belonged together.
 */
function ThreadList({
  rows,
  current,
  onSelect,
  onSideBySide,
}: {
  rows: DeskConversationSummary[];
  current: string | undefined;
  onSelect: (id: string) => void;
  onSideBySide: (ids: string[]) => void;
}) {
  // Groups keep the position of their most recently updated thread.
  const blocks: { group: string | null; items: DeskConversationSummary[] }[] = [];
  const byGroup = new Map<string, DeskConversationSummary[]>();
  for (const r of rows) {
    if (!r.splitGroupId) {
      blocks.push({ group: null, items: [r] });
      continue;
    }
    const g = byGroup.get(r.splitGroupId);
    if (g) g.push(r);
    else {
      const items = [r];
      byGroup.set(r.splitGroupId, items);
      blocks.push({ group: r.splitGroupId, items });
    }
  }
  const row = (t: DeskConversationSummary, inGroup: boolean) => (
    <li key={t.id}>
      <button
        type="button"
        onClick={() => onSelect(t.id)}
        className={`w-full rounded-md px-3 py-2 text-left text-sm hover:bg-muted ${
          current === t.id ? "bg-muted" : ""
        } ${inGroup ? "pl-5" : ""}`}
      >
        <p className="truncate font-medium">{t.title}</p>
        <p className="truncate text-xs text-muted-foreground">
          {t.requisitionCode ?? STATUS_LABEL[t.status] ?? t.status} ·{" "}
          {new Date(t.updatedAt).toLocaleDateString()}
          {t.mine ? "" : " · team"}
        </p>
      </button>
    </li>
  );
  return (
    <ul className="space-y-1">
      {blocks.map((b) =>
        b.group && b.items.length >= 2 ? (
          <li key={b.group} className="rounded-md border border-border/70 py-1">
            <div className="flex items-center gap-1 px-3 py-1">
              <span className="flex-1 text-[0.6875rem] font-medium uppercase tracking-wide text-muted-foreground">
                {b.items.length} needs in parallel
              </span>
              <button
                type="button"
                className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[0.6875rem] text-primary hover:bg-primary/10"
                onClick={() => onSideBySide(b.items.slice(0, 3).map((i) => i.id))}
              >
                <Columns2 className="size-3" /> Side by side
              </button>
            </div>
            <ul className="space-y-0.5">{b.items.map((t) => row(t, true))}</ul>
          </li>
        ) : (
          b.items.map((t) => row(t, false))
        ),
      )}
    </ul>
  );
}

/**
 * Fan-outs whose side-by-side view this tab already opened, so Exit sticks —
 * kept for the tab's session (a reload must not snap the person back in).
 */
const AUTO_SPLIT_KEY = "desk.autoSplitShown";
function autoSplitSeen(id: string): boolean {
  try {
    return (JSON.parse(sessionStorage.getItem(AUTO_SPLIT_KEY) ?? "[]") as string[]).includes(id);
  } catch {
    return false;
  }
}
function markAutoSplitSeen(id: string) {
  try {
    const seen = JSON.parse(sessionStorage.getItem(AUTO_SPLIT_KEY) ?? "[]") as string[];
    sessionStorage.setItem(AUTO_SPLIT_KEY, JSON.stringify([...seen, id].slice(-50)));
  } catch {
    // Storage unavailable: the view simply may open again.
  }
}

const STATUS_LABEL: Record<string, string> = {
  gathering: "Gathering details",
  confirming: "Choose the role",
  active: "In progress",
  closed: "Closed",
};

/* ---------------------------------------------------------------- new */

function NewThread({ onStarted }: { onStarted: (id: string) => void }) {
  const qc = useQueryClient();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  async function start(message: string) {
    if (!message.trim()) return;
    setBusy(true);
    try {
      const { id } = await startDeskConversation({ data: { message: message.trim() } });
      qc.invalidateQueries({ queryKey: ["desk_list"] });
      onStarted(id);
    } catch (e) {
      toast.error(errorToastMessage(e, "Could not start the conversation"));
    } finally {
      setBusy(false);
    }
  }
  const reqs = useQuery(requisitionsQuery);
  const openReqs = (reqs.data ?? []).filter((r) => AGENT_READY_STATUSES.includes(r.status));
  async function fromRequisition(requisitionId: string) {
    setBusy(true);
    try {
      const { id } = await startDeskFromRequisition({ data: { requisitionId } });
      qc.invalidateQueries({ queryKey: ["desk_list"] });
      onStarted(id);
    } catch (e) {
      toast.error(errorToastMessage(e, "Could not hand the role to the agents."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel flex flex-col items-center justify-center gap-4 p-8 text-center">
      <Sparkles className="size-8 text-primary" aria-hidden />
      <div>
        <h2 className="text-lg font-semibold">Who do you need?</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Describe the role in your own words — the desk will ask for anything it still needs.
        </p>
      </div>
      <div className="flex flex-wrap justify-center gap-2">
        {EXAMPLES.map((e) => (
          <Button key={e} size="sm" variant="outline" disabled={busy} onClick={() => start(e)}>
            {e}
          </Button>
        ))}
      </div>
      <Composer value={text} onChange={setText} busy={busy} onSend={() => start(text)} />
      {openReqs.length > 0 && (
        <Select value="" onValueChange={(v) => void fromRequisition(v)} disabled={busy}>
          <SelectTrigger className="w-full max-w-md">
            <SelectValue placeholder="Or start from an existing requisition" />
          </SelectTrigger>
          <SelectContent>
            {openReqs.map((r) => (
              <SelectItem key={r.id} value={r.id}>
                {r.code} · {r.title} · {r.location}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    </section>
  );
}

function Composer({
  value,
  onChange,
  onSend,
  onAttach,
  busy,
  disabled,
  placeholder,
}: {
  value: string;
  onChange: (v: string) => void;
  onSend: () => void;
  /** Attach the person's own job description (PDF, DOCX or text). */
  onAttach?: (file: File) => void;
  busy: boolean;
  disabled?: boolean;
  placeholder?: string | undefined;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const off = busy || disabled;
  return (
    <div className="flex w-full items-end gap-2">
      <div
        className={`relative flex-1 rounded-md ${dragging ? "ring-2 ring-primary/40" : ""}`}
        onDragOver={(e) => {
          if (!onAttach || off) return;
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          setDragging(false);
          const f = e.dataTransfer.files?.[0];
          if (!onAttach || off || !f) return;
          e.preventDefault();
          onAttach(f);
        }}
      >
        <Textarea
          value={value}
          disabled={off}
          placeholder={placeholder ?? "Type a message…"}
          className={`min-h-12 w-full resize-none ${onAttach ? "pr-10" : ""}`}
          rows={2}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              onSend();
            }
          }}
        />
        {onAttach ? (
          <>
            <input
              ref={fileInput}
              type="file"
              accept=".pdf,.doc,.docx,.txt,.md"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) onAttach(f);
              }}
            />
            <button
              type="button"
              aria-label="Attach your job description"
              title="Attach your job description"
              disabled={off}
              onClick={() => fileInput.current?.click()}
              className="absolute right-2 bottom-2 rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
            >
              <Paperclip className="size-4" />
            </button>
          </>
        ) : null}
      </div>
      <Button onClick={onSend} disabled={busy || disabled || !value.trim()}>
        {busy ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
        Send
      </Button>
    </div>
  );
}

/**
 * Side-by-side supervision for 2–3 parallel hiring needs: one column per
 * thread, each an independent live view (messages, cards, composer). The
 * entrance is the fan-out made visible — the columns rise in sequence.
 *
 * All columns are fed by ONE poll (getDeskThreads) that seeds each pane's
 * cache: one poll per pane hit the server-function rate limit, and a throttled
 * pane silently froze — a reply showed in one column and not in another.
 */
function SplitDesk({ ids }: { ids: string[] }) {
  const navigate = useNavigate({ from: "/desk" });
  const qc = useQueryClient();
  const key = ids.join(",");
  const all = useQuery({
    queryKey: ["desk_split", key],
    queryFn: async () => {
      const rows = await getDeskThreads({ data: { ids } });
      for (const r of rows) if (r.view) qc.setQueryData(["desk", r.id], r.view);
      return rows;
    },
    refetchInterval: 4_000,
  });
  const [entered, setEntered] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setEntered(true), 30);
    return () => clearTimeout(t);
  }, []);
  // Deleting one track drops that one from the view; the others stay side by
  // side. Fewer than two left — back to the normal single-thread desk.
  const drop = (gone: string[]) => {
    const rest = ids.filter((x) => !gone.includes(x));
    if (rest.length >= 2) void navigate({ search: { split: rest.join(",") } });
    else void navigate({ search: rest.length ? { c: rest[0] } : {} });
  };
  // A thread deleted elsewhere (another tab, another person) leaves the view.
  const missing = (all.data ?? []).filter((r) => r.missing).map((r) => r.id);
  useEffect(() => {
    if (missing.length) drop(missing);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [missing.join(",")]);
  const views = new Map((all.data ?? []).map((r) => [r.id, r.view]));
  const waiting = [...views.values()].filter((v) => v && v.tracks.find((t) => t.self)?.needsYou);
  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <p className="flex-1 text-xs text-muted-foreground">
          {ids.length} hiring needs side by side — each column is its own thread, with its own
          questions, agents and approvals.
          {waiting.length ? (
            <span className="ml-1 font-medium text-amber-700">
              {waiting.length} waiting for you.
            </span>
          ) : null}
          {all.isError ? <span className="ml-1 text-destructive">Reconnecting…</span> : null}
        </p>
        <Button
          size="sm"
          variant="outline"
          className="gap-1"
          onClick={() => void navigate({ search: { c: ids[0] } })}
        >
          <X className="size-3.5" /> Exit side by side
        </Button>
      </div>
      <div
        className="grid gap-3"
        style={{ gridTemplateColumns: `repeat(${ids.length}, minmax(0, 1fr))` }}
      >
        {ids.map((id, i) => (
          <div
            key={id}
            className={`min-w-0 transition-all duration-500 ${
              entered ? "translate-y-0 opacity-100" : "translate-y-6 opacity-0"
            }`}
            style={{ transitionDelay: `${i * 180}ms` }}
          >
            <Thread
              id={id}
              compact
              onDeleted={(also) => drop([id, ...(also ?? [])])}
              onFocus={() => void navigate({ search: { c: id } })}
              onChangedAll={() => void qc.invalidateQueries({ queryKey: ["desk_split", key] })}
            />
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * The desk fanned a multi-need message out. The card lists the tracks as
 * they are NOW (a deleted one says so) and opens the live ones side by side.
 */
function NeedsFanoutCard({
  card,
  conv,
  inSplit,
}: {
  card: DeskCardView;
  conv: DeskConversationView;
  /** Rendered inside one of the side-by-side panes: the split is already on. */
  inSplit?: boolean | undefined;
}) {
  const navigate = useNavigate({ from: "/desk" });
  const items = (card["items"] as unknown as { id: string; title: string }[]) ?? [];
  const live = new Map(conv.tracks.map((t) => [t.id, t]));
  const liveIds = items.map((i) => i.id).filter((id) => live.has(id) || id === conv.id);
  return (
    <div className="space-y-2 rounded-lg border border-primary/30 bg-primary/5 p-3 text-sm">
      <p className="font-medium">Running {items.length} hiring needs in parallel</p>
      <ul className="space-y-1">
        {items.map((i, n) => {
          const t = live.get(i.id);
          return (
            <li key={i.id} className="flex items-center gap-2 text-xs">
              <span className={t ? "" : "text-muted-foreground line-through"}>
                {n + 1}. {t?.title ?? i.title}
              </span>
              <span className="text-muted-foreground">
                {t ? (STATUS_LABEL[t.status] ?? t.status) : "deleted"}
              </span>
            </li>
          );
        })}
      </ul>
      {!inSplit && liveIds.length >= 2 ? (
        <Button
          size="sm"
          variant="outline"
          className="gap-1"
          onClick={() => void navigate({ search: { split: liveIds.join(",") } })}
        >
          <Columns2 className="size-3.5" /> Open side by side
        </Button>
      ) : null}
    </div>
  );
}

/**
 * The one control for a fan-out: the tracks chip. In the header of any
 * thread of a split, it shows how many tracks are running and what needs
 * the person; the dropdown lists every track (open it, or all side by side).
 * In side-by-side view it carries the Focus action instead of Exit.
 */
function TracksChip({
  tracks,
  compact,
  onOpenTrack,
  onSideBySide,
}: {
  tracks: { id: string; title: string; status: string; needsYou: number; self: boolean }[];
  compact?: boolean | undefined;
  onOpenTrack: (id: string) => void;
  onSideBySide: () => void;
}) {
  const [open, setOpen] = useState(false);
  const waiting = tracks.filter((t) => !t.self && t.needsYou > 0);
  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium ${
          waiting.length
            ? "border-amber-500/60 bg-amber-500/10 text-amber-700"
            : "border-border text-muted-foreground"
        }`}
      >
        {tracks.length} tracks
        {waiting.length ? (
          <>
            <span className="inline-block size-1.5 rounded-full bg-amber-500" />
            {waiting.length} need{waiting.length === 1 ? "s" : ""} you
          </>
        ) : null}
      </button>
      {open ? (
        <div className="absolute right-0 z-20 mt-1 w-72 space-y-1 rounded-md border border-border bg-background p-2 shadow-lg">
          {tracks.map((t) => (
            <div
              key={t.id}
              className={`flex items-center gap-2 rounded-md px-2 py-1.5 text-xs ${
                t.self ? "bg-muted/60" : ""
              }`}
            >
              <span className="min-w-0 flex-1 truncate font-medium">{t.title}</span>
              <span className="shrink-0 text-muted-foreground">
                {STATUS_LABEL[t.status] ?? t.status}
              </span>
              {t.needsYou > 0 ? (
                <span className="shrink-0 font-medium text-amber-600">
                  {t.needsYou} need{t.needsYou === 1 ? "s" : ""} you
                </span>
              ) : null}
              {t.self ? (
                <span className="shrink-0 text-muted-foreground">this thread</span>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setOpen(false);
                    onOpenTrack(t.id);
                  }}
                >
                  Open
                </Button>
              )}
            </div>
          ))}
          <div className="border-t border-border pt-1">
            <Button
              size="sm"
              variant="ghost"
              className="w-full text-xs"
              onClick={() => {
                setOpen(false);
                onSideBySide();
              }}
            >
              {compact ? "Show all side by side" : "Run side by side"}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/* -------------------------------------------------------------- thread */

/** Chats deleted in the last 30 days, with Restore — shown to owners only (the server checks). */
function RecentlyDeleted({ onRestored }: { onRestored: (id: string) => void }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["desk_deleted"],
    queryFn: () => listDeletedDeskConversations(),
    refetchInterval: 60_000,
  });
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const rows = q.data ?? [];
  if (!rows.length) return null;
  async function restore(id: string) {
    setBusy(id);
    try {
      await restoreDeskConversation({ data: { id } });
      toast.success("Chat restored");
      void qc.invalidateQueries({ queryKey: ["desk_deleted"] });
      void qc.invalidateQueries({ queryKey: ["desk_list"] });
      onRestored(id);
    } catch (e) {
      toast.error(errorToastMessage(e, "Could not restore"));
    } finally {
      setBusy(null);
    }
  }
  return (
    <div className="mt-2 border-t border-border pt-2">
      <button
        type="button"
        className="flex w-full items-center gap-1.5 px-3 py-1 text-xs text-muted-foreground hover:text-foreground"
        onClick={() => setOpen(!open)}
      >
        <Trash2 className="size-3.5" /> Recently deleted ({rows.length})
      </button>
      {open ? (
        <ul className="mt-1 space-y-1">
          {rows.map((t) => (
            <li key={t.id} className="rounded-md px-3 py-2 text-xs">
              <p className="truncate font-medium">{t.title}</p>
              <p className="text-muted-foreground">
                {t.daysLeft} {t.daysLeft === 1 ? "day" : "days"} left to restore
                {t.reason ? ` · "${t.reason}"` : ""}
              </p>
              <Button
                size="sm"
                variant="outline"
                className="mt-1 h-6 gap-1 text-xs"
                disabled={busy === t.id}
                onClick={() => void restore(t.id)}
              >
                <RotateCcw className="size-3" /> Restore
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** The dustbin: what it deletes, who decided, and that it can be restored for 30 days. */
function DeleteThreadButton({
  conv,
  onDeleted,
}: {
  conv: DeskConversationView;
  onDeleted: (also?: string[]) => void;
}) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const others = conv.tracks.filter((t) => !t.self);
  const [scope, setScope] = useState<"track" | "split">("track");
  const what = conv.canDelete;
  if (!what) return null;
  const draft = what.kind === "draft";
  async function confirm() {
    setBusy(true);
    try {
      const res = await deleteDeskConversation({
        data: { id: conv.id, reason: reason.trim(), scope: others.length ? scope : "track" },
      });
      toast.success(
        res.alsoDeleted
          ? `${res.alsoDeleted + 1} tracks deleted`
          : draft
            ? `Chat and draft ${what && "code" in what ? what.code : ""} deleted`
            : "Chat deleted",
      );
      // A track that could not go (in approval, or someone else's) stays — say why.
      for (const k of res.kept) toast.warning(`${k.title} was kept: ${k.why}`);
      setOpen(false);
      void qc.invalidateQueries({ queryKey: ["desk_list"] });
      void qc.invalidateQueries({ queryKey: ["desk_deleted"] });
      const keptTitles = new Set(res.kept.map((k) => k.title));
      onDeleted(
        scope === "split" ? others.filter((t) => !keptTitles.has(t.title)).map((t) => t.id) : [],
      );
    } catch (e) {
      toast.error(errorToastMessage(e, "Could not delete"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button
        type="button"
        aria-label="Delete this chat"
        title={draft ? "Delete this chat and its draft requisition" : "Delete this chat"}
        className="rounded-md p-1.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
        onClick={() => setOpen(true)}
      >
        <Trash2 className="size-4" />
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {draft && "code" in what
                ? `Delete this chat and draft ${what.code}?`
                : "Delete this chat?"}
            </DialogTitle>
            <DialogDescription>
              {draft && "code" in what
                ? `The draft requisition ${what.code} was never approved and has no applicants; it is deleted permanently. `
                : "Nothing has been created from it yet. "}
              The chat disappears for everyone now; an owner can restore it for 30 days, then it is
              removed for good. The deletion is recorded in the audit log.
            </DialogDescription>
          </DialogHeader>
          {others.length ? (
            <fieldset className="space-y-1 rounded-md border border-border p-2 text-sm">
              <legend className="px-1 text-xs font-medium">
                This chat is one of {others.length + 1} needs started together
              </legend>
              <label className="flex items-center gap-2">
                <input
                  type="radio"
                  name="delete-scope"
                  checked={scope === "track"}
                  onChange={() => setScope("track")}
                />
                Only {conv.title}
              </label>
              <label className="flex items-start gap-2">
                <input
                  type="radio"
                  name="delete-scope"
                  className="mt-1"
                  checked={scope === "split"}
                  onChange={() => setScope("split")}
                />
                <span>
                  All {others.length + 1}: also {others.map((t) => t.title).join(", ")}
                  <span className="block text-xs text-muted-foreground">
                    A track already in approval or later is kept — you will be told which.
                  </span>
                </span>
              </label>
            </fieldset>
          ) : null}
          <div className="space-y-1">
            <label className="text-xs font-medium" htmlFor="delete-reason">
              {draft ? "Why? (required)" : "Why? (optional)"}
            </label>
            <Textarea
              id="delete-reason"
              rows={2}
              maxLength={500}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)} disabled={busy}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={busy || (draft && reason.trim().length < 3)}
              onClick={() => void confirm()}
            >
              <Trash2 className="size-4" /> Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function Thread({
  id,
  onDeleted,
  compact,
  onFocus,
  onChangedAll,
  workflow,
}: {
  id: string;
  /** This thread was deleted (with `also`: the other tracks deleted with it). */
  onDeleted: (also?: string[]) => void;
  /** Split-screen column: no journey panel, taller conversation. */
  compact?: boolean;
  /** Split-screen column: open this thread on its own. */
  onFocus?: () => void;
  /** Split-screen column: refresh every pane (the split's one poll). */
  onChangedAll?: () => void;
  /**
   * A workflow run's thread: the same messages and cards as the chat, with the
   * workflow's journey, header, step actions and footer in place of the
   * chat's (no composer — the workflow decides what runs).
   */
  workflow?: { side: ReactNode; header: ReactNode; extra: ReactNode; footer: ReactNode };
}) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["desk", id],
    queryFn: () => getDeskConversation({ data: { id } }),
    // In a split the columns are fed by the split's one poll (SplitDesk);
    // a pane polling on its own multiplied the calls into the rate limit.
    refetchInterval: compact ? false : 4_000,
    staleTime: compact ? 60_000 : 0,
  });
  const [journeyOpen, setJourneyOpen] = usePersistedFlag("desk.journeyOpen", true);
  const [text, setText] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [about, setAbout] = useState<CandidateFilterValue>("all");
  const list = useRef<HTMLDivElement>(null);
  const count = q.data?.messages.length ?? 0;
  useEffect(() => {
    // Scroll the conversation itself, never the page.
    const el = list.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [count, pending]);

  const refresh = () => {
    if (onChangedAll) onChangedAll();
    else qc.invalidateQueries({ queryKey: ["desk", id] });
    qc.invalidateQueries({ queryKey: ["desk_list"] });
  };

  // While focused on one track, the others still move: when a sibling's
  // open requests rise, say so — nobody should have to remember to look.
  const prevNeeds = useRef<Record<string, number>>({});
  useEffect(() => {
    const tracks = q.data?.tracks ?? [];
    if (!tracks.length) return;
    const prev = prevNeeds.current;
    for (const t of tracks) {
      if (t.self) continue;
      const before = prev[t.id];
      if (before !== undefined && t.needsYou > before) toast(`${t.title} is waiting for you`);
    }
    prevNeeds.current = Object.fromEntries(tracks.map((t) => [t.id, t.needsYou]));
  }, [q.data?.tracks]);

  // The fan-out made visible: when the desk splits a multi-need message into
  // parallel tracks, open them side by side — once per fan-out, and only the
  // tracks still alive (a deleted track must not come back as a column).
  const navigate = useNavigate({ from: "/desk" });
  const fanout = [...(q.data?.messages ?? [])]
    .reverse()
    .find((m) => (m.card as { type?: string } | null)?.type === "needs_fanout");
  const liveTracks = (q.data?.tracks ?? []).map((t) => t.id);
  useEffect(() => {
    if (compact || !fanout || liveTracks.length < 2 || autoSplitSeen(fanout.id)) return;
    // Only right after the fan-out: an old split reopened later is just a thread.
    if (Date.now() - new Date(fanout.at).getTime() > 10 * 60_000) return;
    markAutoSplitSeen(fanout.id);
    void navigate({ search: { split: liveTracks.slice(0, 3).join(",") } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compact, fanout?.id, liveTracks.length]);

  /** The person's own JD (a file's text or a long paste), kept word for word. */
  async function attachJd(jdText: string, fileName: string | null) {
    setPending(fileName ?? "Job description");
    try {
      await attachDeskJd({ data: { id, text: jdText, fileName } });
      refresh();
      return true;
    } catch (e) {
      toast.error(errorToastMessage(e, "Could not attach the job description"));
      return false;
    } finally {
      setPending(null);
    }
  }

  async function attachFile(file: File) {
    if (file.size > 10 * 1024 * 1024) {
      toast.error("That file is over 10 MB");
      return;
    }
    let jdText = "";
    try {
      setPending(file.name);
      jdText = (await extractResumeText(file)).trim();
    } catch (e) {
      setPending(null);
      toast.error(errorToastMessage(e, "Could not read that file"));
      return;
    }
    setPending(null);
    if (jdText.length < 200) toast.error("That file has too little text to be a job description");
    else if (jdText.length > 12_000)
      toast.error(
        "That job description is over 12,000 characters — upload it on the requisition page",
      );
    else await attachJd(jdText, file.name);
  }

  async function send() {
    const message = text.trim();
    if (!message) return;
    // A message too long for chat is a pasted job description.
    if (message.length > 2000) {
      if (message.length > 12_000) {
        toast.error("That's over 12,000 characters — upload the JD on the requisition page");
        return;
      }
      setText("");
      if (!(await attachJd(message, null))) setText(message);
      return;
    }
    setPending(message);
    setText("");
    try {
      await sendDeskMessage({
        data: {
          id,
          message,
          // A workflow thread only takes the hiring details: never about one candidate.
          ...(!workflow && about !== "all" && about !== "req" ? { about } : {}),
        },
      });
      refresh();
    } catch (e) {
      setText(message);
      toast.error(errorToastMessage(e, "Could not send"));
    } finally {
      setPending(null);
    }
  }

  // Deleted from somewhere else (another view, another tab): leave the
  // thread instead of sitting on an error. (In a split, SplitDesk does this.)
  const missing = q.error instanceof Error && /not found/i.test(q.error.message);
  useEffect(() => {
    if (missing && !compact) onDeleted();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [missing, compact]);

  if (q.isLoading || (compact && !q.data && !q.error))
    return <section className="panel p-6 text-sm text-muted-foreground">Loading…</section>;
  if (!q.data)
    return (
      <section className="panel p-6 text-sm text-muted-foreground">
        {q.error instanceof Error ? q.error.message : "Not found."}
      </section>
    );
  const d = q.data;
  const isOpenTask = (m: DeskMessageView) => {
    const t = (m.card as { taskId?: string } | null)?.taskId;
    return Boolean(t && (d.tasks[t] ?? "open") === "open");
  };
  const openTasks = d.messages.filter(isOpenTask).length;
  const superseded = supersededMessages(d);
  // Read by candidate: the filter narrows the thread to one person (or the role).
  const who = d.messageCandidates ?? {};
  const order = threadCandidates(d.messages, who);
  const aboutOf = (m: DeskMessageView) =>
    m.applicationId && who[m.applicationId] ? m.applicationId : "req";
  const filter = order.length && (about === "all" || about === "req" || who[about]) ? about : "all";
  const waiting: Record<string, number> = {};
  for (const m of d.messages)
    if (isOpenTask(m)) waiting[aboutOf(m)] = (waiting[aboutOf(m)] ?? 0) + 1;
  const inView = filter === "all" ? d.messages : d.messages.filter((m) => aboutOf(m) === filter);
  // Long threads: the latest messages, plus every request still waiting; the rest folds.
  const hidden = showAll ? 0 : Math.max(0, inView.length - RECENT_MESSAGES);
  const visible = inView.filter((m, i) => i >= hidden || isOpenTask(m));
  const folded = inView.length - visible.length;
  // The person's message (or a button they pressed — "Research … from the
  // market") is the last word and the desk has not answered yet: it is still
  // working. Shown to every viewer and every pane, not only the one that
  // clicked — research takes up to a minute and looked like nothing happened.
  const last = d.messages.at(-1);
  const deskWorking =
    !workflow &&
    !pending &&
    last?.role === "user" &&
    Date.now() - new Date(last.at).getTime() < 3 * 60_000;
  const sideJourney = !compact && (journeyOpen || !!workflow);
  return (
    <div className={sideJourney ? "grid gap-4 xl:grid-cols-[minmax(0,1fr)_300px]" : ""}>
      {/* The journey: first on small screens, a sticky column on wide ones — folds away. */}
      {sideJourney ? (
        <div className="xl:order-2">
          {workflow ? workflow.side : <JourneyPanel conv={d} onChanged={refresh} />}
        </div>
      ) : null}
      {/* The conversation: fixed height, scrolls inside, composer always visible. */}
      <section
        className={`panel flex ${
          compact ? "h-[calc(100vh-7.5rem)]" : "h-[calc(100vh-9.5rem)]"
        } min-h-[460px] flex-col xl:order-1`}
      >
        {workflow ? (
          workflow.header
        ) : (
          <header className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-3">
            <h2 className="font-semibold">{d.title}</h2>
            <Badge variant="outline">{STATUS_LABEL[d.status] ?? d.status}</Badge>
            {!compact && (d.tracks?.length ?? 0) >= 2 ? (
              <TracksChip
                tracks={d.tracks}
                onOpenTrack={(id) => void navigate({ search: { c: id } })}
                onSideBySide={() =>
                  void navigate({ search: { split: d.tracks.map((t) => t.id).join(",") } })
                }
              />
            ) : null}
            {openTasks > 0 ? (
              <span
                className="inline-block size-2 rounded-full bg-amber-500"
                title={`${openTasks} request${openTasks === 1 ? "" : "s"} waiting for you`}
              />
            ) : null}
            <DeleteThreadButton conv={d} onDeleted={onDeleted} />
            {!compact ? (
              <button
                type="button"
                aria-label={journeyOpen ? "Hide the hiring journey" : "Show the hiring journey"}
                title={journeyOpen ? "Hide the hiring journey" : "Show the hiring journey"}
                className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                onClick={() => setJourneyOpen(!journeyOpen)}
              >
                {journeyOpen ? (
                  <PanelRightClose className="size-4" />
                ) : (
                  <PanelRightOpen className="size-4" />
                )}
              </button>
            ) : null}
            {onFocus ? (
              <button
                type="button"
                aria-label="Open this thread on its own"
                title="Open this thread on its own"
                className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                onClick={onFocus}
              >
                <Maximize2 className="size-4" />
              </button>
            ) : null}
            {d.requisition ? (
              <Link
                to="/requisitions/$id"
                params={{ id: d.requisition.id }}
                className="ml-auto text-xs text-primary underline"
              >
                {d.requisition.code} · {d.requisition.status.replace(/_/g, " ")}
              </Link>
            ) : null}
          </header>
        )}
        {compact ? (
          <details className="border-b border-border px-4 py-2 text-xs">
            <summary className="cursor-pointer select-none font-medium text-muted-foreground">
              Hiring journey
            </summary>
            <div className="mt-2">
              <JourneyPanel conv={d} onChanged={refresh} />
            </div>
          </details>
        ) : null}
        {order.length ? (
          <CandidateFilter
            value={filter}
            onChange={setAbout}
            order={order}
            who={who}
            waiting={waiting}
          />
        ) : null}
        <div ref={list} className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
          {folded > 0 ? (
            <button
              type="button"
              className="w-full rounded-md border border-dashed border-border py-1.5 text-xs text-muted-foreground hover:bg-muted"
              onClick={() => setShowAll(true)}
            >
              Show {folded} earlier {folded === 1 ? "message" : "messages"}
            </button>
          ) : null}
          <GroupedMessages
            messages={visible}
            who={who}
            order={order}
            grouped={filter === "all"}
            onPick={setAbout}
            render={(m) => (
              <Message
                key={m.id}
                m={m}
                conv={d}
                onChanged={refresh}
                superseded={superseded.get(m.id) ?? null}
                compact={compact}
              />
            )}
          />
          {pending ? (
            <>
              <Bubble role="user" body={pending} />
              <p className="flex items-center gap-2 text-xs text-muted-foreground">
                <Loader2 className="size-3 animate-spin" /> The desk is thinking…
              </p>
            </>
          ) : deskWorking ? (
            <p className="flex items-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="size-3 animate-spin" /> The desk is working on it — research can
              take up to a minute…
            </p>
          ) : null}
          {workflow?.extra}
        </div>
        <footer className="border-t border-border p-3">
          {/* Requests can be posted while other agents keep writing; never let
              one scroll out of sight unnoticed. */}
          {openTasks > 0 && !workflow ? (
            <button
              type="button"
              className="mb-2 w-full rounded-md border border-primary/40 bg-primary/5 px-3 py-1.5 text-left text-xs font-medium text-primary"
              onClick={() =>
                list.current
                  ?.querySelector("[data-open-task]")
                  ?.scrollIntoView({ block: "center", behavior: "smooth" })
              }
            >
              {openTasks} request{openTasks === 1 ? "" : "s"} waiting for you in this conversation —
              show
            </button>
          ) : null}
          {workflow && d.status !== "gathering" ? (
            // A workflow run's thread takes messages only while it gathers the
            // hiring details — but the agents take the same inputs as in the desk.
            <>
              {workflow.footer}
              <AgentInputs
                requisition={d.requisition}
                jdOpen={d.progress.stages.find((x) => x.key === "jd")?.state !== "done"}
                busy={pending !== null}
                onAttachJd={(f) => void attachFile(f)}
              />
            </>
          ) : (
            <>
              {!workflow && filter !== "all" && filter !== "req" && who[filter] ? (
                <AboutChip
                  name={who[filter]!.name}
                  hue={order.indexOf(filter)}
                  onClear={() => setAbout("all")}
                />
              ) : null}
              <Composer
                value={text}
                onChange={setText}
                onSend={send}
                onAttach={(f: File) => void attachFile(f)}
                busy={pending !== null}
                placeholder={
                  d.status === "closed"
                    ? "This role is closed — you can still ask about it"
                    : undefined
                }
              />
            </>
          )}
        </footer>
      </section>
    </div>
  );
}

/** The person's own JD in the thread: a compact file chip; its text opens in place. */
/**
 * What a person can hand the agents in a workflow thread, as in the desk: their
 * own JD for the JD agent, CVs for the Intake & matching agent (once approved).
 */
function AgentInputs({
  requisition,
  jdOpen,
  busy,
  onAttachJd,
}: {
  requisition: { id: string; status: string } | null;
  /** No approved JD yet — after that, a new JD is a new version on the requisition page. */
  jdOpen: boolean;
  busy: boolean;
  onAttachJd: (file: File) => void;
}) {
  const jdInput = useRef<HTMLInputElement>(null);
  return (
    <div className="mt-2 flex flex-wrap items-start gap-2">
      <input
        ref={jdInput}
        type="file"
        accept=".pdf,.docx,.txt,.md"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) onAttachJd(f);
        }}
      />
      {jdOpen ? (
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => jdInput.current?.click()}
        >
          <Paperclip className="size-4" /> Attach your JD
        </Button>
      ) : null}
      {requisition?.status === "approved" ? (
        <CvUpload
          label="Upload CVs"
          requisitionId={requisition.id}
          destination="this requisition"
        />
      ) : null}
    </div>
  );
}

function AttachedJd({ body, fileName }: { body: string; fileName: string | null }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex justify-end">
      <div className="w-full max-w-[80%] rounded-lg border border-border bg-background text-sm">
        <button
          type="button"
          onClick={() => setOpen(!open)}
          className="flex w-full items-center gap-2 px-3 py-2 text-left"
          aria-expanded={open}
        >
          <Paperclip className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 flex-1 truncate font-medium">
            {fileName ?? "Job description"}
          </span>
          <span className="shrink-0 text-xs text-primary">{open ? "Hide" : "View"}</span>
        </button>
        {open ? (
          <div className="max-h-80 overflow-y-auto border-t border-border px-3 py-2 text-[0.8125rem] leading-relaxed whitespace-pre-wrap">
            {body}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** A message's time in the viewer's zone: "16:45" today, else "Fri 11 Dec, 16:45". */
function msgWhen(at: string): string {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return "";
  const time = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  if (d.toDateString() === new Date().toDateString()) return `Today, ${time}`;
  const day = d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
  return `${day}, ${time}`;
}

function Bubble({
  role,
  body,
  who,
  report,
  at,
}: {
  role: DeskMessageView["role"];
  body: string;
  who?: string;
  /** When it was said (ISO); shown under the bubble. */
  at?: string | null | undefined;
  /** An agent's report: one line until opened. */
  report?: boolean;
}) {
  const mine = role === "user";
  const [expanded, setExpanded] = useState(false);
  const line = report ? reportLine(body) : "";
  const { head, folded } =
    report && line && line !== body.trim() ? { head: line, folded: true } : foldText(body);
  return (
    <div className={`flex gap-2 ${mine ? "justify-end" : ""}`}>
      {!mine ? (
        <span className="mt-1 flex size-7 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
          <Bot className="size-4" aria-hidden />
        </span>
      ) : null}
      <div
        className={`max-w-[80%] rounded-lg px-3 py-2 text-sm ${mine ? "bg-primary text-primary-foreground" : "bg-muted"}`}
      >
        {who ? <p className="mb-0.5 text-[0.6875rem] font-medium opacity-70">{who}</p> : null}
        <AgentMarkdown text={folded && !expanded ? head : body} />
        {folded ? (
          <button
            type="button"
            className="mt-1 text-xs font-medium text-primary underline"
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? "Show less" : "Show more"}
          </button>
        ) : null}
        {at ? (
          <time
            dateTime={at}
            title={new Date(at).toLocaleString()}
            className={`mt-1 block text-[0.6875rem] tabular-nums opacity-60 ${mine ? "text-right" : ""}`}
          >
            {msgWhen(at)}
          </time>
        ) : null}
      </div>
      {mine ? (
        <span className="mt-1 flex size-7 shrink-0 items-center justify-center rounded-full bg-muted">
          <UserRound className="size-4" aria-hidden />
        </span>
      ) : null}
    </div>
  );
}

function Message({
  m,
  conv,
  onChanged,
  superseded,
  compact,
}: {
  m: DeskMessageView;
  conv: DeskConversationView;
  onChanged: () => void;
  /** Why this message's card no longer applies (it is folded), or null. */
  superseded?: string | null;
  /** Rendered inside a side-by-side pane: cards drop actions that manage the view. */
  compact?: boolean | undefined;
}) {
  const [reopen, setReopen] = useState(false);
  if (superseded && !reopen)
    return (
      <p className="ml-9 text-xs text-muted-foreground">
        {superseded}{" "}
        <button type="button" className="underline" onClick={() => setReopen(true)}>
          Show it
        </button>
      </p>
    );
  const who =
    m.role === "agent"
      ? (AGENT_LABEL[m.agentType ?? ""] ?? "Agent")
      : m.role === "desk"
        ? "Hiring desk"
        : undefined;
  // A decision card's own title says what is decided: no generic line above it.
  const isTask = m.card?.type === "task";
  return (
    <div className="space-y-2">
      {m.card?.type === "own_jd" ? (
        <AttachedJd body={m.body} fileName={(m.card["fileName"] as string | null) ?? null} />
      ) : m.body && !isTask ? (
        <Bubble
          role={m.role}
          body={m.body}
          {...(who ? { who } : {})}
          report={m.role === "agent" && !m.card}
          at={m.at}
        />
      ) : null}
      {isTask && who ? (
        <p className="ml-9 text-[11px] font-medium text-muted-foreground">{who}</p>
      ) : null}
      {m.card ? (
        <div className="ml-9 space-y-2">
          <Card card={m.card} conv={conv} onChanged={onChanged} compact={compact} />
          {m.card.type !== "reasoning" && m.card["why"] ? (
            <Thinking why={m.card["why"] as Why} />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/* --------------------------------------------------------------- cards */

function Card({
  card,
  conv,
  onChanged,
  compact,
}: {
  card: DeskCardView;
  conv: DeskConversationView;
  onChanged: () => void;
  /** Inside a side-by-side pane: no view-managing actions on cards. */
  compact?: boolean | undefined;
}) {
  if (card.type === "similar_roles")
    return <SimilarRolesCard card={card} conv={conv} onChanged={onChanged} />;
  if (card.type === "needs_fanout")
    return <NeedsFanoutCard card={card} conv={conv} inSplit={compact} />;
  if (card.type === "hiring_manager_options")
    return <HiringManagerOptionsCard card={card} conv={conv} onChanged={onChanged} />;
  if (card.type === "ranked_candidates")
    return <RankedCard card={card} conv={conv} onChanged={onChanged} />;
  if (card.type === "pool_matches")
    return <PoolMatchesCard card={card} conv={conv} onChanged={onChanged} />;
  if (card.type === "task") return <TaskCard card={card} conv={conv} onChanged={onChanged} />;
  if (card.type === "screening_result")
    return (
      <ScreeningResultSummary
        runId={String(card["runId"])}
        applicationId={String(card["applicationId"])}
      />
    );
  if (card.type === "reasoning")
    return <Thinking why={card as unknown as Why} conv={conv} onChanged={onChanged} />;
  if (card.type === "jd") return <JdCard card={card} />;
  if (card.type === "interview_plan")
    return (
      <InterviewPlanThreadCard
        requisitionId={String(card["requisitionId"])}
        conv={conv}
        onChanged={onChanged}
      />
    );
  if (card.type === "next_steps")
    return <NextStepsCard card={card} conv={conv} onChanged={onChanged} />;
  if (card.type === "rescore") return <RescoreCard card={card} conv={conv} onChanged={onChanged} />;
  if (card.type === "own_jd") return null; // shown as the attachment itself (AttachedJd)
  if (card.type === "proposal")
    return <ProposalCard card={card} conv={conv} onChanged={onChanged} />;
  if (card.type === "close_role")
    return <CloseRoleCard card={card} conv={conv} onChanged={onChanged} />;
  if (card.type === "role_ended")
    return (
      <Button asChild size="sm" variant="outline">
        <Link to="/desk" search={{}}>
          Start a new hiring need
        </Link>
      </Button>
    );
  if (card.type === "bring_candidates")
    return <BringCandidatesCard conv={conv} onChanged={onChanged} />;
  if (card.type === "run_failed")
    return <RetryButton conv={conv} runId={String(card["runId"])} onChanged={onChanged} />;
  if (card.type === "requisition")
    return (
      <Link
        to="/requisitions/$id"
        params={{ id: String(card["requisitionId"]) }}
        className="inline-block rounded-md border border-border px-3 py-2 text-sm text-primary hover:bg-muted"
      >
        Open {String(card["code"])}
      </Link>
    );
  return null;
}

type SimilarItem = {
  requisitionId: string;
  code: string;
  title: string;
  location: string;
  status: string;
  openings: number;
  jdApproved: boolean;
  usable: boolean;
};

function SimilarRolesCard({
  card,
  conv,
  onChanged,
}: {
  card: DeskCardView;
  conv: DeskConversationView;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const items = (card["items"] as unknown as SimilarItem[]) ?? [];
  const open = conv.status === "confirming";
  async function choose(
    choice:
      { kind: "existing"; requisitionId: string } | { kind: "new"; reuseJdFrom?: string | null },
  ) {
    setBusy(true);
    try {
      await chooseDeskRole({ data: { id: conv.id, choice } });
      onChanged();
    } catch (e) {
      toast.error(errorToastMessage(e, "Could not continue"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-2 rounded-lg border border-border p-3">
      {items.map((r) => (
        <div
          key={r.requisitionId}
          className="flex flex-wrap items-center gap-2 rounded-md bg-muted/40 p-2 text-sm"
        >
          <div className="min-w-0 flex-1">
            <p className="font-medium">
              {r.code} · {r.title}
            </p>
            <p className="text-xs text-muted-foreground">
              {r.location || "—"} · {r.openings} {r.openings === 1 ? "opening" : "openings"} ·{" "}
              {r.status.replace(/_/g, " ")}
              {r.jdApproved ? " · JD approved" : ""}
            </p>
          </div>
          {open && r.usable ? (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => choose({ kind: "existing", requisitionId: r.requisitionId })}
            >
              Use this role
            </Button>
          ) : null}
          {open && r.jdApproved ? (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => choose({ kind: "new", reuseJdFrom: r.requisitionId })}
            >
              New role, reuse this JD
            </Button>
          ) : null}
        </div>
      ))}
      {open ? (
        <Button size="sm" disabled={busy} onClick={() => choose({ kind: "new" })}>
          {busy ? <Loader2 className="size-4 animate-spin" /> : null}
          Create a new role
        </Button>
      ) : (
        <p className="text-xs text-muted-foreground">Role settled.</p>
      )}
    </div>
  );
}

type RankedItem = {
  rank: number;
  applicationId: string;
  name: string;
  score: number | null;
  recommendation: string | null;
  stage: string;
  experienceYears: number;
  location: string | null;
  matched: string[];
  missing: string[];
  risks: number;
};

type PoolPickView = {
  candidateId: string;
  name: string;
  experienceYears: number;
  location: string | null;
  why: string;
  inBand: boolean;
};

/** People from a pool search: pick who joins the pipeline; they're scored and ranked next. */
function PoolMatchesCard({
  card,
  conv,
  onChanged,
}: {
  card: DeskCardView;
  conv: DeskConversationView;
  onChanged: () => void;
}) {
  const items = (card["items"] as unknown as PoolPickView[]) ?? [];
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const toggle = (id: string, on: boolean) =>
    setPicked((p) => (on ? [...p, id] : p.filter((x) => x !== id)));
  async function add(ids: string[]) {
    setBusy(true);
    try {
      const r = await addDeskPoolCandidates({ data: { id: conv.id, candidateIds: ids } });
      toast.success(`${r.added} ${r.added === 1 ? "candidate" : "candidates"} added and scored`);
      setPicked([]);
      setDone(true);
      onChanged();
    } catch (e) {
      toast.error(errorToastMessage(e, "Could not add the candidates"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <table className="w-full text-sm">
        <thead className="text-left text-xs text-muted-foreground">
          <tr className="border-b border-border">
            <th className="w-8 px-2 py-2" />
            <th className="px-2 py-2 font-medium">#</th>
            <th className="px-2 py-2 font-medium">Candidate</th>
            <th className="px-2 py-2 font-medium">Why they match</th>
          </tr>
        </thead>
        <tbody>
          {items.map((r, i) => (
            <tr key={r.candidateId} className="border-b border-border/60 align-top">
              <td className="px-2 py-2">
                <Checkbox
                  checked={picked.includes(r.candidateId)}
                  disabled={done}
                  onCheckedChange={(v) => toggle(r.candidateId, Boolean(v))}
                  aria-label={`Select ${r.name}`}
                />
              </td>
              <td className="num px-2 py-2 text-muted-foreground">{i + 1}</td>
              <td className="px-2 py-2">
                <p className="font-medium">{r.name}</p>
                <p className="text-xs text-muted-foreground">
                  {r.experienceYears} yrs{r.location ? ` · ${r.location}` : ""}
                  {r.inBand ? "" : " · outside the experience band"}
                </p>
              </td>
              <td className="px-2 py-2 text-xs">{r.why}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {done ? null : (
        <div className="flex flex-wrap gap-2 border-t border-border p-2">
          <Button size="sm" disabled={busy || !picked.length} onClick={() => add(picked)}>
            {busy ? "Adding and scoring…" : `Add selected (${picked.length})`}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => add(items.map((i) => i.candidateId))}
          >
            Add all {items.length}
          </Button>
        </div>
      )}
    </div>
  );
}

function RankedCard({
  card,
  conv,
  onChanged,
}: {
  card: DeskCardView;
  conv: DeskConversationView;
  onChanged: () => void;
}) {
  const items = (card["items"] as unknown as RankedItem[]) ?? [];
  const [picked, setPicked] = useState<string[]>([]);
  const [openWhy, setOpenWhy] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const toggle = (id: string, on: boolean) =>
    setPicked((p) => (on ? [...p, id] : p.filter((x) => x !== id)));
  const screenable = items.filter((i) => SCREENABLE.has(conv.stages[i.applicationId] ?? i.stage));
  async function screen(ids: string[]) {
    setBusy(true);
    try {
      const r = await screenDeskCandidates({ data: { id: conv.id, applicationIds: ids } });
      toast.success(`Screening ${r.screening} ${r.screening === 1 ? "candidate" : "candidates"}`);
      setPicked([]);
      onChanged();
    } catch (e) {
      toast.error(errorToastMessage(e, "Could not start screening"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <table className="w-full text-sm">
        <thead className="text-left text-xs text-muted-foreground">
          <tr className="border-b border-border">
            <th className="w-8 px-2 py-2" />
            <th className="px-2 py-2 font-medium">#</th>
            <th className="px-2 py-2 font-medium">Candidate</th>
            <th className="px-2 py-2 text-right font-medium">Score</th>
            <th className="px-2 py-2 font-medium">Fit</th>
            <th className="px-2 py-2 font-medium">Strengths / gaps</th>
          </tr>
        </thead>
        <tbody>
          {items.map((snap) => {
            // The list is a snapshot from when it was posted; score, fit and stage are live.
            const live = conv.reasoning[snap.applicationId];
            const r = {
              ...snap,
              score: live?.overall ?? snap.score,
              recommendation: live?.recommendation ?? snap.recommendation,
              matched: live?.matched ?? snap.matched,
              missing: live?.missing ?? snap.missing,
              risks: live ? live.risks.length : snap.risks,
              stage: conv.stages[snap.applicationId] ?? snap.stage,
            };
            return (
              <Fragment key={r.applicationId}>
                <tr className="border-b border-border/60 align-top">
                  <td className="px-2 py-2">
                    {SCREENABLE.has(r.stage) && conv.kind !== "workflow" ? (
                      <Checkbox
                        checked={picked.includes(r.applicationId)}
                        onCheckedChange={(v) => toggle(r.applicationId, Boolean(v))}
                        aria-label={`Select ${r.name}`}
                      />
                    ) : null}
                  </td>
                  <td className="num px-2 py-2 text-muted-foreground">{r.rank}</td>
                  <td className="px-2 py-2">
                    <p className="font-medium">{r.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {metaLine([
                        `${r.experienceYears} yrs`,
                        r.location,
                        r.stage.replace(/_/g, " "),
                      ])}
                    </p>
                  </td>
                  <td className="num px-2 py-2 text-right font-semibold">{r.score ?? "—"}</td>
                  <td className="px-2 py-2">
                    {r.recommendation ? <Badge variant="outline">{r.recommendation}</Badge> : "—"}
                    {r.risks ? (
                      <p className="mt-1 text-xs text-muted-foreground">
                        {r.risks} risk {r.risks === 1 ? "flag" : "flags"}
                      </p>
                    ) : null}
                  </td>
                  <td className="px-2 py-2 text-xs">
                    {r.matched.length ? <p>✓ {r.matched.join(", ")}</p> : null}
                    {r.missing.length ? (
                      <p className="text-muted-foreground">✗ {r.missing.join(", ")}</p>
                    ) : null}
                    {conv.reasoning[r.applicationId] ? (
                      <button
                        type="button"
                        className="mt-1 text-primary underline"
                        onClick={() =>
                          setOpenWhy(openWhy === r.applicationId ? null : r.applicationId)
                        }
                      >
                        {openWhy === r.applicationId ? "Hide reasoning" : "Why this score?"}
                      </button>
                    ) : null}
                  </td>
                </tr>
                {openWhy === r.applicationId && conv.reasoning[r.applicationId] ? (
                  <tr className="border-b border-border/60 bg-muted/30">
                    <td colSpan={6} className="px-3 py-3">
                      <Reasoning why={conv.reasoning[r.applicationId]!} />
                    </td>
                  </tr>
                ) : null}
              </Fragment>
            );
          })}
        </tbody>
      </table>
      {conv.kind === "workflow" ? null : screenable.length ? (
        <div className="flex flex-wrap gap-2 border-t border-border p-2">
          <Button size="sm" disabled={busy || !picked.length} onClick={() => screen(picked)}>
            Screen selected ({picked.length})
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => screen(screenable.slice(0, 5).map((i) => i.applicationId))}
          >
            Screen the top {Math.min(5, screenable.length)}
          </Button>
        </div>
      ) : (
        <p className="border-t border-border p-2 text-xs text-muted-foreground">
          Everyone on this list is past screening.
        </p>
      )}
    </div>
  );
}

/** A decided card's badge: keeping everyone in a rejection batch is not a decline. */
function taskStatusLabel(status: string, subject: string): string {
  if (status === "rejected" && subject === "rejection") return "Kept everyone";
  if (status === "rejected" && subject === "shortlist") return "Not now";
  return TASK_STATUS[status] ?? status;
}

const TASK_STATUS: Record<string, string> = {
  open: "Waiting for you",
  approved: "Approved",
  approved_failed: "Approved — failed",
  rejected: "Declined",
  changes_requested: "Changes requested",
  stale: "No longer applies — the candidate moved on",
  answered: "Answered",
  cancelled: "Cancelled",
};

function TaskCard({
  card,
  conv,
  onChanged,
}: {
  card: DeskCardView;
  conv: DeskConversationView;
  onChanged: () => void;
}) {
  const taskId = String(card["taskId"]);
  const kind = String(card["kind"]);
  // A requisition in approval, or an organisation profile version, can be sent
  // back for changes instead of declined for good.
  const subjectType = card["subjectType"] ?? conv.taskSubjects[taskId];
  const sendable =
    kind === "gate" && (subjectType === "requisition" || subjectType === "org_profile");
  // A screening decision: approve moves the candidate on; declining keeps them
  // in screening or, with a reason, rejects them (the person's decision).
  const screening = kind === "gate" && card["subjectType"] === "screening_decision";
  // A panel review: approve goes with the panel; declining holds or rejects (with a reason).
  const review = kind === "gate" && card["subjectType"] === "panel_review";
  const proceed = card["recommendation"] === "proceed";
  // A panel proposal: approve it, or change the people (the decider's choice).
  const panel = kind === "gate" && card["subjectType"] === "panel_approval";
  // Someone new for the panel directory: HR types them in and approves in one step.
  const newPanelist = kind === "gate" && card["subjectType"] === "new_panelist";
  // Another interview round the agent drafted: the hiring manager edits it, then approves.
  const extraRound = kind === "gate" && card["subjectType"] === "round_addition";
  const [changing, setChanging] = useState(false);
  const status = conv.tasks[taskId] ?? "open";
  // One decision at a time: a role-level request waits while a newer open
  // request (a follow-up question, a fresh approval) sits below it — answering
  // both at once raced. Per-candidate decisions stay independent.
  // Role-level decisions (requisition, JD, profile, brief) wait while a newer
  // question or a newer request on the same thing sits below; per-candidate
  // requests (calls, screening, panels) stay independent.
  const ROLE_LEVEL = new Set(["requisition", "jd", "org_profile", "expert_brief"]);
  const subjectOf = (c: DeskCardView) =>
    String(c["subjectType"] ?? conv.taskSubjects[String(c["taskId"])] ?? "");
  const locked = (() => {
    if (status !== "open" || kind !== "gate" || !ROLE_LEVEL.has(subjectOf(card))) return false;
    const cards = conv.messages
      .map((m) => m.card)
      .filter((c): c is DeskCardView => !!c && c.type === "task");
    const at = cards.findIndex((c) => String(c["taskId"]) === taskId);
    return cards
      .slice(at + 1)
      .some(
        (c) =>
          (conv.tasks[String(c["taskId"])] ?? "open") === "open" &&
          (String(c["kind"]) === "clarification" || subjectOf(c) === subjectOf(card)),
      );
  })();
  const details =
    conv.taskDetails[taskId] ??
    (Array.isArray(card["details"]) ? (card["details"] as { label: string; value: string }[]) : []);
  const [answer, setAnswer] = useState("");
  // A rejection batch: everyone ticked is rejected; untick to keep someone.
  const batch = status === "open" ? conv.taskCandidates?.[taskId] : undefined;
  const [kept, setKept] = useState<Set<string>>(new Set());
  // The final shortlist: everyone ticked goes forward; untick to leave someone off.
  const shortlist = status === "open" ? conv.taskShortlists?.[taskId] : undefined;
  const [leftOut, setLeftOut] = useState<Set<string>>(new Set());
  // An approval naming candidates (e.g. invite past candidates): ticked are included.
  const pick = status === "open" ? conv.taskPicks?.[taskId] : undefined;
  const [left, setLeft] = useState<Set<string>>(new Set());
  const [declining, setDeclining] = useState(false);
  // A screening decision decided the other way from the recommendation.
  const [overruling, setOverruling] = useState(false);
  const [why, setWhy] = useState("");
  const [busy, setBusy] = useState(false);
  async function decide(decision: AgentDecisionInput) {
    setBusy(true);
    try {
      const res = await withStepUp(() => decideAgentTask({ data: { taskId, decision } }));
      if (res.noLongerRelevant) toast.info(res.noLongerRelevant);
      onChanged();
    } catch (e) {
      toast.error(errorToastMessage(e, "Could not record the decision"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div
      data-open-task={status === "open" ? taskId : undefined}
      className={`rounded-lg border p-3 text-sm ${status === "open" ? "border-primary/40" : "border-border bg-muted/30"}`}
    >
      {card["step"] ? (
        <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-primary">
          {String(card["step"])}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <p className="font-medium">{String(card["title"])}</p>
        <Badge
          variant={
            status === "open" ? "default" : status === "approved_failed" ? "destructive" : "outline"
          }
          className="ml-auto"
        >
          {taskStatusLabel(status, subjectOf(card))}
        </Badge>
      </div>
      {locked ? (
        <p className="mt-2 rounded-md bg-amber-500/10 px-2 py-1 text-xs text-amber-800">
          A newer request below needs you first — this one waits until it is answered.
        </p>
      ) : null}
      {card["revision"] ? <RevisionNote revision={card["revision"] as Revision} /> : null}
      {screening && card["applicationId"] ? (
        <div className="mt-2">
          <ScreeningResultSummary applicationId={String(card["applicationId"])} />
        </div>
      ) : null}
      {details.length ? (
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 rounded-md bg-muted/40 p-2 text-xs">
          {details.map((d) => (
            <div key={d.label} className="contents">
              <dt className="text-muted-foreground">{d.label}</dt>
              <dd className={d.label === "What it does" ? "" : "num font-medium"}>{d.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {shortlist ? (
        <>
          <p className="mt-1 whitespace-pre-wrap text-xs text-muted-foreground">
            {String(card["body"] ?? "")
              .split(/\n*Shortlist \(\d+\)/)[0]!
              .trim()}
          </p>
          <ShortlistBatch
            candidates={shortlist}
            leftOut={leftOut}
            onToggle={(id) =>
              setLeftOut((prev) => {
                const next = new Set(prev);
                if (next.has(id)) next.delete(id);
                else next.add(id);
                return next;
              })
            }
          />
        </>
      ) : batch ? (
        <>
          <p className="mt-1 whitespace-pre-wrap text-xs text-muted-foreground">
            {String(card["body"] ?? "")
              .split(/\n*Candidates to reject \(\d+\):/)[0]!
              .trim()}
          </p>
          <RejectionBatch
            candidates={batch}
            kept={kept}
            onToggle={(id) =>
              setKept((prev) => {
                const next = new Set(prev);
                if (next.has(id)) next.delete(id);
                else next.add(id);
                return next;
              })
            }
          />
        </>
      ) : pick ? (
        <>
          {card["body"] ? (
            <p className="mt-1 whitespace-pre-wrap text-xs text-muted-foreground">
              {String(card["body"])}
            </p>
          ) : null}
          <CandidatePick
            rows={pick.rows}
            left={left}
            onToggle={(id) =>
              setLeft((prev) => {
                const next = new Set(prev);
                if (next.has(id)) next.delete(id);
                else next.add(id);
                return next;
              })
            }
          />
        </>
      ) : card["body"] ? (
        // Decided cards and a brief repeated from the previous step stay collapsed.
        status !== "open" || card["repeated"] ? (
          <details className="mt-1 text-xs text-muted-foreground">
            <summary className="cursor-pointer select-none">
              {card["repeated"] && status === "open"
                ? "Show brief (same as the previous step)"
                : "Show details"}
            </summary>
            <p className="mt-1 whitespace-pre-wrap">{String(card["body"])}</p>
          </details>
        ) : (
          <p className="mt-1 whitespace-pre-wrap text-xs text-muted-foreground">
            {String(card["body"])}
          </p>
        )
      ) : null}
      {status === "open" && conv.deciders[taskId]?.canDecide === false ? (
        <p className="mt-2 text-xs font-medium text-primary">
          Waiting for {conv.deciders[taskId]?.waitingFor} to decide.
        </p>
      ) : status === "open" ? (
        kind === "clarification" ? (
          <div className="mt-2 flex gap-2">
            <Textarea
              value={answer}
              rows={2}
              className="min-h-10 flex-1"
              placeholder="Your answer"
              onChange={(e) => setAnswer(e.target.value)}
            />
            <Button
              size="sm"
              disabled={busy || locked || !answer.trim()}
              onClick={() => decide({ status: "answered", answer: answer.trim() })}
            >
              Answer
            </Button>
          </div>
        ) : declining ? (
          // A decision people (and the agent) act on: say why. Required for gates.
          <div className="mt-2 space-y-2">
            <Textarea
              value={why}
              rows={2}
              maxLength={1000}
              placeholder={
                screening
                  ? "Why? (required — e.g. the evaluation depth is not enough for this role)"
                  : review
                    ? "Why? (required — kept on record with the candidate)"
                    : sendable
                      ? "What should change? (e.g. social profiling 25%) — or why you are declining"
                      : kind === "gate"
                        ? "Why are you declining? (required — the agent and the team act on it)"
                        : "Why? (optional — tells the agent what to change)"
              }
              onChange={(e) => setWhy(e.target.value)}
            />
            {screening || review ? (
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy || locked || why.trim().length < 3}
                  title={
                    review
                      ? "The candidate goes on hold; later rounds not yet held are cancelled"
                      : "Nothing moves; your reason is noted on the candidate"
                  }
                  onClick={() => decide({ status: "rejected", reason: why.trim() })}
                >
                  {review ? "Put on hold" : "Keep in screening"}
                </Button>
                <Button
                  size="sm"
                  variant="destructive"
                  disabled={busy || locked || why.trim().length < 3}
                  title="Rejects the candidate for this role, with your reason on record"
                  onClick={() =>
                    decide({ status: "rejected", reason: why.trim(), rejectCandidate: true })
                  }
                >
                  Reject candidate
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy || locked}
                  onClick={() => setDeclining(false)}
                >
                  Back
                </Button>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                {sendable ? (
                  <Button
                    size="sm"
                    disabled={busy || locked || why.trim().length < 3}
                    title="Back to draft with your change; the agent applies it and the approvals start over"
                    onClick={() =>
                      decide({ status: "rejected", reason: why.trim(), changes: true })
                    }
                  >
                    Send back for changes
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant="destructive"
                  disabled={busy || locked || (kind === "gate" && why.trim().length < 3)}
                  onClick={() =>
                    decide({
                      status: "rejected",
                      ...(why.trim() ? { reason: why.trim() } : {}),
                    })
                  }
                >
                  {sendable ? "Decline (final)" : "Decline"}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy || locked}
                  onClick={() => setDeclining(false)}
                >
                  Back
                </Button>
              </div>
            )}
          </div>
        ) : newPanelist ? (
          <NewPanelistForm
            level={Number(card["level"])}
            needed={String(card["needed"] ?? "")}
            busy={busy}
            onSave={(panelist) => decide({ status: "approved", args: { panelist } })}
            onDecline={() => setDeclining(true)}
          />
        ) : overruling ? (
          <div className="mt-2 space-y-2">
            <Textarea
              value={why}
              rows={2}
              maxLength={1000}
              placeholder="Why? (required — kept on record with the candidate)"
              onChange={(e) => setWhy(e.target.value)}
            />
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                disabled={busy || locked || why.trim().length < 3}
                onClick={() =>
                  decide({
                    status: "approved",
                    outcome: proceed ? "hold" : "proceed",
                    comment: why.trim(),
                  })
                }
              >
                {proceed ? "Put on hold" : "Move to interview (L1)"}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy || locked}
                onClick={() => setOverruling(false)}
              >
                Back
              </Button>
            </div>
          </div>
        ) : changing && extraRound ? (
          <ExtraRoundEdit
            proposed={card["round"] as ExtraRoundDraft}
            busy={busy}
            onSave={(round) => decide({ status: "approved", args: { round } })}
            onBack={() => setChanging(false)}
          />
        ) : changing && extraRound ? (
          <ExtraRoundEdit
            proposed={card["round"] as ExtraRoundDraft}
            busy={busy}
            onSave={(round) => decide({ status: "approved", args: { round } })}
            onBack={() => setChanging(false)}
          />
        ) : changing ? (
          <PanelChange
            requisitionId={String(card["requisitionId"])}
            level={Number(card["level"])}
            proposed={(card["memberIds"] as string[] | undefined) ?? []}
            busy={busy}
            onSave={(memberIds) => decide({ status: "approved", args: { memberIds } })}
            onBack={() => setChanging(false)}
          />
        ) : (
          <div className="mt-2 flex flex-wrap gap-2">
            <Button
              size="sm"
              disabled={
                busy ||
                locked ||
                (!!batch && kept.size >= batch.length) ||
                (!!shortlist && leftOut.size >= shortlist.length) ||
                (!!pick && left.size >= pick.rows.length)
              }
              onClick={() => {
                if (shortlist) {
                  const names = shortlist
                    .filter((c) => leftOut.has(c.applicationId))
                    .map((c) => c.name);
                  void decide({
                    status: "approved",
                    leaveOut: [...leftOut],
                    ...(names.length ? { comment: `Left off: ${names.join(", ")}.` } : {}),
                  });
                } else if (pick) void decide({ status: "approved", args: pickedArgs(pick, left) });
                else if (batch && kept.size) {
                  const names = batch.filter((c) => kept.has(c.applicationId)).map((c) => c.name);
                  void decide({
                    status: "approved",
                    keep: [...kept],
                    comment: `Kept out of the rejection: ${names.join(", ")}.`,
                  });
                } else void decide({ status: "approved" });
              }}
            >
              {shortlist
                ? `Shortlist ${shortlist.length - leftOut.size} ${shortlist.length - leftOut.size === 1 ? "candidate" : "candidates"}`
                : batch
                  ? `Reject ${batch.length - kept.size} ${batch.length - kept.size === 1 ? "candidate" : "candidates"}`
                  : pick
                    ? `Approve for ${pick.rows.length - left.size} ${pick.rows.length - left.size === 1 ? "candidate" : "candidates"}`
                    : panel
                      ? "Approve this panel"
                      : extraRound
                        ? "Approve — add this round"
                        : review
                          ? "Approve — go with the panel"
                          : screening
                            ? proceed
                              ? "Approve — move to interview (L1)"
                              : "Approve — put on hold"
                            : "Approve"}
            </Button>
            {panel || extraRound ? (
              <Button
                size="sm"
                variant="outline"
                disabled={busy || locked}
                onClick={() => setChanging(true)}
              >
                {extraRound ? "Edit the round" : "Change the people"}
              </Button>
            ) : null}
            {screening ? (
              <Button
                size="sm"
                variant="outline"
                disabled={busy || locked}
                onClick={() => setOverruling(true)}
              >
                {proceed ? "Put on hold instead" : "Move to L1 instead"}
              </Button>
            ) : null}
            {sendable ? (
              // A change is the common answer to a requisition in approval —
              // offered directly, not hidden behind Decline.
              <Button
                size="sm"
                variant="outline"
                disabled={busy || locked}
                onClick={() => setDeclining(true)}
              >
                Send back for changes
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="outline"
              disabled={busy || locked}
              onClick={() =>
                // Keeping everyone needs no reason: nobody is rejected.
                batch
                  ? decide({ status: "rejected", reason: "Kept everyone." })
                  : shortlist
                    ? decide({ status: "rejected", reason: "Not now." })
                    : setDeclining(true)
              }
            >
              {batch
                ? "Keep everyone"
                : shortlist
                  ? "Not now"
                  : screening
                    ? "Decline"
                    : sendable
                      ? "Decline (final)"
                      : "Decline"}
            </Button>
            <Link to="/agents" className="self-center text-xs text-primary underline">
              Review or edit in Agent decisions
            </Link>
          </div>
        )
      ) : null}
    </div>
  );
}

/** Type the person who should sit on the panel — saved to the panel directory on approval. */
function NewPanelistForm(props: {
  level: number;
  needed: string;
  busy: boolean;
  onSave: (p: {
    fullName: string;
    email: string;
    kind: "internal" | "external";
    title: string | null;
    company: string | null;
    areas: string[];
    rounds: number[];
  }) => void;
  onDecline: () => void;
}) {
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [kind, setKind] = useState<"internal" | "external">("internal");
  const [title, setTitle] = useState("");
  const [company, setCompany] = useState("");
  const [areas, setAreas] = useState("");
  const [rounds, setRounds] = useState<number[]>([props.level]);
  const ok =
    fullName.trim().length >= 2 &&
    /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim()) &&
    rounds.length > 0 &&
    (kind === "internal" || company.trim().length > 0);
  const input = "w-full rounded-md border border-border bg-background px-2 py-1 text-xs";
  return (
    <div className="mt-2 space-y-2 rounded-md border border-border p-2">
      {props.needed ? (
        <p className="text-xs text-muted-foreground">
          Needed for L{props.level}: {props.needed}
        </p>
      ) : null}
      <div className="flex gap-3 text-xs">
        {(["internal", "external"] as const).map((k) => (
          <label key={k} className="flex items-center gap-1">
            <input type="radio" checked={kind === k} onChange={() => setKind(k)} />
            {k === "internal" ? "In our organisation" : "External (e.g. a client)"}
          </label>
        ))}
      </div>
      <input
        className={input}
        placeholder="Full name"
        value={fullName}
        maxLength={120}
        onChange={(e) => setFullName(e.target.value)}
      />
      <input
        className={input}
        placeholder="E-mail"
        type="email"
        value={email}
        maxLength={200}
        onChange={(e) => setEmail(e.target.value)}
      />
      <input
        className={input}
        placeholder="Job title (optional)"
        value={title}
        maxLength={120}
        onChange={(e) => setTitle(e.target.value)}
      />
      {kind === "external" ? (
        <input
          className={input}
          placeholder="Their organisation"
          value={company}
          maxLength={120}
          onChange={(e) => setCompany(e.target.value)}
        />
      ) : null}
      <input
        className={input}
        placeholder="What they assess, comma-separated (e.g. Spark, Data governance)"
        value={areas}
        onChange={(e) => setAreas(e.target.value)}
      />
      <div className="flex items-center gap-3 text-xs">
        <span>Rounds:</span>
        {[1, 2, 3].map((r) => (
          <label key={r} className="flex items-center gap-1">
            <input
              type="checkbox"
              checked={rounds.includes(r)}
              onChange={() =>
                setRounds((x) => (x.includes(r) ? x.filter((y) => y !== r) : [...x, r].sort()))
              }
            />
            L{r}
          </label>
        ))}
      </div>
      <p className="text-[0.6875rem] text-muted-foreground">
        You add and approve them in one step (recorded as self-approved). They stay in the panel
        directory for future roles.
        {kind === "external"
          ? " External panellists score through a private link sent with their brief."
          : ""}
      </p>
      <div className="flex gap-2">
        <Button
          size="sm"
          disabled={props.busy || !ok}
          onClick={() =>
            props.onSave({
              fullName: fullName.trim(),
              email: email.trim().toLowerCase(),
              kind,
              title: title.trim() || null,
              company: kind === "external" ? company.trim() : null,
              areas: areas
                .split(",")
                .map((a) => a.trim())
                .filter((a) => a.length >= 2)
                .slice(0, 20),
              rounds,
            })
          }
        >
          Add to the panel and approve
        </Button>
        <Button size="sm" variant="outline" disabled={props.busy} onClick={props.onDecline}>
          Decline
        </Button>
      </div>
    </div>
  );
}

/** Pick the panel yourself: eligible interviewers first, then any active member. */
function PanelChange(props: {
  requisitionId: string;
  level: number;
  proposed: string[];
  busy: boolean;
  onSave: (memberIds: string[]) => void;
  onBack: () => void;
}) {
  const q = useQuery({
    queryKey: ["panel_choices", props.requisitionId, props.level],
    queryFn: () =>
      getPanelChoices({ data: { requisitionId: props.requisitionId, level: props.level } }),
  });
  const [picked, setPicked] = useState<string[]>(props.proposed);
  const toggle = (id: string) =>
    setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  if (!q.data) return <p className="mt-2 text-xs text-muted-foreground">Loading interviewers…</p>;
  const row = (m: { memberId: string; name: string; note?: string }) => (
    <label key={m.memberId} className="flex items-center gap-2 text-xs">
      <input
        type="checkbox"
        checked={picked.includes(m.memberId)}
        disabled={!picked.includes(m.memberId) && picked.length >= 3}
        onChange={() => toggle(m.memberId)}
      />
      <span className="font-medium">{m.name}</span>
      {m.note ? <span className="text-muted-foreground">{m.note}</span> : null}
    </label>
  );
  return (
    <div className="mt-2 space-y-2 rounded-md border border-border p-2">
      <p className="text-xs font-medium">Who interviews for L{props.level}? (one to three)</p>
      {q.data.eligible.length ? (
        <div className="space-y-1">{q.data.eligible.map(row)}</div>
      ) : (
        <p className="text-xs text-muted-foreground">
          No registered interviewer takes this round — pick from the team below.
        </p>
      )}
      {q.data.others.length ? (
        <details className="text-xs">
          <summary className="cursor-pointer text-muted-foreground">
            Others in the panel directory (not registered for this round)
          </summary>
          <div className="mt-1 space-y-1">{q.data.others.map(row)}</div>
        </details>
      ) : null}
      <div className="flex gap-2">
        <Button
          size="sm"
          disabled={props.busy || picked.length < 1 || picked.length > 3}
          onClick={() => props.onSave(picked)}
        >
          Approve with these people
        </Button>
        <Button size="sm" variant="ghost" disabled={props.busy} onClick={props.onBack}>
          Back
        </Button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------ progress */

type BoardRow = NonNullable<DeskConversationView["progress"]["screening"]>[number];

const BOARD_TONE: Record<BoardRow["tone"], string> = {
  decide: "font-semibold text-primary",
  working: "text-muted-foreground",
  done: "text-emerald-600",
  stopped: "text-muted-foreground",
};

type InterviewRow = NonNullable<DeskConversationView["progress"]["interviews"]>[number];

/** Each candidate's rounds in order, the hand-overs between them, and who has them now. */
function InterviewBoard({ rows }: { rows: InterviewRow[] }) {
  const waiting = rows.filter((r) => r.now.tone === "decide").length;
  return (
    <div
      className="mt-1.5 rounded-md border border-border p-2 text-xs"
      aria-label="Interview board"
    >
      <p className="mb-1 flex items-center justify-between font-medium">
        <span>
          {rows.length} {rows.length === 1 ? "candidate" : "candidates"} in interviews
        </span>
        {waiting ? <span className="text-primary">{waiting} waiting for you</span> : null}
      </p>
      <ul className="divide-y divide-border">
        {rows.map((r) => (
          <li key={r.applicationId} className="py-1.5">
            <p className="truncate font-medium">{r.name}</p>
            {r.now.taskId ? (
              <button
                type="button"
                className={`text-left underline ${BOARD_TONE[r.now.tone]}`}
                onClick={() =>
                  document
                    .querySelector(`[data-open-task="${r.now.taskId}"]`)
                    ?.scrollIntoView({ block: "center", behavior: "smooth" })
                }
              >
                Now: {r.now.text}
              </button>
            ) : (
              <p className={BOARD_TONE[r.now.tone]}>Now: {r.now.text}</p>
            )}
            <ol className="mt-1 space-y-0.5">
              {r.steps.map((st, i) => (
                <li key={i} className="flex gap-1.5">
                  {st.state === "done" ? (
                    <CheckCircle2
                      className="mt-0.5 size-3 shrink-0 text-primary"
                      aria-label="done"
                    />
                  ) : st.state === "current" ? (
                    <CircleDot className="mt-0.5 size-3 shrink-0 text-primary" aria-label="now" />
                  ) : (
                    <Circle
                      className="mt-0.5 size-3 shrink-0 text-muted-foreground/40"
                      aria-label={st.state === "stopped" ? "stopped" : "to come"}
                    />
                  )}
                  <span className="min-w-0">
                    <span
                      className={
                        st.state === "current"
                          ? "font-medium"
                          : st.state === "done"
                            ? ""
                            : "text-muted-foreground"
                      }
                    >
                      {st.text}
                    </span>
                    {st.sub ? (
                      <span className="block whitespace-pre-line text-muted-foreground">
                        {st.sub}
                      </span>
                    ) : null}
                  </span>
                </li>
              ))}
            </ol>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Everyone in screening for this role at a glance: where they are, the score, what waits. */
function ScreeningBoard({ rows }: { rows: BoardRow[] }) {
  const waiting = rows.filter((r) => r.tone === "decide").length;
  return (
    <div
      className="mt-1.5 rounded-md border border-border p-2 text-xs"
      aria-label="Screening board"
    >
      <p className="mb-1 flex items-center justify-between font-medium">
        <span>
          {rows.length} {rows.length === 1 ? "candidate" : "candidates"} in screening
        </span>
        {waiting ? <span className="text-primary">{waiting} waiting for you</span> : null}
      </p>
      <ul className="divide-y divide-border">
        {rows.map((r) => (
          <li key={r.applicationId} className="py-1.5">
            <div className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate font-medium">{r.name}</span>
              {r.score != null ? (
                <span className="num rounded border border-border px-1 font-semibold">
                  {r.score}
                </span>
              ) : null}
            </div>
            <p className={BOARD_TONE[r.tone]}>{r.status}</p>
            {r.recommendation || r.coverage ? (
              <p className="text-muted-foreground">
                {[r.recommendation, r.coverage].filter(Boolean).join(" · ")}
              </p>
            ) : null}
            <div className="mt-0.5 flex flex-wrap gap-2">
              {r.taskId ? (
                <button
                  type="button"
                  className="font-medium text-primary underline"
                  onClick={() =>
                    document
                      .querySelector(`[data-open-task="${r.taskId}"]`)
                      ?.scrollIntoView({ block: "center", behavior: "smooth" })
                  }
                >
                  Decide
                </button>
              ) : null}
              {r.runId ? <WhyThisScore runId={r.runId} label="Why this score" link /> : null}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function RetryButton({
  conv,
  runId,
  onChanged,
  label = "Try again",
}: {
  conv: DeskConversationView;
  runId: string;
  onChanged: () => void;
  label?: string;
}) {
  const [busy, setBusy] = useState(false);
  async function retry() {
    setBusy(true);
    try {
      await retryDeskRun({ data: { id: conv.id, runId } });
      onChanged();
    } catch (e) {
      toast.error(errorToastMessage(e, "Could not try again"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Button size="sm" variant="outline" disabled={busy} onClick={retry}>
      {busy ? <Loader2 className="size-4 animate-spin" /> : <RotateCcw className="size-4" />}
      {label}
    </Button>
  );
}

/** The hiring journey, top to bottom: done, now (with what happens next), to come. */
/** Scroll the conversation to a decision's card and flash it. */
function showTask(taskId: string) {
  const el = document.querySelector<HTMLElement>(`[data-open-task="${CSS.escape(taskId)}"]`);
  if (!el) {
    toast("That decision is further up the conversation — open earlier messages to see it.");
    return;
  }
  el.scrollIntoView({ behavior: "smooth", block: "start" });
  el.classList.add("ring-2", "ring-primary");
  window.setTimeout(() => el.classList.remove("ring-2", "ring-primary"), 1600);
}

function ago(at: string): string {
  const mins = Math.max(0, Math.round((Date.now() - new Date(at).getTime()) / 60_000));
  if (mins < 60) return `${mins}m`;
  const h = Math.round(mins / 60);
  return h < 48 ? `${h}h` : `${Math.round(h / 24)}d`;
}

function StepDecisions({ items }: { items: import("@/lib/desk-view").JourneyDecision[] }) {
  return (
    <ul className="mt-1.5 space-y-1.5">
      {items.map((t) => (
        <li
          key={t.taskId}
          className={`flex items-start gap-2 rounded-md border-l-[3px] p-2 text-xs ${
            t.waitingFor
              ? "border-l-border bg-muted/40"
              : t.urgent
                ? "border-l-destructive bg-destructive/5"
                : "border-l-amber-500 bg-amber-500/10"
          }`}
        >
          <div className="min-w-0 flex-1">
            <p className="font-medium text-foreground">
              {t.title}
              {t.count > 1 ? <span className="num text-muted-foreground"> ×{t.count}</span> : null}
            </p>
            <p className="text-muted-foreground">
              {t.waitingFor ? `Waiting for ${t.waitingFor} · ` : ""}
              {ago(t.at)}
            </p>
          </div>
          <Button
            size="sm"
            variant={t.waitingFor ? "ghost" : "outline"}
            className="h-6 px-2 text-[11px]"
            onClick={() => showTask(t.taskId)}
          >
            {t.waitingFor ? "View" : "Review"}
          </Button>
        </li>
      ))}
    </ul>
  );
}

function JourneyPanel({ conv, onChanged }: { conv: DeskConversationView; onChanged: () => void }) {
  const p = conv.progress;
  const n = p.next;
  const decisions = decisionsByStep(
    conv,
    p.stages.map((s) => s.key),
    p.stages.find((s) => s.state === "current")?.key ?? null,
  );
  const runState =
    n?.run?.status === "failed"
      ? "stopped"
      : n?.run?.paused
        ? "paused"
        : n?.run && ["queued", "running"].includes(n.run.status)
          ? "working"
          : n?.run?.status === "awaiting_human"
            ? "waiting"
            : n?.run?.status === "done"
              ? "finished"
              : null;
  return (
    <aside className="panel p-4 xl:sticky xl:top-4 xl:max-h-[calc(100vh-13rem)] xl:overflow-y-auto">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        Hiring journey
      </h3>
      <ol className="mt-3" aria-label="Hiring progress">
        {p.stages.map((s, i) => {
          const last = i === p.stages.length - 1;
          const isNow = s.state === "current";
          return (
            <li key={s.key} className="relative flex gap-3 pb-3">
              {!last ? (
                <span
                  aria-hidden
                  className={`absolute left-[9px] top-6 bottom-0 w-px ${s.state === "done" ? "bg-primary/50" : "bg-border"}`}
                />
              ) : null}
              <span className="relative z-10 mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-card">
                {s.state === "done" ? (
                  <CheckCircle2 className="size-5 text-primary" aria-label="done" />
                ) : isNow ? (
                  <CircleDot className="size-5 text-primary" aria-label="current step" />
                ) : (
                  <Circle className="size-5 text-muted-foreground/40" aria-label="to come" />
                )}
              </span>
              <div className="min-w-0 flex-1">
                <p
                  className={`text-sm ${isNow ? "font-semibold" : s.state === "done" ? "" : "text-muted-foreground"}`}
                >
                  <span className="num mr-1 text-xs text-muted-foreground">{i + 1}.</span>
                  {s.label}
                </p>
                {decisions.get(s.key)?.length ? (
                  <StepDecisions items={decisions.get(s.key)!} />
                ) : null}
                {isNow && n ? (
                  <div className="mt-1.5 space-y-2 rounded-md border border-primary/30 bg-primary/5 p-2.5 text-xs">
                    <p className="text-foreground">
                      <span className="font-medium">Next: </span>
                      {n.text}
                    </p>
                    {n.agentName ? (
                      <p className="text-muted-foreground">
                        {n.agentName}:{" "}
                        {n.agentEnabled === false ? (
                          <span className="font-medium text-destructive">switched off</span>
                        ) : runState === "stopped" ? (
                          <span className="font-medium text-destructive">stopped</span>
                        ) : runState === "paused" ? (
                          <span className="font-medium text-destructive">
                            paused — it reached its monthly token budget
                          </span>
                        ) : runState === "working" ? (
                          "working on it"
                        ) : runState === "waiting" ? (
                          "waiting for a person"
                        ) : runState === "finished" ? (
                          "finished its last run"
                        ) : conv.canStart ? (
                          "on, not started yet"
                        ) : (
                          "on, starts automatically when this step is reached"
                        )}
                      </p>
                    ) : null}
                    {n.waitingForYou ? (
                      <button
                        type="button"
                        className="text-left font-medium text-primary underline"
                        onClick={() =>
                          document
                            .querySelector("[data-open-task]")
                            ?.scrollIntoView({ block: "center", behavior: "smooth" })
                        }
                      >
                        {n.waitingForYou} {n.waitingForYou === 1 ? "request" : "requests"} waiting
                        for you — show
                      </button>
                    ) : null}
                    {runState === "paused" && n.run?.budget ? (
                      <BudgetPaused conv={conv} budget={n.run.budget} onChanged={onChanged} />
                    ) : n.agentEnabled === false || runState === "paused" ? (
                      <Button asChild size="sm" variant="outline" className="h-7">
                        <Link to="/agents/settings">
                          {runState === "paused" ? "Raise the budget" : "Switch it on"}
                        </Link>
                      </Button>
                    ) : runState === "stopped" && n.run ? (
                      <RetryButton conv={conv} runId={n.run.id} onChanged={onChanged} />
                    ) : conv.canStart ? (
                      <StartButton
                        conv={conv}
                        onChanged={onChanged}
                        label={
                          runState === "finished"
                            ? n.stage === "candidates"
                              ? "Search again"
                              : "Run again"
                            : "Start now"
                        }
                      />
                    ) : null}
                    {conv.activity ? <ActivityList a={conv.activity} /> : null}
                  </div>
                ) : null}
                {s.key === "screening" && p.screening?.length ? (
                  <ScreeningBoard rows={p.screening} />
                ) : null}
                {s.key === "interviews" && p.interviews?.length ? (
                  <InterviewBoard rows={p.interviews} />
                ) : null}
              </div>
            </li>
          );
        })}
      </ol>
      {p.ended ? (
        <div className="mt-1 rounded-md border border-destructive/40 bg-destructive/5 p-2.5 text-xs">
          <p className="font-semibold text-destructive">
            This role was {p.ended.status}
            {p.ended.by ? ` by ${p.ended.by}` : ""}.
          </p>
          {p.ended.reason ? <p className="mt-0.5">Reason: {p.ended.reason}</p> : null}
          <p className="mt-1 text-muted-foreground">
            Agents have stopped. A {p.ended.status} role cannot be reopened.
          </p>
          <Button asChild size="sm" variant="outline" className="mt-2 h-7">
            <Link to="/desk" search={{}}>
              Start a new hiring need
            </Link>
          </Button>
        </div>
      ) : !n ? (
        <p className="text-sm text-muted-foreground">All steps are done for this hire.</p>
      ) : null}
    </aside>
  );
}

/** The agent at work: its latest steps, so a long run never looks like nothing is happening. */
function ActivityList({ a }: { a: NonNullable<DeskConversationView["activity"]> }) {
  const working = a.status === "running" || a.status === "queued";
  return (
    <div className="rounded-md border border-dashed border-border bg-card p-2 text-xs">
      <p className="mb-1 flex items-center gap-1.5 font-medium">
        {working ? <Loader2 className="size-3.5 animate-spin text-primary" /> : null}
        {a.agentName}
        {working
          ? " is working"
          : a.status === "awaiting_human"
            ? " is waiting for you"
            : a.status === "paused"
              ? " is paused at its monthly token budget"
              : ""}
      </p>
      <ol className="space-y-0.5">
        {a.steps.map((st, i) => (
          <li key={i} className="flex items-center gap-1.5 text-muted-foreground">
            {st.state === "done" ? (
              <CheckCircle2 className="size-3 text-primary" aria-label="done" />
            ) : st.state === "working" ? (
              <Loader2 className="size-3 animate-spin" aria-label="in progress" />
            ) : st.state === "waiting" ? (
              <CircleDot className="size-3 text-primary" aria-label="waiting for you" />
            ) : (
              <Circle className="size-3 text-destructive" aria-label="failed" />
            )}
            <span className={st.state === "working" ? "text-foreground" : ""}>
              {st.label}
              {st.state === "working" ? "…" : st.state === "waiting" ? " — waiting for you" : ""}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function StartButton({
  conv,
  onChanged,
  label = "Start now",
}: {
  conv: DeskConversationView;
  onChanged: () => void;
  label?: string;
}) {
  const [busy, setBusy] = useState(false);
  async function start() {
    setBusy(true);
    try {
      await startDeskStage({ data: { id: conv.id } });
      onChanged();
    } catch (e) {
      toast.error(errorToastMessage(e, "Could not start"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Button size="sm" disabled={busy} onClick={start}>
      {busy ? <Loader2 className="size-4 animate-spin" /> : null}
      {label}
    </Button>
  );
}

/* ------------------------------------------------------------ reasoning */

/** The AI's reasoning for one candidate: rationale, score per dimension, evidence, risks. */
function Reasoning({ why }: { why: DeskConversationView["reasoning"][string] }) {
  return (
    <div className="grid gap-3 text-xs md:grid-cols-[1fr_240px]">
      <div className="space-y-2">
        {why.rationale ? <p className="text-foreground">{why.rationale}</p> : null}
        {why.highlights.length ? (
          <div>
            <p className="font-medium">Evidence from the CV</p>
            <ul className="mt-0.5 list-disc pl-4 text-muted-foreground">
              {why.highlights.map((h) => (
                <li key={h}>{h}</li>
              ))}
            </ul>
          </div>
        ) : null}
        {why.risks.length ? (
          <div>
            <p className="font-medium">Risk flags</p>
            <ul className="mt-0.5 list-disc pl-4 text-muted-foreground">
              {why.risks.map((h) => (
                <li key={h}>{h}</li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
      <div>
        <p className="font-medium">
          Score breakdown{why.overall != null ? ` · overall ${why.overall}` : ""}
        </p>
        <ul className="mt-1 space-y-1">
          {why.breakdown.map((b) => (
            <li key={b.label}>
              <div className="flex justify-between">
                <span>
                  {b.label}
                  {b.weight != null ? (
                    <span className="text-muted-foreground"> · weight {b.weight}%</span>
                  ) : null}
                </span>
                <span className="num font-medium">{b.score}</span>
              </div>
              <div className="mt-0.5 h-1.5 rounded-full bg-muted">
                <div
                  className="h-1.5 rounded-full bg-primary"
                  style={{ width: `${Math.max(0, Math.min(100, b.score))}%` }}
                />
              </div>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/* --------------------------------------------------- bring candidates in */

/** Too few candidates: upload CVs here, publish the role, or check the inbox. */
function BringCandidatesCard({
  conv,
  onChanged,
}: {
  conv: DeskConversationView;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState<null | "upload" | "publish" | "source" | "distribute">(null);
  const [progress, setProgress] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const reqId = conv.requisition?.id ?? null;

  async function upload(files: File[]) {
    if (!files.length || !reqId) return;
    setBusy("upload");
    try {
      const { intakeCvs } = await import("@/lib/cv-intake");
      let done = 0;
      await intakeCvs({
        files,
        source: "hiring_desk",
        requisitionId: reqId,
        onUpdate: (_i, patch) => {
          if (patch.state === "ok" || patch.state === "error") done++;
          setProgress(`Reading CVs… ${done} of ${files.length}`);
        },
      });
      setProgress("Scoring against the job description…");
      const r = await scoreDeskCandidates({ data: { id: conv.id } });
      toast.success(`${r.scored} ${r.scored === 1 ? "candidate" : "candidates"} scored`);
      onChanged();
    } catch (e) {
      toast.error(errorToastMessage(e, "Could not add the CVs"));
    } finally {
      setBusy(null);
      setProgress(null);
      if (input.current) input.current.value = "";
    }
  }

  async function publish() {
    setBusy("publish");
    try {
      await publishDeskRole({ data: { id: conv.id } });
      onChanged();
    } catch (e) {
      toast.error(errorToastMessage(e, "Could not publish"));
    } finally {
      setBusy(null);
    }
  }

  async function distribute() {
    setBusy("distribute");
    try {
      await startDeskDistribution({ data: { id: conv.id } });
      onChanged();
    } catch (e) {
      toast.error(errorToastMessage(e, "Could not start the Distribution agent"));
    } finally {
      setBusy(null);
    }
  }

  async function source() {
    setBusy("source");
    try {
      await startDeskSourcing({ data: { id: conv.id } });
      onChanged();
    } catch (e) {
      toast.error(errorToastMessage(e, "Could not start sourcing"));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-2 rounded-lg border border-primary/40 p-3 text-sm">
      <p className="font-medium">Bring candidates in</p>
      <div className="grid gap-2 sm:grid-cols-3">
        <div className="rounded-md border border-border p-2.5">
          <p className="font-medium">Upload CVs</p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            PDF, Word or text. They are read, added to your talent pool and this role, then scored.
          </p>
          <input
            ref={input}
            type="file"
            multiple
            accept=".pdf,.doc,.docx,.txt"
            className="hidden"
            onChange={(e) => void upload([...(e.target.files ?? [])])}
          />
          <Button
            size="sm"
            className="mt-2"
            disabled={busy !== null || !reqId}
            onClick={() => input.current?.click()}
          >
            {busy === "upload" ? <Loader2 className="size-4 animate-spin" /> : null}
            Choose CVs
          </Button>
        </div>
        <div className="rounded-md border border-border p-2.5">
          <p className="font-medium">Publish the role</p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Internal posting now; LinkedIn and job-board posts come back here for your approval.
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={busy !== null} onClick={publish}>
              {busy === "publish" ? <Loader2 className="size-4 animate-spin" /> : null}
              Publish
            </Button>
            <Button size="sm" variant="outline" disabled={busy !== null} onClick={distribute}>
              {busy === "distribute" ? <Loader2 className="size-4 animate-spin" /> : null}
              Advertise on job portals
            </Button>
          </div>
        </div>
        <div className="rounded-md border border-border p-2.5">
          <p className="font-medium">Find more candidates</p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            The Sourcing agent searches your talent pool and past candidates, and invites the best
            to apply with your approval. Emailed CVs land in the Careers inbox.
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={busy !== null} onClick={source}>
              {busy === "source" ? <Loader2 className="size-4 animate-spin" /> : null}
              Ask the Sourcing agent
            </Button>
            <Button asChild size="sm" variant="outline">
              <Link to="/inbox">Careers inbox</Link>
            </Button>
            <Button asChild size="sm" variant="outline">
              <Link to="/candidates">Talent pool</Link>
            </Button>
          </div>
        </div>
      </div>
      {progress ? (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="size-3 animate-spin" /> {progress}
        </p>
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------ close role */

/** Close / reject / delete the role from the thread — as the person, with a reason. */
function CloseRoleCard({
  card,
  conv,
  onChanged,
}: {
  card: DeskCardView;
  conv: DeskConversationView;
  onChanged: () => void;
}) {
  const action = String(card["action"]) as "close" | "reject" | "delete";
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const ended = Boolean(conv.progress.ended) || conv.status === "closed";
  const label = action === "delete" ? "Delete" : action === "reject" ? "Reject" : "Close";
  async function go() {
    setBusy(true);
    try {
      await closeDeskRole({ data: { id: conv.id, reason: reason.trim() } });
      toast.success(`${String(card["code"])}: done`);
      onChanged();
    } catch (e) {
      toast.error(errorToastMessage(e, "Could not complete this"));
    } finally {
      setBusy(false);
    }
  }
  if (ended) return <p className="text-xs text-muted-foreground">Done — the role has ended.</p>;
  return (
    <div className="flex flex-wrap items-end gap-2 rounded-lg border border-destructive/40 p-3 text-sm">
      <label className="min-w-0 flex-1 text-xs">
        Reason (goes on the requisition's trail)
        <Textarea
          className="mt-1 min-h-10"
          rows={2}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="e.g. Position filled internally"
        />
      </label>
      <Button
        size="sm"
        variant="destructive"
        disabled={busy || reason.trim().length < 3}
        onClick={go}
      >
        {busy ? <Loader2 className="size-4 animate-spin" /> : null}
        {label} {String(card["code"])}
      </Button>
    </div>
  );
}

/* ------------------------------------------------- thinking & proposals */

type Why = {
  understood?: { label: string; value: string }[];
  missing?: string[];
  next?: string;
  /** The optional JD details can be drafted from market practice — one press. */
  jdResearch?: boolean;
};

/**
 * Market research fills a known role's skills and experience: offer it only
 * once the role is named and while either is still open — from the thread's
 * live details, not the card's snapshot. Before the role is known ("which
 * of the two roles first?") it can only answer "which role should I research?".
 */
/**
 * What the market can tell us for the question the desk is asking now — only the
 * role's skills and experience. Work mode, location, openings and the hiring manager
 * are the organisation's own decisions: never offered as research.
 */
const ASK_ORDER = [
  "roleTitle",
  "location",
  "workMode",
  "experience",
  "openings",
  "mustHaveSkills",
  "hiringManager",
] as const;
function researchTarget(
  conv: DeskConversationView,
): { fields: ("skills" | "experience")[]; label: string } | null {
  const s = conv.slots as {
    roleTitle?: string;
    location?: string;
    workMode?: string;
    experienceMin?: number;
    openings?: number;
    mustHaveSkills?: string[];
    hiringManagerMemberId?: string;
  };
  if (!s.roleTitle) return null;
  const missing = (k: (typeof ASK_ORDER)[number]) =>
    k === "experience"
      ? s.experienceMin === undefined
      : k === "mustHaveSkills"
        ? !(s.mustHaveSkills ?? []).length
        : k === "hiringManager"
          ? !s.hiringManagerMemberId
          : !s[k];
  const next = ASK_ORDER.find(missing);
  if (next === "experience")
    return {
      fields: (s.mustHaveSkills ?? []).length ? ["experience"] : ["experience", "skills"],
      label: "Research the experience from the market",
    };
  if (next === "mustHaveSkills")
    return { fields: ["skills"], label: "Research the skills from the market" };
  return null;
}

/** "How I read that": what the desk understood, what is missing, what it does next. */
function Thinking({
  why,
  conv,
  onChanged,
}: {
  why: Why;
  conv?: DeskConversationView;
  onChanged?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const understood = why.understood ?? [];
  const missing = why.missing ?? [];
  const target = conv?.status === "gathering" ? researchTarget(conv) : null;
  async function research() {
    if (!conv || !target) return;
    setBusy(true);
    try {
      await researchDeskRole({ data: { id: conv.id, fields: target.fields } });
      onChanged?.();
    } catch (e) {
      toast.error(errorToastMessage(e, "Could not research this"));
    } finally {
      setBusy(false);
    }
  }
  async function draftFromMarket() {
    if (!conv) return;
    setBusy(true);
    try {
      await sendDeskMessage({ data: { id: conv.id, message: "research it" } });
      onChanged?.();
    } catch (e) {
      toast.error(errorToastMessage(e, "Could not draft"));
    } finally {
      setBusy(false);
    }
  }
  // Nothing read and nothing to offer: no box (it only repeated "nothing new").
  if (!understood.length && !target && !why.jdResearch) return null;
  return (
    <details className="group rounded-md border border-dashed border-border bg-muted/30 px-3 py-2 text-xs">
      <summary className="cursor-pointer select-none font-medium text-muted-foreground">
        How I read that
      </summary>
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
        <dt className="text-muted-foreground">Understood</dt>
        <dd>
          {understood.length
            ? understood.map((u) => `${u.label}: ${u.value}`).join(" · ")
            : "Nothing new in that message"}
        </dd>
        <dt className="text-muted-foreground">Still missing</dt>
        <dd>{missing.length ? missing.join(", ") : "Nothing — all required details are in"}</dd>
        {why.next ? (
          <>
            <dt className="text-muted-foreground">Next</dt>
            <dd>{why.next}</dd>
          </>
        ) : null}
      </dl>
      {target ? (
        <Button size="sm" variant="outline" className="mt-2" disabled={busy} onClick={research}>
          {busy ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />}
          {target.label}
        </Button>
      ) : null}
      {why.jdResearch && conv ? (
        <Button
          size="sm"
          variant="outline"
          className="mt-2 gap-1"
          disabled={busy}
          onClick={() => void draftFromMarket()}
        >
          {busy ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />}
          Draft responsibilities from market practice
        </Button>
      ) : null}
    </details>
  );
}

/** The team as tappable options — the hiring manager is picked, never typed. */
function HiringManagerOptionsCard({
  card,
  conv,
  onChanged,
}: {
  card: DeskCardView;
  conv: DeskConversationView;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const why = (card["why"] ?? {}) as Why;
  const options =
    (card["options"] as unknown as { memberId: string; name: string; email: string }[]) ?? [];
  const open = conv.status === "gathering";
  async function pick(memberId: string) {
    setBusy(true);
    try {
      await chooseHiringManagerOption({ data: { id: conv.id, memberId } });
      onChanged();
    } catch (e) {
      toast.error(errorToastMessage(e, "Could not set the hiring manager"));
    } finally {
      setBusy(false);
    }
  }
  const understood = why.understood ?? [];
  return (
    <div className="space-y-2 rounded-lg border border-border p-3">
      <details className="group rounded-md border border-dashed border-border bg-muted/30 px-3 py-2 text-xs">
        <summary className="cursor-pointer select-none font-medium text-muted-foreground">
          How I read that
        </summary>
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
          <dt className="text-muted-foreground">Understood</dt>
          <dd>
            {understood.length
              ? understood.map((u) => `${u.label}: ${u.value}`).join(" · ")
              : "Asking who manages this hire"}
          </dd>
          <dt className="text-muted-foreground">Still missing</dt>
          <dd>{(why.missing ?? []).join(", ") || "Nothing — all required details are in"}</dd>
          {why.next ? (
            <>
              <dt className="text-muted-foreground">Next</dt>
              <dd>{why.next}</dd>
            </>
          ) : null}
        </dl>
      </details>
      {options.length ? (
        <div className="space-y-1">
          <p className="text-xs text-muted-foreground">
            Pick the hiring manager from your team — they approve this role&apos;s interview panels:
          </p>
          {options.map((o) => (
            <Button
              key={o.memberId}
              size="sm"
              variant="outline"
              className="w-full justify-start"
              disabled={busy || !open}
              onClick={() => void pick(o.memberId)}
            >
              <span className="truncate">{o.name}</span>
              <span className="ml-auto truncate text-xs text-muted-foreground">{o.email}</span>
            </Button>
          ))}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          No active team members found — the admin adds people on the Team page.
        </p>
      )}
    </div>
  );
}

type Proposal = {
  mustHaveSkills: string[];
  goodToHaveSkills: string[];
  experienceMin: number | null;
  experienceMax: number | null;
  budgetLpaMin: number | null;
  budgetLpaMax: number | null;
  reasoning: string;
  sources: { title: string; url: string }[];
};

function ProposalCard({
  card,
  conv,
  onChanged,
}: {
  card: DeskCardView;
  conv: DeskConversationView;
  onChanged: () => void;
}) {
  const p = card["proposal"] as Proposal;
  const grounded = Boolean(card["grounded"]);
  const accepted = Boolean(card["accepted"]);
  const superseded = Boolean(card["superseded"]);
  const [busy, setBusy] = useState(false);
  async function accept() {
    setBusy(true);
    try {
      await acceptDeskProposal({ data: { id: conv.id } });
      onChanged();
    } catch (e) {
      toast.error(errorToastMessage(e, "Could not apply this"));
    } finally {
      setBusy(false);
    }
  }
  const row = (label: string, value: string | null) =>
    value ? (
      <>
        <dt className="text-muted-foreground">{label}</dt>
        <dd>{value}</dd>
      </>
    ) : null;
  return (
    <div className="space-y-2 rounded-lg border border-border p-3 text-sm">
      <div className="flex items-center gap-2">
        <Badge variant={grounded ? "default" : "secondary"}>
          {grounded ? "Live web research" : "Estimate — no live sources"}
        </Badge>
        {accepted ? <Badge variant="outline">Applied</Badge> : null}
        {superseded ? <Badge variant="outline">Replaced by your edits</Badge> : null}
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
        {row("Must-have", p.mustHaveSkills.join(", ") || null)}
        {row("Good to have", p.goodToHaveSkills.join(", ") || null)}
        {row(
          "Experience",
          p.experienceMin != null ? `${p.experienceMin}–${p.experienceMax ?? "+"} years` : null,
        )}
        {row(
          "Budget",
          p.budgetLpaMax != null ? `${p.budgetLpaMin ?? "?"}–${p.budgetLpaMax} LPA` : null,
        )}
      </dl>
      {p.reasoning ? <p className="text-xs text-muted-foreground">{p.reasoning}</p> : null}
      {p.sources.length ? (
        <ul className="list-disc pl-5 text-xs">
          {p.sources.map((s) => (
            <li key={s.url}>
              <a
                href={s.url}
                target="_blank"
                rel="noopener noreferrer nofollow"
                className="text-primary hover:underline"
              >
                {s.title || s.url}
              </a>
            </li>
          ))}
        </ul>
      ) : null}
      {accepted || superseded ? null : (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" disabled={busy} onClick={accept}>
            {busy ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <CheckCircle2 className="size-4" />
            )}
            Use these
          </Button>
          <span className="text-xs text-muted-foreground">
            …or reply with what to change (e.g. "drop Figma, add accessibility").
          </span>
        </div>
      )}
    </div>
  );
}

type Revision = { reason: string; changes: { label: string; from: string; to: string }[] };

/** On a re-proposed request: the person's change and what the agent actually changed. */
function RevisionNote({ revision }: { revision: Revision }) {
  return (
    <div className="mt-2 rounded-md border border-primary/30 bg-primary/5 p-2 text-xs">
      <p className="font-medium">Revised after your change: &ldquo;{revision.reason}&rdquo;</p>
      {revision.changes.length ? (
        <ul className="mt-1 space-y-0.5">
          {revision.changes.map((c) => (
            <li key={c.label} className="num">
              {c.label}: <span className="text-muted-foreground line-through">{c.from}</span> →{" "}
              <span className="font-semibold">{c.to}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-1 text-destructive">
          Nothing in the proposal changed. Tell the desk what to change, or decline it.
        </p>
      )}
    </div>
  );
}

/** Paused on its monthly budget: how much was used, and what to do about it. */
function BudgetPaused({
  conv,
  budget,
  onChanged,
}: {
  conv: DeskConversationView;
  budget: { used: number; limit: number; suggested: number };
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  async function raise() {
    setBusy(true);
    try {
      const r = await raiseDeskAgentBudget({ data: { id: conv.id } });
      toast.success(
        `Budget raised to ${r.monthlyTokenBudget.toLocaleString()} tokens — continuing`,
      );
      onChanged();
    } catch (e) {
      toast.error(errorToastMessage(e, "Could not raise the budget"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-1.5 text-xs">
      <p>
        Used {budget.used.toLocaleString()} of its {budget.limit.toLocaleString()} tokens this
        month. It continues on its own when the budget is raised, or on the 1st of next month.
      </p>
      {conv.canEditAgents ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" className="h-7" disabled={busy} onClick={raise}>
            {busy ? <Loader2 className="size-4 animate-spin" /> : null}
            Raise to {budget.suggested.toLocaleString()} and continue
          </Button>
          <Link to="/agents/settings" className="text-primary hover:underline">
            Set another amount
          </Link>
        </div>
      ) : (
        <p className="font-medium text-primary">
          Ask your HR head or CBO to raise it (Agent settings → monthly token budget).
        </p>
      )}
    </div>
  );
}

/** A job description shown in the thread: the saved text of one version. */
/** The role's hiring manager and interview plan, editable in the thread. */
/**
 * The Role expert interview agent, from the thread: ask the role's hiring
 * manager what it really needs. Once their brief is approved, say so —
 * screening kits and the interview rounds work from it.
 */
function ExpertInterviewAction({
  conv,
  onChanged,
}: {
  conv: DeskConversationView;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const at = conv.requisition?.expertBriefAt ?? null;
  async function start() {
    setBusy(true);
    try {
      await startDeskExpertInterview({ data: { id: conv.id } });
      onChanged();
    } catch (e) {
      toast.error(errorToastMessage(e, "Could not start the interview"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-1 rounded-md border border-dashed border-border p-2">
      <p className="text-xs text-muted-foreground">
        {at
          ? `Expert brief approved by the hiring manager on ${new Date(at).toLocaleDateString()} — screening and interviews work from it.`
          : "Ask the hiring manager what this role really needs: must-haves and why, deal-breakers, and the questions that tell strong from weak. They approve the brief before screening uses it."}
      </p>
      <Button
        size="sm"
        variant="outline"
        className="gap-1"
        disabled={busy}
        onClick={() => void start()}
      >
        {busy ? <Loader2 className="size-4 animate-spin" /> : <UserRound className="size-4" />}
        {at ? "Interview the hiring manager again" : "Ask the hiring manager what this role needs"}
      </Button>
    </div>
  );
}

function InterviewPlanThreadCard({
  requisitionId,
  conv,
  onChanged,
}: {
  requisitionId: string;
  conv: DeskConversationView;
  onChanged: () => void;
}) {
  const [full, setFull] = useState(false);
  const [busy, setBusy] = useState(false);
  // A desk-raised draft waits for this before the Requisition agent sends it for approval.
  const confirmable = !conv.slots.planConfirmed && conv.requisition?.status === "draft";
  // Once confirmed (or on its way through approval) the rounds are not edited in the chat.
  const locked =
    Boolean(conv.slots.planConfirmed) || (conv.requisition?.status ?? "draft") !== "draft";
  // The plan as this card shows it: confirming an older view is refused.
  const planQ = useQuery({
    queryKey: ["interview_plan", requisitionId],
    queryFn: () => getInterviewPlan({ data: { requisitionId } }),
  });
  async function confirm() {
    setBusy(true);
    try {
      const r = await confirmDeskHiringPlan({
        data: { id: conv.id, ...(planQ.data ? { rev: planQ.data.rev } : {}) },
      });
      if (r.alreadyConfirmed) toast.info("This hiring plan was already confirmed.");
      setFull(false);
      onChanged();
    } catch (e) {
      toast.error(errorToastMessage(e, "Could not confirm the hiring plan."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-3 rounded-lg border border-border p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <p className="font-medium">Hiring plan</p>
        {conv.slots.planConfirmed ? <Badge variant="secondary">Confirmed</Badge> : null}
        <Button size="sm" variant="outline" className="ml-auto" onClick={() => setFull(true)}>
          <Maximize2 className="size-4" /> Open the full editor
        </Button>
        <Link
          to="/requisitions/$id"
          params={{ id: requisitionId }}
          className="text-xs text-primary hover:underline"
        >
          Open the requisition
        </Link>
      </div>
      <div className="max-w-xs space-y-1">
        <p className="text-xs text-muted-foreground">Hiring manager</p>
        <HiringManagerPicker requisitionId={requisitionId} />
      </div>
      <ExpertInterviewAction conv={conv} onChanged={onChanged} />
      <InterviewPlanCard requisitionId={requisitionId} readOnly={locked} />
      {locked ? (
        <p className="text-xs text-muted-foreground">
          The rounds are confirmed. Panels can still be chosen in the full editor; to change the
          rounds, open the requisition.
        </p>
      ) : null}
      {confirmable ? (
        <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
          <Button size="sm" disabled={busy} onClick={confirm}>
            Confirm the hiring plan
          </Button>
          <span className="text-xs text-muted-foreground">
            The requisition is completed and sent for approval only after you confirm.
          </span>
        </div>
      ) : null}
      <Dialog open={full} onOpenChange={setFull}>
        <DialogContent className="max-h-[90vh] max-w-4xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Hiring plan · {conv.requisition?.code ?? ""}</DialogTitle>
            <DialogDescription>
              The interview rounds, what each one rates, who sits on each panel and the hiring
              manager.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-5 text-sm">
            <div className="max-w-sm space-y-1">
              <p className="text-xs text-muted-foreground">Hiring manager</p>
              <HiringManagerPicker requisitionId={requisitionId} />
            </div>
            <section className="space-y-2">
              <h3 className="font-medium">Rounds</h3>
              <InterviewPlanCard requisitionId={requisitionId} readOnly={locked} />
            </section>
            <section className="space-y-2">
              <h3 className="font-medium">Panels</h3>
              <RolePanelsEditor requisitionId={requisitionId} />
            </section>
          </div>
          <DialogFooter>
            {confirmable ? (
              <Button disabled={busy} onClick={confirm}>
                Confirm the hiring plan
              </Button>
            ) : null}
            <Button variant="outline" onClick={() => setFull(false)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function JdCard({ card }: { card: DeskCardView }) {
  return (
    <div className="rounded-lg border border-border text-sm">
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
        <p className="font-medium">
          {String(card["code"])} · version {String(card["version"])}
        </p>
        <Badge variant="outline">{String(card["status"])}</Badge>
        {card["templateName"] ? (
          <span className="text-xs text-muted-foreground">
            Template: {String(card["templateName"])}
          </span>
        ) : null}
        <Link
          to="/requisitions/$id"
          params={{ id: String(card["requisitionId"]) }}
          className="ml-auto text-xs text-primary hover:underline"
        >
          Open the requisition
        </Link>
      </div>
      <div className="max-h-96 overflow-y-auto whitespace-pre-wrap px-3 py-2 text-[0.8125rem] leading-relaxed">
        <AgentMarkdown text={String(card["text"] ?? "")} />
      </div>
    </div>
  );
}

type NextItem = {
  agentType: "intake" | "publishing" | "sourcing" | "distribution";
  name: string;
  text: string;
  enabled: boolean;
};

/** After JD approval: who works next, and a switch for the ones that are off. */
function NextStepsCard({
  card,
  conv,
  onChanged,
}: {
  card: DeskCardView;
  conv: DeskConversationView;
  onChanged: () => void;
}) {
  const items = (card["items"] as NextItem[] | undefined) ?? [];
  const [busy, setBusy] = useState<string | null>(null);
  const [turnedOn, setTurnedOn] = useState<Set<string>>(new Set());
  async function enable(agentType: NextItem["agentType"]) {
    setBusy(agentType);
    try {
      await enableDeskAgent({ data: { id: conv.id, agentType } });
      setTurnedOn((s) => new Set(s).add(agentType));
      onChanged();
    } catch (e) {
      toast.error(errorToastMessage(e, "Could not switch it on"));
    } finally {
      setBusy(null);
    }
  }
  return (
    <ol className="space-y-2 rounded-lg border border-border p-3 text-sm">
      {items.map((it, i) => {
        const on = it.enabled || turnedOn.has(it.agentType);
        return (
          <li key={it.agentType} className="flex gap-2">
            <span className="num text-muted-foreground">{i + 1}.</span>
            <div className="min-w-0 flex-1">
              <p className="font-medium">
                {it.name}{" "}
                <Badge variant={on ? "outline" : "secondary"} className="ml-1">
                  {on ? "on" : "switched off"}
                </Badge>
              </p>
              <p className="text-xs text-muted-foreground">{it.text}</p>
              {!on ? (
                conv.canEditAgents ? (
                  <Button
                    size="sm"
                    className="mt-1 h-7"
                    disabled={busy !== null}
                    onClick={() => enable(it.agentType)}
                  >
                    {busy === it.agentType ? <Loader2 className="size-4 animate-spin" /> : null}
                    Switch on and start
                  </Button>
                ) : (
                  <p className="mt-1 text-xs font-medium text-primary">
                    Ask your HR head or CBO to switch it on.
                  </p>
                )
              ) : null}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/** The JD changed after candidates were scored: offer to score them again. */
function RescoreCard({
  card,
  conv,
  onChanged,
}: {
  card: DeskCardView;
  conv: DeskConversationView;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<number | null>(null);
  async function go() {
    setBusy(true);
    try {
      const r = await rescoreDeskCandidates({ data: { id: conv.id } });
      setDone(r.scored);
      toast.success(`${r.scored} ${r.scored === 1 ? "candidate" : "candidates"} re-scored`);
      onChanged();
    } catch (e) {
      toast.error(errorToastMessage(e, "Could not re-score"));
    } finally {
      setBusy(false);
    }
  }
  if (done !== null)
    return (
      <p className="text-xs text-muted-foreground">
        Re-scored {done} {done === 1 ? "candidate" : "candidates"}; the ranked list above is
        updated.
      </p>
    );
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-primary/40 p-3 text-sm">
      <p className="min-w-0 flex-1 text-xs text-muted-foreground">
        Their old scores are replaced; nobody's stage changes.
      </p>
      <Button size="sm" disabled={busy} onClick={go}>
        {busy ? <Loader2 className="size-4 animate-spin" /> : null}
        Re-score {String(card["count"])} against version {String(card["version"])}
      </Button>
    </div>
  );
}

type ExtraRoundDraft = { name: string; focus: string; competencies: string[] };

/** The drafted round, edited in place before the hiring manager approves it. */
function ExtraRoundEdit({
  proposed,
  busy,
  onSave,
  onBack,
}: {
  proposed: ExtraRoundDraft;
  busy: boolean;
  onSave: (round: ExtraRoundDraft) => void;
  onBack: () => void;
}) {
  const [name, setName] = useState(proposed.name);
  const [focus, setFocus] = useState(proposed.focus);
  const [rates, setRates] = useState(proposed.competencies.join("\n"));
  const competencies = rates
    .split(/\n|,/)
    .map((c) => c.trim())
    .filter((c) => c.length >= 2);
  const ok = name.trim().length >= 2 && competencies.length >= 1 && competencies.length <= 8;
  return (
    <div className="mt-2 grid gap-2 text-xs">
      <label className="grid gap-1">
        <span className="text-muted-foreground">Round name</span>
        <Input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="grid gap-1">
        <span className="text-muted-foreground">Focus</span>
        <Textarea
          value={focus}
          maxLength={300}
          rows={2}
          onChange={(e) => setFocus(e.target.value)}
        />
      </label>
      <label className="grid gap-1">
        <span className="text-muted-foreground">Rated on</span>
        <Textarea value={rates} rows={4} onChange={(e) => setRates(e.target.value)} />
      </label>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          disabled={busy || !ok}
          onClick={() => onSave({ name: name.trim(), focus: focus.trim(), competencies })}
        >
          Approve — add this round
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={onBack}>
          Back
        </Button>
      </div>
    </div>
  );
}
