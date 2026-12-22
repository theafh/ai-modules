---
description: "Align operator-question handling with the step's on_error policy and stop answered or unattended briefs from inviting a question."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-22T09:00:21Z
status: open
reported-by: Andreas Hoffmann
---

# Align question parking and question-inviting briefs

## Goal

A returned question follows the step's `on_error` policy: a failed question return on an `on_error skip` step skips the work item instead of parking the run. An answered step's brief states that the answer settles the question and forbids re-asking. The runtime return contract and an unattended macro argument do not contradict each other.

## Context

- `src/tick.ts` `settleAll` checks `record.question` before `returnStatus` or the step's `on_error` policy and calls `park` regardless of status or policy; `park` sets `run.status` to `awaiting_operator` and resets `record.answered = false`.
- `src/prompt.ts` emits the question invitation in the return contract and the bound rule; the answered-step brief appends only the answer line.
- In `run-20261220152555-824f0d`, `s94@t1.w1.r1` had `on_error retry(2) skip` yet parked the run for 14.5 minutes, and the macro argument said never ask the operator a question while the return contract invited a question field.
- Preferred direction for finding 6: skip a failed question return when the step's base policy is `skip`; pair it with brief wording that an answer settles the question and forbids re-asking, and with a consistent unattended contract.

## Approach

1. In `settleAll`, apply the step's `on_error` policy to a failed question return: under `skip`, skip the item rather than park; keep `escalate` and other policies' documented behavior.
2. In `prompt.ts`, make the answered-step brief state that the operator answer settles the question and the child must not re-ask it; update the generic return contract and bound rule so they agree with an unattended macro argument that forbids questions.
3. Update README and wiki question/answer sections to state the policy interaction and the brief wording.
4. Cover the settlement precedence, the answered brief wording, and the unattended contract in tests.

## Acceptance

- A test returns a failed status carrying a `question` field for a step whose `on_error` is `skip`; it asserts the item is skipped and the run does not enter `awaiting_operator`.
- A test with `on_error escalate` keeps the parking behavior.
- A test renders an answered step's brief and asserts it contains the answer and the statement that the answer settles the question and forbids re-asking.
- A test renders a brief for an unattended macro argument that forbids questions and asserts the prompt carries no contradictory question invitation (or states the argument's precedence).
- Existing question and inbox tests pass, and the package tests and type check pass.
