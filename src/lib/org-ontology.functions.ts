/**
 * Organisation ontology (governance roles): the domain → family → skill → role
 * map and the roles emerging from combinations of established ones, built
 * deterministically from this organisation's requisitions and candidate pool
 * (src/lib/org-ontology.ts). A person may ask for a suggested name for a new
 * role (one gateway call: titles and skills are fenced as untrusted, the reply
 * is schema-validated) and confirms the role into job architecture (master
 * data, audited); the judgement on the suggestion is captured for training.
 */
import { createServerFn } from "@tanstack/react-start";

import { z } from "zod";

import { db } from "../server/db";
import { loadOntology } from "../server/org-ontology.server";
import { masterItems } from "@db/schema";
import { assertRole, requireOrg, requirePlatformAdmin } from "./auth.middleware";
import { writeAudit } from "../server/audit";
import { organizations } from "@db/schema";
import { eq } from "drizzle-orm";
import type { OrgOntology } from "./org-ontology";

export type * from "./org-ontology";

const ROLES = ["hr_head", "president_cbo"] as const;

export const readOrgOntology = createServerFn({ method: "POST" })
  .middleware([requireOrg])
  .handler(async ({ context }): Promise<OrgOntology> => {
    await assertRole(context.userId, context.orgId, [...ROLES]);
    return loadOntology(context.orgId);
  });

/**
 * The same role map for any organisation, read-only, for the product super
 * admin on the Talent Brain. Audited as a cross-tenant read.
 */
export const readOrgOntologyFor = createServerFn({ method: "POST" })
  .middleware([requirePlatformAdmin])
  .validator((input: unknown) => z.object({ orgId: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }): Promise<OrgOntology> => {
    const [org] = await db
      .select({ id: organizations.id })
      .from(organizations)
      .where(eq(organizations.id, data.orgId))
      .limit(1);
    if (!org) throw new Error("That organisation no longer exists.");
    await writeAudit({
      actor: context.email,
      actorUserId: context.userId,
      orgId: data.orgId,
      action: "platform.ontology.read",
      entityType: "organization",
      entityId: data.orgId,
    });
    return loadOntology(data.orgId);
  });

/** When the stored insights were built, and whether a rebuild is pending. */
export const readInsightBuild = createServerFn({ method: "POST" })
  .middleware([requireOrg])
  .handler(async ({ context }) => {
    await assertRole(context.userId, context.orgId, [...ROLES]);
    const { buildStatus } = await import("../server/insights.server");
    return buildStatus(context.orgId);
  });

/**
 * "Rebuild now": open the offline window for this organisation until its new
 * CVs and requisitions are all read (src/server/insights.server.ts). Audited.
 */
export const requestInsightRebuild = createServerFn({ method: "POST" })
  .middleware([requireOrg])
  .handler(async ({ context }) => {
    await assertRole(context.userId, context.orgId, [...ROLES]);
    const { requestRebuild } = await import("../server/insights.server");
    await requestRebuild(context.orgId, context.userId);
    const { writeAudit } = await import("../server/audit");
    await writeAudit({
      actor: `user:${context.userId}`,
      orgId: context.orgId,
      actorUserId: context.userId,
      action: "insights.rebuild_requested",
      entityType: "organization",
      detail: {},
    });
    return { ok: true as const };
  });

/** Search the ontology by meaning (nearest concepts) and by the words CVs use. */
export const searchOntologyMeaning = createServerFn({ method: "POST" })
  .middleware([requireOrg])
  .validator((input: unknown) => z.object({ q: z.string().trim().min(2).max(80) }).parse(input))
  .handler(async ({ context, data }) => {
    await assertRole(context.userId, context.orgId, [...ROLES]);
    const { searchMeaning } = await import("../server/ontology/concept-ontology.server");
    return searchMeaning(context.orgId, data.q);
  });

/** Suggest a clear, conventional name for an emerging role. The person decides. */
export const suggestRoleName = createServerFn({ method: "POST" })
  .middleware([requireOrg])
  .validator((input: unknown) => z.object({ roleId: z.string().min(1).max(120) }).parse(input))
  .handler(
    async ({ context, data }): Promise<{ name: string; reason: string } | { error: string }> => {
      await assertRole(context.userId, context.orgId, [...ROLES]);
      const ont = await loadOntology(context.orgId);
      const role = ont.emerging.find((e) => e.id === data.roleId);
      if (!role) return { error: "That role is no longer detected." };
      const parents = role.parents.map(
        (p) => [...ont.roles, ...ont.emerging].find((r) => r.id === p)?.name ?? p,
      );
      const { INJECTION_RULES, aiJson, untrusted } = await import("./ai-gateway.server");
      const res = await aiJson<{ name: string; reason: string }>({
        orgId: context.orgId,
        feature: "talent_brain",
        system: `${INJECTION_RULES}\n\nYou name job roles for an organisation's job architecture. Given the job titles its requisitions used, the skills they asked for and the established roles the new role grew out of, return the clearest conventional name a recruiter in the ${ont.domain.name} industry would recognise (2 to 5 words, no seniority level), and one sentence on why. Return JSON {"name": string, "reason": string}.`,
        prompt: `Established parent roles: ${parents.join(" + ")}\n\n${untrusted("job_titles", role.titles.join("\n"))}\n\n${untrusted("skills", role.skills.join(", "))}`,
        schema: z.object({ name: z.string().min(2).max(60), reason: z.string().max(300) }),
      });
      if (!res.ok)
        return {
          error: "No suggestion available right now — confirm the detected name or type your own.",
        };
      return { name: res.data.name.trim(), reason: res.data.reason.trim() };
    },
  );

