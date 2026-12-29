---
description: "Normalize agent_spinner examined paths so accept checks absolute paths against recorded snapshot copies, never the live file."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-12-27T16:00:52Z
updated: 2026-12-29T10:11:18Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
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

1. In `validate_return`, normalize each `examined` path with `norm_path(led.root, path)` before calling `recorded_input_path`. An absolute path inside the working root normalizes to a root-relative path and, with no recorded copy, is refused for having no recorded input version; a path that normalizes to `../` or resolves outside the working root is refused as outside the recorded input tree, naming the path and the refusal.
2. Keep the existing `recorded_input_path` candidate order (snapshot copy, baseline input copy, baseline copy) so relative paths continue to resolve against recorded versions; an absolute in-root path is normalized to its root-relative form and must have a recorded copy to be accepted.
3. Update both documentation sites the Acceptance names so each states the normalized-path rule, that `examined` paths are resolved relative to the working root and must name a recorded input copy: `references/checks.md` `## C8. Sweep residuals and classes, and check receipts.` at the sentence "`accept` checks each receipt against the input version its row recorded, never against the live file.", and `references/run-protocol.md` Return contract `examined` bullet. Add the outside-tree refusal to the rejection list beside "An examined path with no recorded input version, or a receipt missing from that recorded version." (`### accept` lists flags only and carries no examined contract.) Coordinate with [the snapshot-after-return task](agent-spinner_snapshot-after-return.md), which also adds a bullet to that same P3 list, so each adds its bullet without dropping the other's. Coordinate also with [the ANSI receipt task](../agent-spinner_ansi-receipt.md), [the end-line and snapshot-paths task](../agent-spinner_end-line-and-snapshot-paths.md), and [the closing-block examined contract task](../agent-spinner_closing-block-examined-contract.md), which also edit the `### Return contract` `examined` bullet or `render_return_block`'s examined text; keep each other's rules and the END-line wording.
4. Add `ledger_run.sh` scenarios: an absolute path to a live file staged inside the working root with no snapshot or baseline copy, whose receipt matches the live file, is refused for having no recorded input version (and the scenario fails against the pre-fix live-file acceptance); a relative path with a snapshot copy is accepted; an absolute in-root path with a snapshot copy normalizes and is accepted; an absolute path to an in-root file without a snapshot is refused rather than falling back to the live file; and an absolute path staged outside the working root is refused as outside the recorded input tree, naming the path.

## Acceptance

- A `ledger_run.sh` scenario stages a live file inside the working root but outside the snapshot and baseline trees, with no snapshot or baseline copy, returns its absolute path as `examined.path` with a matching receipt, and asserts `accept` exits non-zero naming the missing recorded input version; the scenario fails against the pre-fix code.
- A `ledger_run.sh` scenario returns an absolute `examined.path` outside the working root (normalizing to a `../` path), and asserts `accept` exits non-zero with the outside-recorded-input-tree refusal naming the path.
- A scenario with a relative examined path backed by `snapshot` exits 0, and an absolute in-root path with a snapshot copy normalizes and exits 0; an absolute in-root path with no copy is refused.
- `references/checks.md` `## C8. Sweep residuals and classes, and check receipts.` and `references/run-protocol.md` describe the normalized-path rule.
- `bash tests/agent_spinner/script_tests/ledger_run.sh`, `bash tests/agent_spinner/run_all.sh`, and `make lint` pass.
