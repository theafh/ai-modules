---
description: "Stop the brief ordering a file write for read-only checker rows, which contradicts the checker role and forces a relayed return the ledger does not accept by default."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-11-30T06:57:20Z
updated: 2026-11-30T15:48:46Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# agent_spinner brief: return channel must match a read-only role

## Goal

Make a rendered brief's return channel agree with the role it targets. A read-only checker must be
told to end with its return block in its final message, not told to write a file its role forbids.

## Context

`brief` in `plugins/ai_dev/skills/agent_spinner/scripts/run_ledger.py` unconditionally appends
`Return channel: write returns/<label>.md as your last act.` to every rendered brief. The same brief's
permission block prints `permits paths: none` for a row with no path grant, and the checker role at
`plugins/ai_dev/agents/auto_checker_spinner.md` carries `readonly: true` with `tools: Read, Grep,
Glob` and the instruction "Work read-only: change no file". `SKILL.md` `<checking>` requires a
read-only helper to end with its return block and `END` line as its final message.

A compliant checker therefore cannot follow the brief, and a parent must relay the message. That
relay only works if `accept` reads the piped message, which is the separate probe/return-channel
defect tracked by [the probe contract task](../agent-spinner_probe-contract.md). This task fixes the
brief side so the instruction and the role agree.

## Approach

- Teach `brief` to choose the return channel from the row: emit the file-write channel only when the
  row grants a writable path, and emit an inline channel ("put the return block and END line in your
  final message") otherwise. A `--return-channel` override is optional.
- Keep the rendered brief's permission block and its return channel consistent for every row.
- Cover both shapes in the brief rendering tests under `tests/agent_spinner/script_tests/`.

## Acceptance

- A test renders a brief for a read-only checker row and asserts it does not contain the file-write
  channel and does contain the inline channel; it asserts the permission block and the channel agree.
- A test renders a brief for a writer row with a granted path and asserts the file-write channel is
  still emitted.
- `make lint` and `tests/agent_spinner/run_all.sh` pass, and the deployed skill copy matches the repo
  source.
