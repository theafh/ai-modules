---
description: "Stop charter_guardrail.sh rejecting find -delete and -exec commands whose path operands cannot reach the repo-root CHARTER.md."
scope: plugins/ai_dev/hooks
created: 2026-12-27T10:34:14Z
updated: 2026-12-29T00:54:58Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Stop the charter guardrail blocking find commands on unrelated paths

## Goal

`charter_guardrail.sh` blocks a `find` command only when its path operands and predicates can actually reach a `CHARTER.md` path, so `find .task_auto_check/<stem> -mindepth 1 -delete` and `find .task_auto_check/<stem> -mindepth 1 -maxdepth 1 -exec rm -rf {} +` pass while `find . -name CHARTER.md -delete` and `find . -name CHARTER.md -exec rm {} \;` still block.

## Context

- `plugins/ai_dev/hooks/charter_guardrail.sh` `find_matches_charter` / `find_predicate_matches_charter` treat `-mindepth` as an unknown predicate and `-delete` as reachable; when `find_matches_charter` returns true and no word names a charter path, the `-delete` branch calls `emit_target("CHARTER.md")`, which resolves to the repo-root `CHARTER.md` and blocks.
- Reproduced on the current tree: sending `find .task_auto_check/foo -mindepth 1 -delete` or `find .task_auto_check/foo -mindepth 1 -maxdepth 1 -exec rm -rf {} +` to the hook exits 2 with `CHARTER.md is protected. Switch to a guardrail/charter-* branch for human-reviewed charter changes.` even though neither command references `CHARTER.md`. In session `ses_d60143c08ffe00Gcy6ToRVVXeT` the same `-delete` command was rejected three times before the agent switched to a separate write path.
- Archive [the shell-command false-positive task](charter-guardrail_shell-command-false-positive.md) fixed a different compound-command class; live [the relay cleanup task](../task-family_relay-cleanup-guardrail-safe.md) keeps the explicit `rm -rf … && mkdir -p …` sequence as canonical cleanup without claiming the guardrail rejects the `find` form, and this task fixes the hook's find path-reachability check itself. Land before or with that task so the hook accepts the `find` form once this task's fix lands.

## Approach

- In `plugins/ai_dev/hooks/charter_guardrail.sh`, update the `find` reachability logic so the find-selected placeholder/default emission in the `-delete` / `-exec` branches emits `CHARTER.md` only when the find path operands and predicates can reach the repo-root `CHARTER.md` (for example, path operands that resolve to a subdirectory outside the repo root's charter path and no `-name`/`-path` match still cannot reach it; an operand of `.` or `CHARTER.md` with a matching predicate still blocks). Leave the `-exec` branch's explicit non-placeholder target word (`rw = word_target_value(uid, seg, t)` → `emit_target(rw)`) ungated, so a literal `CHARTER.md` argument in the `-exec` command stays blocking regardless of the find operands. Keep the existing block cases for real `CHARTER.md` find targets.
- Extend `tests/charter_guardrail/script_tests/run.sh` with pass cases for `find .task_auto_check/<stem> -mindepth 1 -delete`, `find .task_auto_check/<stem> -mindepth 1 -maxdepth 1 -exec rm -rf {} +`, and a chained `... -delete && ls -la`; keep the existing block case for `find . -name CHARTER.md -exec rm {} \;` and add block cases for `find . -name CHARTER.md -delete`, `find CHARTER.md -delete`, and an explicit `CHARTER.md` argument in `-exec` (`find .task_auto_check/<stem> -exec rm CHARTER.md \;`). The pass cases must fail on the pre-fix hook and pass after the fix.
- **Out of scope:** changing which branches may edit `CHARTER.md` or the guardrail's handling of non-`find` commands.

## Acceptance

- Direct hook invocation on a non-guardrail branch in a repo with a root `CHARTER.md` exits 0 for `find .task_auto_check/foo -mindepth 1 -delete` and `find .task_auto_check/foo -mindepth 1 -maxdepth 1 -exec rm -rf {} +`, and still exits 2 with `CHARTER.md is protected` for `find . -name CHARTER.md -delete`, `find . -name CHARTER.md -exec rm {} \;`, `find CHARTER.md -delete`, and `find .task_auto_check/foo -exec rm CHARTER.md \;`.
- `bash tests/charter_guardrail/script_tests/run.sh` passes with the new pass and block cases; the new pass cases fail with rc 2 against a copy of the pre-fix hook.
- `make lint` passes shellcheck on the edited hook.
