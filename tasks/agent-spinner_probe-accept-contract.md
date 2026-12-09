---
description: "Render the accept mode and return schema into the capability-probe brief so a probe return is accepted, instead of rejected by plain accept as status 'completed' outside done|inability."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-12-09T22:04:45Z
updated: 2026-12-09T23:37:44Z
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

Add one line to `probe_brief()` naming the accept invocation, for example `Relay this return with accept --probe --stdin.`, so the brief states the mode the ledger expects. Keep the probe's own return vocabulary (`route`, `capabilities`, `observations`, `notes`) unchanged.

The alternative, having `accept` detect a probe-shaped return by its `capabilities` key and route to the probe validator, is acceptable if the rendered brief stays the single contract; pick whichever keeps the brief and the validator in agreement, and record the choice in the body of this task before implementing.

## Acceptance

- A probe brief rendered by `init --probe` contains the accept-mode instruction, proven by a script test in `tests/agent_spinner/script_tests/ledger_run.sh` that asserts the rendered brief names `accept --probe`.
- A probe-shaped return piped to the named accept invocation is accepted, and a standard checker return still validates through plain `accept`, both proven in the same harness.
