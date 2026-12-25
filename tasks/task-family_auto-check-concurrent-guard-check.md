---
description: "Replace task_auto_check's prose concurrent-modification re-read with a bundled baseline-check script that compares the live task file's updated stamp and body against the run's baseline."
scope: plugins/ai_dev/skills/task_auto_check
created: 2026-12-25T11:02:32Z
updated: 2026-12-25T11:02:32Z
status: open
reported-by: "Andreas Hoffmann"
---

# Mechanize the task_auto_check concurrent-modification check

## Goal

`task_auto_check` ships a bundled deterministic pre-write baseline check script and its `<concurrent_modification_guard>` requires that script before `<apply_repairs>`, `<finalize_mechanical_lint>`, and every write `<audit_delta>` triggers. The script compares the live task file against the run's last-established baseline (the `updated` stamp and body content, including the frozen snapshot and prior edits), prints `clean` or `diverged: <fields>`, and exits non-zero on divergence. A one-line `read` can no longer satisfy the guard while missing the `updated` and `status` values it must compare.

## Context

- `plugins/ai_dev/skills/task_auto_check/SKILL.md` `<concurrent_modification_guard>` says "Re-read the target immediately before `<apply_repairs>`, `<finalize_mechanical_lint>`, and every write `<audit_delta>` triggers: each restore of `r<N>-pre-apply.txt`, and the re-application of the approved edits that follows a failed first audit. Each pre-write check is a fresh read of the file itself, because a snapshot surfaced earlier in the turn ages while helper calls run." It requires a fresh read but does not say which bytes or fields to compare, and the skill ships no script (`find plugins/ai_dev/skills/task_auto_check -maxdepth 2 -type f` lists only `SKILL.md`).
- Observed task_auto_check runs satisfied the guard with `read` calls carrying `"limit":1`, which returned only the opening `---` separator and could not observe the `updated` stamp or `status` field the guard says to compare; the 2026-12-05 task-family review recorded 27 such calls in one run (`ses_dbd01f75af`), and the 2026-12-20 review recorded the guard still being satisfied by `limit:1` reads that week.
- Archive prior art: `tasks/archive/tests_task-auto-check-fault-evals.md` names the guard in fault-eval coverage but does not mechanize it; no live task covers a deterministic baseline-check script.

## Approach

- Add `plugins/ai_dev/skills/task_auto_check/scripts/check_baseline.py` (Python 3, no new dependency) that takes the live task path plus the run's baseline inputs (at minimum the baseline `updated` stamp and baseline body content or `frozen-task.txt`) and reports `clean` when the live file matches, or `diverged: <fields>` with a non-zero exit when the file is missing, the `updated` stamp differs, or the body differs. Keep the interface documented in `--help` and usable with the relay's existing `frozen-task.txt`.
- Rewrite `<concurrent_modification_guard>` in `plugins/ai_dev/skills/task_auto_check/SKILL.md` to name `scripts/check_baseline.py` as the required pre-write check at every listed write boundary, replacing the free-form "fresh read of the file itself" instruction while keeping the existing stop semantics, the byte-for-byte leave-unchanged rule, and the human-routed stuck channel. Update the `<finalize_mechanical_lint>` and `<audit_delta>` references that mention the guard so they point at the script check.
- Add deterministic tests under `tests/task_auto_check/script_tests/`: a unit test for the script covering unchanged-clean, changed-`updated`, changed-body, and missing-file divergence, plus a `run.sh` content assertion that the skill names the script and drops the old free-form re-read wording. Run `bash tests/task_auto_check/script_tests/run.sh`.

## Acceptance

- `plugins/ai_dev/skills/task_auto_check/scripts/check_baseline.py` exists and runs with Python 3; its `--help` exits 0, and a script test proves it exits 0 printing `clean` on an unchanged fixture and non-zero printing `diverged:` when the fixture's `updated` stamp changes, when its body changes, or when the file is missing.
- `plugins/ai_dev/skills/task_auto_check/SKILL.md` `<concurrent_modification_guard>` names `scripts/check_baseline.py` as the required pre-write check for `<apply_repairs>`, `<finalize_mechanical_lint>`, and every write `<audit_delta>` triggers: `rg -n "check_baseline.py" plugins/ai_dev/skills/task_auto_check/SKILL.md` matches in `<concurrent_modification_guard>` and the guard no longer contains "Each pre-write check is a fresh read of the file itself" (`rg -n "Each pre-write check is a fresh read of the file itself" plugins/ai_dev/skills/task_auto_check/SKILL.md` exits 1).
- `tests/task_auto_check/script_tests/run.sh` asserts the script name in the guard and the old-wording absence, and `bash tests/task_auto_check/script_tests/run.sh` exits 0 with the new script test passing.
- The script's check covers both the `updated` stamp and body content, not a line-count-limited read; the unit test's changed-`updated` and changed-body cases fail if either field is ignored.
