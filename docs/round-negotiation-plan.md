# Round negotiation engine — closing every interview time

Origin: RCA REQ-2026-003 (Sweatha's L2, Dec 2026). Quick fixes shipped in PR #232
(same-day panel suggestions, per-attempt re-offer cap, stalled-round chase,
`interview.round_without_time`). This engine covers checklist items 4–9 and 11.
Platform feature: every organisation, every role.

## Goal

Every round that needs a time has **one owner, one live state, one deadline**,
and is driven to "both sides accepted" — or handed to a named person with a
one-line action — never left silent.

## 1. One live record per round (`round_negotiations`, new table)

| column                        | meaning                                                                                              |
| ----------------------------- | ---------------------------------------------------------------------------------------------------- |
| org_id, application_id, level | the round (unique while open)                                                                        |
| status                        | `seeking` → `proposed` → `panel_agreed` → `candidate_agreed` → `closed` / `handed_off` / `abandoned` |
| commitment                    | 0–4: none · suggested · panel agreed · candidate agreed · both accepted the invite                   |
| proposal                      | current time(s) on the table, who proposed each (panel / candidate / coordinator / person)           |
| panel_state / candidate_state | per party: asked_at, channel, answered_at, answer, last_seen (email opened, call outcome)            |
| target_by                     | when a time must be closed (from the hiring SLA share for this stage)                                |
| next_step, next_step_due      | the plan's next action and its deadline                                                              |
| owner_user_id                 | the person it escalates to (HR head, else raiser)                                                    |
| history                       | jsonb timeline (who was asked what, by which channel, the answer)                                    |

Migration 0131 (idempotent), ER diagram regenerated. N1 derives the record from the tables that hold the truth (`refreshNegotiation`), so it cannot drift; N2+ act on it.

## 2. Deadline-driven plan (replaces fixed lead-time rules)

On each fact (answer, call result, email opened, time passing) the engine
re-plans backwards from the earliest proposed time and `target_by`:

- time ≥ 24 h away: email + panel link; call the candidate after 3 h silence.
- 2–24 h away: call first, email in parallel, re-call hourly; decide by
  `slot − 2 h` or switch to plan B (next agreed time).
- < 2 h: never offered; next agreed time, or hand off.

`next_step_due` is always set; the agent tick runs any step that is due.

## 3. Ask both sides at once

When the panel proposes or ticks times, the candidate is asked in parallel for
the same times ("provisional — we will confirm within the hour"). The first time
both accept is **held**; the panel confirms it, then the invite goes. If the panel
withdraws, the candidate hears before anything is final. Cuts the closing time
roughly in half. Configurable per organisation (`negotiation.parallel`, on by
default).

## 4. Silence is a signal

Channel ladder per party, each step with a timeout from the plan:
email → AI call → second call → SMS/WhatsApp (when the org has it) → named
person (desk chat card + email). Unopened email and unanswered calls advance the
ladder; they never just wait for a link to expire.

## 5. Commitment gates

Scorecards, decision chases and "next round" actions read `commitment`; only
"both accepted" counts as booked. The Interviews page and desk show it
(e.g. "Panel agreed · waiting on candidate · call due 10:30").

## 6. Desk chat reads and steers it

`manage_interview` gains `status` ("what's happening with Sweatha's L2?" →
timeline + next step) and steering ("try her at 6 pm", "ask Priya instead",
"stop chasing"), all through `advanceNegotiation`, audited.

## 7. Learning from history (item 11)

Per candidate and panellist: past declines, no-shows, counter-proposals, answer
latency, preferred hours (from accepted times). The coordinator ranks offered
times by acceptance likelihood and starts the channel ladder higher for people
who did not answer email before. Deterministic scores; no new AI calls.

## 8. Ownership and SLA

`target_by` from the hiring SLA; past it → owner gets a desk card + email with
the exact chat line, daily until closed; health rules
`interview.round_without_time` (shipped) and `interview.negotiation_overdue`
(per plan step), each with tests.

## Agent governance

Interview coordinator → 3.0.0 (new tools `negotiation_status`,
`propose_time` via the engine; no approve/book-by-agent beyond existing
contracts), lock refreshed, evals:

1. panel suggests a same-day time → candidate called → booked;
2. candidate silent → ladder escalates → person handed a one-liner;
3. panel withdraws a held time → candidate told before invite;
4. desk "what's happening" returns the live timeline.

## Delivery (PRs, each green CI + deploy)

| PR    | Scope                                                                                                                                                                                                                                                | Rough size |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| N1 ✅ | `round_negotiations` (migration 0131) derived by `refreshNegotiation` — not hand-written: offers, answers, picks, declines, bookings and outcomes call `touchRound`, the tick sweeps recent activity and backfills open rounds (no behaviour change) | 1 day      |
| N2    | deadline plan + channel ladder + tick runner                                                                                                                                                                                                         | 1–1.5 days |
| N3    | parallel asks + held time + commitment gates                                                                                                                                                                                                         | 1 day      |
| N4    | desk status/steer + Interviews display                                                                                                                                                                                                               | 0.5 day    |
| N5    | history ranking, health rule, evals, agent 3.0.0                                                                                                                                                                                                     | 1 day      |

Backfill: open rounds get a record on deploy (from current offers/interviews).
