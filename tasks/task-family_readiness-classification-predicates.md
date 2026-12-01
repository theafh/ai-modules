---
description: "Replace task_check's note-vs-blocking gut call with a named predicate set the gate emits per finding, and reconcile the scoped re-check so open routed issues are carried forward."
scope: "plugins/ai_dev"
created: 2026-12-01T15:47:06Z
updated: 2026-12-01T15:47:06Z
status: open
reported-by: Andreas Hoffmann
---

# Make the readiness note-vs-blocking decision a named predicate the gate emits

## Goal

The readiness loop stops deciding "note versus blocking" by a model's imagined wrong result and decides it by an explicit predicate set the gate records per finding. Done means three things. `task_check` classes every finding by one of four blocking predicates, the one routing predicate, or `none`: a blocking predicate makes the finding block `ready`, the routing predicate sends it to the user as `human_routed`, and `none` makes it a note that never blocks. `auto_gate_task` emits that predicate on every finding and note in its verdict. The scoped re-check re-judges every still-open prior blocking issue, routed ones included, instead of only the issues the last repair answered.

## Context

**Current bar.** The base `task` skill's `**Blocking bar.**` already carries a substance test: a finding blocks when an implementer following the task literally would violate the Goal or an Acceptance item, hit a contradiction, face an open choice whose reasonable options lead to materially different results, or introduce a new bug, and "a finding with no nameable wrong result is a note." That test is a counterfactual the model simulates, so in practice a note can still name a real wrong result and ride a `ready` stamp. [The finished convergence-bar task](archive/task-family_auto-check-convergence-bar.md) authored this bar; this task hardens how it is applied, it does not replace its intent.

**Observed failures.** In an OpenCode session sweep of the sessions that ran `task_auto_check` (2026-12-01), `ses_e61e73b35` stamped `ready` (ready:true, blocking_count 0, "No issues found") while two notes name a concrete wrong result: `synthetic_listing()` "returns only `(returncode, files)` after the tree is deleted, so the `--surface <fixture>` runs and counter reads Acceptance item 2 requires cannot happen after it returns", and `reserved_bang`'s `!` body "makes `--surface reserved_bang` exit 1; the task states no expected surface exit status". Each names a wrong result the literal implementer would produce, so each is blocking under the bar as written, yet each was filed as a note. The same sweep found `ses_e66f52695` leaving "the missing `php -l` item" and "the uncaptured page baseline" as notes at `ready`.

**Wording conflict.** `task_auto_check`'s diff-scoped-rounds rule says from round 2 the gate checks only "the blocking issues of the accepted gate verdict the last repairs answered". `task_check`'s `**Scoped re-check.**` says "Judge each blocking issue in the prior verdict as resolved or still open". Under the first a routed issue, never answered by a repair, can drop out of the re-check; under the second it must be re-judged. `ses_e61e73b35` reached `ready` with thirteen routed decisions that no user turn answered. [The finished deletion-and-regate task](archive/task-family_readiness-loop-deletion-and-regate.md) authored the routed class; this task only makes the two scoped-re-check sentences agree.

**Edit surface.** `plugins/ai_dev/skills/task/SKILL.md` (the `**Blocking bar.**`), `plugins/ai_dev/skills/task_check/SKILL.md` (the stamp rule and `**Scoped re-check.**`), `plugins/ai_dev/skills/task_auto_check/SKILL.md` (the diff-scoped-rounds sentence and the routed-issue sentence), `plugins/ai_dev/agents/auto_gate_task.md` (the verdict output contract), and the `task` and `task_auto_check` eval harnesses under `tests/task/evals/` and `tests/task_auto_check/`.

## Approach

