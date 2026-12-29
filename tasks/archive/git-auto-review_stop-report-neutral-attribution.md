---
description: "Tell the git_auto_review stop report to name gate-window changed paths and divergence without attributing the write to the gate."
scope: plugins/ai_dev/skills/git_auto_review
created: 2026-12-27T20:15:41Z
updated: 2026-12-28T23:26:19Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Report gate-window tree changes without blaming the gate

## Goal

`git_auto_review`'s Open step tells the orchestrator to report the observed changed paths and gate-window divergence without attributing the write to the gate, because a concurrent writer can produce the same divergence, so a stop report no longer sends the operator after the wrong actor.

## Context

- `plugins/ai_dev/skills/git_auto_review/SKILL.md` **Stop rule.** Open step says any net divergence outside the permitted paths "prints the changed paths and stops the run under the stop condition `a tree change during the gate`, without auto-reverting the change, so a gate write is never absorbed into the round baseline." The stop-condition list names the changed paths for the stop; `<round_driver>` repeats the stop without naming them, and neither passage carries an attribution rule.
- `plugins/ai_dev/agents/auto_gate_git.md` `<tree_immutability>` already says a changed path is left as it is and reports it instead, naming a concurrent edit as a reason not to restore; the orchestrator's Open step does not carry that concurrent-writer possibility.
- Recorded incident: in OpenCode session `ses_d67ed15acffe` (ai-modules lane, 2026-12-21), the `macro_return` said "round-2 gate modified ... package.json and bun.lock"; the gate child `ses_d67aadc30ffe` contains only reads and `tsc` in an independent copy and ended before the sibling session `ses_d67ac9a9fffe` edited both files from 5.3.0 to 5.3.1 and committed `7c2ea755`.
- The archived [restore concurrent modification task](git-auto-review_restore-concurrent-modification.md) covers concurrent edits in the fixer/verifier window and the `a concurrent modification` stop; this task covers only the gate-window stop report. Both edit `plugins/ai_dev/skills/git_auto_review/SKILL.md`, so keep each other's clauses.

## Approach

- Rewrite the **Stop rule.** Open step's tree-change sentence in `plugins/ai_dev/skills/git_auto_review/SKILL.md` in place to add that the orchestrator reports the observed changed paths and window divergence without attributing the write to the gate, because a concurrent writer can produce the same divergence, and replace the existing sentence's trailing rationale `so a gate write is never absorbed into the round baseline` with that concurrent-writer rationale. Keep the existing stop label `a tree change during the gate`, the existing `prints` verb for the changed paths, and the no-auto-revert rule.
- Extend `tests/git_auto_review/script_tests/run.sh`'s `s41_gate_tree_immutability_contract` scenario with a contract assertion pinning the neutral-attribution sentence in the Open step, superseding the existing Open step tree-change sentence (`…so a gate write is never absorbed into the round baseline`). Coordinate with [the gate in-tree build output task](git-auto-review_gate-in-tree-build-output.md) and [the guard allowance scope task](git-auto-review_guard-allowance-scope.md), which also rewrite the **Stop rule.** Open-step sentence or extend `s41_gate_tree_immutability_contract`; keep each other's clauses and assertions.
- Follow the standing repo rules' version-bump discipline for the `ai_dev` plugin in the implementing commit.

**Out of scope:**

- Changing the guard's capture/compare behaviour, adding attribution logic to `run_gate_guard.sh`, or altering `a concurrent modification` stop handling; the fix is report wording in the orchestrator's Open step.
- Adding a new `final-state block` field or stop label.

## Acceptance

- `plugins/ai_dev/skills/git_auto_review/SKILL.md`'s **Stop rule.** Open step states that the orchestrator reports the observed changed paths and gate-window divergence without attributing the write to the gate, and names a concurrent writer as a cause that can produce the same divergence.
- The stop still uses the label `a tree change during the gate`, prints the changed paths, and auto-reverts nothing.
- `tests/git_auto_review/script_tests/run.sh` asserts the neutral-attribution sentence in the Open step, and `bash tests/git_auto_review/script_tests/run.sh` exits 0 with that assertion passing.
