---
description: "Preserve the pre-fix r<N>-lint.txt license by writing post-fix lint output to a separate file and forbidding overwrite."
scope: plugins/ai_dev/skills/task_auto_check
created: 2026-12-27T10:34:14Z
updated: 2026-12-28T22:55:49Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Preserve r<N>-lint.txt as the delta audit's license

## Goal

`task_auto_check` keeps the pre-fix lint output that licenses a round's hunks as `r<N>-lint.txt` and writes the post-fix lint result to `r<N>-lint-after.txt`; no later lint run, restore, or re-application overwrites the pre-fix file. A delta audit therefore always reads the license that matched the applied edit group, and a clean post-fix rerun cannot erase it.

## Context

- `plugins/ai_dev/skills/task_auto_check/SKILL.md` `<apply_repairs>` says "Run the base task linter with `--quiet`, save the output the apply step acts on as `r<N>-lint.txt`, and fix only findings in the base `<lint>` mechanically fixable finding set." `<relay>` says a restore or re-application "regenerates only `r<N>-lint.txt` and `r<N>-apply.diff.txt`", and `<audit_delta>` licenses hunks by a finding named in `r<N>-lint.txt`.
- In session `ses_d5fa9c789ffdAOP2vSLb3dJc2E` (ai-modules), a soft-pointer fix altered approved edit `e1`, the post-fix lint rerun overwrote `r5-lint.txt` with clean output, and the `r5` delta audit marked the Approach hunk unmapped and `e1` missing, forcing a restore and re-apply. The second audit passed only because the warning was left in the file as the hunk's license.
- [The concurrent-modification guard task](../task-family_auto-check-concurrent-guard-check.md) edits the same skill and `tests/task_auto_check/script_tests/run.sh`; coordinate clauses and assertions. [The relay naming and capture task](task-family_relay-naming-and-capture.md) also edits `<relay>`, `<apply_repairs>`, and `<audit_delta>` and defines `<N>` for every listed relay artifact, including the `r<N>-lint-after.txt` this task adds; keep each other's clauses.

## Approach

- In `plugins/ai_dev/skills/task_auto_check/SKILL.md` `<relay>`, `<apply_repairs>`, and `<audit_delta>`, keep the pre-fix output as `r<N>-lint.txt`, name the post-fix result as `r<N>-lint-after.txt`, and state that no restore, re-application, or later lint run overwrites the pre-fix file. In `<finalize_mechanical_lint>`, state that it never writes or assigns the `r<N>-lint.txt` name, and name `r<N>-lint-after.txt` as its post-fix lint output for the round `N` whose gate exit it answers, written only when its mechanical edit changes the target file. Update the relay layout list to include `r<N>-lint-after.txt`.
- Pin the preservation rule in `tests/task_auto_check/script_tests/run.sh`: assert the two filenames, the no-overwrite rule, and that the delta audit still reads `r<N>-lint.txt`.
- **Out of scope:** changing what counts as a hunk license; this task preserves the existing license file.

## Acceptance

- `plugins/ai_dev/skills/task_auto_check/SKILL.md` `<relay>` lists `r<N>-lint.txt` and `r<N>-lint-after.txt`; `<apply_repairs>` saves the pre-fix output as `r<N>-lint.txt` and the post-fix output as `r<N>-lint-after.txt`; a restore or re-application does not overwrite the pre-fix file.
- `rg -n "r<N>-lint-after.txt" plugins/ai_dev/skills/task_auto_check/SKILL.md` matches in the layout and the apply/finalize rules, and no rule says a rerun overwrites `r<N>-lint.txt`.
- `bash tests/task_auto_check/script_tests/run.sh` passes and asserts the preservation rule.
- `plugins/ai_dev/skills/task_auto_check/SKILL.md` `<finalize_mechanical_lint>` assigns no lint run the `r<N>-lint.txt` name and names `r<N>-lint-after.txt` as its post-fix output for the round whose gate exit it answers, written only when its mechanical edit changes the target file.
