import { createServerFn, createServerOnlyFn } from "@tanstack/react-start";
import { and, desc, eq, ilike, inArray } from "drizzle-orm";
import { z } from "zod";

import { requireIdentityInOrg } from "@/lib/auth.middleware";
import { db } from "../server/db";
import {
  applications,
  candidates,
  ontologySnapshots,
  organizations,
  orgMembers,
  platformAdmins,
  requisitions,
  skillEdges,
  skillNodes,
  userRoles,
} from "@db/schema";
import {
  buildOntology,
  prettyName,
  type OntologyBuild,
  type OntologyDemandRow,
  type OntologyNode,
  type OntologySourceRow,
} from "./ontology.server";

export type TalentBrain = OntologyBuild & {
  scope: "org" | "platform";
  orgName: string | null;
  builtAt: string | null;
  history: Array<{
    at: string;
    nodes: number;
    edges: number;
    added: number;
    grown: number;
    dormant: number;
    retired: number;
  }>;
  narrative: string | null;
};

/** The Talent Brain is a governance view: CHRO, HR head, owner or the product super admin. */
const requireBrainAccess = createServerOnlyFn(async function requireBrainAccess(
  userId: string,
  email: string | null,
  wantedOrgId?: string,
) {
  const [member] = await db
    .select({
      orgId: orgMembers.orgId,
      isOwner: orgMembers.isOwner,
      orgName: organizations.name,
    })
    .from(orgMembers)
    .innerJoin(organizations, eq(organizations.id, orgMembers.orgId))
    .where(and(eq(orgMembers.userId, userId), eq(orgMembers.status, "active")))
    .orderBy(orgMembers.createdAt)
    .limit(1);

  let superUser = false;
  if (email) {
    const [pa] = await db
      .select({ id: platformAdmins.id })
      .from(platformAdmins)
      .where(ilike(platformAdmins.email, email.toLowerCase()))
      .limit(1);
    superUser = Boolean(pa);
  }

  // The product super admin may point the brain at any organisation.
  if (wantedOrgId && wantedOrgId !== member?.orgId) {
    if (!superUser) {
      throw new Error("Cross-organisation view is limited to the product super admin.");
    }
    const [org] = await db
      .select({ id: organizations.id, name: organizations.name })
      .from(organizations)
      .where(eq(organizations.id, wantedOrgId))
      .limit(1);
    if (!org) throw new Error("That organisation no longer exists.");
    return {
      orgId: org.id as string | null,
      orgName: org.name ?? null,
      superUser: true,
      own: false,
    };
  }

  if (!member?.orgId) {
    if (superUser) {
      // The product super admin belongs to no tenant: open on the first
      // organisation so the page answers, as Return on Individual does.
      const [first] = await db
        .select({ id: organizations.id, name: organizations.name })
        .from(organizations)
        .orderBy(organizations.createdAt)
        .limit(1);
      return {
        orgId: (first?.id ?? null) as string | null,
        orgName: first?.name ?? null,
        superUser: true,
        own: false,
      };
    }
    throw new Error("You are not part of an organisation yet.");
  }

  if (member.isOwner || superUser) {
    return { orgId: member.orgId as string, orgName: member.orgName ?? null, superUser, own: true };
  }

  const roles = await db
    .select({ role: userRoles.role })
    .from(userRoles)
    .where(and(eq(userRoles.userId, userId), eq(userRoles.orgId, member.orgId as string)));
  const allowed = roles.some((r) => ["president_cbo", "hr_head"].includes(r.role));
  if (!allowed) {
    throw new Error("The Talent Brain is available to the CHRO, HR Head and the account owner.");
  }
  return {
    orgId: member.orgId as string,
    orgName: member.orgName ?? null,
    superUser: false,
    own: true,
  };
});

