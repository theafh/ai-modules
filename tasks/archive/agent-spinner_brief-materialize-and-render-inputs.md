---
description: "Make agent_spinner brief materialize request.txt, intent.md, and relayed returns under snapshots/inputs/<label>/ and render their absolute paths in the brief."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-12-25T13:05:57Z
updated: 2026-12-29T00:13:58Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Materialize and render brief inputs in agent_spinner

## Goal

`brief` makes every input it names real and correctly located: for each non-withheld `--relay LABEL` it copies the relayed return, plus the run's `request.txt` and `intent.md` when present, under `snapshots/inputs/<label>/`, and the rendered brief names the absolute path of each copy so a helper never hand-fills a path or searches for the file; a `--withheld` row copies and names neither `request.txt` nor `intent.md`.

## Context

- `cmd_brief` in `plugins/ai_dev/skills/agent_spinner/scripts/run_ledger.py` computes `path = led.path("returns", "%s.md" % relay)` and stores only `input_versions["relayed"][relay] = digest`; it never copies the relayed return, `request.txt`, or `intent.md` into `snapshots/inputs/<label>/`. Its only copy step is the single `--target` branch, which copies into `snapshots/inputs/<label>/<target>` or `baseline/inputs/<label>/<target>`.
- `references/role-prompts.md` Access block promises `Read: [the input paths, with the snapshot copy of each under the run's snapshot directory].` The Checking pass still leaves `Read the producer's return at [path] in full`, so the orchestrator hand-writes the path.
- In the 2026-12-20 review run `ses_agent_spinner_daily_review_0400`, checker helpers across three repositories tried paths such as `source/returns/review:tests.md` and `snapshots/inputs/reader:ui-robustness/request.txt` and hit `File not found` before searching for the real file; the review recorded this in `ses_d6f9f2225ffdPbBwTsN1FiH0UK`, `ses_d6fd37135ffegm9L4b3KYp5nXp`, and `ses_d7707b9b6ffdZUpAQ2Auvj3UvM`.
- [The archived ledger-brief-contract task](agent-spinner_ledger-brief-contract.md) moved snapshot copies to `snapshots/inputs/<label>/<path>` and fixed the brief token and closing block; it did not materialize request, intent, or relayed returns, or render the relay path. Repository source and the deployed copy at `~/.config/opencode/skills/agent_spinner/` agree (version `1.1.36`).

## Approach

1. In `cmd_brief`, for each non-withheld `--relay LABEL` (`not args.withheld`), copy `returns/<LABEL>.md` into `snapshots/inputs/<args.label>/returns/<LABEL>.md` — the location `recorded_input_path` resolves (`snapshots/inputs/<label>/<rel>`). A `--withheld` row copies, records, and renders no relayed return, so its `input_versions` carries only the withheld hash. `admitted_inputs` does not yet admit that copy: it adds only `returns/<relay>.md` per `relayed` key, and its brief-text token scan `[A-Za-z0-9_.@/-]+` splits on the `:` in `<role>:<item>` labels, so rendered snapshot paths never resolve from the brief text. Record the copy paths in `input_versions` (the relayed digest of the copied file, plus the `request.txt` and `intent.md` copies) and extend `admitted_inputs` to admit the snapshot relay copy and the request/intent copies directly. Treat `snapshots/inputs/<label>/request.txt`, `snapshots/inputs/<label>/intent.md`, and `snapshots/inputs/<label>/returns/<relay>.md` as reserved for these copies: refuse (exit non-zero with a message naming the reserved path) any `snapshot` path or any reader-row `--target` path that resolves to one of them for the same label, so no copy can overwrite a recorded input.
2. Copy the run's `request.txt` and `intent.md` into `snapshots/inputs/<args.label>/` when present and record their input versions only for a non-withheld `--relay` row; a `--withheld` row and a brief with no `--relay` copy neither file.
3. Append an access line to the rendered brief naming the absolute path of each relayed return and, for a non-withheld `--relay` row only, of `request.txt` and `intent.md` when present, so the brief's own paths replace the `[path]` placeholder; a `--withheld` row renders no relayed-return path and neither `request.txt` nor `intent.md` path and its snapshot directory holds no relayed, request, or intent copy; a brief with no `--relay` renders neither `request.txt` nor `intent.md` path and its snapshot directory holds neither copy. Update the Access block and Checking pass wording in `references/role-prompts.md` to point at the rendered paths and keep `--relay` admission in `admitted_inputs` consistent.
4. Add a regression scenario to `tests/agent_spinner/script_tests/ledger_run.sh` that stages an accepted producer row and runs `brief --relay`; assert the copies exist under `snapshots/inputs/<label>/`, the brief names their absolute paths, a receipt taken from the copied relayed return is accepted, and an `accept --log` audit over reads of the rendered paths records no `outside_reads`.

Coordinate with [the return channel path task](agent-spinner_return-channel-path.md): both edit `cmd_brief`'s closing-block rendering and `references/role-prompts.md`, so land that path fix first and build the access line beside it. Coordinate also with [the snapshot outside-root task](../agent-spinner_snapshot-outside-root.md), [the snapshot-after-return task](../agent-spinner_snapshot-after-return.md), and [the snapshot-only-reading task](../agent-spinner_snapshot-only-reading.md), which edit `cmd_snapshot` or `admitted_inputs`; keep each other's copy, refusal, timestamp, and admission rules.

## Acceptance

- A `ledger_run.sh` scenario runs `brief --relay` for an accepted producer row and asserts `snapshots/inputs/<label>/returns/<relay>.md`, `snapshots/inputs/<label>/request.txt`, and `snapshots/inputs/<label>/intent.md` exist, the rendered brief carries their absolute paths, and the scenario fails against the pre-fix `cmd_brief`.
- The same scenario asserts `accept` accepts an `examined` receipt quoting a verbatim line from the copied relayed return through `recorded_input_path`.
- The same scenario asserts an `accept --log` audit over reads of the rendered absolute paths records no `outside_reads`, and fails against the pre-fix `admitted_inputs`.
- A `ledger_run.sh` scenario runs `brief --relay --withheld` for a withheld row and asserts `snapshots/inputs/<label>/returns/<relay>.md` does not exist, the snapshot directory holds neither `snapshots/inputs/<label>/request.txt` nor `snapshots/inputs/<label>/intent.md`, the rendered brief names neither those request/intent paths nor any relayed-return path, and the row's `input_versions` carries only the withheld hash; a second scenario runs `brief` with no `--relay` for a non-withheld row and asserts the snapshot directory holds neither `request.txt` nor `intent.md` and the rendered brief names neither path.
- `references/role-prompts.md` no longer leaves `Read the producer's return at [path] in full` as a hand-filled placeholder for a relayed return, and its Access block matches what `brief` creates.
- A `ledger_run.sh` scenario stages a source file at `returns/<relay>.md` and asserts `snapshot <label> returns/<relay>.md` and a reader-row `brief <label> --target request.txt` are refused with a non-zero exit whose message names the reserved path, and the materialized copy at the reserved path keeps its bytes.
- `bash tests/agent_spinner/script_tests/ledger_run.sh`, `bash tests/agent_spinner/run_all.sh`, and `make lint` pass.
