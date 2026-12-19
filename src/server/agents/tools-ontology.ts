/**
 * Ontology tools for conversational hiring (read-only). They let the copilot
 * and the requisition agent answer "I need a forward deployment resource"
 * with what the role is in this organisation's ontology — must-haves,
 * good-to-haves, where it comes from, how often it is asked for — and whether
 * people who fit it are already in the pool, before anyone opens a
 * requisition. Neither tool changes anything; a person decides what happens.
 */
import { z } from "zod";

import { findRoleProfile } from "@/lib/org-ontology";
import { loadOntology } from "../org-ontology.server";
import { registerTool } from "./registry";
import { poolSkillSearch } from "../candidates/pool-skill-search.server";

export function registerOntologyTools(): void {
  registerTool({
    name: "get_role_profile",
    description:
      'Look up a role in the organisation\'s ontology from how the person described it ("a forward deployment resource", "AI engineer"): its must-have and good-to-have skills, the roles it grew out of, the titles used for it, how many requisitions asked for it and how many people in the pool fit. Returns found: false with the known roles when nothing matches.',
    input: z.object({ request: z.string().min(2).max(300) }),
    risk: "read",
    run: async (ctx, i) => {
      const ont = await loadOntology(ctx.orgId);
      const profile = findRoleProfile(ont, i.request);
      if (profile) return { found: true, ...profile };
      return {
        found: false,
        domain: ont.domain.name,
        knownRoles: [...ont.roles.map((r) => r.name), ...ont.emerging.map((e) => e.name)],
      };
    },
  });

  registerTool({
    name: "check_talent_availability",
    description:
      "Check whether people who fit a role are already in the organisation's talent pool, before a requisition exists. Give the role title and its must-have skills (from get_role_profile or the person). Returns how many cover most of the skills (strong), half of them (partial), how many of those are internal employees, and the best matches.",
    input: z.object({
      title: z.string().min(2).max(120),
      skills: z.array(z.string().min(1).max(80)).min(1).max(12),
      experienceMin: z.number().int().min(0).max(40).optional(),
      experienceMax: z.number().int().min(0).max(50).optional(),
      location: z.string().max(120).optional(),
    }),
    risk: "read",
    // candidate names and CV-derived reasons are third-party text
    untrustedOutput: true,
    skills: ["talent_search"],
    run: async (ctx, i) => talentAvailability(ctx.orgId, i),
  });
}

/**
 * Strong and partial fits for a role in the talent pool, how many are
 * internal and the best five. Shared by the agent tool above and the HR
 * copilot, on the same deterministic search as cv_keyword_search
 * (src/server/candidates/pool-skill-search.server.ts): the skills are read
 * through the thesaurus only, the whole pool is counted, and the title is a
 * label — the same skills and filters always give the same numbers and names.
 * Candidate names are third-party text: callers fence them as untrusted.
 */
export async function talentAvailability(
  orgId: string,
  i: {
    title: string;
    skills: string[];
    experienceMin?: number | undefined;
    experienceMax?: number | undefined;
    location?: string | undefined;
  },
) {
  const res = await poolSkillSearch(orgId, {
    skills: i.skills,
    match: "most",
    experienceMin: i.experienceMin,
    experienceMax: i.experienceMax,
    location: i.location,
    limit: 5,
  });
  return {
    searchedFor: res.searchedAs.map((s) => s.keyword),
    searchedAs: res.searchedAs,
    filters: res.filters,
    strong: res.strong,
    partial: res.partial,
    internal: res.internal,
    best: res.rows.map((m) => ({
      candidateId: m.candidateId,
      name: m.name,
      page: `/candidates/${m.candidateId}`,
      coverage: `${Math.round(m.coverage * 100)}%`,
      experienceYears: m.experienceYears,
      internal: m.internal,
      why: `shows ${m.matched.join(", ")}`,
    })),
  };
}
