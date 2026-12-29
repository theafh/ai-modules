---
description: "Add a containment and permission block to agent_spinner's rendered probe brief naming its inputs and forbidding run state, other returns, the ledger, and writes."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-12-27T16:00:52Z
updated: 2026-12-29T01:03:57Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Give the agent_spinner probe brief a containment block

## Goal

`probe_brief` renders a containment and permission block that names the probe's only admitted inputs and forbids reading run state, other helpers' returns, or the ledger, and forbids writes, keeping the existing no-write-file and credential sentences, so probe helpers stay inside the probe contract.

## Context

- `probe_brief` in `plugins/ai_dev/skills/agent_spinner/scripts/run_ledger.py` is a standalone string that already says to report without writing a file and to read no environment variable, configuration file, credential file, or secret store, but it names no admitted inputs and never forbids run state, other returns, or the ledger.
- `references/run-protocol.md` `## P5, keep shared state still` requires a reading brief to name its files, forbid the ledger and other helpers' transcripts, and forbid writes beyond the return channel; `references/role-prompts.md` `## Access block` is the full template with `Read:`, `Write:`, and `Forgo:`.
- In `ses_agent_spinner_daily_review_0400`, a probe session read `roster.tsv` and another probe's return, and one ran past its bound.
- The archived `agent-spinner_probe-environment-containment` task added only the credential sentence; live `tasks/agent-spinner_probe-required-capabilities.md` covers required capability keys in `accept --probe`, not the probe brief's containment.
- Repository source and the deployed copy agree.

## Approach

1. Append a containment paragraph to `probe_brief` that names its only admitted inputs (the probe brief itself and the host spawn surface/tool list it observes for the capability probe), forbids reading `.agent_spinner` run state, other rows' briefs or returns, and the ledger, and forbids writing any file or running any shell command that writes. Keep the existing `without writing a file` sentence and the credential sentence.
2. Keep the probe brief's existing capability vocabulary, return block, token, END line, and bound intact so probe acceptance and existing scenarios continue to pass.
3. Update the `**Checks.**` sentence in `references/run-protocol.md` `## P1, open the run` that begins `The probe brief names` to also state that the rendered probe brief carries the containment block. Coordinate with `tasks/agent-spinner_probe-required-capabilities.md` and `tasks/agent-spinner_probe-extra-keys.md`, which also edit probe-brief sentences in `references/run-protocol.md`; each rewrites only its own sentence and keeps the others' additions.
4. Add a `ledger_run.sh` scenario that renders a probe brief and asserts the containment text names the admitted inputs and forbids run state, other returns, the ledger, and writes; the scenario fails against the pre-fix brief.

## Acceptance

- A `ledger_run.sh` scenario renders `init --probe` brief text and asserts it carries the containment block naming its admitted inputs and forbidding run state, other returns, the ledger, and writes; the scenario fails against the pre-fix `probe_brief`.
- Existing probe scenarios and `scenario_probe_accept_contract` still pass with the new paragraph.
- `references/run-protocol.md` states the probe brief carries the containment block.
- `bash tests/agent_spinner/script_tests/ledger_run.sh`, `bash tests/agent_spinner/run_all.sh`, and `make lint` pass.