/** Confirm an emerging role into job architecture (master data role titles). */
export const confirmEmergingRole = createServerFn({ method: "POST" })
  .middleware([requireOrg])
  .validator((input: unknown) =>
    z
      .object({
        roleId: z.string().min(1).max(120),
        name: z.string().trim().min(2).max(80),
        suggested: z.string().max(80).nullable().optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }): Promise<{ ok: true; name: string }> => {
    await assertRole(context.userId, context.orgId, [...ROLES]);
    const ont = await loadOntology(context.orgId);
    const role = ont.emerging.find((e) => e.id === data.roleId);
    if (!role) throw new Error("That role is no longer detected.");
    await db
      .insert(masterItems)
      .values({
        orgId: context.orgId,
        kind: "role_title",
        name: data.name,
        category: "emerging role",
      })
      .onConflictDoNothing();
    const { writeAudit } = await import("../server/audit");
    await writeAudit({
      actor: `user:${context.userId}`,
      orgId: context.orgId,
      actorUserId: context.userId,
      action: "ontology.role_confirmed",
      entityType: "role_title",
      detail: {
        name: data.name,
        detected: role.name,
        parents: role.parents,
        requisitions: role.requisitions,
      },
    });
    // a person's decision shows at once: rebuild the stored ontology now
    const { buildOntologyNow } = await import("../server/insights.server");
    await buildOntologyNow(context.orgId);
    if (data.suggested) {
      const { captureFeedback } = await import("../server/training/capture.server");
      await captureFeedback({
        orgId: context.orgId,
        source: "ontology_role_name",
        label:
          data.suggested.trim().toLowerCase() === data.name.trim().toLowerCase()
            ? "accepted"
            : "edited",
        original: { name: data.suggested },
        corrected: { name: data.name },
        actorUserId: context.userId,
      });
    }
    return { ok: true, name: data.name };
  });

export type PoolGap = {
  requirement: string;
  /** Share of the role's reviewed candidates whose CV shows this must-have. */
  metPct: number;
  met: number;
};
export type RolePoolGaps = {
  requisitionId: string;
  title: string;
  code: string;
  /** Candidates whose requirements were reviewed (the role's top of the pool). */
  reviewed: number;
  strong: number;
  /** Must-haves, hardest first. */
  gaps: PoolGap[];
};

/**
 * Where the pool falls short, per open role: for each must-have, how many of
 * the reviewed candidates' CVs show it (from the requirement verdicts behind
 * Shortlists). Read-only and free — no AI call.
 */
export const readPoolGaps = createServerFn({ method: "POST" })
  .middleware([requireOrg])
  .handler(async ({ context }): Promise<RolePoolGaps[]> => {
    await assertRole(context.userId, context.orgId, [...ROLES]);
    const { and, eq, sql } = await import("drizzle-orm");
    const { profileMatchScores, requisitions } = await import("@db/schema");
    // Counted in Postgres: the requirement verdicts run to megabytes for a
    // large pool, and only the per-role tallies are needed.
    const open = and(
      eq(profileMatchScores.orgId, context.orgId),
      eq(requisitions.orgId, context.orgId),
      eq(profileMatchScores.reviewStage, "judged"),
      sql`${requisitions.status} not in ('closed', 'rejected')`,
    );
    const [roles, tallies] = await Promise.all([
      db
        .select({
          requisitionId: profileMatchScores.requisitionId,
          title: requisitions.title,
          code: requisitions.code,
          reviewed: sql<number>`count(*)::int`,
          strong: sql<number>`(count(*) filter (where coalesce(${profileMatchScores.overallScore}, 0) >= 70))::int`,
        })
        .from(profileMatchScores)
        .innerJoin(requisitions, eq(requisitions.id, profileMatchScores.requisitionId))
        .where(open)
        .groupBy(profileMatchScores.requisitionId, requisitions.title, requisitions.code),
      db
        .select({
          requisitionId: profileMatchScores.requisitionId,
          requirement: sql<string>`q->>'requirement'`,
          met: sql<number>`(count(*) filter (where q->>'verdict' = 'met'))::int`,
        })
        .from(profileMatchScores)
        .innerJoin(requisitions, eq(requisitions.id, profileMatchScores.requisitionId))
        .innerJoin(
          sql`jsonb_array_elements(case when jsonb_typeof(${profileMatchScores.requirements}) = 'array' then ${profileMatchScores.requirements} else '[]'::jsonb end) as q`,
          sql`true`,
        )
        .where(and(open, sql`q->>'kind' = 'must'`, sql`coalesce(q->>'requirement', '') <> ''`))
        .groupBy(profileMatchScores.requisitionId, sql`q->>'requirement'`),
    ]);
    const byReq = new Map<string, PoolGap[]>();
    for (const t of tallies) {
      const list = byReq.get(t.requisitionId) ?? [];
      list.push({ requirement: t.requirement, met: t.met, metPct: 0 });
      byReq.set(t.requisitionId, list);
    }
    return roles
      .map((r) => ({
        requisitionId: r.requisitionId,
        title: r.title,
        code: r.code,
        reviewed: r.reviewed,
        strong: r.strong,
        gaps: (byReq.get(r.requisitionId) ?? [])
          .map((g) => ({ ...g, metPct: Math.round((100 * g.met) / Math.max(1, r.reviewed)) }))
          .sort((a, b) => a.metPct - b.metPct || a.requirement.localeCompare(b.requirement)),
      }))
      .sort(
        (a, b) =>
          (a.gaps[0]?.metPct ?? 100) - (b.gaps[0]?.metPct ?? 100) || a.title.localeCompare(b.title),
      );
  });
