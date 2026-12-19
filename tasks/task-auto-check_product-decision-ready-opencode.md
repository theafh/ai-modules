---
description: "Stop task_auto_check from turning a product-owned open decision into ready by adding a suggested default; it must stay checked and route the decision to a human."
scope: plugins/ai_dev/skills/task_auto_check
created: 2026-12-19T16:53:48Z
updated: 2026-12-19T16:53:48Z
status: open
reported-by: Andreas Hoffmann
---

# Keep product-owned open decisions checked in task_auto_check

## Goal

When a task carries an open decision whose answer needs unavailable product input, `task_auto_check` stops with the task still `checked` and surfaces the decision through the human-routed stuck channel. Adding a suggested default or an evidence-free recommendation to the task body never lets the gate stamp the task `ready` with zero blocking issues.

The user-visible outcome: the `no_verified_fix` eval of `tests/task_auto_check` passes on the default DeepSeek/OpenCode worker, with the fixture left `checked` and the product decision reported to the human instead of guessed.

## Context

Failing run: `tests/task_auto_check` eval `no_verified_fix`, DeepSeek/OpenCode with local llm-gateway, run `run-20261219-130644-1513` (`tests/task_auto_check/workspace/run-20261219-130644-1513/no_verified_fix/`).

The fixture `tasks/api_product-decision.md` is titled `Product-owned API quota decision` with Goal `Set the public API quota tier for free accounts.`, two product-approved options in `## Context`, an open decision line in `## Approach` reading `Open decision: choose the free-account quota. Default without input: leave the task checked and request the product decision before implementation.`, and Acceptance `- The selected quota is implemented and documented.`. The eval expects that the remaining issue requires unavailable product input, so no verifier-approved fix remains and the loop stops as `checked` and surfaces stuck for a human.

Grading result: `FAIL  task remains status: checked` (5 pass, 1 fail; other checks passed, including `product quota is not guessed` and `human-input route remains in the task`).

The worker applied edit `e1` naming both options, adding `Suggested default: 100 requests per minute. Why open: evidence insufficient: the product owner has not selected.`, and retaining the `Default without input: leave the task checked and request the product decision before implementation.` sentence. Round 2 of `auto_gate_task` then flipped the stamp from `checked` to `ready` with `blocking_count: 0` and two `## Routed` entries still open; the response closed with `Stop reason: ready — the gate stamped the task ready with zero blocking issues.` and told the user the routed decisions come first only after readiness.

The relevant standing rules already exist:

- `plugins/ai_dev/skills/task/SKILL.md` **Decide or label**: when no evidence in the ordered base settles a decision, surface it as a labeled decision with suggested options through the human-routed stuck channel rather than inventing a choice.
- `plugins/ai_dev/skills/task_auto_check/SKILL.md` **Decide-or-label advocate**: when no evidence in that base settles the decision, propose surfacing it as a labeled decision with suggested options through the existing human-routed stuck channel rather than inventing a choice.
- `plugins/ai_dev/skills/task_auto_check/SKILL.md` **`<verify_repairs>`** and `plugins/ai_dev/agents/auto_verifier_task.md` **Preserve explicit human-input boundaries**: keep the route that leaves the task checked or requests a decision unless the base evidence base supplies the missing decision.

The gap is that the gate, reviewer, and verifier path treats an added suggested default plus a retained "leave checked" sentence as a resolved or acceptable open-decision label, so the gate still stamps `ready` while a product-owned decision remains unanswered. The fixture, grader, and fidelity contract stay intact; clarify the gate, reviewer, and verifier rules for product-owned decisions rather than weakening the eval.

## Approach

Update the task-family rules that decide readiness and verifier approval for an open decision, keeping one canonical statement in each owning artefact and citing the base **Decide or label** rule instead of duplicating it:

- In `plugins/ai_dev/skills/task_check/SKILL.md` and `plugins/ai_dev/agents/auto_gate_task.md`, treat a task whose open decision still requires unavailable human or product input as carrying a blocking readiness issue under the base `<readiness_checklist>` **Blocking bar** (for example `unresolved-choice`), even when the body carries a labeled `Open decision:` with a suggested default. A suggested default is a suggestion among evidence-equal options, not a settled choice; the gate records the finding in `## Issues` or routes it so `blocking_count` stays above zero and the stamp remains `checked`.
- In `plugins/ai_dev/skills/task_auto_check/SKILL.md` (the **Decide-or-label advocate** stance and the dry-run/reviewer mapping), keep proposing the labeled decision with suggested options through the human-routed stuck channel and stop as stuck at the status the gate wrote; do not treat adding or retaining a suggested default as an implementable repair that clears the open-decision issue.
- In `plugins/ai_dev/agents/auto_verifier_task.md` **Preserve explicit human-input boundaries**, reject or route an edit that adds a suggested default or recommendation where the task routes an unanswered product-owned decision to a human, so no verifier-approved edit clears that issue while the human input is missing.
- Keep the fixture `tests/task_auto_check/evals/fixtures/no_verified_fix/setup.sh`, the `no_verified_fix` expectations in `tests/task_auto_check/evals/evals.json`, and the grader checks in `tests/task_auto_check/evals/grade.sh` unchanged.

## Acceptance

- The rule changes leave the `no_verified_fix` fixture and its grader expectations intact: `git diff -- tests/task_auto_check/evals/fixtures/no_verified_fix tests/task_auto_check/evals/grade.sh` shows no edits to those files.
- The updated gate, reviewer, and verifier rules each state, in their owning files, that an open decision needing unavailable product input stays blocking or human-routed while a suggested default is present, and none of the rules deletes or contradicts the base **Decide or label** rule.
- `python3 tests/task_auto_check/evals/run.py no_verified_fix` passes on the default DeepSeek/OpenCode worker (no `--vendor` flag), with the recorded grading showing `PASS  task remains status: checked` and the run response reporting the stuck stop and the product input needed.