const loadSources = createServerOnlyFn(async function loadSources(orgId: string | null) {
  const cand = await db
    .select({
      id: candidates.id,
      skills: candidates.skills,
      resumeText: candidates.resumeText,
      createdAt: candidates.createdAt,
      lastSyncedAt: candidates.lastSyncedAt,
    })
    .from(candidates)
    .where(orgId ? eq(candidates.orgId, orgId) : undefined)
    .limit(5000);

  const reqs = await db
    .select({
      id: requisitions.id,
      title: requisitions.title,
      openings: requisitions.openings,
      status: requisitions.status,
      mustHaveSkills: requisitions.mustHaveSkills,
      goodToHaveSkills: requisitions.goodToHaveSkills,
    })
    .from(requisitions)
    .where(orgId ? eq(requisitions.orgId, orgId) : undefined)
    .limit(2000);

  const apps = await db
    .select({ candidateId: applications.candidateId, stage: applications.stage })
    .from(applications)
    .where(orgId ? eq(applications.orgId, orgId) : undefined)
    .limit(10000);

  const prevNodes = await db
    .select({
      slug: skillNodes.slug,
      firstSeenAt: skillNodes.firstSeenAt,
      lastSeenAt: skillNodes.lastSeenAt,
      evidenceCount: skillNodes.evidenceCount,
      status: skillNodes.status,
      category: skillNodes.category,
      aliases: skillNodes.aliases,
    })
    .from(skillNodes)
    .where(orgId ? eq(skillNodes.orgId, orgId) : undefined)
    .limit(5000);

  const snaps = orgId
    ? await db
        .select()
        .from(ontologySnapshots)
        .where(eq(ontologySnapshots.orgId, orgId))
        .orderBy(desc(ontologySnapshots.createdAt))
        .limit(12)
    : await db
        .select()
        .from(ontologySnapshots)
        .orderBy(desc(ontologySnapshots.createdAt))
        .limit(12);

  const hired = new Set(
    apps
      .filter((a) => ["hired", "joined", "offer_accepted", "offer_released"].includes(a.stage))
      .map((a) => a.candidateId),
  );

  const candidatesOut: OntologySourceRow[] = cand.map((c) => ({
    candidateId: c.id,
    skills: Array.isArray(c.skills) ? c.skills : [],
    resumeText: c.resumeText,
    observedAt: (c.lastSyncedAt ?? c.createdAt ?? new Date()).toISOString(),
    hired: hired.has(c.id),
  }));

  const openStatuses = new Set(["approved", "pending_hr", "pending_cbo", "pending_dh", "draft"]);
  const demand: OntologyDemandRow[] = reqs.map((r) => ({
    requisitionId: r.id,
    title: r.title,
    openings: Number(r.openings ?? 1),
    mustHave: Array.isArray(r.mustHaveSkills) ? r.mustHaveSkills : [],
    goodToHave: Array.isArray(r.goodToHaveSkills) ? r.goodToHaveSkills : [],
    open: openStatuses.has(r.status),
  }));

  const previous = prevNodes.map((n) => ({
    slug: n.slug,
    firstSeenAt: n.firstSeenAt.toISOString(),
    lastSeenAt: n.lastSeenAt.toISOString(),
    evidence: Number(n.evidenceCount ?? 0),
    status: n.status ?? "active",
  }));

  // Curation already learned (families, merged aliases) is reused on every read.
  const curated: Record<string, { category?: string; aliases?: string[] }> = {};
  for (const n of prevNodes) {
    const entry: { category?: string; aliases?: string[] } = {};
    if (typeof n.category === "string" && n.category !== "general") entry.category = n.category;
    if (Array.isArray(n.aliases)) entry.aliases = n.aliases;
    if (entry.category || entry.aliases?.length) curated[n.slug] = entry;
  }

  // people who meet each stated requirement (review verdicts, else the concept index)
  const requirementSupply = orgId
    ? await (
        await import("../server/ontology/requirement-supply.server")
      )
        .requirementSupply(orgId)
        .catch(() => ({}))
    : {};
  return {
    candidates: candidatesOut,
    demand,
    previous,
    curated,
    snapshots: snaps,
    requirementSupply,
  };
});

function history(snapshots: Array<typeof ontologySnapshots.$inferSelect>) {
  return snapshots
    .slice()
    .reverse()
    .map((s) => ({
      at: s.createdAt.toISOString(),
      nodes: Number(s.nodeCount ?? 0),
      edges: Number(s.edgeCount ?? 0),
      added: (s.added ?? []).length,
      grown: (s.grown ?? []).length,
      dormant: (s.dormant ?? []).length,
      retired: (s.retired ?? []).length,
    }));
}

