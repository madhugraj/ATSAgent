# Performance evidence (2026-12-05)

This is the proof for each performance claim in `docs/perf-fix-plan.md`, with the method, the numbers and how to re-run them. Raw measurements are in `docs/perf-evidence/`.

## Method

- **Before:** `3ad7223a`, the last `dev/combined` commit before the first perf PR (#182). **After:** local `dev/combined` with every perf branch merged (#182–#195 and #188).
- **Builds:** both are production builds (`vite build`, `node .output/server/index.mjs`), run side by side on ports 9201 and 9202.
- **Database:** the same local database for both runs, Yavar organisation (44 candidates, 106 applications).
- **Browser:** Chrome driven by `scripts/perf-compare.mjs`, which signs in, opens eight pages and clicks View CV.
- **Rounds:** three rounds per build. Round 1 is cold; the tables show the median of rounds 2–3.
- **Data ready:** the time from navigation until the page's last server call has answered, i.e. when the page has all its data.
- **Network:** "Throttled" uses Chrome's network emulation at 9 Mbit/s with a 60 ms round trip, roughly a remote user over a VPN or a mobile hotspot.

**Limits:**

- Local data is 44 candidates; production has 1,523. Bytes grow with pool size, so production gains on the list pages are larger than shown here.
- Production itself can't be measured until GCP is back. Re-run the same script against `www.scouts.yavar.ai` after the Monday deploy.

## Production-size results: Manning Global (1,523 candidates)

These are the headline numbers. The run uses a copy of the local `atsagent_manning` database: 1,523 candidates and 9.3 MB of CV text, the same size as production. It compares three production builds: **before** (`3ad7223a`), **after** (all perf PRs) and **+ compression** (#196). Each figure is the median of warm rounds 2–3, signed in as a platform super-admin. Raw data: `docs/perf-evidence/manning/`.

### Data ready on a 9 Mbit/s / 60 ms network

| Page           | Before    | After perf PRs | + compression | Overall           |
| -------------- | --------- | -------------- | ------------- | ----------------- |
| Talent pool    | 13,340 ms | 1,381 ms       | **936 ms**    | 14× faster        |
| Home           | 10,418 ms | 3,776 ms       | **1,722 ms**  | 6× faster         |
| Candidate page | 2,576 ms  | 1,436 ms       | **978 ms**    | 2.6× faster       |
| Requisitions   | 588 ms    | 620 ms         | 538 ms        | unchanged         |
| Desk           | 689 ms    | 771 ms         | 736 ms        | unchanged (noise) |

### Bytes on the wire per page (JS, CSS and data, from Chrome's network events)

| Page           | Before    | Now    |
| -------------- | --------- | ------ |
| Home           | 10,983 KB | 886 KB |
| Talent pool    | 9,653 KB  | 190 KB |
| Candidate page | 1,708 KB  | 239 KB |

### Localhost (no network)

| Page        | Before   | Now    |
| ----------- | -------- | ------ |
| Talent pool | 4,799 ms | 244 ms |
| Home        | 1,390 ms | 573 ms |

Compression adds about 30 ms of CPU per page on localhost and saves seconds over a real network.

**Interviews, Offers and Reports** redirect to Home for this Manning user (their workflow does not include those pages). Their rows in the raw files therefore measure Home and are not reported.

**Compression is lossless:** `compress.test.ts` decompresses gzip output and compares it to the original. A JS bundle fetched as br, gzip and identity decompresses to byte-identical files (`cmp`).

## Small-org results (Yavar, 44 candidates)

### Throttled network (what a remote user sees)

| Page           | Data ready, before | After    | Change       | Server calls, before → after | Data, before → after |
| -------------- | ------------------ | -------- | ------------ | ---------------------------- | -------------------- |
| Home           | 3,252 ms           | 2,232 ms | −31%         | 21 → 20                      | 1,140 → 465 KB       |
| Talent pool    | 1,642 ms           | 1,129 ms | −31%         | 13 → 11                      | 992 → 314 KB         |
| Candidate page | 1,979 ms           | 1,444 ms | −27%         | 45 → 29                      | 902 → 197 KB         |
| Interviews     | 1,402 ms           | 806 ms   | −43%         | 14 → 14                      | 1,008 → 333 KB       |
| Reports        | 1,713 ms           | 762 ms   | −56%         | 14 → 13                      | 1,002 → 327 KB       |
| Offers         | 860 ms             | 721 ms   | −16%         | 10 → 10                      | 378 → 226 KB         |
| Requisitions   | 662 ms             | 666 ms   | none         | 11 → 11                      | 174 → 174 KB         |
| Desk           | 701 ms             | 769 ms   | none (noise) | 10 → 10                      | 14 → 14 KB           |

### Localhost (no network cost)

Home 451 → 444 ms, Talent pool 251 → 166 ms, Candidate page 216 → 188 ms; the other pages are within ±20 ms.

On localhost bytes cost nothing, so the gains come from smaller payloads over a real network, not from faster servers. This is why the dev-server numbers quoted earlier barely moved.

### Server time per call

`duration_ms` from the after build's request log, 1,916 server calls: **p50 7 ms, p90 28 ms, p99 85 ms**. The slowest calls in a browser are 50–70 ms, so locally the server is not the bottleneck. The bottleneck is how much is sent and how many calls each page makes.

## Claim by claim

| Claim                                                                             | Evidence                                                                                                                                                                                                        | Status                                                                                             |
| --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Health probes no longer restart pods (#182, #189)                                 | `healthz.test.ts`: 120 probes all get 200, and probes never touch the shared limiter. Helm sends startup, readiness and liveness probes to `/healthz`.                                                          | Tested. Production check: no `Unhealthy` events after Monday's deploy.                             |
| Pages show Retry instead of spinning forever; View CV failures are visible (#183) | `query-client.test.ts` (a hung query ends at 45 s with a timeout error), `resume-download.test.ts` (a failed download shows a message)                                                                          | Tested. View CV takes ~360 ms before and after: this change was about reporting errors, not speed. |
| Candidate page only loads that person's data (#185)                               | Candidate page data 902 → 197 KB, calls 45 → 29 (with #194)                                                                                                                                                     | Measured                                                                                           |
| Talent pool insights 7× faster (#186)                                             | `scripts/perf-coverage-bench.ts`, 1,523 synthetic candidates × 60 roles: **852 ms → 65 ms (13×)** with an identical output hash. `pool-coverage-fast.test.ts` checks the result against the old algorithm.      | Measured (the earlier "7×" undersold it)                                                           |
| Scorer reuses stored work history (#187)                                          | `scorer-reuses-history.test.ts`. A/B on 12 local applications: 7.4 s → 6.5 s per score, mean overall-score change 1.8 points.                                                                                   | Tested; A/B numbers come from the run on 2026-12-04                                                |
| Home and pool send less data (#190, #192, #194)                                   | Home 1,140 → 465 KB; Talent pool 992 → 314 KB; Interviews 1,008 → 333 KB; Reports 1,002 → 327 KB                                                                                                                | Measured                                                                                           |
| Pool filtered and paged on the server (#192)                                      | `pool-table.test.ts` (filter rules), UI check (20 → 40 → 44 rows with "Show more")                                                                                                                              | Tested                                                                                             |
| Model id no longer sent on score rows (#194)                                      | `listMatchScores` drops `model`; the slim view returns numbers only                                                                                                                                             | Code review                                                                                        |
| Candidate page calls batched (#194)                                               | `getCandidateCost` ×9 and `getNegotiation` ×9 become 1 call each; candidate page calls 45 → 29                                                                                                                  | Measured                                                                                           |
| Agents run lookups in parallel (#188)                                             | `agent-parallel-reads.test.ts` (fails on the old runtime)                                                                                                                                                       | Tested; awaiting review                                                                            |
| Failover skips a dead primary (#195)                                              | `ai-fallback.test.ts`: after 3 failovers the next call goes straight to the secondary; a primary that hangs past the timeout is served by the fallback in ~0.3 s                                                | Tested                                                                                             |
| Bulk AI yields to people (#195)                                                   | `ai-priority.test.ts`: at most 6 bulk calls at once, 2 while a person's call is in flight; interactive calls never wait                                                                                         | Tested                                                                                             |
| CV parse gives up at 60 s (#195)                                                  | Local `resume_parse`: p50 6.3 s, p95 17 s (114 calls), so 60 s only cuts off calls that hang                                                                                                                    | Tested; production p95 check Monday                                                                |
| Slow-step health rule, alerts (#193)                                              | `agent-health.test.ts` (63 pass, including `tools.slow_steps`); alert policy JSON in `infra/monitoring/alert-policies/`                                                                                         | Tested; policies are applied in GCP on Monday                                                      |
| Server-call names in logs (#193)                                                  | **Correction:** this only worked in development, because production ids are hashes. Fixed: the build writes `server-fn-names.json` and a production build logs `"server_fn_name":"linkedin.publishToLinkedIn"`. | Fixed and verified on a production build                                                           |

All tests behind these claims, run on the merged code: `docs/perf-evidence/ev-tests.txt` (107 pass, 0 fail).

## Caching and invalidation: what exists and how it is cleared

### Browser (React Query, `src/router.tsx`)

- Every list is reused for **30 s** (`staleTime`) before refetching, and is not refetched on tab focus (`refetchOnWindowFocus: false`). Before #183 every focus refetched every list.
- Each read is cut off at **45 s** (`TimedQueryClient`) and then shows Retry.
- **Clearing:**
  - Writes call `invalidateQueries` on the affected key prefix (272 call sites). Three places clear everything: deleting candidates, finishing onboarding, and a change of signed-in user (`AuthGate`).
  - The new slim queries share their prefixes (`["candidates", "directory"]`, `["match_scores", "summary"]`, `["candidates", "pool-page", …]`), so every existing invalidation also refreshes them.
- **Polling:** 40 queries poll. Ten poll every 60 s, seven every 15 s, four every 30 s, and the rest only while an agent is working.

### Server (in process memory, per pod)

| Cache                                     | Lifetime                         | Cleared when                                              |
| ----------------------------------------- | -------------------------------- | --------------------------------------------------------- |
| Pool coverage (`copilot.poolInsights`)    | 2 min per org and scope          | Expiry only                                               |
| Skill normalisation (`org-ontology.norm`) | until 50,000 entries, then reset | Pure function: never stale                                |
| Ontology brain                            | 10 min                           | Expiry                                                    |
| Capabilities                              | 30 s                             | `invalidateCapabilities(org)` on workflow or role changes |
| Agent grants                              | 30 s                             | On grant or revoke                                        |
| AI spend cap                              | 30 s                             | On spend-cap change                                       |
| Training-capture consent                  | 30 s                             | Expiry                                                    |
| Published blueprints                      | 15 s                             | Expiry                                                    |
| Email brand                               | 5 min                            | On brand save                                             |
| Provider model list                       | 1 h per key                      | Expiry                                                    |
| AI failover breaker (new, #195)           | 5 min open                       | First primary success                                     |

### Database caches

- Salary benchmarks: 30 days.
- Demand outlook: 7 days.
- Social signals: 14 days.

### Known gaps

- Server caches are per pod, so a clear on one pod does not reach the other. Worst case is the cache's own lifetime (30 s for capabilities).
- Pool coverage is not cleared when new CVs arrive, so it can be up to 2 minutes behind.

### Not cached anywhere

- HTTP responses: no ETags, and server calls are never cached by the browser.
- **Compression: none.** Every response is sent uncompressed (`content-encoding: none`). Static assets do get a one-year immutable cache header.

## Where latency is still left (measured, largest first)

1. ~~No compression~~ **fixed in #196** (results above).
2. **Home still sends 2.1 MB to platform super-admins.**
   - 1.9 MB of it is the candidate directory, which Home loads only for super-admins. It feeds the duplicate, hygiene and source cards and the suggestions.
   - Moving those counts into one server-side summary would remove it. It is ~250 KB on the wire now that it is compressed, but it is still the largest item.
3. **Too many calls per page.**
   - The home page makes 20 calls and the candidate page 29.
   - Each call costs 30–60 ms of round trip and request overhead against 7 ms of server work.
   - Combining the home page's lists into one summary call (Phase 2's home-summary item) and merging the candidate page's 5 `getCandidateRecords` calls would remove most of that.
4. **`myNotifications` on every page.** It runs 9 database queries one after another and polls. Running them in parallel, or caching per user for 15 s, takes it off the critical path.
5. **AI time.**
   - A score takes 8.8 s at the median and 21 s for the slowest 5%, of 417 local calls. The prompt averages 3.7k tokens, but the answer is about 840 tokens.
   - Shorter rationale and highlight fields would cut the time roughly in proportion. This changes what recruiters see, so it is a product decision.
6. **Cold start.** The first request after a deploy compiles routes. Pre-warming the main routes in the startup probe would hide that from the first user.

## Reproduce

```bash
# build both (see Method), start on 9201/9202, create a local sign-in, then:
node scripts/perf-compare.mjs http://localhost:9201 before 3 4g
node scripts/perf-compare.mjs http://localhost:9202 after 3 4g
bun scripts/perf-coverage-bench.ts "$PWD/../ATSAgent-ev-before"   # and -ev-after
```
