/**
 * Drains background CV work: claims extraction for new CV versions (A2) and,
 * from A3, archive-import items. Called by the platform scheduler with the cron
 * secret; never public. Rate-limited with every /api/public route (src/server.ts).
 */
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";

import { authenticateCronRequest } from "@/server/cron-auth";

const Body = z.object({
  max: z.number().min(1).max(100).optional(),
});

/** Parallel AI calls per stage; override with CV_PROCESSING_CONCURRENCY. */
const CONCURRENCY = Math.min(
  Math.max(Number(process.env["CV_PROCESSING_CONCURRENCY"]) || 8, 1),
  16,
);

async function run(request: Request) {
  const denied = await authenticateCronRequest(request);
  if (denied) return denied;

  let opts: z.infer<typeof Body> = {};
  try {
    const raw = await request.text();
    if (raw) opts = Body.parse(JSON.parse(raw));
  } catch {
    /* no body is fine — defaults apply */
  }

  try {
    const { drainArchiveImports } = await import("@/server/candidates/archive-import.server");
    const { drainClaimsExtraction } = await import("@/server/candidates/versions.server");
    const { drainProfileMatches } = await import("@/server/candidates/profile-match.server");
    const { startInsights } = await import("@/server/insights-runner.server");
    const { drainLanguageLevels } = await import("@/server/candidates/language-levels.server");
    // The three stages drain independent queues, so they run side by side; each
    // works through its batch with bounded parallel AI calls. Ranking holds off
    // for an organisation until its import and evidence queues are empty.
    const { asBulkWork } = await import("@/server/ai-priority");
    // Bulk: per organisation these AI calls yield to the ones people and agents wait on.
    const [archive, claims, matching, languages] = await asBulkWork(() =>
      Promise.all([
        drainArchiveImports({ limit: Math.min(opts.max ?? 24, 48), concurrency: CONCURRENCY }),
        drainClaimsExtraction({ limit: opts.max ?? 24, concurrency: CONCURRENCY }),
        drainProfileMatches({ limit: 2 }),
        // Spoken-language levels (AI), ten CVs per call; never throws.
        drainLanguageLevels({ limit: 40 }),
      ]),
    );
    // Insight building (thesaurus, CV terms, competencies, meaning links, the
    // ontology) runs only in the offline window or after "Rebuild now", only on
    // new input (src/server/insights.server.ts), and never inside this request:
    // it starts in the background, one build at a time across every pod
    // (src/server/insights-runner.server.ts), so the cron answers in seconds.
    const insights = await asBulkWork(() => startInsights());
    return Response.json({ archive, claims, matching, insights, languages });
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "Failed" }, { status: 500 });
  }
}

export const Route = createFileRoute("/api/public/cv-processing")({
  server: { handlers: { POST: ({ request }) => run(request) } },
});
