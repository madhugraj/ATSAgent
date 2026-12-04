/**
 * Phase 1 agent tools (docs/agentic-plan.md §3.4): thin wrappers over the
 * requisition / JD / publishing cores. Every tool runs as the run's human
 * principal (`actorFor`), so role checks and org predicates are exactly those
 * of the person; writes are recorded with `via: "agent"` in approval trails.
 *
 * Gate actions (approving, releasing, rejecting) are not tools — agents ask
 * for them with request_approval (registry gate guard).
 *
 * A tool that writes into a capability area declares `capability`
 * (docs/candidate-identification/track-b-design.md §1.2); the runtime hides it
 * and refuses calls to it when the organisation's workflow profile gates that
 * capability off. Read-only tools stay open and are listed in TOOL_EXEMPT.
 */
import { rupees } from "@/lib/money";
import { isCurrencyCode } from "@/lib/iso";
import { and, desc, eq, ilike, inArray, ne, or } from "drizzle-orm";
import { z } from "zod";

import { db } from "../db";
import { agentRuns, departments, hiringMessages, jobDescriptions, requisitions } from "@db/schema";
import { placeLabel } from "@/lib/work-mode";
import { registerTool, type ToolContext } from "./registry";

const actor = async (ctx: ToolContext) => {
  const { actorFor } = await import("@/lib/requisitions.server");
  return actorFor(ctx.orgId, ctx.principalUserId);
};

const num = (v: unknown) => (v == null ? null : Number(v));

async function loadRequisition(orgId: string, id: string) {
  const [r] = await db
    .select()
    .from(requisitions)
    .where(and(eq(requisitions.id, id), eq(requisitions.orgId, orgId)))
    .limit(1);
  if (!r) throw new Error("Requisition not found.");
  return r;
}

function requisitionView(r: typeof requisitions.$inferSelect) {
  return {
    id: r.id,
    code: r.code,
    title: r.title,
    status: r.status,
    departmentId: r.departmentId,
    location: r.location,
    workMode: r.workMode,
    openings: r.openings,
    experienceMin: r.experienceMin,
    experienceMax: r.experienceMax,
    budgetCtc: num(r.budgetCtc),
    ctcBandMin: num(r.ctcBandMin),
    ctcBandMax: num(r.ctcBandMax),
    /** The budget and band are in this currency and basis (docs/pay-terms-plan.md). */
    payTerms: {
      kind: r.kindOfWork,
      basis: r.payBasis,
      currency: r.payCurrency,
      payZoneId: r.payZoneId,
      hoursPerWeek: num(r.hoursPerWeek),
      daysPerWeek: num(r.daysPerWeek),
      contractMonths: r.contractMonths,
      extendable: r.extendable,
      contractType: r.contractType,
      paysByLocation: r.paysByLocation,
      neededBy: r.neededBy,
    },
    mustHaveSkills: r.mustHaveSkills,
    goodToHaveSkills: r.goodToHaveSkills,
    responsibilities: r.responsibilities,
    educationRequirement: r.educationRequirement,
    hiringManager: r.hiringManager,
    ijpEnabled: r.ijpEnabled,
    weights: {
      skills: r.weightSkills,
      experience: r.weightExperience,
      career: r.weightCareer,
      impact: r.weightImpact,
      education: r.weightEducation,
      social: r.weightSocial,
    },
  };
}

const RequisitionId = z.object({ requisitionId: z.string().uuid() });

const DraftFields = z.object({
  title: z.string().min(2).max(200),
  departmentId: z.string().uuid().nullable().optional(),
  location: z.string().max(200).default(""),
  /** Where the work happens. */
  workMode: z.enum(["onsite", "hybrid", "remote"]).nullable().optional(),
  openings: z.number().int().min(1).max(500).default(1),
  experienceMin: z.number().int().min(0).max(50).default(0),
  experienceMax: z.number().int().min(0).max(60).default(0),
  mustHaveSkills: z.array(z.string().max(80)).max(30).default([]),
  goodToHaveSkills: z.array(z.string().max(80)).max(30).default([]),
  responsibilities: z.string().max(6000).nullable().optional(),
  educationRequirement: z.string().max(1000).nullable().optional(),
  hiringManager: z.string().max(200).nullable().optional(),
});

