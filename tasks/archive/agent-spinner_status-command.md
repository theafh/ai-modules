---
description: "Make status safe as the first call on a fresh root and make it leave the load-before-first-helper evidence that spin.md requires."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-11-30T06:57:20Z
updated: 2026-11-30T15:11:07Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# agent_spinner status: safe on a fresh root, and it leaves a record

## Goal

Make `status` usable exactly where the doctrine puts it — as step 1 of a run, before any helper and
before `init` on a fresh root — and make that call leave the evidence the spin agent's ordering rule
depends on.

## Context

Two defects meet in `cmd_status` in `plugins/ai_dev/skills/agent_spinner/scripts/run_ledger.py`:

1. **It dies on a fresh root.** `cmd_status` builds `Ledger()` with the default `require_run=True`,
   which exits with "no open run under ...; run init first". But `SKILL.md` `<start_here>` makes
   `status` step 1, before `init` is necessarily open, so the first mandated call fails on a fresh
   root.
2. **It leaves no record.** `cmd_status` only prints and returns; it never appends a ledger record.
   The spin agent's prompt (`plugins/ai_dev/agents/spin.md`) requires the skill load to be evidenced by
   running `status` with zero dispatched rows, so the ordering is "evidence rather than a claim". With
   no record, the call proves nothing a later reader can check.

## Approach

- Make `status` tolerate an absent open run: report `no open run` and exit zero rather than dying, so
  the documented first call works on a fresh root.
- When a run is open, append a `status` record capturing the moment and the dispatched-row count, so a
  zero-dispatched `status` is durable evidence of the load-before-first-helper ordering.
- Keep `status` read-only in every other respect.
- Add tests for both shapes.

## Acceptance

- A test runs `status` in a root with no open run and asserts it exits zero and prints a clear
  `no open run` message.
- A test runs `status` on an open run with zero dispatched rows and asserts a `status` record with
  that count is appended and later visible through `status` or `show`.
- `make lint` and `tests/agent_spinner/run_all.sh` pass, and the deployed skill copy matches the repo
  source.