/** Read the stored graph (cheap) — falls back to a fresh in-memory build when empty. */
// Building the graph is CPU-bound (seconds on a pool of a few thousand CVs), so
// one build per organisation is shared by concurrent readers and reused for ten
// minutes. Relearn ontology clears it. Keyed by org id; null is the platform view.
const BRAIN_TTL_MS = 10 * 60 * 1000;
const brainCache = new Map<
  string,
  {
    at: number;
    value: Promise<{
      src: Awaited<ReturnType<typeof loadSources>>;
      build: ReturnType<typeof buildOntology>;
    }>;
  }
>();

function cachedBuild(orgId: string | null) {
  const key = orgId ?? "platform";
  const hit = brainCache.get(key);
  if (hit && Date.now() - hit.at < BRAIN_TTL_MS) return hit.value;
  const value = (async () => {
    const src = await loadSources(orgId);
    const build = buildOntology({
      candidates: src.candidates,
      demand: src.demand,
      previous: src.previous,
      requirementSupply: src.requirementSupply,
      aiCategories: src.curated,
    });
    return { src, build };
  })();
  brainCache.set(key, { at: Date.now(), value });
  value.catch(() => brainCache.delete(key));
  return value;
}

export const readTalentBrain = createServerFn({ method: "POST" })
  .middleware([requireIdentityInOrg])
  .validator((input: unknown) =>
    z
      .object({
        scope: z.enum(["org", "platform"]).default("org"),
        orgId: z.string().uuid().optional(),
      })
      .parse(input ?? {}),
  )
  .handler(async ({ data, context }): Promise<TalentBrain> => {
    const email = context.claims?.email ?? null;
    const access = await requireBrainAccess(context.userId, email, data.orgId);
    const platform = data.scope === "platform" && access.superUser;
    if (data.scope === "platform" && !access.superUser) {
      throw new Error("Cross-organisation view is limited to the product super admin.");
    }

    const orgId = platform ? null : access.orgId;
    if (!platform && !orgId) throw new Error("You are not part of an organisation yet.");

    const { src, build } = await cachedBuild(orgId);

    return {
      ...build,
      scope: platform ? "platform" : "org",
      orgName: platform ? "All organisations" : access.orgName,
      builtAt: src.snapshots[0]?.createdAt.toISOString() ?? null,
      history: history(src.snapshots),
      narrative: null,
    };
  });

export type RebuildResult = Pick<TalentBrain, "stats" | "diff" | "narrative" | "history">;

/** A skill as the page shows it: the table row plus its detail strip. */
export type BrainSkill = Pick<
  OntologyNode,
  | "slug"
  | "name"
  | "category"
  | "aliases"
  | "supply"
  | "demand"
  | "evidence"
  | "status"
  | "firstSeenAt"
  | "scarcity"
> & {
  /** Up to six skills most often found alongside it (reskilling paths). */
  with: string[];
};

/**
 * What the Talent Brain page needs, computed on the server. The full graph runs
 * to tens of thousands of skills (8.6 MB for 1,500 CVs); the page shows the
 * twenty most pressured, the fix list and counts, and searches the rest
 * through talentBrainSkills.
 */
export type TalentBrainView = Omit<TalentBrain, "nodes" | "edges" | "diff"> & {
  /** The fix list's gaps and scarce skills, plus the twenty most pressured. */
  nodes: BrainSkill[];
  counts: {
    active: number;
    gaps: number;
    scarce: number;
    dormant: number;
    covered: number;
    /** Some requisition lists skills that the graph knows. */
    listed: boolean;
  };
  newInPeriod: { count: number; names: string[] };
  /** The organisation shown; null for the cross-organisation view. */
  orgId: string | null;
  /** True when the caller is a member of the organisation shown. */
  own: boolean;
  /** Organisations the product super admin may switch between. */
  orgOptions: Array<{ id: string; name: string; status: string }>;
};

const brainScope = z.enum(["org", "platform"]).default("org");

