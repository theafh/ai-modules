---
description: "Give auto_gate_git and git_review a concrete outside-the-tree build-output switch and skip fallback so a gate run's own ignored build output no longer stops the round."
scope: plugins/ai_dev
created: 2026-12-27T20:15:41Z
updated: 2026-12-27T20:15:41Z
status: open
reported-by: "Andreas Hoffmann"
---

# Give the review gate a concrete build-output redirect and skip fallback

## Goal

`auto_gate_git` and `git_review`'s `<run_the_gates>` rule give a build-producing gate command a concrete way to keep its output outside the reviewed tree and a named skip fallback when its tool offers no such switch, so a clean gate round no longer stops under `a tree change during the gate` on the gate's own ignored build output such as `target/`.

## Context

- `plugins/ai_dev/agents/auto_gate_git.md` `<tree_immutability>` says "run a reproduction or gate command from an independent copy outside the repository, or redirect its build output outside the repository" and names no tool switch or skip fallback. By contrast, `plugins/ai_dev/agents/auto_fixer_git.md`'s byproduct rule names `CARGO_TARGET_DIR` as an example outside-the-tree switch and states the documented-switch inability criterion.
- `plugins/ai_dev/skills/git_review/SKILL.md` `<run_the_gates>` says "Run those gates the way the repository runs them" and names only missing hook runtimes or absent linters as skipped; it carries no redirect or skip fallback for build-producing gate commands.
- `plugins/ai_dev/skills/git_auto_review/scripts/run_gate_guard.sh`'s `is_gate_allowed_path` and Python `allowed()` do not permit `target/`; a gate command that writes ignored `target/` paths at the repository root therefore trips the comparison and stops the run under `a tree change during the gate`.
- Recorded incident: in OpenCode session `ses_d566b579cffe` (2026-12-24), the round-1 gate child ran `cargo clippy --locked --all-targets --all-features -- -D warnings` and `cargo test --locked` at the repository root with no `CARGO_TARGET_DIR`; the parent's `macro_return` recorded that the round-1 gate wrote ignored `target/` build outputs and the run stopped under `a tree change during the gate` with its two findings unapplied.
- Related live [round diff verification output task](git-auto-review_round-diff-verification-output.md) covers the orchestrator's and fixer's commands between Snapshot and `run_round_diff.sh`, not the gate-window run. The archived `tasks/archive/git-auto-review_gate-tree-immutability.md` set the general rule and `tasks/archive/git-auto-review_gate-guard-ignored-paths.md` added only bytecode and `.macro-loop/` allowances to the guard; neither covers this gap.

## Approach

- Rewrite `plugins/ai_dev/agents/auto_gate_git.md` `<tree_immutability>`'s redirect sentence in place to mirror the fixer's byproduct rule: name the concrete outside-the-tree switch per build-producing toolchain (for example `CARGO_TARGET_DIR` outside the tree for Cargo), and state that a gate command whose tool offers no way to move its output out of the tree is skipped and named as skipped in the report lead. Keep the existing ban on writing the working tree, the independent-copy alternative, and the permitted-write list.
- Reconcile `plugins/ai_dev/skills/git_review/SKILL.md` `<run_the_gates>` with that rule: keep running the repository's gates the way it runs them and keep naming a missing hook runtime or absent linter as skipped, and add the same redirect-or-skip fallback for a build-producing gate command, naming the skip in the report lead.
- Extend `tests/git_auto_review/script_tests/run.sh`'s `s41_gate_tree_immutability_contract` scenario with contract assertions pinning the concrete-switch and skip-fallback wording in both `auto_gate_git.md` and `git_review/SKILL.md`, so the general-only passage is superseded.
- Follow the standing repo rules' version-bump discipline for the `ai_dev` plugin in the implementing commit.

**Out of scope:**

- Permitting `target/` or other build output in `run_gate_guard.sh`'s allowed paths; the guard keeps surfacing in-tree build output, and prevention sits on the gate command redirecting its output or skipping it.
- Changing `auto_fixer_git.md`'s byproduct rule; this task only mirrors its pattern into the gate prompt.

## Acceptance

- `plugins/ai_dev/agents/auto_gate_git.md` `<tree_immutability>` names a concrete outside-the-tree output switch for a build-producing toolchain (for example `CARGO_TARGET_DIR`) and states that a gate command whose tool offers no such switch is skipped and named as skipped in the report lead; the block still forbids working-tree writes and keeps the independent-copy alternative.
- `plugins/ai_dev/skills/git_review/SKILL.md` `<run_the_gates>` carries the same redirect-or-skip fallback for a build-producing gate command and keeps the missing-hook-runtime or absent-linter skip rule.
- `tests/git_auto_review/script_tests/run.sh` asserts the concrete-switch and skip-fallback wording in both files, and `bash tests/git_auto_review/script_tests/run.sh` exits 0 with those assertions passing.
