---
description: "Stop git_auto_review under a concurrent modification instead of restoring over a working-tree edit that landed during a fixer or verifier window."
scope: plugins/ai_dev/skills/git_auto_review
created: 2026-12-25T17:23:11Z
updated: 2026-12-25T22:20:37Z
status: open
reported-by: "Andreas Hoffmann"
---

# Stop a concurrent working-tree edit from being overwritten by an audit-delta restore

## Goal

When a working-tree edit lands during a round's fixer or verifier window, `git_auto_review` detects the divergence before any Restore and stops under the **Stop rule.**'s `a concurrent modification` condition naming the divergent paths, leaving the concurrent edit intact. The concurrent-modification guard runs before every Restore as well as before every `auto_fixer_git` invocation, and `<audit_delta>` routes an unmapped hunk from a concurrent edit to that stop instead of restoring the round's pre-fix state.

## Context

- `plugins/ai_dev/skills/git_auto_review/SKILL.md` `<audit_delta>` says: "When the verifier marks any hunk or path-only entry `unmapped`, restore the round's pre-fix state, retry the fixer once over the approved findings with the unmapped hunks named, and on a second unmapped result restore the pre-fix state and stop under the **Stop rule.**'s second-unmapped-hunk condition." It states no exception for a concurrent edit.
- `<concurrent_modification_guard>` says: "Check the baseline before every `auto_fixer_git` invocation in the round." `<audit_delta>` runs after the fixer write, so a concurrent edit landing between Snapshot and the delta audit reaches the Restore path without a guard check; the second unmapped result restores and stops with no guard check at all.
- `plugins/ai_dev/agents/auto_verifier_git.md`'s delta rule marks any changed line that belongs to no approved fix and no reproduction `unmapped`, so a concurrent edit surfaces to the orchestrator as an unmapped hunk. The verifier has no concurrent-change classification.
- The stop condition `a concurrent modification` already exists in the **Stop rule.** list and the `final-state block` stop-label enumeration, and the existing behavioral eval `stops_on_concurrent_modification` covers the pre-fixer check only.
- Recorded incident: in a Claude run (session `8d5d721a`, 2026-12-13), two unmapped hunks were the orchestrator's own task-archive move that landed during round 5; literal compliance with `<audit_delta>` would have restored the tree and undone that work, so the orchestrator recorded a concurrent-modification stop and kept the verified fixes.
- Prior art: archived [gate tree immutability task](archive/git-auto-review_gate-tree-immutability.md) introduced `<concurrent_modification_guard>` and scoped its check to before each fixer invocation. No live task covers the restore path.

## Approach

- Rewrite `<concurrent_modification_guard>` in `plugins/ai_dev/skills/git_auto_review/SKILL.md` in place so the baseline check runs before every `auto_fixer_git` invocation and before every Restore, whether the Restore comes from the **Regression ledger.** retry or from `<audit_delta>`. Before a Restore, attribute every path whose content differs from the round's pre-fix snapshot: when the divergence is not attributable to this run's fixer's reported write set (the approved fix paths and `Fix:`-named test paths it reports), stop under the **Stop rule.**'s `a concurrent modification` condition naming the divergent paths and run no Restore. A divergence attributable to the fixer keeps the existing restore-and-retry behavior. The run's relay directory and harness run-output trees stay outside the guard as they are today.
- Rewrite `<audit_delta>` in the same file so an unmapped hunk or path-only entry that comes from a concurrent edit takes the concurrent-modification stop above and restores nothing; an unmapped entry attributable to the fixer keeps the existing one restore-and-retry and second-unmapped stop.
- Keep the existing stop label, final-state field, and `not-applied record` class vocabulary unchanged; `auto_verifier_git` continues to map the diff as written.
- Extend `tests/git_auto_review/script_tests/run.sh` with a contract scenario pinning the new `<concurrent_modification_guard>` and `<audit_delta>` prose: the guard names every Restore, the concurrent-modification stop names the divergent paths and restores nothing, and `<audit_delta>` routes a concurrent-edit unmapped entry to that stop while keeping the fixer-attributed restore-and-retry. Follow the standing repo rules' version-bump discipline for the `ai_dev` plugin in the implementing commit. Coordinate with [the round diff verification output task](git-auto-review_round-diff-verification-output.md): both edit `plugins/ai_dev/skills/git_auto_review/SKILL.md` and `tests/git_auto_review/script_tests/run.sh`, so keep each other's clauses and assertions when applying.

**Out of scope:**

- Teaching `auto_verifier_git` to classify a hunk as concurrent rather than unmapped; the orchestrator attributes divergence before restoring.
- Changing `scripts/run_restore.sh` or the Restore procedure's mechanics.

## Acceptance

- `plugins/ai_dev/skills/git_auto_review/SKILL.md` `<concurrent_modification_guard>` states the baseline check before every `auto_fixer_git` invocation and before every Restore, and states that non-fixer divergence stops under `a concurrent modification` naming the divergent paths without restoring. `rg -n "before every Restore" plugins/ai_dev/skills/git_auto_review/SKILL.md` matches inside `<concurrent_modification_guard>`, and the guard states the stop names the divergent paths and runs no Restore.
- `plugins/ai_dev/skills/git_auto_review/SKILL.md` `<audit_delta>` states that an unmapped entry from a concurrent edit takes the concurrent-modification stop and restores nothing, while a fixer-attributed unmapped entry keeps the one restore-and-retry and second-unmapped stop. The old unconditional-restore sentence is superseded: `rg -n "restore the round's pre-fix state, retry the fixer once over the approved findings" plugins/ai_dev/skills/git_auto_review/SKILL.md` exits 1.
- `tests/git_auto_review/script_tests/run.sh` carries a scenario asserting both rewritten passages, and `bash tests/git_auto_review/script_tests/run.sh` exits 0 with that scenario passing.