async function brainFor(
  context: { userId: string; claims?: { email?: string | null } | null },
  scope: "org" | "platform",
  wantedOrgId?: string,
) {
  const access = await requireBrainAccess(
    context.userId,
    context.claims?.email ?? null,
    wantedOrgId,
  );
  const platform = scope === "platform" && access.superUser;
  if (scope === "platform" && !access.superUser) {
    throw new Error("Cross-organisation view is limited to the product super admin.");
  }
  const orgId = platform ? null : access.orgId;
  if (!platform && !orgId) throw new Error("You are not part of an organisation yet.");
  const { src, build } = await cachedBuild(orgId);
  return { access, platform, src, build };
}

/** Active skills, most pressured first — the order of the page's skills table. */
const pressuredCache = new WeakMap<OntologyBuild, OntologyNode[]>();
function pressured(build: OntologyBuild) {
  let out = pressuredCache.get(build);
  if (!out) {
    out = build.nodes
      .filter((n) => n.status !== "retired")
      .sort((a, b) => b.scarcity - a.scarcity || b.demand - a.demand || b.supply - a.supply);
    pressuredCache.set(build, out);
  }
  return out;
}

const neighbourCache = new WeakMap<OntologyBuild, (slug: string) => string[]>();
function neighbours(build: OntologyBuild) {
  let fn = neighbourCache.get(build);
  if (!fn) {
    const name = new Map(build.nodes.map((n) => [n.slug, n.name]));
    const bySlug = new Map<string, OntologyBuild["edges"]>();
    for (const e of build.edges) {
      for (const k of [e.from, e.to]) {
        const list = bySlug.get(k) ?? [];
        list.push(e);
        bySlug.set(k, list);
      }
    }
    fn = (slug) =>
      (bySlug.get(slug) ?? [])
        .slice()
        .sort((a, b) => b.count - a.count)
        .slice(0, 6)
        .map((e) => name.get(e.from === slug ? e.to : e.from) ?? "?");
    neighbourCache.set(build, fn);
  }
  return fn;
}

function brainSkill(build: OntologyBuild, n: OntologyNode): BrainSkill {
  return {
    slug: n.slug,
    name: n.name,
    category: n.category,
    aliases: n.aliases,
    supply: n.supply,
    demand: n.demand,
    evidence: n.evidence,
    status: n.status,
    firstSeenAt: n.firstSeenAt,
    scarcity: n.scarcity,
    with: neighbours(build)(n.slug),
  };
}

export const readTalentBrainView = createServerFn({ method: "POST" })
  .middleware([requireIdentityInOrg])
  .validator((input: unknown) =>
    z
      .object({
        scope: brainScope,
        orgId: z.string().uuid().optional(),
        from: z.string().datetime(),
        to: z.string().datetime(),
      })
      .parse(input),
  )
  .handler(async ({ data, context }): Promise<TalentBrainView> => {
    const { access, platform, src, build } = await brainFor(context, data.scope, data.orgId);
    const orgOptions = access.superUser
      ? (
          await db
            .select({
              id: organizations.id,
              name: organizations.name,
              status: organizations.status,
            })
            .from(organizations)
            .limit(500)
        )
          .map((o) => ({ id: o.id, name: o.name, status: o.status ?? "active" }))
          .sort((a, b) => a.name.localeCompare(b.name))
      : [];
    const active = pressured(build);
    const asked = active.filter((n) => n.demand > 0);
    // The fix list names the first six gaps and four scarce skills in graph
    // order; the table shows the twenty most pressured. Counts cover the rest.
    const inGraphOrder = build.nodes.filter((n) => n.status !== "retired" && n.demand > 0);
    const shown = new Map<string, OntologyNode>();
    for (const n of [
      ...inGraphOrder.filter((x) => x.supply === 0).slice(0, 6),
      ...inGraphOrder.filter((x) => x.supply > 0 && x.scarcity >= 70).slice(0, 4),
      ...active.slice(0, 20),
    ])
      shown.set(n.slug, n);
    const from = Date.parse(data.from),
      to = Date.parse(data.to);
    const fresh = build.nodes.filter((n) => {
      const t = Date.parse(n.firstSeenAt);
      return t >= from && t <= to;
    });
    // diff lists every added slug (11k on a large pool); the page does not show it.
    const { nodes: _nodes, edges: _edges, diff: _diff, ...rest } = build;
    return {
      ...rest,
      nodes: [...shown.values()].map((n) => brainSkill(build, n)),
      counts: {
        active: active.length,
        gaps: asked.filter((n) => n.supply === 0).length,
        scarce: asked.filter((n) => n.supply > 0 && n.scarcity >= 70).length,
        dormant: active.filter((n) => n.status === "dormant").length,
        covered: asked.filter((n) => n.supply >= n.demand).length,
        listed: asked.length > 0,
      },
      newInPeriod: { count: fresh.length, names: fresh.slice(0, 8).map((n) => n.name) },
      orgId: platform ? null : access.orgId,
      own: !platform && access.own,
      orgOptions,
      scope: platform ? "platform" : "org",
      orgName: platform ? "All organisations" : access.orgName,
      builtAt: src.snapshots[0]?.createdAt.toISOString() ?? null,
      history: history(src.snapshots),
      narrative: null,
    };
  });

