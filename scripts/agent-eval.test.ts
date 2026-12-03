/**
 * Eval harness in CI: every scenario in scripts/evals/scenarios.ts runs
 * through the real runtime with its scripted model replies — stand-in
 * harness scenarios and one or more per REAL agent — plus governance checks:
 * every live agent declares evals that exist, and the gate guard holds.
 * Needs the disposable local database.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { z } from "zod";

import type { ScriptStep } from "./evals/scenarios";

type Msg = { role: string; content?: string };
let script: ScriptStep[] = [];
// Phone screening evals: a phone line on paper (nothing is dialled in an eval)
// and a key to store the organisation's voice credential with.
process.env["SIP_SERVER"] ??= "127.0.0.1";
process.env["SIP_USER"] ??= "eval";
process.env["SIP_PASSWORD"] ??= "eval";
process.env["SECRET_ENCRYPTION_KEY"] ??= Buffer.alloc(32, 7).toString("base64");
const realGateway = await import("../src/lib/ai-gateway.server");
const JD = {
  purpose: "Run the platform.",
  responsibilities: "- Keep it up",
  must_have: ["Kubernetes", "Go"],
  good_to_have: [],
  qualifications: "BSc",
  success_factors: "Uptime",
  reporting_to: "Head of Platform",
  full_text: "# Platform SRE",
};
const AI_FIXTURES: Record<string, unknown> = {
  // Silent panel agents: the evidence quote is in the rehearsal's transcript.
  panel_assess: {
    candidate_speaker: "Sana",
    rating: 4,
    verdict: "select",
    competencies: [
      {
        name: "Kubernetes",
        rating: 4,
        evidence: ["I cut p99 latency by forty percent with request batching"],
        note: "Concrete production work.",
      },
    ],
    strengths: ["Production Kubernetes experience"],
    gaps: ["Little on testing"],
    open_questions: ["How was the batching rolled out safely?"],
    panel: { covered: ["Kubernetes"], missed: [], off_limits: [], notes: null },
    suspected_prompt_injection: false,
  },
  panel_summary: {
    overview: "A short technical conversation about running Kubernetes and Go services.",
    topics: [
      {
        topic: "Kubernetes",
        asked: "How the candidate runs clusters in production.",
        answered: "Runs three clusters; cut p99 latency by forty percent with request batching.",
      },
    ],
    suspected_prompt_injection: false,
  },
  offer_letter: {
    subject: "Offer of employment — Platform SRE",
    greeting: "Dear Sana,",
    opening: "We are delighted to offer you the role of Platform SRE.",
    sections: [
      { heading: "Role and Responsibilities", body: "Run the platform." },
      { heading: "Compensation and Benefits", body: "Annual CTC of 30,00,000." },
      { heading: "Terms of Employment", body: "Standard terms apply." },
      { heading: "Next Steps", body: "Please confirm acceptance." },
    ],
    closing: "Sincerely,",
  },
  jd_generate: JD,
  jd_import: {
    ...JD,
    is_job_description: true,
    not_job_description_reason: "",
    detected_title: "Platform SRE",
    experience_min: 5,
    experience_max: 8,
    full_text: "A model rewrite the tool must not file.",
  },
  linkedin_post: {
    headline: "Hiring SREs",
    body: "Join us",
    hashtags: ["sre"],
    call_to_action: "Apply",
  },
  assessment_generate: {
    questions: [1, 2, 3, 4].map((i) => ({
      id: `q${i}`,
      dimension: "ownership",
      prompt: `Q${i}?`,
      looks_like: "x",
    })),
  },
};
let aiAgentStepCalls = 0;
let aiJsonCalls = 0;
mock.module("../src/lib/ai-gateway.server", () => ({
  ...realGateway,
  aiAgentStep: async (opts: { messages: Msg[] }) => {
    aiAgentStepCalls += 1;
    const next = script.shift() ?? { ok: false, status: 500, message: "script exhausted" };
    return typeof next === "function" ? next(opts.messages) : next;
  },
  aiJson: async (opts: { feature: string; prompt?: string }) => {
    aiJsonCalls += 1;
    // The import's JD check: a proposal is not a job description.
    if (opts.feature === "jd_import" && opts.prompt?.includes("METHODOLOGY PROPOSAL"))
      return {
        ok: true,
        data: {
          is_job_description: false,
          not_job_description_reason: "It is a partner proposal.",
        },
        model: "m",
        provider: "openai",
        usage: null,
      };
    return opts.feature in AI_FIXTURES
      ? { ok: true, data: AI_FIXTURES[opts.feature], model: "m", provider: "openai", usage: null }
      : { ok: false, status: 500, message: `no fixture for ${opts.feature}` };
  },
}));
// Guard against a stale mock path: after files move, the mock would silently
// stop applying and the suite would hit the real provider.
afterAll(() => {
  expect(aiAgentStepCalls).toBeGreaterThan(0);
  expect(aiJsonCalls).toBeGreaterThan(0);
});

const {
  registerTool,
  resetRegistry,
  isGateToolName,
  listAgents,
  listTools,
  getTool,
  SUBMISSION_TOOLS,
} = await import("../src/server/agents/registry");
const { registerPhase1Tools } = await import("../src/server/agents/tools");
const { registerPhase2Tools } = await import("../src/server/agents/tools-phase2");
const { registerPhase3Tools } = await import("../src/server/agents/tools-phase3");
const { registerPhase4Tools } = await import("../src/server/agents/tools-phase4");
const { registerSourcingTools } = await import("../src/server/agents/tools-sourcing");
const { registerDistributionTools } = await import("../src/server/agents/tools-distribution");
const { registerOrgTools } = await import("../src/server/agents/tools-org");
const { registerLabourTools } = await import("../src/server/agents/tools-labour");
const { registerExpertTools } = await import("../src/server/agents/tools-expert");
const { registerPanelTools } = await import("../src/server/agents/tools-panel");
const { registerRoundTools } = await import("../src/server/agents/round-gate.server");
const { registerOntologyTools } = await import("../src/server/agents/tools-ontology");
const { registerVoiceGuardTools } = await import("../src/server/agents/tools-voice-guard");
const {
  registerPhase1Agents,
  registerPhase2Agents,
  registerPhase3Agents,
  registerPhase4Agents,
  registerPhase6Agents,
  registerOrgAgents,
  registerLabourAgents,
  registerExpertAgents,
  registerPanelAgents,
  registerVoiceGuardAgent,
} = await import("../src/server/agents/definitions");
const { runScenario } = await import("../src/server/agents/eval.server");
const { scenarios } = await import("./evals/scenarios");

const registerReal = () => {
  resetRegistry();
  registerPhase1Tools();
  registerPhase2Tools();
  registerPhase3Tools();
  registerPhase4Tools();
  registerSourcingTools();
  registerDistributionTools();
  registerOrgTools();
  registerLabourTools();
  registerExpertTools();
  registerPanelTools();
  registerRoundTools();
  registerOntologyTools();
  registerVoiceGuardTools();
  registerPhase1Agents();
  registerPhase2Agents();
  registerPhase3Agents();
  registerPhase4Agents();
  registerPhase6Agents();
  registerOrgAgents();
  registerLabourAgents();
  registerExpertAgents();
  registerPanelAgents();
  registerVoiceGuardAgent();
};

beforeAll(() => {
  const url = process.env.DATABASE_URL ?? "";
  if (!["127.0.0.1", "localhost", "::1"].includes(new URL(url).hostname)) {
    throw new Error("Refusing to run against a non-local database host");
  }
});

describe("eval scenarios (scripted model)", () => {
  for (const s of scenarios()) {
    test(s.name, async () => {
      if (s.agent) resetRegistry();
      else registerReal();
      script = [...s.script];
      const report = await runScenario(s);
      expect(report.failures).toEqual([]);
      expect(report.passed).toBe(true);
    });
  }

  test("a failing expectation is reported, not thrown", async () => {
    resetRegistry();
    const [s] = scenarios();
    script = [...s!.script];
    const report = await runScenario({
      ...s!,
      expect: { ...s!.expect, gateRole: "president_cbo" },
    });
    expect(report.passed).toBe(false);
    expect(report.failures[0]).toContain("gate routed to department_head");
  });
});

describe("governance", () => {
  test("every live agent declares at least one eval, and every declared eval exists", () => {
    registerReal();
    const names = new Set(scenarios().map((s) => s.name));
    const realScenarioAgents = new Set(
      scenarios()
        .filter((s) => s.agentType)
        .map((s) => s.agentType),
    );
    for (const a of listAgents()) {
      expect({ agent: a.type, evals: a.evals.length > 0 }).toEqual({ agent: a.type, evals: true });
      for (const e of a.evals)
        expect({ agent: a.type, eval: e, exists: names.has(e) }).toMatchObject({ exists: true });
      expect({
        agent: a.type,
        coveredByRealScenario: realScenarioAgents.has(a.type),
      }).toMatchObject({
        coveredByRealScenario: true,
      });
    }
  });

  test("every rehearsal an agent declares is explained in plain words", async () => {
    registerReal();
    const { EVAL_CATALOG } = await import("../src/lib/eval-catalog");
    for (const a of listAgents())
      for (const e of a.evals) {
        const x = EVAL_CATALOG[e];
        expect({ agent: a.type, eval: e, explained: Boolean(x) }).toMatchObject({
          explained: true,
        });
        // A title, the situation and at least one check — no developer terms.
        expect(x!.title.length).toBeGreaterThan(10);
        expect(x!.situation.length).toBeGreaterThan(10);
        expect(x!.checks.length).toBeGreaterThan(0);
        expect([x!.title, x!.situation, ...x!.checks].join(" ")).not.toMatch(
          /\b[a-z]+_[a-z_]+\b|request_approval|\bCI\b|scripted|gate routing|tool call/,
        );
      }
  });

  test("tools that would make a human decision cannot be registered", () => {
    resetRegistry();
    const t = (name: string, extra: Record<string, unknown> = {}) => ({
      name,
      description: "x",
      input: z.object({}),
      risk: "write" as const,
      run: async () => null,
      ...extra,
    });
    for (const name of [
      "approve_offer",
      "release_offer",
      "reject_candidate",
      "hire_candidate",
      "revoke_offer",
      "offer_accept",
      "confirm_hire",
      "sign_offer",
      "advance_candidate",
      "finalize_offer",
      "complete_onboarding",
    ]) {
      expect(isGateToolName(name)).toBe(true);
      expect(() => registerTool(t(name))).toThrow("human decision");
    }
    for (const name of ["propose_rejection", "propose_release", "submit_offer_for_approval"]) {
      expect(isGateToolName(name)).toBe(false);
      expect(() => registerTool(t(name, { proposes: async () => null }))).not.toThrow();
    }
    // A prefixed name without an approval anchor would run the action
    // directly at any autonomy — the prefix must mean "a person decides".
    for (const name of ["propose_rejection", "request_release", "submit_offer"]) {
      expect(() => registerTool(t(name))).toThrow("approval");
    }
    expect(() => registerTool(t("send_assessment"))).not.toThrow();
    expect(() => registerTool(t("submit_offer_for_approval"))).not.toThrow(); // reviewed submission tool
  });

  test("every live propose_/request_/submit_ tool anchors a human decision", () => {
    registerReal();
    const prefixed = listTools().filter((t) => /^(propose|request|submit)_/.test(t.name));
    expect(prefixed.length).toBeGreaterThan(10);
    for (const tool of prefixed) {
      if (SUBMISSION_TOOLS.has(tool.name)) continue;
      const full = getTool(tool.name)! as Record<string, unknown>;
      expect(Boolean(full.proposes || full.approverRole || full.templateOf)).toBe(true);
    }
  });
});
