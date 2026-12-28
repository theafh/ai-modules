---
description: "Gate run_gate_guard.sh permitted-path allowances on git-ignore state so a tracked file under a permitted prefix stays inside gate-window coverage."
scope: plugins/ai_dev/skills/git_auto_review
created: 2026-12-27T20:15:41Z
updated: 2026-12-28T22:50:42Z
status: implemented
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Gate guard permitted-path allowances on git-ignore state

## Goal

`run_gate_guard.sh` permits a path during the gate window only when it is actually ignored by git, so a tracked file under a harness-named prefix such as `.git_review/`, `.macro-loop/`, `__pycache__`, `.git_auto_review/`, or a tests run-output tree that changes during the gate window is reported as divergence, and the guard matches its documented "already-ignored" contract.

## Context

- `plugins/ai_dev/skills/git_auto_review/scripts/run_gate_guard.sh` `is_gate_allowed_path` returns success for `.git_review/*`, `.macro-loop/*`, any `__pycache__` segment, and `*.pyc` by path alone; `is_run_owned_path` returns success for `.git_auto_review/*`, tests run-output prefixes, and `tests/wiki/layer2/` prefixes by path alone. The Python `allowed()` mirror in the same script matches. None checks git-ignore state, and the same functions filter tracked `status` and `pre_patch` entries before comparison.
- `plugins/ai_dev/skills/git_auto_review/SKILL.md`'s **Stop rule.** Open step and `plugins/ai_dev/agents/auto_gate_git.md` `<tree_immutability>` call the bytecode and `.macro-loop/` allowances "already-ignored", and the skill calls `.git_auto_review/` the "run's ignored relay directory"; `.git_review/` and tests run-output trees are documented as permitted path categories. The script header, `usage()` text, and `is_gate_allowed_path` comment repeat the already-ignored wording.
- A temporary-repository reproduction with tracked `.macro-loop/tracked.txt`, `tests/x/workspace/tracked.txt`, and `.git_review/tracked.txt` modified after `--capture` made `run_gate_guard.sh --compare` exit 0 clean, showing the tracked-file change is absorbed under the permitted prefixes.
- The class sweep behind the review found the same unconditional-prefix mismatch on `__pycache__`/`.pyc`, `.git_auto_review/`, the tests run-output trees, and the whole `.git_review/` prefix.
- Recorded incident: in OpenCode session `ses_d54f21c89ffe` (2026-12-25), a reviewer noted the prefix is allowed unconditionally while the docs say already-ignored; no session lost work from the tracked-path corner and severity is minor.
- The archived `tasks/archive/git-auto-review_gate-guard-ignored-paths.md` added the bytecode and `.macro-loop/` allowances without a git-ignore-state check; no live task covers guard allowance scope.

## Approach

- Gate each permitted-path allowance in `run_gate_guard.sh`'s `is_gate_allowed_path`, `is_run_owned_path`, and Python `allowed()` mirror on git-ignore state (for example by consulting the ignored-path set from `git ls-files --others --ignored --exclude-standard` or `git check-ignore`), so a tracked or otherwise non-ignored path under a permitted prefix stays in the compared sets and is reported as divergence. Keep the allowed prefixes themselves unchanged.
- Update `tests/git_auto_review/script_tests/run.sh` gate-guard scenarios to pin the contract: an ignored path under each permitted prefix stays tolerated, and a tracked file under a permitted prefix modified during the gate window prints its path and exits 3. Adjust the existing `s42_run_gate_guard_detects_tree_changes` fixture so every permitted path it stages is actually ignored in that sandbox, and keep the path-only verdict pins in the script tests aligned with the new ignore-state checks.
- Keep the bash and Python guard allowed-path decisions in agreement, and keep the header/usage/comment wording in `run_gate_guard.sh` consistent with the ignored-only contract.
- Rewrite the **Stop rule.** Open-step sentence in `plugins/ai_dev/skills/git_auto_review/SKILL.md` in place so `.git_review/`, `.git_auto_review/`, and the harness run-output trees the `<snapshots>` `pre-fix.ignored.manifest` entry lists are described as tolerated only when git-ignored, coordinating with the gate in-tree build output task and [the stop report neutral attribution task](git-auto-review_stop-report-neutral-attribution.md), which also rewrite that Open-step sentence or extend `s41_gate_tree_immutability_contract`, so each keeps the others' clauses and assertions, keeping the `s41`-pinned phrases `` already-ignored `__pycache__`/`.pyc` ``, `.macro-loop/`, `.git_review/`, `harness run-output trees`, `.git_auto_review/`, and `evidence-scratch directory outside the reviewed tree`.
- Follow the standing repo rules' version-bump discipline for the `ai_dev` plugin in the implementing commit.

**Out of scope:**

- Narrowing the documented contract to unconditional path prefixes; that accepts an uncovered tracked-path change during the gate window and contradicts the guard's audit-coverage invariant.
- Adding `target/` or other build output to the permitted prefixes; the [gate in-tree build output task](archive/git-auto-review_gate-in-tree-build-output.md) owns prevention by redirecting a build-producing gate command's output or skipping it, and this guard keeps surfacing in-tree build output.

## Acceptance

- A tracked file under a permitted prefix (`.git_review/`, `.macro-loop/`, `__pycache__`, `.git_auto_review/`, and a tests run-output tree) changed during the gate window is reported by `run_gate_guard.sh --compare` as a changed path with exit 3, while an ignored path under the same prefix stays permitted.
- `tests/git_auto_review/script_tests/run.sh` carries scenarios pinning both directions for each permitted prefix and exits 0.
- The bash `is_gate_allowed_path`/`is_run_owned_path` and Python `allowed()` decisions agree on git-ignore state, `plugins/ai_dev/skills/git_auto_review/SKILL.md`'s **Stop rule.** Open step describes `.git_review/`, `.git_auto_review/`, and the harness run-output trees as tolerated only when git-ignored, and `plugins/ai_dev/skills/git_auto_review/SKILL.md` and `plugins/ai_dev/agents/auto_gate_git.md` still state the already-ignored contract.