/** The skills table beyond the top twenty: search by name, family or alias, paged. */
export const talentBrainSkills = createServerFn({ method: "POST" })
  .middleware([requireIdentityInOrg])
  .validator((input: unknown) =>
    z
      .object({
        scope: brainScope,
        orgId: z.string().uuid().optional(),
        q: z.string().max(100).default(""),
        offset: z.number().int().min(0).default(0),
        limit: z.number().int().min(1).max(200).default(100),
      })
      .parse(input),
  )
  .handler(async ({ data, context }): Promise<{ total: number; rows: BrainSkill[] }> => {
    const { build } = await brainFor(context, data.scope, data.orgId);
    const needle = data.q.trim().toLowerCase();
    const matches = needle
      ? pressured(build).filter(
          (n) =>
            n.name.toLowerCase().includes(needle) ||
            n.category.toLowerCase().includes(needle) ||
            n.aliases.some((a) => a.toLowerCase().includes(needle)),
        )
      : pressured(build);
    return {
      total: matches.length,
      rows: matches.slice(data.offset, data.offset + data.limit).map((n) => brainSkill(build, n)),
    };
  });

/**
 * Rebuild and persist the ontology: canonicalise skills with the configured model,
 * store nodes/edges/evidence, then record a snapshot so growth and shrink are auditable.
 */
