---
description: "Normalize agent_spinner examined paths so accept checks absolute paths against recorded snapshot copies, never the live file."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-12-27T16:00:52Z
updated: 2026-12-27T16:00:52Z
status: open
reported-by: "Andreas Hoffmann"
---

# Check examined receipts against recorded copies, not live files

## Goal

`accept` normalizes every `examined` path with `norm_path(led.root, path)` before resolving the recorded input version and refuses an absolute path outside the recorded copy tree, so a receipt is always checked against the snapshot or baseline copy and never against the live working-tree file.

## Context

- `validate_return` in `plugins/ai_dev/skills/agent_spinner/scripts/run_ledger.py` passes `path` straight to `recorded_input_path`, which builds candidates with `led.path("snapshots", "inputs", label, rel)` and friends. `Ledger.path` uses `os.path.join`, and an absolute `rel` discards the prefix, so the candidate becomes the absolute live path itself.
- `references/checks.md` `## C8. Sweep residuals and classes, and check receipts.` step 4 states: "`accept` checks each receipt against the input version its row recorded, never against the live file."
- In `ses_agent_spinner_daily_review_0400`, a session accepted an absolute config path with no snapshot copy, and another returned an absolute `/Users/...` path.
- Repository source and the deployed copy agree.

## Approach

1. In `validate_return`, normalize each `examined` path with `norm_path(led.root, path)` before calling `recorded_input_path`, and refuse an absolute result or a path starting with `../` as outside the recorded input tree, naming the path and the refusal.
2. Keep the existing `recorded_input_path` candidate order (snapshot copy, baseline input copy, baseline copy) so relative paths continue to resolve against recorded versions; an absolute in-root path is normalized to its root-relative form and must have a recorded copy to be accepted.
3. Update `references/run-protocol.md` `### accept` or its Return contract `examined` bullet to state that examined paths are resolved relative to the working root and must name a recorded input copy.
4. Add `ledger_run.sh` scenarios: an absolute path to a live file whose receipt matches the live file is refused for having no recorded input version (and the scenario fails against the pre-fix live-file acceptance), a relative path with a snapshot copy is accepted, and an absolute path to an in-root file without a snapshot is refused rather than falling back to the live file.

## Acceptance

- A `ledger_run.sh` scenario stages a live file outside the snapshot tree, returns it as an absolute `examined.path` with a matching receipt, and asserts `accept` exits non-zero naming the missing recorded input version; the scenario fails against the pre-fix code.
- A scenario with a relative examined path backed by `snapshot` exits 0, and an absolute in-root path with a snapshot copy normalizes and exits 0; an absolute in-root path with no copy is refused.
- `references/checks.md` `## C8. Sweep residuals and classes, and check receipts.` and `references/run-protocol.md` describe the normalized-path rule.
- `bash tests/agent_spinner/script_tests/ledger_run.sh`, `bash tests/agent_spinner/run_all.sh`, and `make lint` pass.