export function registerPhase1Tools(): void {
  /* ------------------------------------------------------------- reads */

  registerTool({
    name: "list_departments",
    description: "List this organisation's departments (id and name).",
    input: z.object({}),
    risk: "read",
    run: async (ctx) =>
      db
        .select({ id: departments.id, name: departments.name })
        .from(departments)
        .where(eq(departments.orgId, ctx.orgId))
        .orderBy(departments.name),
  });

  registerTool({
    name: "list_requisitions",
    description: "List the organisation's 25 most recent requisitions with code, title and status.",
    input: z.object({}),
    risk: "read",
    run: async (ctx) =>
      db
        .select({
          id: requisitions.id,
          code: requisitions.code,
          title: requisitions.title,
          status: requisitions.status,
          location: requisitions.location,
        })
        .from(requisitions)
        .where(eq(requisitions.orgId, ctx.orgId))
        .orderBy(desc(requisitions.createdAt))
        .limit(25),
  });

  registerTool({
    name: "find_similar_requisitions",
    description:
      "Find earlier requisitions with a similar title, to reuse skills, experience and pay bands and to avoid duplicates.",
    input: z.object({ title: z.string().min(2).max(200) }),
    risk: "read",
    run: async (ctx, i) => {
      const words = i.title
        .split(/\s+/)
        .map((w) => w.replace(/[^\p{L}\p{N}+#.-]/gu, ""))
        .filter((w) => w.length >= 3)
        .slice(0, 5);
      if (!words.length) return [];
      const rows = await db
        .select()
        .from(requisitions)
        .where(
          and(
            eq(requisitions.orgId, ctx.orgId),
            or(...words.map((w) => ilike(requisitions.title, `%${w}%`))),
          ),
        )
        .orderBy(desc(requisitions.createdAt))
        .limit(5);
      return rows.map(requisitionView);
    },
  });

  registerTool({
    name: "get_requisition",
    description:
      "Read one requisition (fields, status, scoring weights) and its latest job-description version.",
    input: RequisitionId,
    risk: "read",
    run: async (ctx, i) => {
      const r = await loadRequisition(ctx.orgId, i.requisitionId);
      const [jd] = await db
        .select({
          id: jobDescriptions.id,
          version: jobDescriptions.version,
          status: jobDescriptions.status,
          approverComment: jobDescriptions.approverComment,
        })
        .from(jobDescriptions)
        .where(and(eq(jobDescriptions.requisitionId, r.id), eq(jobDescriptions.orgId, ctx.orgId)))
        .orderBy(desc(jobDescriptions.version))
        .limit(1);
      return { ...requisitionView(r), latestJd: jd ?? null };
    },
  });

  registerTool({
    name: "research_compensation",
    description:
      "Live market pay research for the requisition's role, location and experience, with cited sources and a recommended budget and band. Slow; call once per requisition.",
    input: RequisitionId.extend({
      currency: z
        .string()
        .length(3)
        .optional()
        .describe("Defaults to the requisition's pay currency."),
    }),
    risk: "read",
    skills: ["market_benchmark"],
    untrustedOutput: true,
    run: async (ctx, i) => {
      const r = await loadRequisition(ctx.orgId, i.requisitionId);
      const { benchmarkMarket } = await import("@/lib/market.server");
      const b = await benchmarkMarket({
        orgId: ctx.orgId,
        role: r.title,
        location: r.location || "India",
        currency: i.currency ?? r.payCurrency,
        experienceMin: r.experienceMin,
        experienceMax: r.experienceMax,
        skills: r.mustHaveSkills,
      });
      return {
        currency: b.currency,
        recommended: b.recommended,
        levels: b.levels,
        caveats: b.caveats,
        sources: b.sources.slice(0, 8),
        inHouseDecisions: b.in_house.length,
      };
    },
  });

  registerTool({
    name: "suggest_weights",
    description:
      "Suggest how the 100 candidate-scoring points should be split for this requisition — skills, experience, career, impact, education, social and any organisation-specific dimensions. When the organisation has set a scoring template, returns exactly that (orgTemplate: true) — save it unchanged. Otherwise suggests a split from the role, the organisation profile, the role's demand and pool supply, and its location and work mode, with up to two proposed dimensions (for example location fit or regulatory compliance). Returns the knowledge it was based on.",
    input: RequisitionId,
    risk: "read",
    skills: ["weight_suggest"],
    run: async (ctx, i) => {
      const r = await loadRequisition(ctx.orgId, i.requisitionId);
      // The organisation's own scoring template wins over an AI suggestion.
      const { getScoringTemplate } = await import("@/lib/scoring-template.server");
      const { template, isDefault } = await getScoringTemplate(ctx.orgId);
      if (!isDefault) {
        const { custom, ...six } = template;
        return {
          ...six,
          customDimensions: custom,
          orgTemplate: true,
          rationale: "The organisation's scoring template.",
          notes: [],
          basis: ["Organisation scoring template (Organisation settings)"],
        };
      }
      const { suggestWeightsCore } = await import("@/lib/matching.functions");
      return suggestWeightsCore(ctx.orgId, {
        requisitionId: r.id,
        location: r.location,
        workMode: r.workMode,
        title: r.title,
        mustHave: r.mustHaveSkills,
        goodToHave: r.goodToHaveSkills,
        education: r.educationRequirement,
        experienceMin: r.experienceMin,
        experienceMax: r.experienceMax,
        jdText: r.responsibilities,
      });
    },
  });

  registerTool({
    name: "draft_linkedin_post",
    description: "Draft a LinkedIn hiring post for an approved requisition from its approved JD.",
    input: RequisitionId.extend({
      tone: z.enum(["professional", "warm", "bold"]).default("professional"),
    }),
    risk: "read",
    skills: ["linkedin_post"],
    run: async (ctx, i) => {
      const r = await loadRequisition(ctx.orgId, i.requisitionId);
      const [jd] = await db
        .select({ fullText: jobDescriptions.fullText })
        .from(jobDescriptions)
        .where(
          and(
            eq(jobDescriptions.requisitionId, r.id),
            eq(jobDescriptions.orgId, ctx.orgId),
            eq(jobDescriptions.status, "approved"),
          ),
        )
        .orderBy(desc(jobDescriptions.version))
        .limit(1);
      const { draftLinkedinPostCore } = await import("@/lib/matching.functions");
      return draftLinkedinPostCore(ctx.orgId, {
        title: r.title,
        company: "",
        location: r.location,
        openings: r.openings,
        experienceMin: r.experienceMin,
        experienceMax: r.experienceMax,
        mustHave: r.mustHaveSkills,
        goodToHave: r.goodToHaveSkills,
        jdText: jd?.fullText ?? r.responsibilities,
        tone: i.tone,
      });
    },
  });

  /* ------------------------------------------------------------ writes */

  registerTool({
    name: "draft_requisition",
    description:
      "Create a new requisition as a DRAFT (not yet submitted). Returns its id and code.",
    input: DraftFields,
    risk: "write",
    capability: "pipeline.requisitions",
    describe: (i) => `Create draft requisition "${i.title}" (${i.openings} opening(s))`,
    run: async (ctx, i) => {
      const { createRequisitionCore } = await import("@/lib/requisitions.server");
      return createRequisitionCore(
        await actor(ctx),
        {
          title: i.title,
          departmentId: i.departmentId ?? null,
          location: i.location,
          workMode: i.workMode ?? null,
          openings: i.openings,
          experienceMin: i.experienceMin,
          experienceMax: i.experienceMax,
          budgetCtc: 0,
          ctcBandMin: null,
          ctcBandMax: null,
          maxNoticePeriodDays: null,
          workAuthorizationRequired: null,
          hiringManager: i.hiringManager ?? null,
          mustHaveSkills: i.mustHaveSkills,
          goodToHaveSkills: i.goodToHaveSkills,
          responsibilities: i.responsibilities ?? null,
          educationRequirement: i.educationRequirement ?? null,
          billingType: "Non-billable",
          engagementType: "Internal / Corporate",
          clientName: null,
          costCenter: null,
        },
        "draft",
      );
    },
  });

  registerTool({
    name: "update_requisition_draft",
    description:
      "Change fields of a requisition that is still a draft (or was rejected / put on hold).",
    input: RequisitionId.extend({ changes: DraftFields.partial() }),
    risk: "write",
    capability: "pipeline.requisitions",
    describe: (i) => `Update draft requisition (${Object.keys(i.changes).join(", ")})`,
    run: async (ctx, i) => {
      const { updateRequisitionDraftCore } = await import("@/lib/requisitions.server");
      const c = i.changes;
      await updateRequisitionDraftCore(await actor(ctx), i.requisitionId, {
        ...c,
        departmentId: c.departmentId ?? undefined,
        workMode: c.workMode ?? undefined,
        responsibilities: c.responsibilities ?? undefined,
        educationRequirement: c.educationRequirement ?? undefined,
        hiringManager: c.hiringManager ?? undefined,
      });
      return { ok: true };
    },
  });

  registerTool({
    name: "set_compensation",
    description:
      "Set the requisition's budget and pay band, in the requisition's pay currency and pay basis (set_pay_terms first when they differ from the organisation's defaults — an hourly role's band is an hourly rate).",
    input: RequisitionId.extend({
      budgetCtc: z.number().positive(),
      bandMin: z.number().positive(),
      bandMax: z.number().positive(),
    }),
    risk: "write",
    capability: "pipeline.requisitions",
    describe: (i) =>
      `Set budget ${i.budgetCtc.toLocaleString("en")} (band ${i.bandMin.toLocaleString("en")}–${i.bandMax.toLocaleString("en")}) in the role's pay currency`,
    run: async (ctx, i) => {
      if (i.bandMin > i.bandMax) throw new Error("bandMin must not exceed bandMax.");
      const { updateRequisitionCompensationCore } = await import("@/lib/requisitions.server");
      await updateRequisitionCompensationCore(await actor(ctx), {
        id: i.requisitionId,
        budgetCtc: i.budgetCtc,
        ctcBandMin: i.bandMin,
        ctcBandMax: i.bandMax,
      });
      return { ok: true };
    },
  });

  registerTool({
    name: "set_pay_terms",
    description:
      "Set a draft requisition's pay terms: the pay zone (by name, from read_pay_conventions — the job's location decides it, not where the request came from), the kind of work (permanent, fixed_term, contract_hourly, part_time, intern), the pay basis (annual, monthly, daily, hourly), the pay currency (defaults to the zone's), hours and days per week, contract length in months and whether it can be extended (contracts), the contract type when the zone uses them (w2, 1099, ir35_outside…), whether a remote role pays by the candidate's location, and the date the role is needed by (YYYY-MM-DD). Only what the person said or the organisation's conventions state; ask about what is unclear.",
    input: RequisitionId.extend({
      zone: z.string().max(60).nullable().optional(),
      kind: z
        .enum(["permanent", "fixed_term", "contract_hourly", "part_time", "intern"])
        .optional(),
      basis: z.enum(["annual", "monthly", "daily", "hourly"]).optional(),
      currency: z
        .string()
        .regex(/^[A-Za-z]{3}$/)
        .refine(isCurrencyCode, "a real ISO currency code")
        .optional(),
      hoursPerWeek: z.number().min(1).max(80).nullable().optional(),
      daysPerWeek: z.number().min(1).max(7).nullable().optional(),
      contractMonths: z.number().int().min(1).max(120).nullable().optional(),
      extendable: z.boolean().nullable().optional(),
      contractType: z.string().max(30).nullable().optional(),
      paysByLocation: z.boolean().optional(),
      neededBy: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .nullable()
        .optional(),
    }),
    risk: "write",
    capability: "pipeline.requisitions",
    describe: (i) =>
      `Set pay terms${i.zone ? ` (${i.zone})` : ""}${i.kind ? `: ${i.kind.replace(/_/g, " ")}` : ""}${i.basis ? `, ${i.basis}` : ""}${i.currency ? `, ${i.currency.toUpperCase()}` : ""}${i.neededBy ? `, needed by ${i.neededBy}` : ""}`,
    run: async (ctx, i) => {
      const { updateRequisitionPayTermsCore } = await import("@/lib/pay-settings.server");
      const { requisitionId, zone, currency, ...rest } = i;
      const terms = Object.fromEntries(
        Object.entries({
          ...rest,
          ...(currency ? { currency: currency.toUpperCase() } : {}),
        }).filter(([, v]) => v !== undefined),
      );
      const out = await updateRequisitionPayTermsCore(await actor(ctx), {
        id: requisitionId,
        ...(zone !== undefined ? { zone } : {}),
        terms,
      });
      return { ok: true, ...out };
    },
  });

  registerTool({
    name: "save_weights",
    description:
      "Save the candidate-scoring weights on a draft requisition: the six built-in weights plus any custom dimensions (key, label, hint, weight; at most 4), all integers that together sum to 100 — one in approval must be sent back for changes first.",
    input: RequisitionId.extend({
      skills: z.number().int().min(0).max(100),
      experience: z.number().int().min(0).max(100),
      career: z.number().int().min(0).max(100),
      impact: z.number().int().min(0).max(100),
      education: z.number().int().min(0).max(100),
      social: z.number().int().min(0).max(100),
      custom: z
        .array(
          z.object({
            key: z.string().max(40),
            label: z.string().max(60),
            hint: z.string().max(300),
            weight: z.number().int().min(0).max(100),
          }),
        )
        .max(4)
        .optional(),
    }),
    risk: "write",
    capability: "pipeline.requisitions",
    describe: () => "Save candidate-scoring weights",
    run: async (ctx, i) => {
      const { requisitionId, custom, ...w } = i;
      const { saveRequisitionWeightsCore } = await import("@/lib/requisitions.server");
      // Totals and custom-dimension rules are checked by the core (weightsProblem).
      await saveRequisitionWeightsCore(await actor(ctx), requisitionId, w, custom ?? []);
      return { ok: true };
    },
  });

  registerTool({
    name: "submit_requisition_for_approval",
    description:
      "Send a complete draft requisition into the approval chain (Department Head → HR head → CBO).",
    input: RequisitionId,
    risk: "write",
    capability: "pipeline.requisitions",
    describe: () => "Submit the requisition for Department Head approval",
    run: async (ctx, i) => {
      const { advanceRequisitionCore } = await import("@/lib/requisitions.server");
      await advanceRequisitionCore(await actor(ctx), {
        id: i.requisitionId,
        status: "pending_dh",
        comment: "Submitted by the requisition agent.",
      });
      return { ok: true, status: "pending_dh" };
    },
  });

  registerTool({
    name: "find_similar_jds",
    description:
      "Approved job descriptions of the organisation's other requisitions with a similar title — check before drafting so the same role is not written twice. Returns each one's requisition code, title, experience band, purpose and must-haves.",
    input: RequisitionId,
    risk: "read",
    capability: "pipeline.requisitions",
    run: async (ctx, i) => {
      const r = await loadRequisition(ctx.orgId, i.requisitionId);
      const words = r.title
        .split(/\s+/)
        .map((w) => w.replace(/[^\p{L}\p{N}+#.-]/gu, ""))
        .filter((w) => w.length >= 3)
        .slice(0, 5);
      if (!words.length) return [];
      const rows = await db
        .select({
          requisitionId: requisitions.id,
          code: requisitions.code,
          title: requisitions.title,
          experienceMin: requisitions.experienceMin,
          experienceMax: requisitions.experienceMax,
          location: requisitions.location,
          jdVersion: jobDescriptions.version,
          purpose: jobDescriptions.purpose,
          mustHave: jobDescriptions.mustHave,
        })
        .from(jobDescriptions)
        .innerJoin(
          requisitions,
          and(
            eq(requisitions.id, jobDescriptions.requisitionId),
            eq(requisitions.orgId, ctx.orgId),
          ),
        )
        .where(
          and(
            eq(jobDescriptions.orgId, ctx.orgId),
            eq(jobDescriptions.status, "approved"),
            ne(jobDescriptions.requisitionId, r.id),
            // A role the organisation rejected is no template for a new one.
            ne(requisitions.status, "rejected"),
            or(...words.map((w) => ilike(requisitions.title, `%${w}%`))),
          ),
        )
        .orderBy(desc(jobDescriptions.createdAt))
        .limit(20);
      // One (the latest approved) per requisition, at most five.
      const seen = new Set<string>();
      return rows
        .filter((x) => !seen.has(x.requisitionId) && seen.add(x.requisitionId))
        .slice(0, 5)
        .map((x) => ({ ...x, purpose: (x.purpose ?? "").slice(0, 400) }));
    },
  });

  registerTool({
    name: "submit_reused_jd",
    description:
      "File another requisition's approved job description, word for word, as this requisition's next version for Department Head review — use it instead of drafting when find_similar_jds shows the same role (same title, level and must-haves). A person still approves it.",
    input: RequisitionId.extend({ sourceRequisitionId: z.string().uuid() }),
    risk: "write",
    capability: "pipeline.requisitions",
    describe: () => "Reuse an approved job description from a similar role",
    run: async (ctx, i) => {
      const r = await loadRequisition(ctx.orgId, i.requisitionId);
      if (!["approved", "pending_dh", "pending_hr", "pending_cbo"].includes(r.status)) {
        throw new Error(
          `The requisition is ${r.status}; JDs are filed for submitted or approved requisitions.`,
        );
      }
      if (i.sourceRequisitionId === r.id) throw new Error("Pick another requisition's JD.");
      // Reuse is for a role's first JD. A version sent back for changes is
      // revised with submit_jd_version — reusing again would ignore the feedback.
      const [latest] = await db
        .select({ status: jobDescriptions.status })
        .from(jobDescriptions)
        .where(and(eq(jobDescriptions.requisitionId, r.id), eq(jobDescriptions.orgId, ctx.orgId)))
        .orderBy(desc(jobDescriptions.version))
        .limit(1);
      if (latest)
        throw new Error(
          "This requisition already has a JD version — revise it with submit_jd_version (address the reviewer's feedback) instead of reusing another role's JD.",
        );
      const src = await loadRequisition(ctx.orgId, i.sourceRequisitionId);
      if (src.status === "rejected")
        throw new Error(`${src.code} was rejected; its JD is not reused.`);
      const [jd] = await db
        .select()
        .from(jobDescriptions)
        .where(
          and(
            eq(jobDescriptions.requisitionId, src.id),
            eq(jobDescriptions.orgId, ctx.orgId),
            eq(jobDescriptions.status, "approved"),
          ),
        )
        .orderBy(desc(jobDescriptions.version))
        .limit(1);
      if (!jd) throw new Error(`${src.code} has no approved job description to reuse.`);
      const { saveJobDescriptionCore } = await import("@/lib/requisitions.server");
      const saved = await saveJobDescriptionCore(await actor(ctx), {
        requisitionId: r.id,
        jd: {
          purpose: jd.purpose ?? "",
          responsibilities: jd.responsibilities ?? "",
          must_have: jd.mustHave ?? [],
          good_to_have: jd.goodToHave ?? [],
          qualifications: jd.qualifications ?? "",
          success_factors: jd.successFactors ?? "",
          reporting_to: jd.reportingTo ?? "",
          full_text: jd.fullText ?? "",
        },
        templateId: jd.templateId,
        templateName: jd.templateName,
      },
      // Another role's JD may carry its own band, location or reporting line:
      // a person always checks it, even where the requisition's approval covers a draft.
      { forceReview: true },
      );
      const { writeAudit } = await import("../audit");
      await writeAudit({
        actor: `agent:jd:${ctx.runId}`,
        orgId: ctx.orgId,
        action: "jd.reused",
        entityType: "job_description",
        entityId: saved.id,
        detail: { requisition_id: r.id, source_requisition: src.code, source_jd_id: jd.id },
      });
      const { postFiledJd } = await import("../desk/desk.server");
      await postFiledJd(ctx.orgId, ctx.runId, saved.id, false);
      return { jdId: saved.id, version: saved.version, status: saved.status, reusedFrom: src.code };
    },
  });

  registerTool({
    name: "submit_jd_version",
    description:
      "Draft the job description for the requisition with the organisation's JD template and file it as the next version for Department Head review. Pass revisionNotes to address reviewer feedback, and templateName when the reviewer asked for a specific JD template by name.",
    input: RequisitionId.extend({
      revisionNotes: z.string().max(4000).optional(),
      templateName: z.string().min(1).max(200).optional(),
    }),
    risk: "write",
    capability: "pipeline.requisitions",
    skills: ["jd_generate"],
    describe: (i) =>
      i.revisionNotes
        ? "Revise and resubmit the job description"
        : "Draft and submit the job description",
    run: async (ctx, i) => {
      const r = await loadRequisition(ctx.orgId, i.requisitionId);
      if (!["approved", "pending_dh", "pending_hr", "pending_cbo"].includes(r.status)) {
        throw new Error(
          `The requisition is ${r.status}; JDs are drafted for submitted or approved requisitions.`,
        );
      }
      const [dept] = r.departmentId
        ? await db
            .select({ name: departments.name })
            .from(departments)
            .where(and(eq(departments.id, r.departmentId), eq(departments.orgId, ctx.orgId)))
            .limit(1)
        : [];
      const { pickTemplate } = await import("@/lib/templates.server");
      const template = await pickTemplate(
        ctx.orgId,
        "jd",
        `${r.title} ${dept?.name ?? ""}`,
        i.templateName,
      );
      const { generateJdCore } = await import("@/lib/matching.functions");
      const jd = await generateJdCore(ctx.orgId, {
        templateId: template?.id ?? null,
        title: r.title,
        department: dept?.name ?? null,
        location: placeLabel(r.location, r.workMode),
        experienceMin: r.experienceMin,
        experienceMax: r.experienceMax,
        mustHave: r.mustHaveSkills,
        goodToHave: r.goodToHaveSkills,
        responsibilities: [
          r.responsibilities,
          i.revisionNotes ? `Reviewer feedback to address: ${i.revisionNotes}` : null,
        ]
          .filter(Boolean)
          .join("\n\n"),
        education: r.educationRequirement,
        reportingTo: r.hiringManager,
        employment: employmentWords(r.kindOfWork, r.contractMonths, r.extendable),
      });
      const { saveJobDescriptionCore } = await import("@/lib/requisitions.server");
      const saved = await saveJobDescriptionCore(await actor(ctx), {
        requisitionId: r.id,
        jd,
        templateId: template?.id ?? null,
        templateName: template?.name ?? null,
      });
      // Tell the hiring-desk thread (if any) which template shaped this draft.
      const { noteJdTemplate } = await import("../desk/desk.server");
      await noteJdTemplate(ctx.orgId, ctx.runId, saved.version, template);
      const { postFiledJd } = await import("../desk/desk.server");
      await postFiledJd(ctx.orgId, ctx.runId, saved.id, false);
      return {
        jdId: saved.id,
        version: saved.version,
        // "approved": the requisition's approval covered it (one-level organisations) — no review to request.
        status: saved.status,
        template: template ? `${template.name} (${template.reason})` : "none — built-in format",
        purpose: jd.purpose,
        mustHave: jd.must_have,
      };
    },
  });

  registerTool({
    name: "import_jd_version",
    description:
      "File the person's OWN job description for the requisition, word for word, as the next version for Department Head review — use this instead of submit_jd_version whenever they gave you a JD. Leave jdText out to take the JD they attached or pasted into this hiring thread; pass jdText only when the run has no thread. Blank must-have / good-to-have skills and experience on the requisition are filled from it; nothing already set is overwritten. It always goes to the department head for review. Refuses (files nothing) when the document is not a job description — a proposal, tender, brochure or CV — or has no duties and must-have skills.",
    input: RequisitionId.extend({
      jdText: z.string().min(200).max(30000).optional(),
    }),
    capability: "pipeline.requisitions",
    risk: "write",
    skills: ["jd_import"],
    describe: () => "File the person's own job description for review",
    run: async (ctx, i) => {
      const r = await loadRequisition(ctx.orgId, i.requisitionId);
      if (!["approved", "pending_dh", "pending_hr", "pending_cbo"].includes(r.status)) {
        throw new Error(
          `The requisition is ${r.status}; JDs are filed for submitted or approved requisitions.`,
        );
      }
      let jdText = i.jdText?.trim() ?? "";
      if (!jdText) {
        // Read the JD straight from the person's message so it is never retyped by the model.
        const [run] = await db
          .select({ conversationId: agentRuns.conversationId })
          .from(agentRuns)
          .where(and(eq(agentRuns.id, ctx.runId), eq(agentRuns.orgId, ctx.orgId)))
          .limit(1);
        if (run?.conversationId) {
          const recent = await db
            .select({ body: hiringMessages.body, card: hiringMessages.card })
            .from(hiringMessages)
            .where(
              and(
                eq(hiringMessages.conversationId, run.conversationId),
                eq(hiringMessages.orgId, ctx.orgId),
                eq(hiringMessages.role, "user"),
              ),
            )
            .orderBy(desc(hiringMessages.createdAt))
            .limit(50);
          // An attached JD (file or long paste) wins; else their latest long message.
          const attached = recent.find(
            (m) => (m.card as { type?: string } | null)?.type === "own_jd",
          );
          jdText =
            (attached ?? recent.find((m) => m.body.trim().length >= 200))?.body.trim() ?? "";
        }
      }
      if (!jdText) {
        throw new Error(
          "No job description found — ask the person to paste their JD into this thread, or use the requisition page's “I already have a JD”.",
        );
      }
      const { importJdCore } = await import("@/lib/matching.functions");
      const parsed = await importJdCore(ctx.orgId, { jdText, title: r.title });
      const { saveJobDescriptionCore } = await import("@/lib/requisitions.server");
      const saved = await saveJobDescriptionCore(
        await actor(ctx),
        {
          requisitionId: r.id,
          // The person's own text is the JD; the model only structures the fields around it.
          jd: { ...parsed, full_text: jdText },
        },
        // A person's own document is always checked by the department head.
        { forceReview: true },
      );

      const { postFiledJd } = await import("../desk/desk.server");
      await postFiledJd(ctx.orgId, ctx.runId, saved.id, true);

      // Same blanks-only fill as the requisition page's import.
      const patch: Partial<typeof requisitions.$inferInsert> = {};
      if (parsed.must_have.length && !r.mustHaveSkills.length)
        patch.mustHaveSkills = parsed.must_have;
      if (parsed.good_to_have.length && !r.goodToHaveSkills.length)
        patch.goodToHaveSkills = parsed.good_to_have;
      if (
        (parsed.experience_min || parsed.experience_max) &&
        !r.experienceMin &&
        !r.experienceMax
      ) {
        patch.experienceMin = Math.round(parsed.experience_min);
        patch.experienceMax = Math.round(Math.max(parsed.experience_max, parsed.experience_min));
      }
      if (Object.keys(patch).length) {
        await db
          .update(requisitions)
          .set(patch)
          .where(and(eq(requisitions.id, r.id), eq(requisitions.orgId, ctx.orgId)));
      }
      return {
        jdId: saved.id,
        version: saved.version,
        // "approved": the requisition's approval covered it (one-level) — no review to request.
        status: saved.status,
        purpose: parsed.purpose,
        mustHave: parsed.must_have,
        filledOnRequisition: Object.keys(patch),
      };
    },
  });

  registerTool({
    name: "enable_internal_posting",
    description: "Open an approved requisition to employees on the internal job board (IJP).",
    input: RequisitionId,
    risk: "write",
    capability: "sourcing.distribution",
    describe: () => "Post the requisition on the internal job board",
    run: async (ctx, i) => {
      const r = await loadRequisition(ctx.orgId, i.requisitionId);
      if (r.status !== "approved") throw new Error("Only approved requisitions can be posted.");
      const { setRequisitionIjpCore } = await import("@/lib/requisitions.server");
      await setRequisitionIjpCore(await actor(ctx), r.id, true);
      return { ok: true };
    },
  });

  registerTool({
    name: "publish_to_job_board",
    description:
      "Publish an approved requisition on a connected job board (LinkedIn, Indeed or Naukri). Anyone the agent works for may request it; the HR head approves the post (with its text) and it is published as the approving HR head — unless the organisation pre-approved this board for an Autonomous agent.",
    input: RequisitionId.extend({
      provider: z.enum(["linkedin", "indeed", "naukri"]),
      postText: z.string().max(3000).optional(),
    }),
    risk: "external",
    capability: "sourcing.distribution",
    templateOf: (i) => `job_board:${i.provider}`,
    approverRole: "hr_head",
    describe: (i) => `Publish the requisition on ${i.provider}`,
    run: async (ctx, i) => {
      const a = await actor(ctx);
      const { publishToBoardImpl } = await import("../boards/publish.server");
      return publishToBoardImpl({
        orgId: ctx.orgId,
        actor: { memberEmail: a.memberEmail, userId: a.userId },
        requisitionId: i.requisitionId,
        provider: i.provider,
        postText: i.postText?.trim() || null,
      });
    },
  });

  /* ----------------------------------------------------------- copilot */

  registerTool({
    name: "start_agent",
    description:
      "Hand a piece of work to a specialist agent: requisition (draft and submit a new role), jd (draft or revise a JD for an existing requisition), publishing (post an approved role), distribution (advertise an approved role across the job portals and chase the CVs they send back), intake (score and review an approved role's applicants), screening (screen its shortlisted candidates), interview (book next rounds), evaluation (debrief a candidate and ask for the hiring decision), offer (draft and route an offer) or onboarding (collect documents and prepare release). The person confirms before it starts.",
    input: z.object({
      agent: z.enum([
        "requisition",
        "jd",
        "publishing",
        "distribution",
        "intake",
        "screening",
        "interview",
        "evaluation",
      ]),
      goal: z.string().min(10).max(2000),
      requisitionId: z.string().uuid().optional(),
    }),
    risk: "write",
    describe: (i) => `Start the ${i.agent} agent: ${i.goal.slice(0, 120)}`,
    run: async (ctx, i) => {
      const { isWorkflowsOnly, WORKFLOWS_ONLY_MESSAGE } = await import("@/lib/capabilities.server");
      if (await isWorkflowsOnly(ctx.orgId)) throw new Error(WORKFLOWS_ONLY_MESSAGE);
      if (i.agent !== "requisition" && !i.requisitionId) {
        throw new Error("Only the requisition agent can start without a requisitionId.");
      }
      if (i.requisitionId) await loadRequisition(ctx.orgId, i.requisitionId);
      const { startRun } = await import("./runtime.server");
      const { runId } = await startRun({
        orgId: ctx.orgId,
        agentType: i.agent,
        principalUserId: ctx.principalUserId,
        goal: i.requisitionId ? `${i.goal}\n\nRequisition id: ${i.requisitionId}` : i.goal,
        subjectType: i.requisitionId ? "requisition" : null,
        subjectId: i.requisitionId ?? null,
      });
      return { started: i.agent, runId };
    },
  });
}

/** Requisitions the orchestrator should not double-dispatch (active runs). */
export async function activeRunFor(
  orgId: string,
  agentType: string,
  requisitionId: string,
): Promise<boolean> {
  const { agentRuns } = await import("@db/schema");
  const [row] = await db
    .select({ id: agentRuns.id })
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.orgId, orgId),
        eq(agentRuns.agentType, agentType as never),
        eq(agentRuns.subjectId, requisitionId),
        inArray(agentRuns.status, ["queued", "running", "awaiting_human"]),
      ),
    )
    .limit(1);
  return Boolean(row);
}

/** The kind of work as a JD states it (pure): never pay, which stays inside the organisation. */
export function employmentWords(
  kind: string,
  months: number | null,
  extendable: boolean | null,
): string {
  const words: Record<string, string> = {
    permanent: "Permanent, full-time",
    fixed_term: "Fixed-term contract",
    contract_hourly: "Contract",
    part_time: "Part-time",
    intern: "Internship",
  };
  const base = words[kind] ?? "Permanent, full-time";
  if (!months || (kind !== "fixed_term" && kind !== "contract_hourly" && kind !== "intern"))
    return base;
  return `${base}, ${months} months${extendable ? ", can be extended" : ""}`;
}
