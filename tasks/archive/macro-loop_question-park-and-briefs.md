---
description: "Align operator-question handling with the step's on_error policy and stop answered or unattended briefs from inviting a question."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-24T07:13:46Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Align question parking and question-inviting briefs

## Goal

A returned question follows the step's `on_error` policy: a failed question return on an `on_error skip` step skips the work item instead of parking the run. An answered step's brief states that the answer settles the question and forbids re-asking. The runtime return contract and an unattended macro argument do not contradict each other.

## Context

- `src/tick.ts` `settleAll` checks `record.question` before `returnStatus` or the step's `on_error` policy and calls `park` regardless of status or policy; `park` sets `run.status` to `awaiting_operator` and resets `record.answered = false`.
- `src/prompt.ts` emits the question invitation in the return contract and the bound rule; the answered-step brief appends only the answer line.
- In `run-20261220152555-824f0d`, `s94@t1.w1.r1` had `on_error retry(2) skip` yet parked the run for 14.5 minutes, and the macro argument said never ask the operator a question while the return contract invited a question field.
- Live siblings and macro files in play: `tasks/macro-loop_six-lane-spec-fixes.md` (open) Approach 5 rewords the unattended header to say a returned question parks the run under runtime question handling, which must match this task's policy interaction; `tasks/archive/macro-loop_operator-answer-retry-delivery.md` (ready) edits the same `src/prompt.ts` answered-brief line and the same README `## Commands` and `## Restart and ownership` passages. The macro files whose step arguments say "never ask the operator a question" are the `.opencode/macros/*.macro` files matching that phrase.
- Preferred direction for finding 6: skip a question-bearing return when the step's base policy is `skip`; pair it with brief wording that an answer settles the question and forbids re-asking, and with a consistent unattended contract.

## Approach

1. In `settleAll`, route a question-bearing return through the step's `on_error` policy regardless of `returnStatus`: resolve it by the step's base `on_error` policy directly, so on a base `skip` step (including `retry(n) skip`) the item is skipped through the existing `on_error skip` path rather than parked, without retrying and without running the summary classifier; keep parking for `stop` and `escalate` (including a bare `retry(n)`, whose base policy is `stop`) so the existing question-bearing-return tests (`test/inbox.test.ts` "a child question parks before verification and keeps its options and default", `test/state-machine.test.ts` "a question-bearing return parks on stop and re-dispatches with the answer after resume") keep passing.
2. In `prompt.ts`, make the answered-step brief state that the operator answer settles the question and the child must not re-ask it; add a generic precedence statement to the return contract (`RETURN_CONTRACT`) and the bound rule saying that a step's own instruction forbidding questions, such as an unattended macro argument, takes precedence over the question invitation. The runtime adds no phrase detection over the free-text `Arguments:` line.
3. Rewrite the existing documentation passages in place, adding no new section: in `harness-plugins/opencode_v2/macro-loop/README.md`, the `## Failure policies` table and paragraphs (the question-return policy interaction) and the `#### Return contract` paragraphs (the unattended-contract precedence and the answered-step brief wording), and the `## Commands` and `## Restart and ownership` answered-brief passages (the `## Commands` passage beginning "`resume` accepts a paused run" and the `## Restart and ownership` passage beginning "A parked `awaiting_operator` run splits the recovery"), rewriting each one-dispatch clause to the every-retry wording the ready sibling `tasks/archive/macro-loop_operator-answer-retry-delivery.md` writes, so neither passage states only the first re-dispatch; in `wiki/concepts/macro-loop-bounds-and-retry-budget.md`, the `## Failure postures` table and paragraphs; in `wiki/concepts/macro-loop-run-ownership.md`, the `## Resume is the adoption verb` paragraphs; then refresh both wiki pages' `updated` fields, refresh their entries in `wiki/index.md`, and record the change in `wiki/log.md`.
4. Cover the settlement precedence, the answered brief wording, and the unattended contract in tests.
5. Coordinate with the live siblings: the unattended header wording that `tasks/macro-loop_six-lane-spec-fixes.md` Approach 5 reworks must match this task's policy interaction rather than claim every returned question parks, and the shared README `## Commands` and `## Restart and ownership` passages rewritten under step 3 must carry the same every-retry answer wording as `tasks/archive/macro-loop_operator-answer-retry-delivery.md` (the answer reaches every retry of the answered attempt until it settles) and no one-dispatch-only statement.

## Acceptance

- A test returns a failed status carrying a `question` field for a step whose `on_error` is `skip`; it asserts the item is skipped and the run does not enter `awaiting_operator`.
- A test returns `status: "ok"` carrying a `question` field for a step whose `on_error` is `skip` (the cited incident's shape); it asserts the item is skipped and the run does not enter `awaiting_operator`.
- A test returns a failed status carrying a `question` field for a step whose `on_error` is `retry(2) skip`; it asserts the item is skipped with no retry and the run does not enter `awaiting_operator`.
- A test with `on_error escalate` keeps the parking behavior.
- A test returns a failed status carrying a `question` field for a step whose `on_error` is `stop` or `retry(n)` (base policy `stop`); it asserts the item is not skipped and the run parks for a human answer.
- A test returns a failed status carrying a `question` field for an `on_error skip` step inside a lane or `do` block with later steps; it asserts those later steps are skipped or the `do` iteration abandoned, as an ordinary `on_error skip` does.
- A test renders an answered step's brief and asserts it contains the answer and the statement that the answer settles the question and forbids re-asking.
- A test renders a brief for an unattended macro argument that forbids questions and asserts the return contract and bound rule carry the generic precedence statement that the step argument takes precedence over the question invitation.
- The README and wiki passages named in Approach step 3 (`## Failure policies`, `#### Return contract`, `## Commands` and `## Restart and ownership` answered-brief passages, `## Failure postures`, and `## Resume is the adoption verb`) state the question-return policy interaction and the brief wording, and both wiki pages' `updated` fields, their `wiki/index.md` entries, and the `wiki/log.md` entry are refreshed, asserted in `test/docs.test.ts`.
- The README `## Commands` and `## Restart and ownership` passages rewritten under Approach step 3 state that the answer reaches every retry of the answered attempt until it settles and carry no one-dispatch-only statement, asserted in `test/docs.test.ts`.
- Existing question and inbox tests pass, and the package tests and type check pass.
