---
description: "Keep git_auto_review orchestrator and fixer verification commands from writing ignored build output into the tree between Snapshot and the round diff."
scope: plugins/ai_dev/skills/git_auto_review
created: 2026-12-25T17:23:11Z
updated: 2026-12-29T04:03:53Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Keep verification build output out of the git_auto_review round diff

## Goal

Every command `auto_fixer_git` runs, including a test or build it runs to verify a fix outside a reproduction, keeps its build, install, and bytecode output out of the repository, and the `git_auto_review` orchestrator runs no in-tree build or test command between Snapshot and `scripts/run_round_diff.sh` (or points the command's output outside the tree). A round diff then carries only fixer writes, so verification output no longer appears as ignored-path additions in `round-r<round>.diff.txt`.

## Context

- `plugins/ai_dev/skills/git_auto_review/scripts/run_round_diff.sh` emits any ignored path present now and absent from `pre-fix.ignored.manifest` as a whole-file addition; the comment "An ignored path the manifest does not hold is the fixer's addition" guards that branch. Build output created after Snapshot therefore lands in `round-r<round>.diff.txt` as added hunks no approved fix licenses, and the delta audit marks them `unmapped`.
- `plugins/ai_dev/agents/auto_fixer_git.md` scopes its byproduct rule to "Run each reproduction you write or extend with its byproducts kept out of the repository", so a test or build command the fixer runs to verify a fix, outside a reproduction, is not covered.
- `plugins/ai_dev/skills/git_auto_review/SKILL.md` `<round_driver>` and the **Stop rule.**'s Snapshot and Fix steps place no constraint on the orchestrator's own verification commands between Snapshot and `run_round_diff.sh`; the `pre-fix.ignored.manifest` entry in `<snapshots>` leaves out the run's own `.git_auto_review/` folder and the harness run-output trees, not build output.
- Recorded incident: in OpenCode session `ses_d8c89e2e2ffe` (2026-12-14), `run_snapshot.sh` ran at 08:16:49, the orchestrator ran `cargo test` at 08:40:00, and `run_round_diff.sh --round 1` at 08:40:33 wrote `target/` artefacts into the round diff; the orchestrator reported the pollution at 08:41:23 and hand-rebuilt `pre-fix.ignored.manifest` to recover. A second instance (`ses_d8820121fffe`) carried `__pycache__` hunks from the fixer side in a round-1 diff.
- Prior art: archived [git auto fixer build byproducts task](git-auto-review_git-auto-fixer-build-byproducts.md) generalised the byproduct rule for reproductions and explicitly left round-diff ignored-path handling out of scope; archived [gate guard ignored paths task](git-auto-review_gate-guard-ignored-paths.md) out-of-scoped extending the bytecode exclusion into `run_round_diff.sh`. No live task covers the orchestrator's verification commands or the fixer's non-reproduction test commands.

## Approach

- Rewrite the byproduct rule in `plugins/ai_dev/agents/auto_fixer_git.md` in place from "Run each reproduction you write or extend" to every command the fixer runs in the round, including tests and builds it runs to verify a fix. Keep the existing byproduct classes, outside-the-tree requirement, documented-switch check, and round-diff consequence statement, and keep the read-only-check exception. Keep the inability criterion scoped to a reproduction alone: a reproduction whose tool produces build or install output and names no way to move it out of the tree still reports `helper_result: unable` without running, while a non-reproduction verification command that cannot keep its output out of the tree is simply not run rather than reported `unable`.
- Add one statement in `plugins/ai_dev/skills/git_auto_review/SKILL.md` `<round_driver>` that between Snapshot and `scripts/run_round_diff.sh` the orchestrator runs no in-tree build or test command of its own that writes inside the repository; when it must run one it points the tool's output outside the tree through the tool's own switch, the same way `auto_fixer_git` requires, or leaves verification until after the round diff. Scope that constraint to the orchestrator's own verification commands beyond the **Stop rule.**'s step-10 **Ledger check.**, which runs between Snapshot and `<audit_delta>`'s `scripts/run_round_diff.sh` and executes the ledger's reproduction commands through `scripts/run_ledger.sh`; state that those commands are governed by the `auto_fixer_git` byproduct rule and `scripts/run_ledger.sh`'s `PYTHONDONTWRITEBYTECODE=1` export, so the statement does not forbid at steps 8–11 what step 10 mandates and `<concurrent_modification_guard>`'s ledger-then-`<audit_delta>` order stays unchanged. Name the consequence once: the round diff treats any ignored path absent from `pre-fix.ignored.manifest` as a fixer addition, so in-tree output pollutes the verifier's hunk set.
- Update `tests/git_auto_review/script_tests/run.sh`'s `s27_byproduct_rule_names_build_output` scenario to pin the rewritten fixer rule and superseded reproduction-only wording, and add assertions for the orchestrator statement and the round-diff consequence. Follow the standing repo rules' version-bump discipline for the `ai_dev` plugin in the implementing commit.

**Out of scope:**

- Changing `scripts/run_round_diff.sh` to ignore build output; the script deliberately surfaces any ignored path absent from the manifest, and prevention sits on the writers.
- Changing `scripts/run_snapshot.sh` or `scripts/run_restore.sh` ignored-path handling.

## Acceptance

- `plugins/ai_dev/agents/auto_fixer_git.md`'s byproduct rule covers every command the fixer runs, not only a reproduction it writes or extends: `rg -n "Run each reproduction you write or extend" plugins/ai_dev/agents/auto_fixer_git.md` exits 1, and the rule still names interpreter bytecode and caches, build or install output, `CARGO_TARGET_DIR`, the outside-the-tree requirement, the documented-switch inability criterion, and the round-diff consequence.
- `plugins/ai_dev/skills/git_auto_review/SKILL.md` states the orchestrator's Snapshot-to-round-diff command constraint and names the round diff's ignored-path consequence: `rg -n "between Snapshot and" plugins/ai_dev/skills/git_auto_review/SKILL.md` matches the statement, and the statement names `pre-fix.ignored.manifest` and outside-the-tree output.
- `tests/git_auto_review/script_tests/run.sh` asserts the rewritten fixer rule, the superseded reproduction-only wording, the orchestrator statement, and the round-diff consequence, and `bash tests/git_auto_review/script_tests/run.sh` exits 0 with those assertions passing.
