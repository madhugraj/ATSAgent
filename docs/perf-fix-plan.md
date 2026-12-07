# Performance fix plan — after the 2026-12-04 demo

## What went wrong

| Symptom                     | Root cause                                                                                                                                                          | Evidence                                                                                                   |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Pages slow                  | Every list page downloads every candidate, including full CV text, and fetches it again on every tab focus                                                          | 1,523 candidates, 9.3 MB of CV text (prod DB); `queries.functions.ts:180`; `router.tsx:6` has no staleTime |
| Candidate page never loaded | The page downloads whole tables to show one person, has no error state, and its server can freeze or restart                                                        | `candidates.$id.tsx:77-108`                                                                                |
| Server freezes / restarts   | `poolInsights` blocks the server for about 10 s on every Talent pool visit; the health check on `/` times out after 1 s and restarts the server; 10 redeploys today | backend logs (`myNotifications` took 11 s during the freeze); `app-deployment.yaml:50-57`                  |
| View CV failed              | The whole file is sent base64 inside the server-fn response; the button has no error branch                                                                         | `resume.functions.ts`; `candidates.$id.tsx:211`                                                            |
| Agents slow                 | The scorer sends the full CV and re-extracts what parsing already stored; scoring, CV formatting and research run one at a time; large prompts                      | `matching.server.ts:382`; `autoscore.server.ts:87`; `tools-cv.ts:67`                                       |

## How we ship it

- Branch from `dev/combined` in a worktree `../ATSAgent-perf`, one PR per phase into `dev/combined`, deploy after each.
- **No deploys during demo windows.** Record a baseline first (step 0), then re-measure after each phase.

## Phase 0 — Baseline (½ day)

- Add the server-fn name to the `http.request` log (today it only says `/_serverFn/:fn`).
- Enable `pg_stat_statements` on the prod DB.
- Script `scripts/perf-baseline.ts`: logs in and times `/`, `/candidates`, `/candidates/$id` and View CV. It records payload size and time per call.
- **Done when:** baseline numbers are saved in this file.

## Phase 1 — Keep the servers alive (½ day, highest urgency)

- Add a `/healthz` route with no DB access and no auth. Add it to the rate limiter's allowlist in `src/server.ts`.
- Helm: readiness and liveness probes go to `/healthz` with timeout 3 s and failureThreshold 3. Add a `startupProbe` so cold servers get time to boot. Set rollout `maxUnavailable: 0`.
- Add a PodDisruptionBudget with minAvailable 2.
- **Done when:** no `Unhealthy` or `Killing` events during a 30-minute load test, and a redeploy shows no failed requests.

## Phase 2 — Pages fetch only what they show (2 days)

- `listCandidates`: select explicit columns (no `resume_text`, no claims), with server-side paging, search and sort. The talent pool table and the home page move to the paged API.
- Home page: replace the 8 whole-table queries with one `homeSummary` server fn that returns counts and per-requisition aggregates computed in SQL.
- Candidate page: one `candidateDetail(id)` server fn returning this candidate's applications, scores (latest per requisition), evaluations, interviews, JD summaries and stage events in one round trip. Load the CV text only when the CV dialog opens.
- `listMatchScores`: return only the latest score per (candidate, requisition).
- QueryClient defaults: `staleTime: 30s`, `refetchOnWindowFocus: false`, `retry: 1`.
- Polling: one shared 60 s "activity" poll instead of 8 separate ones. Agent workspace polls only while its tab is visible.
- Check that heavy bundles (3D graph, pdf, jspdf) load only on their own routes.
- **Done when:** `/candidates` and the candidate page each transfer under 300 KB, and load in under 1.5 s warm against baseline.

## Phase 3 — Never hang, never fail silently (1 day)

- Every query on the main pages handles `isError` with an error message and a Retry button; "not found" is shown only when the server says not found.
- Client request timeout of 20 s via `AbortSignal` on server-fn calls.
- View CV: the server returns a short-lived presigned MinIO URL, served under our own host through an ingress path so the storage service is never exposed. A `catch` on all three download buttons (candidate page, pool, screening) shows an error message. Log the real storage error on the server (today `catch {}` hides it).
- **Done when:** killing an app server mid-request shows an error with Retry, not an endless spinner; View CV works for a 15 MB file.

## Phase 4 — Stop the 10-second freezes (1 day)

