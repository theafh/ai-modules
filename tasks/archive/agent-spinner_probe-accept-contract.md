---
description: "Render the accept mode and return schema into the capability-probe brief so a probe return is accepted, instead of rejected by plain accept as status 'completed' outside done|inability."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-12-09T22:04:45Z
updated: 2026-12-10T20:56:34Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Name the accept mode in the probe brief

## Goal

A capability-probe brief rendered by `init --probe` tells the orchestrator how to accept its return. Following the rendered brief literally lets the orchestrator accept every probe return, instead of having plain `accept` reject it.

## Context

`probe_brief()` in `scripts/run_ledger.py` renders the text `Return a fenced json block ending with END probe:<route>` and a return token, and nothing about how that return is taken in. `accept` has a `--probe` mode that validates the probe shape, and the ledger's own script test already uses it: `tests/agent_spinner/script_tests/ledger_run.sh` runs `ledger "$dir" accept --probe probe:cheap`. The rendered brief never names that mode, so an orchestrator that follows the brief and calls plain `accept` gets a rejection.

Observed on 2026-12-09, run `20261209-205750-2d53`: plain `accept probe:auto_checker_spinner --stdin` returned "status 'completed' is outside done|inability" and "required key missing: findings", and the run could not close cleanly because the probe row could not be accepted. The probe return carries `route`, `capabilities`, and `observations`, which the standard return template does not.

## Approach

Rewrite the existing relay sentence in `SKILL.md`'s `<helper_failure>` rule ("Relay that message verbatim to `accept --stdin`") in place, so a probe row's return is relayed with `accept --probe probe:<slug> --stdin` and every other row is relayed with plain `accept <label> --stdin`, with the label ahead of `--stdin` in both forms. Rewrite `probe_brief()`'s existing line `Return a fenced json block ending with END probe:%s` in place, rather than appending a new line, so it also states in the helper's own voice that the orchestrator relays that return with `accept --probe probe:%s --stdin` — third-person about the orchestrator, so it stays consistent with the brief's "Report what you observed without writing a file". Keep that rewritten sentence above `"Bound: %d seconds\n%s\n"` so the rendered brief still ends in the bare token that the `token_of()` reader in `tests/agent_spinner/script_tests/ledger_run.sh` takes from `tail -1`, and put the label before the flags, because `accept`'s `label` and `--stdin` are both `nargs="?"` in `run_ledger.py`'s `accept` argument parser, so `--stdin probe:<slug>` would swallow the label. Keep the probe's own return vocabulary (`route`, `capabilities`, `observations`, `notes`) unchanged.

Rewrite `references/run-protocol.md`'s `## P3, return files and the acceptance gate` relay sentence ("The orchestrator pipes that message verbatim into `accept --stdin <label>`") in place as a third edit site, because P3's own condition reaches a probe row: the probe brief withholds writes ("Report what you observed without writing a file"), and P3 covers every helper "whose lever or brief withholds writes". Its target form sends a probe row's return to `accept --probe probe:<slug> --stdin` and every other withheld-write row to plain `accept <label> --stdin`, with the label ahead of `--stdin` in both forms, because `accept`'s `label` and `--stdin` are both `nargs="?"` and a trailing `--stdin <label>` swallows the label into `--stdin`.

The rendered brief stays the single contract: the accept mode is named in the brief and in the relay passages the orchestrator follows, and `accept` keeps its current validator unchanged.

## Acceptance

- A probe brief rendered by `init --probe` names the accept invocation for its own row, including the `probe:<slug>` label, and still ends in the bare token; and `SKILL.md`'s relay rule and `references/run-protocol.md`'s P3 relay sentence each name `accept --probe` with the probe label ahead of `--stdin` for a probe row while every other row's form is plain `accept <label> --stdin`, with the label ahead of `--stdin` in both forms. Each is proven by a script test in `tests/agent_spinner/script_tests/ledger_run.sh` that parses the invocation out of the rendered brief, asserts its label and the brief's bare-token last line, and asserts both relay passages name the probe mode and the plain `accept <label> --stdin` form.
- The harness derives the accept invocation from the rendered brief: it parses the command the brief names, runs that command (with the brief's `--probe` mode and `probe:<slug>` label) against a relayed probe return, and asserts the return is accepted, so the check fails before the instruction exists and passes after. The same derived check keeps the plain-`accept` regression: a standard checker return still validates through plain `accept`.