1. **Name the predicates in the base bar.** In `plugins/ai_dev/skills/task/SKILL.md`, rewrite the `**Blocking bar.**` ordinary-bar sentence so its counterfactual becomes five named, observable predicates, each a yes/no a checker reads off the task text and the code rather than off an imagined implementer. Four block and one routes:
   - **contradiction** (blocks) — two passages assert incompatible things (for example a Goal element against an `**Out of scope:**` entry).
   - **broken-reference** (blocks) — the code a passage names does not behave as the passage claims (for example a builder that deletes the tree its own counter-check must read).
   - **unresolved-choice** (blocks) — an alternative branch carries no default, or a required value is unstated (for example an expected exit status).
   - **unproven-deliverable** (blocks) — an Acceptance promise whose subject appears in `## Goal` has no proving check.
   - **frozen-text-change** (routes) — the fix edits text carried by `frozen-task.txt`; this predicate sends the finding to the user as `human_routed` rather than blocking, preserving the existing class.

   Keep the five by-definition classes as they are. State that a note is a finding for which every predicate is `no`, and that "introduce a new bug" and "materially different results" stay a judgement the checker must support with a cited consequence, not a sixth predicate.

2. **Emit the predicate.** In `plugins/ai_dev/agents/auto_gate_task.md`, add a `predicate:` field to every entry in the verdict's issue list and notes list, taking one of `contradiction | broken-reference | unresolved-choice | unproven-deliverable | frozen-text-change | none`, plus the quote and anchor that show it fired. The field is required on every entry, so an unclassified finding is a contract violation the loop treats under its agent-failure policy.

3. **Enforce it at the stamp.** In `plugins/ai_dev/skills/task_check/SKILL.md`, before stamping `ready`, test each note against the five predicates; a note carrying any predicate other than `none` is reclassified as a blocking issue, and a blocking finding that carries `none` must state the cited new-bug or materially-different-results consequence, or it becomes a note. This is the enforcement the bar already implies; the change makes it a checked step, not an impression.

4. **Reconcile the scoped re-check.** In `plugins/ai_dev/skills/task_auto_check/SKILL.md`, change the diff-scoped-rounds sentence to name every still-open prior blocking issue, routed ones included, beside the issues the last repair answered, so it matches `task_check`'s `**Scoped re-check.**`. Leave the routed-issue sentence and the `checked`-when-still-blocking rule unchanged.

5. **Prove it.** In `tests/task/evals/`, add a fixture whose task carries a note that fires a predicate (a builder that deletes its own scratch tree) and grade that `task_check` stamps `checked`, not `ready`, and that the verdict carries `predicate: broken-reference`. In `tests/task_auto_check/script_tests/run.sh`, add a scenario where a gate verdict carries a routed issue and the scoped re-check must re-list it, and a unit test in `tests/task_auto_check/script_tests/` asserting `auto_gate_task`'s contract refuses an entry with no `predicate:`.

**Out of scope:** making the "introduce a new bug" and "materially different results" judgement mechanical, which stays a cited-consequence judgement; and any change to the `human_routed` routing class or the `checked`-when-still-blocking rule, which this task leaves as authored.

## Acceptance

- The `**Blocking bar.**` in `plugins/ai_dev/skills/task/SKILL.md` names each of the five predicates verbatim: a `grep -c` returns at least one for each of `contradiction`, `broken-reference`, `unresolved-choice`, `unproven-deliverable`, and `frozen-text-change`.
- `grep -c "predicate:" plugins/ai_dev/agents/auto_gate_task.md` reports at least one, and the verdict template lists all six allowed values.
- `task_check`'s stamp rule names the reclassification step, and a `tests/task/evals/` fixture with a broken-reference note grades `checked` with `predicate: broken-reference`, failing on the files as they stood before this change.
- `tests/task_auto_check/script_tests/run.sh` passes a new scenario in which a gate verdict carries a routed issue and the scoped re-check re-lists it, failing before this change.
- The diff-scoped-rounds sentence in `plugins/ai_dev/skills/task_auto_check/SKILL.md` names still-open routed issues beside the answered ones: `routed` and `the last repairs answered` appear in the same paragraph, and a `tests/task_auto_check` scenario grades that a routed issue left open is re-listed by the scoped re-check.
