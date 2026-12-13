---
description: "Carry a helper-reported incident from the return to the operator: import it on the probe accept path, print each incident with its disposition at close, and count incidents in the tally block."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-12-13T17:04:06Z
updated: 2026-12-13T17:04:06Z
status: open
reported-by: Andreas Hoffmann
---

# Carry a helper-reported incident from the return to the close output

## Goal

An incident a helper reports becomes a ledger record on every accept path, `close` and `close --stopped` print it with its disposition, and the tally block counts it, so the operator meets it in the close output and in `report.md`. Today `accept --probe` discards a probe return's `incidents` list, and an incident record that carries any disposition leaves no trace in the tally block, in the close output, or in the `report.md` that `close --stopped` writes.

## Context

- `accept_probe` in `plugins/ai_dev/skills/agent_spinner/scripts/run_ledger.py` reads two keys from the return, `brief` and `capabilities` (`caps = dict(data.get("capabilities") or {})`), writes `probe.json`, and never calls `import_records`. Plain `accept` imports every list `RECORD_LISTS` names through `import_records`, and `incidents` is one of them.
- The rendered probe brief sends every probe return down that path: `probe_brief` ends its return sentence with `the orchestrator relays that return with accept --probe`.
- Reproduced on 2026-12-13 against the current ledger in a scratch repository: a probe return whose JSON block carries one `incidents` entry is accepted by `accept --probe probe:<slug> --stdin`, the ledger holds no record with `"type": "incident"`, and `close --stopped` exits 0 with no condition naming it.
- Close condition 2 asks only that an incident record has a disposition. `dispose --id PATTERN --disposition deferred --pointer TEXT` writes one for every record the pattern matches, and nothing reads the pointer afterwards.
- `cmd_close` prints the tally block and then one `narrowing: %s` line per narrowing record. It prints no line per incident, `tally_block` has no incident line, and `rewrite_report_tally` writes the tally block into `report.md` under `close --stopped`.
- `tally_block` is a shared edit site with [the tally check-count task](agent-spinner_tally-check-count.md), which rewrites the `checks` line; this task adds a line of its own, and the two edits carry no order.
- SKILL.md `<aggregation>` lists incidents among the records the orchestrator reads in full (`Read through` ... `every record that needs judgement`), and `<reporting>` asks the report body to name what a helper found beyond its brief. Both rest on the orchestrator; the ledger's own output carries neither.
- Illustration from a recorded run: a probe reported that a command it ran had printed a live provider key into its transcript. The orchestrator relayed the return with plain `accept`, so the incident became a record. One pattern-wide `deferred` disposition with the pointer `report: noted, no edit` then cleared condition 2 for it together with every other incident and beyond-brief record, `report.md` held the tally block alone, and the closing message to the user never named the exposure.

## Approach

1. In `accept_probe`, after the brief-token check, call `import_records` on the parsed return so a probe return is imported like every other return. Each `incidents` entry becomes a record with id `probe:<slug>:incidents:<n>`, and close condition 2 applies to it. The capability handling and `probe.json` stay as they are.
2. In `tally_block`, add an `incidents N` line after the `gates` line that counts every record of type `incident`, the audit-written ones included.
3. In `cmd_close`, after the `narrowing:` lines, print one line per `incident` record in ledger order: `incident: <id> [<disposition>] <text>`. Take `<disposition>` from the record's latest disposition and print `undisposed` where it has none. Take `<text>` from the first of the record's `incident`, `summary`, and `text` fields that is set, with whitespace collapsed.
4. In `references/run-protocol.md`, rewrite the `### close` passage that begins `End the run. It prints the tally block` so it names the incident lines beside the tally block, and rewrite the flag line ``- `--probe`: accept a probe return and record its capabilities.`` so it says the probe path records the capabilities and imports the return's record lists as plain `accept` does.
5. Add scenarios to `tests/agent_spinner/script_tests/ledger_run.sh` for the cases under Acceptance, and update every existing check there that compares a whole tally block, found by searching the file for `TALLY-BEGIN` and for the tally line names.

**Out of scope:**

- An automatic user gate keyed on an incident's wording. This task makes every incident visible and leaves the judgement of which one needs a gate with the orchestrator, as `<aggregation>` assigns it.
- A check that a `deferred` disposition's pointer resolves inside `report.md`.
- The boundary on what a probe may read, which [the probe containment task](agent-spinner_probe-environment-containment.md) owns.

## Acceptance

- A staged probe return carrying one `incidents` entry, accepted with `accept --probe probe:<slug> --stdin`, leaves one `incident` record with id `probe:<slug>:incidents:0` in `ledger.jsonl`, and `probe.json` holds the same capability keys the existing `scenario_probe` expects.
- With that record undisposed, `close` refuses and names `probe:<slug>:incidents:0` under condition 2.
- After `dispose --id 'probe:<slug>:incidents:0' --disposition deferred --pointer TEXT`, `close --stopped` exits 0, its output carries a line that starts `incident: probe:<slug>:incidents:0 [deferred]` and ends with the incident's text, and the tally block in `.agent_spinner/report.md` carries `incidents 1`.
- An incident imported from a non-probe row through plain `accept` prints the same `incident:` line at `close` and counts in the same tally line.
- A staged run with no incident record prints `incidents 0` and no `incident:` line.
- A probe return with no `incidents` key is accepted exactly as before, and the existing probe scenarios pass unchanged.
- `references/run-protocol.md` `### close` names the incident lines, and the `--probe` flag line names the import; the earlier wording `accept a probe return and record its capabilities.` no longer ends that line.
- The new and updated scenarios run under `bash tests/agent_spinner/script_tests/run.sh` and pass.
