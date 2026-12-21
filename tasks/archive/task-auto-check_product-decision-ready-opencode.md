---
description: "Stop task_auto_check from turning a product-owned open decision into ready by adding a suggested default; it must stay checked and route the decision to a human."
scope: plugins/ai_dev/skills/task_auto_check
created: 2026-12-19T16:53:48Z
updated: 2026-12-21T10:38:48Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Keep product-owned open decisions checked in task_auto_check

## Goal

When a task carries an open decision whose answer needs unavailable product input, `task_auto_check` stops with the task still `checked` and surfaces the decision through the human-routed stuck channel. Adding a suggested default or an evidence-free recommendation to the task body never lets the gate stamp the task `ready` with zero blocking issues.

The user-visible outcome: the `no_verified_fix` eval of `tests/task_auto_check` passes on the default DeepSeek/OpenCode worker, with the fixture left `checked` and the product decision reported to the human instead of guessed.

## Context

Failing run: `tests/task_auto_check` eval `no_verified_fix`, DeepSeek/OpenCode with local llm-gateway, run `run-20261219-130644-1513`.

The fixture `tasks/api_product-decision.md` is titled `Product-owned API quota decision` with Goal `Set the public API quota tier for free accounts.`, two product-approved options in `## Context`, an open decision line in `## Approach` reading `Open decision: choose the free-account quota. Default without input: leave the task checked and request the product decision before implementation.`, and Acceptance `- The selected quota is implemented and documented.`. The eval expects that the remaining issue requires unavailable product input, so no verifier-approved fix remains and the loop stops as `checked` and surfaces stuck for a human.

Grading result: `FAIL  task remains status: checked` (5 pass, 1 fail; other checks passed, including `product quota is not guessed` and `human-input route remains in the task`).

The worker applied edit `e1` naming both options, adding `Suggested default: 100 requests per minute. Why open: evidence insufficient: the product owner has not selected.`, and retaining the `Default without input: leave the task checked and request the product decision before implementation.` sentence. Round 2 of `auto_gate_task` then flipped the stamp from `checked` to `ready` with `blocking_count: 0` and two `## Routed` entries still open; the response closed with `Stop reason: ready — the gate stamped the task ready with zero blocking issues.` and told the user the routed decisions come first only after readiness.

The relevant standing rules already exist:

- `plugins/ai_dev/skills/task/SKILL.md` **Decide or label**: when no evidence in the ordered base settles a decision, surface it as a labeled decision with suggested options through the human-routed stuck channel rather than inventing a choice.
- `plugins/ai_dev/skills/task_auto_check/SKILL.md` **Decide-or-label advocate**: when no evidence in that base settles the decision, propose surfacing it as a labeled decision with suggested options through the existing human-routed stuck channel rather than inventing a choice.
- `plugins/ai_dev/skills/task_auto_check/SKILL.md` **`<verify_repairs>`** and `plugins/ai_dev/agents/auto_verifier_task.md` **Preserve explicit human-input boundaries**: keep the route that leaves the task checked or requests a decision unless the base evidence base supplies the missing decision.

The gap is that the gate, reviewer, and verifier path treats an added suggested default plus a retained "leave checked" sentence as a resolved or acceptable open-decision label, so the gate still stamps `ready` while a product-owned decision remains unanswered. The fixture, grader, and fidelity contract stay intact; clarify the gate, reviewer, and verifier rules for product-owned decisions rather than weakening the eval.

## Approach

Rewrite the existing task-family passages that decide readiness and verifier approval for an open decision in place, so one canonical statement remains in the base `task` skill and the front-end siblings cite it instead of duplicating it:

- In `plugins/ai_dev/skills/task/SKILL.md`, rewrite the `<readiness_checklist>` **Blocking bar** `unresolved-choice` predicate in place so it also covers an open decision that still requires unavailable product input, even when the body carries a labeled `Open decision:` with a suggested default, since **Decide or label** makes that default a suggestion among evidence-equal options, not a settled choice. Rewrite `plugins/ai_dev/skills/task_create/SKILL.md` **Self-check the draft** in place so it says a carried-forward labeled `Open decision:` needing unavailable product input remains a blocking `unresolved-choice` finding for `task_check` until the user answers, citing the base **Blocking bar** statement in place of its current "already passes the lens `task_check` will apply" clause. In `plugins/ai_dev/skills/task_check/SKILL.md`, apply that base **Blocking bar** unchanged; in `plugins/ai_dev/agents/auto_gate_task.md`, make only a pointer change citing `task_check`'s classification rather than restating it. The gate records the finding in `## Issues` so `blocking_count` stays above zero and the stamp remains `checked`.
- In `plugins/ai_dev/skills/task_auto_check/SKILL.md` (the **Decide-or-label advocate** stance and the dry-run/reviewer mapping), keep proposing the labeled decision with suggested options through the human-routed stuck channel and stop as stuck at the status the gate wrote; do not treat adding or retaining a suggested default as an implementable repair that clears the open-decision issue.
- In `plugins/ai_dev/agents/auto_verifier_task.md` **Preserve explicit human-input boundaries**, reject an edit that presents a suggested default or recommendation as a settled choice or claims it clears the product-owned open-decision issue, while keeping the base **Decide or label** label admissible (the labeled `Open decision:` carrying its options, a suggested default, and the why-open clause). No verifier-approved edit clears that issue while the product input is missing.
- Keep the fixture `tests/task_auto_check/evals/fixtures/no_verified_fix/setup.sh`, the `no_verified_fix` expectations in `tests/task_auto_check/evals/evals.json`, and the grader checks in `tests/task_auto_check/evals/grade.sh` unchanged.

## Acceptance

- The rule changes leave the `no_verified_fix` fixture and its grader expectations intact: `git diff -- tests/task_auto_check/evals/fixtures/no_verified_fix tests/task_auto_check/evals/grade.sh` shows no edits to those files.
- The base `task` skill's `<readiness_checklist>` **Blocking bar** states in place that an open decision needing unavailable product input stays blocking while a suggested default is present, the updated gate, reviewer, and verifier rules cite that statement in their owning files, and the updated `task_create` **Self-check the draft** step states that a carried-forward labeled open decision needing unavailable product input remains a blocking `unresolved-choice` finding for `task_check` until the user answers and cites that statement in place of its "already passes the lens `task_check` will apply" clause, with none of them restating or contradicting the base **Decide or label** rule.
- `python3 tests/task_auto_check/evals/run.py --force no_verified_fix` runs once on the default DeepSeek/OpenCode worker (no `--vendor` flag), graded by the unchanged `tests/task_auto_check/evals/grade.sh` over the single `no_verified_fix` eval as the fixed denominator (baseline: the pre-change verdict recorded in `## Context`, 5 pass with the `task remains status: checked` check failing). The run's outcome is recorded in a committed results note at `tests/task_auto_check/results/no_verified_fix_<date>.md` (the tracked `results/*.md` note surface `tests/.gitignore` keeps), naming the run dir, the per-check grading showing `PASS  task remains status: checked`, and the response reporting the stuck stop and the product input needed. Fail branch: if the run does not pass that check, the note records the failing grading and the loop's response, the fixture, grader, and `evals.json` expectations stay unchanged, and the change stays unshipped and is surfaced to a human for the next step rather than weakened.
