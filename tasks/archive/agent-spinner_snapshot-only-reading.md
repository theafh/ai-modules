---
description: "Admit only recorded snapshot/baseline copies for agent_spinner reading passes and name snapshot copies in the Access block."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-12-27T16:00:52Z
updated: 2026-12-29T07:53:14Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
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

1. In `admitted_inputs`, remove the brief-text live-path scan (both the extension regex admission and the existing-path admission) and admit only recorded copy paths under the run directory: `snapshots/inputs/<label>/<path>` and the baseline copies the row records (`baseline/inputs/<label>/<path>`, `baseline/copies/<path>`), plus the row's own brief, start marker, and return, and any path explicitly permitted by the row's permission block. Build every run-directory admitted entry root-relative with `norm_path(self.root, os.path.join(RUN_NAME, ...))` — `.agent_spinner/briefs/<label>.txt`, `.agent_spinner/returns/<label>.start`, `.agent_spinner/returns/<label>.md`, `.agent_spinner/snapshots/inputs/<label>/<path>`, `.agent_spinner/baseline/inputs/<label>/<path>`, `.agent_spinner/baseline/copies/<path>` — so each matches the `norm_path(led.root, path)` form `audit_helper_log` compares against; a permission-block path keeps its existing live form `norm_path(self.root, path)`. Never admit a live working-tree path merely because the brief names it. Settle the three remaining branches the same way: `target_path` is admitted through the copy `cmd_brief` already writes under `snapshots/inputs/<label>/<target>` (reader rows) or `baseline/inputs/<label>/<target>` (writer rows), never the live target; `acceptance_path` is admitted through a copy `cmd_brief --acceptance` makes under `snapshots/inputs/<label>/<path>` and records in `acceptance_path`, never the live source; and each `relayed` entry is admitted at its recorded run-directory return path `norm_path(self.root, os.path.join(RUN_NAME, "returns/<relay>.md"))`, never a working-tree path.
2. Rewrite in place, rather than appending a qualifier: `references/role-prompts.md` `## Access block` so its opening sentence defers the read set to the `Read:` line ("Read each path named on the `Read:` line in full, and open no other path.") and the `Read:` line names only the snapshot copies the run records; and `references/run-protocol.md` `## Run directory` (the sentence "apart from the helper's own brief, start marker, and return, and the inputs its brief names, snapshot copies included"), `## P5, keep shared state still`, and `### accept` `--log` wording, so each passage states the same admitted set of recorded copies and no passage still permits a brief-named live path.
3. Rewrite the three existing `scenario_audit` sub-scenarios in `tests/agent_spinner/script_tests/ledger_run.sh` that assert the old live-path admission, keeping each scenario's subject: `brief-names` (reads `b.txt` named only in the brief body) stages and reads the recorded copy of each brief-named file and asserts the live paths appear in `outside_reads`; `admitted` (expects `Makefile` and the acceptance source `spec.md` admitted) stages and reads the recorded copies of each; `blind` (a `--withheld` row with no target or snapshot copy reads live `a.txt` and expects `"blind": "blind by log"`) gives the blind row an admitted copy to read — its own brief or a recorded snapshot copy — and keeps its blind-by-log assertion. Then add `ledger_run.sh` scenarios: a log reading a live path named in the brief is recorded as an outside read, a log reading the corresponding `snapshots/inputs/<label>/` copy records no outside read, and a log reading the row's brief or return records no outside read; the live-path scenario fails against the pre-fix admission.

## Acceptance

- A `ledger_run.sh` scenario audits a log that reads a live file named in the brief and asserts it appears in `outside_reads`; the scenario fails against the pre-fix code.
- The same scenario reads the snapshot copy of that file and asserts no `outside_reads`; the row's own brief, start marker, and return are likewise admitted, proved by auditing log reads of `.agent_spinner/briefs/<label>.txt`, `.agent_spinner/returns/<label>.start`, and `.agent_spinner/returns/<label>.md` and asserting no `outside_reads`.
- A `ledger_run.sh` scenario audits a row log that reads a relayed return `.agent_spinner/returns/<relay>.md` and asserts no `outside_reads`, proving the `relayed` entry is admitted in the `.agent_spinner/`-prefixed form the audit compares.
- A `ledger_run.sh` scenario audits a writer-row log reading a recorded baseline copy — both `baseline/inputs/<label>/<path>` and `baseline/copies/<path>`, in the `.agent_spinner/`-prefixed form the audit compares — and asserts no `outside_reads`.
- `references/role-prompts.md` `## Access block` opening sentence defers the read set to the `Read:` line and names no live path, its `Read:` line names snapshot copies only, and `references/run-protocol.md` `## Run directory` and P5 state the same admitted set, with `## Run directory` no longer naming "the inputs its brief names".
- `bash tests/agent_spinner/script_tests/ledger_run.sh`, `bash tests/agent_spinner/run_all.sh`, and `make lint` pass, with the rewritten `brief-names`, `admitted`, and `blind` sub-scenarios passing against the new admission.