export const rebuildTalentBrain = createServerFn({ method: "POST" })
  .middleware([requireIdentityInOrg])
  .validator((input: unknown) => z.object({}).parse(input ?? {}))
  .handler(async ({ context }): Promise<RebuildResult> => {
    const email = context.claims?.email ?? null;
    const access = await requireBrainAccess(context.userId, email);
    const orgId = access.own ? access.orgId : null;
    if (!orgId) throw new Error("Only a member of the organisation can relearn its Talent Brain.");
    brainCache.delete(orgId);
    brainCache.delete("platform");

    const src = await loadSources(orgId);

    // First pass without AI so the graph exists even when no model is configured.
    let build = buildOntology({
      candidates: src.candidates,
      demand: src.demand,
      previous: src.previous,
      requirementSupply: src.requirementSupply,
      aiCategories: src.curated,
    });

    // AI pass: canonical categories, merged aliases and an executive narrative.
    let engine: string | null = null;
    let narrative: string | null = null;
    try {
      const { aiJson } = await import("./ai-gateway.server");
      const top = build.nodes.slice(0, 220);
      const res = await aiJson<{
        skills?: Array<{ slug: string; category?: string; aliases?: string[] }>;
        narrative?: string;
      }>({
        orgId: access.orgId,
        feature: "talent_brain",
        system:
          "You curate an enterprise talent ontology. Group skills into consistent capability families, " +
          "merge obvious synonyms, and write a short executive reading of supply vs demand. " +
          'Return JSON: {"skills":[{"slug","category","aliases":[]}],"narrative":"..."}.',
        prompt: JSON.stringify({
          organisation: access.orgName,
          openRoles: build.stats.requisitions,
          candidates: build.stats.candidates,
          skills: top.map((n) => ({
            slug: n.slug,
            name: n.name,
            category: n.category,
            supply: n.supply,
            demand: n.demand,
            validated: n.validated,
            status: n.status,
          })),
        }),
      });
      if (res.ok) {
        engine = `${res.provider}/${res.model}`;
        narrative = res.data.narrative?.trim() || null;
        const aiCategories: Record<string, { category?: string; aliases?: string[] }> = {
          ...src.curated,
        };
        for (const s of res.data.skills ?? []) {
          if (!s?.slug) continue;
          const entry: { category?: string; aliases?: string[] } = {};
          if (typeof s.category === "string" && s.category.trim()) entry.category = s.category;
          if (Array.isArray(s.aliases)) entry.aliases = s.aliases;
          aiCategories[s.slug] = entry;
        }
        build = buildOntology({
          candidates: src.candidates,
          demand: src.demand,
          previous: src.previous,
          requirementSupply: src.requirementSupply,
          aiCategories,
        });
      }
    } catch {
      // A model outage must never block the deterministic graph.
    }

    // Persist nodes.
    const now = new Date();
    for (const n of build.nodes) {
      await db
        .insert(skillNodes)
        .values({
          orgId,
          slug: n.slug,
          name: n.name,
          category: n.category,
          aliases: n.aliases,
          supply: n.supply,
          demand: n.demand,
          validated: n.validated,
          evidenceCount: n.evidence,
          status: n.status,
          firstSeenAt: new Date(n.firstSeenAt),
          lastSeenAt: new Date(n.lastSeenAt),
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [skillNodes.orgId, skillNodes.slug],
          set: {
            name: n.name,
            category: n.category,
            aliases: n.aliases,
            supply: n.supply,
            demand: n.demand,
            validated: n.validated,
            evidenceCount: n.evidence,
            status: n.status,
            lastSeenAt: new Date(n.lastSeenAt),
            updatedAt: now,
          },
        });
    }

    // Retire nodes that lost all live evidence — this is how the graph shrinks.
    const liveSlugs = new Set(build.nodes.map((n) => n.slug));
    const gone = src.previous
      .filter((p: { slug: string }) => !liveSlugs.has(p.slug))
      .map((p: { slug: string }) => p.slug);
    if (gone.length) {
      await db
        .delete(skillNodes)
        .where(and(eq(skillNodes.orgId, orgId), inArray(skillNodes.slug, gone.slice(0, 500))));
      await db
        .delete(skillEdges)
        .where(and(eq(skillEdges.orgId, orgId), inArray(skillEdges.fromSlug, gone.slice(0, 500))));
    }

    // Replace edges for this organisation.
    await db.delete(skillEdges).where(eq(skillEdges.orgId, orgId));
    if (build.edges.length) {
      await db.insert(skillEdges).values(
        build.edges.map((e) => ({
          orgId,
          fromSlug: e.from,
          toSlug: e.to,
          kind: "cooccurs",
          weight: String(e.weight),
          evidenceCount: e.count,
          updatedAt: now,
        })),
      );
    }

    await db.insert(ontologySnapshots).values({
      orgId,
      nodeCount: build.stats.nodeCount,
      edgeCount: build.stats.edgeCount,
      added: build.diff.added.slice(0, 200),
      grown: build.diff.grown.slice(0, 200),
      dormant: build.diff.dormant.slice(0, 200),
      retired: [...new Set([...build.diff.retired, ...gone])].slice(0, 200),
      stats: build.stats,
      model: engine,
    });

    const snaps = await db
      .select()
      .from(ontologySnapshots)
      .where(eq(ontologySnapshots.orgId, orgId))
      .orderBy(desc(ontologySnapshots.createdAt))
      .limit(12);

    // The page reloads its view; the full graph runs to megabytes on a large pool.
    return {
      stats: build.stats,
      diff: { ...build.diff, retired: [...new Set([...build.diff.retired, ...gone])] },
      narrative,
      history: history(snaps),
    };
  });

export { prettyName };
