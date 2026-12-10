---
description: "Render the accept mode and return schema into the capability-probe brief so a probe return is accepted, instead of rejected by plain accept as status 'completed' outside done|inability."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-12-09T22:04:45Z
updated: 2026-12-09T23:52:21Z
status: checked
reported-by: Andreas Hoffmann
---

# Name the accept mode in the probe brief

## Goal

A capability-probe brief rendered by `init --probe` tells the orchestrator how to accept its return. Following the rendered brief literally lets the orchestrator accept every probe return, instead of having plain `accept` reject it.

## Context

`probe_brief()` in `scripts/run_ledger.py` renders the text `Return a fenced json block ending with END probe:<route>` and a return token, and nothing about how that return is taken in. `accept` has a `--probe` mode that validates the probe shape, and the ledger's own script test already uses it: `tests/agent_spinner/script_tests/ledger_run.sh` runs `ledger "$dir" accept --probe probe:cheap`. The rendered brief never names that mode, so an orchestrator that follows the brief and calls plain `accept` gets a rejection.

Observed on 2026-12-09, run `20261209-205750-2d53`: plain `accept probe:auto_checker_spinner --stdin` returned "status 'completed' is outside done|inability" and "required key missing: findings", and the run could not close cleanly because the probe row could not be accepted. The probe return carries `route`, `capabilities`, and `observations`, which the standard return template does not.

## Approach

Rewrite the existing relay sentence in `SKILL.md`'s `<helper_failure>` rule ("Relay that message verbatim to `accept --stdin`") in place, so a probe row's return is relayed with `accept --probe probe:<slug> --stdin` and every other row keeps plain `accept --stdin`. Rewrite `probe_brief()`'s existing line `Return a fenced json block ending with END probe:%s` in place, rather than appending a new line, so it also states in the helper's own voice that the orchestrator relays that return with `accept --probe probe:%s --stdin` — third-person about the orchestrator, so it stays consistent with the brief's "Report what you observed without writing a file". Keep that rewritten sentence above `"Bound: %d seconds\n%s\n"` so the rendered brief still ends in the bare token that the `token_of()` reader in `tests/agent_spinner/script_tests/ledger_run.sh` takes from `tail -1`, and put the label before the flags, because `accept`'s `label` and `--stdin` are both `nargs="?"` in `run_ledger.py`'s `accept` argument parser, so `--stdin probe:<slug>` would swallow the label. Keep the probe's own return vocabulary (`route`, `capabilities`, `observations`, `notes`) unchanged.

The rendered brief stays the single contract: the accept mode is named in the brief and in the relay rule the orchestrator follows, and `accept` keeps its current validator unchanged.

## Acceptance

- A probe brief rendered by `init --probe` names the accept invocation for its own row, including the `probe:<slug>` label, and still ends in the bare token; and `SKILL.md`'s relay rule names `accept --probe` with the probe label for a probe row while keeping plain `accept --stdin` for every other row. Each is proven by a script test in `tests/agent_spinner/script_tests/ledger_run.sh` that parses the invocation out of the rendered brief, asserts its label and the brief's bare-token last line, and asserts the relay sentence names the probe mode.
- The harness derives the accept invocation from the rendered brief: it parses the command the brief names, runs that command (with the brief's `--probe` mode and `probe:<slug>` label) against a relayed probe return, and asserts the return is accepted, so the check fails before the instruction exists and passes after. The same derived check keeps the plain-`accept` regression: a standard checker return still validates through plain `accept`.
