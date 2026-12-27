---
description: "Admit only recorded snapshot/baseline copies for agent_spinner reading passes and name snapshot copies in the Access block."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-12-27T16:00:52Z
updated: 2026-12-27T16:00:52Z
status: open
reported-by: "Andreas Hoffmann"
---

# Admit reading passes only to snapshot copies

## Goal

`Ledger.admitted_inputs` admits only recorded copy paths under the run directory plus the row's own brief, start marker, and return, never a live working-tree path, and the rendered Access block names only the snapshot copy of each input, so P5's snapshot-only reading rule and `accept --log`'s outside-read check agree on one admitted set.

## Context

- `Ledger.admitted_inputs` in `plugins/ai_dev/skills/agent_spinner/scripts/run_ledger.py` scans brief text tokens and admits any token whose `norm_path(self.root, candidate)` resolves to an existing path under the root, including live files; it also admits dotted tokens unconditionally.
- `references/run-protocol.md` `## P5, keep shared state still` states every reading pass reads a snapshot, a file copy under `snapshots/inputs/<label>/` made by `snapshot`.
- `references/role-prompts.md` `## Access block` names the input paths with the snapshot copy of each under the run's snapshot directory, leaving the live path visible to the helper.
- In `ses_agent_spinner_daily_review_0400`, sessions read live files and fixtures after one snapshot read; the log audit admitted the live reads.
- [The brief input materialization task](agent-spinner_brief-materialize-and-render-inputs.md) and [the return channel path task](agent-spinner_return-channel-path.md) also edit `admitted_inputs`; coordinate so the snapshot-only restriction lands beside their added snapshot and return-path entries.

## Approach

1. In `admitted_inputs`, remove the brief-text live-path scan (both the extension regex admission and the existing-path admission) and admit only recorded copy paths under the run directory: `snapshots/inputs/<label>/<path>` and the baseline copies the row records (`baseline/inputs/<label>/<path>`, `baseline/copies/<path>`), plus the row's own brief, start marker, and return, and any path explicitly permitted by the row's permission block. Never admit a live working-tree path merely because the brief names it.
2. Update `references/role-prompts.md` `## Access block` so its `Read:` line names only the snapshot copies the run records, and update `references/run-protocol.md` `## P5, keep shared state still` and `### accept` `--log` wording to match the same admitted set.
3. Add `ledger_run.sh` scenarios: a log reading a live path named in the brief is recorded as an outside read, a log reading the corresponding `snapshots/inputs/<label>/` copy records no outside read, and a log reading the row's brief or return records no outside read; the live-path scenario fails against the pre-fix admission.

## Acceptance

- A `ledger_run.sh` scenario audits a log that reads a live file named in the brief and asserts it appears in `outside_reads`; the scenario fails against the pre-fix code.
- The same scenario reads the snapshot copy of that file and asserts no `outside_reads`; the row's own brief and return are likewise admitted.
- `references/role-prompts.md` `## Access block` `Read:` line names snapshot copies only, and `references/run-protocol.md` P5 states the same admitted set.
- `bash tests/agent_spinner/script_tests/ledger_run.sh`, `bash tests/agent_spinner/run_all.sh`, and `make lint` pass.
