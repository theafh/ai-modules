---
description: "Carry a helper-reported incident from the return to the operator: import it on the probe accept path, print each incident with its disposition at close, and count incidents in the tally block."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-12-13T17:04:06Z
updated: 2026-12-14T20:24:45Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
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
- `tally_block` is a shared edit site with [the tally check-count task](../agent-spinner_tally-check-count.md), which rewrites the `checks` line; this task adds a line of its own, and the two edits carry no order.
- SKILL.md `<aggregation>` lists incidents among the records the orchestrator reads in full (`Read through` ... `every record that needs judgement`), and `<reporting>` asks the report body to name what a helper found beyond its brief. Both rest on the orchestrator; the ledger's own output carries neither.
- Illustration from a recorded run: a probe reported that a command it ran had printed a live provider key into its transcript. The orchestrator relayed the return with plain `accept`, so the incident became a record. One pattern-wide `deferred` disposition with the pointer `report: noted, no edit` then cleared condition 2 for it together with every other incident and beyond-brief record, `report.md` held the tally block alone, and the closing message to the user never named the exposure.

## Approach

1. In `accept_probe`, call `import_records(led, row, data)` on the parsed return once every refusal has already passed: place the call after the capability validation loop that `die`s with `probe capability %s has value %r outside %s` and before `store[label] = caps`, so a refused probe return imports no record and a corrected retry imports each id once. Each `incidents` entry then becomes a record with id `probe:<slug>:incidents:<n>`, and close condition 2 applies to it. The capability handling and `probe.json` stay as they are.
2. In `tally_block`, add an `incidents N` line after the `gates` line that counts every record of type `incident`, the audit-written ones included.
3. In `cmd_close`, after the `narrowing:` lines, print one line per `incident` record in ledger order: `incident: <id> [<disposition>] <text>`. Take `<disposition>` from the record's latest disposition and print `undisposed` where it has none. Take `<text>` from the first of the record's `incident`, `summary`, and `text` fields that is set, with whitespace collapsed; a record carrying none of the three, such as a helper's `{"what": …}` entry, falls back to its own JSON with the bookkeeping keys `type`, `id`, `row`, `label`, and `list` removed, so the line never ends empty. The fallback keeps `text` as the canonical carrier: the audit writer's incident records put their content there (`"text": "helper ran the ledger: %s"`), and `import_records` wraps a non-object entry as `{"text": str(item)}`.
4. In `references/run-protocol.md`, rewrite the `### close` passage that begins `End the run. It prints the tally block` so it names the incident lines beside the tally block, and rewrite the flag line ``- `--probe`: accept a probe return and record its capabilities.`` so it says the probe path records the capabilities and imports the return's record lists as plain `accept` does.
5. In `cmd_accept`'s `if errors and args.classify:` branch, import the return's `incidents` list before the classification record is written: call `import_records(led, row, {"incidents": data.get("incidents")})` when `data` is a dict, between the `row["returned_at"] = now_utc()` assignment and the `led.append({"type": "classification", …})` call. Only `incidents` is imported on this path, because `import_records` iterates every list in `RECORD_LISTS`: a `forks` entry in a return that has already failed validation would become a `fork` record that condition 6 blocks unless it is `surfaced` with an answer record or carries an own-authority decision, and `dispose --id … --disposition deferred` does not clear it, so importing the whole set would leave a run unable to close. `## Goal` and Acceptance item 6 cover `incidents` alone, and the id form `<label>:incidents:<n>` is unchanged. `validate_return` returns `None` in place of `data` when the return carries no single readable JSON object, so the guard leaves a free-text classification behaving exactly as it does today.
6. Add scenarios to `tests/agent_spinner/script_tests/ledger_run.sh` for the cases under Acceptance. Also narrow every existing close-output check whose arm greps an incident record id against the whole close output — the set step 3's `incident:` line flips to failure — so it asserts against the `condition 2` open-item lines (`condition 2: record <id> has no disposition`, which `close_open_items` writes to stderr and the test captures through `2>&1`) instead of the whole close output. That selector is the set's one statement; re-derive its members by running the suite and reading every check the new line turns red, because [the tally check-count task](../agent-spinner_tally-check-count.md) adds scenarios to the same file. Today's known members are:

   - the check whose message is `disposing both audit incidents clears them from close`, whose current arm reads `if grep -q 'produce:a:audit-incidents' "$dir/close-disposed.txt"; then`;
   - the check whose message is `disposing the first repeat-audit incident leaves the second named by close`, whose current arm reads `! grep -q 'produce:a:audit-incidents:0' "$dir/close.txt"`; keep its `rc -eq 3` and its assertion that `produce:a:audit-incidents:1` is named, read against the same `condition 2` lines.

   Leave every existing check outside that set as it is, including the close-output checks that grep a non-incident record id (`produce:a:objections:0` at `ledger_run.sh`'s `an undisposed objection keeps close at exit 3` and `a disposed objection leaves condition 2`, whose ids the `incident:` line never prints) and the single-line fixed-value tally greps such as `grep -q 'recall-confirmed 1'`, which the added `incidents N` line leaves true.

**Out of scope:**

- An automatic user gate keyed on an incident's wording. This task makes every incident visible and leaves the judgement of which one needs a gate with the orchestrator, as `<aggregation>` assigns it.
- A check that a `deferred` disposition's pointer resolves inside `report.md`.
- The boundary on what a probe may read, which [the probe containment task](../agent-spinner_probe-environment-containment.md) owns.

## Acceptance

- A staged probe return carrying one `incidents` entry, accepted with `accept --probe probe:<slug> --stdin`, leaves one `incident` record with id `probe:<slug>:incidents:0` in `ledger.jsonl`, and `probe.json` holds the same capability keys the existing `scenario_probe` expects.
- A probe return carrying one `incidents` entry and one capability value outside `PROBE_CAPABILITY_VALUES`, accepted with `accept --probe probe:<slug> --stdin`, is refused, leaves no `incident` record in `ledger.jsonl`, and the same return corrected and re-accepted leaves exactly one `incident` record with id `probe:<slug>:incidents:0`.
- With that record undisposed, `close` refuses, names `probe:<slug>:incidents:0` under condition 2, and its output carries a line that starts `incident: probe:<slug>:incidents:0 [undisposed]`.
- After `dispose --id 'probe:<slug>:incidents:0' --disposition deferred --pointer TEXT`, `close --stopped` exits 0, its output carries a line that starts `incident: probe:<slug>:incidents:0 [deferred]` and ends with the incident's text, and the tally block in `.agent_spinner/report.md` carries `incidents 1`.
- An incident imported from a non-probe row through plain `accept` prints the same `incident:` line at `close` and counts in the same tally line.
- A staged return that fails validation and carries one `incidents` entry, accepted with `accept --classify 'TEXT' --stdin`, leaves one `incident` record with id `<label>:incidents:0` in `ledger.jsonl`, and `close` refuses naming that id under condition 2 while the record stays undisposed.
- An incident entry carrying none of `incident`, `summary`, and `text` — for example `{"what": "…"}` — still prints an `incident:` line at `close` that ends with that entry's content, so no `incident:` line ends at its disposition bracket.
- A staged run with no incident record prints `incidents 0` and no `incident:` line.
- A probe return with no `incidents` key is accepted exactly as before, and the existing probe scenarios pass unchanged.
- `references/run-protocol.md` `### close` names the incident lines, and the `--probe` flag line names the import; the earlier wording `accept a probe return and record its capabilities.` no longer ends that line.
- The new and updated scenarios run under `bash tests/agent_spinner/script_tests/run.sh` and pass.