- `poolInsights`: precompute coverage per org into a cache table, refreshed after CV processing and requisition changes. The request returns the cached row in under 100 ms. Remove the duplicate skill fetch (`loadPool` + `loadOntology`).
- Move any remaining large CPU-heavy computation off the request path (ranking in `cv-processing` already runs in a CronJob; check that it doesn't block the event loop, and give it a dedicated `worker` deployment if it does).
- **Done when:** no server-fn call over 2 s in an hour of normal use (excluding copilot AI calls).

## Phase 5 — Matching reuses parsing (2–3 days, needs eval sign-off)

**Why:** parsing already stores `skills`, `experience_years`, `employment_history` (schema.ts:739) and `candidate_claims`. The scorer ignores all of them and re-extracts from the full CV.

- New scorer input: parsed profile (skills, years, education, employment history) plus the top N claims with short evidence passages, the same shape the pool matcher already uses. Fall back to CV text (capped at 6k chars) only when the candidate has no claims yet.
- Drop `employment_history` and `skill_recency_years` from the scorer's output; compute them from stored data.
- Keep the injection check: `looksLikeInjection` still runs on the CV text.
- One scoring path: `autoscore` and the pool matcher share the claim-based judge.
- **Gate:** run `scripts/matching-eval.ts` before and after. Ranking agreement must not drop, and prompt tokens should fall by about 50% or more.

## Phase 6 — Agents in parallel and leaner (2 days)

- `autoscore` (25 per call), `submit_formatted_cvs` and the requisition agent's `research_compensation` + `check_talent_availability` run with a concurrency cap of 4 (shared `mapLimit` helper).
- Intake agent: trim the transcript sent each turn by summarising old tool results and sending IDs instead of full payloads. Target under 12k prompt tokens.
- Gateway: a per-org concurrency limit for bulk features (`profile_match`, `resume_parse` drains) so agent and interactive calls are served first.
- Look into why `agent_copilot` fell back to the secondary model all day.
- Agent UI: show "Waiting for your approval" time separately from working time.
- Bump the `version` of each changed agent, run `bun run agents:lock`, and keep the evals green (AGENTS.md).
- **Done when:** an intake run with 8 CVs plus scoring finishes in under 60 s of agent time (today about 220 s).

## Phase 7 — Guardrails (½ day)

- A health rule in `agents/health.server.ts` for slow steps (over 60 s), with a test.
- An alert for any server fn with p95 over 3 s, and for probe failures.
- Document the "no deploy during demos" rule and the perf baseline in `DEPLOYMENT-GCP.md`.

## Order and effort

1 → 3 → 2 → 4 → 5 → 6 → 7. Phases 1 and 3 make the next demo safe within a day. In total about 10–12 working days. Phases 2, 4 and 5 are independent of each other once 1 lands, so they can run in parallel sessions.

## Baseline (2026-12-05, local :9000, Yavar org, 44 candidates)

`node scripts/perf-baseline.ts` against local dev/combined with #182–#192 merged. Production numbers to be taken after the Monday deploy.

| Page         | Load ms | Server-fn calls | Server-fn KB | Slowest                                               |
| ------------ | ------- | --------------- | ------------ | ----------------------------------------------------- |
| Home         | 1440    | 20              | 1038         | myNotifications 204 ms, readReturnOnIndividual 193 ms |
| Talent pool  | 965     | 11              | 315          | myNotifications 152 ms, poolPage 74 ms                |
| Requisitions | 806     | 11              | 174          | myNotifications 63 ms                                 |
| Desk         | 760     | 10              | 14           | myNotifications 63 ms                                 |
| Interviews   | 1470    | 14              | 906          | listCandidates 173 ms, listEvaluations 173 ms         |

Takeaways: Home still pulls ~1 MB over 20 calls (home summary, Phase 2) and Interviews still downloads the whole candidate list.

## Status (updated 2026-12-07)

| Phase                             | State                                                                                                                                                                                                                                                                                                                     | PR                            |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| 0 Baseline                        | Done: `scripts/perf-baseline.ts`, server-fn names in logs, numbers above                                                                                                                                                                                                                                                  | #193                          |
| 1 Keep servers alive              | Live                                                                                                                                                                                                                                                                                                                      | #182, #189                    |
| 2 Pages fetch only what they show | Done: candidate page scoped (live), pool paged on the server, slim score and candidate lists, candidate-page calls batched                                                                                                                                                                                                | #185, #190 (live); #192, #194 |
| 3 Never hang                      | Live                                                                                                                                                                                                                                                                                                                      | #183                          |
| 4 No 10-second freezes            | Live                                                                                                                                                                                                                                                                                                                      | #186                          |
| 5 Matching reuses parsing         | Part 1 live (stored work history). Part 2 (claims instead of CV) **not pursued**: scorer prompts average 3.7k tokens and the median CV is ~3,700 characters, so latency is driven by the ~840-token answer, not the input; the claims table is also empty for most candidates. Revisit only if output trimming is wanted. | #187                          |
| 6 Agents in parallel and leaner   | Parallel reads (#188, live), failover breaker, bulk AI yields to people, CV parse timeout, working vs waiting time; intake trim not needed (~7k tokens/turn)                                                                                                                                                              | #188, #195                    |
| 7 Guardrails                      | Done: slow-step health rule, slow server-fn and probe alerts, demo rule                                                                                                                                                                                                                                                   | #193                          |

Merged to `dev/combined` and live since the 2026-12-07 release (`4e57ef4`): #185, #188, #190, #192–#196, #199, #203.

### Still open

| PR   | What                                                              | Note                                                           |
| ---- | ----------------------------------------------------------------- | -------------------------------------------------------------- |
| #197 | Home: server-side pool summary instead of the candidate directory | Stacked on a branch already merged; retarget to `dev/combined` |
| #200 | Home: server render ships Home's data in the HTML                 | Stacked on #197                                                |
| #202 | Talent pool: slim list rows, lazy bulk-select list                | Stacked on a branch already merged; retarget to `dev/combined` |

### Production numbers (2026-12-07, www.scouts.yavar.ai, real users after the release)

Server calls p50 240 ms, p95 1,064 ms, none over 3 s; pages p50 8 ms, p95 219 ms; responses brotli-compressed; 0 server errors.

| Call                        | Before (p50 / p95 ms) | After (p50 / p95 ms) |
| --------------------------- | --------------------- | -------------------- |
| `/api/public/agent-tick`    | 455 / 1,754           | 685 / 3,275          |
| `/api/public/cv-processing` | 87 / 243              | 133 / 170,010        |
| `/api/public/:id`           | 52 / 173              | 84 / 198             |

The cron routes got slower because an insight rebuild ran inside them during the window (cv-processing hit the 170 s curl limit; the work still finished). Re-measure on a quiet day before treating it as a regression.

### Next

1. Retarget and merge #197, #200, #202; deploy once.
2. Re-measure the cron routes with no rebuild running; if `agent-tick` p95 stays above 2 s, profile it.
3. Move long ranking out of the cv-processing request so the cron never times out.
4. Run `scripts/perf-baseline.ts` against production and add the page table here.
