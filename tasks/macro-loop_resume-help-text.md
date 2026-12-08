---
description: "Correct the three user-facing descriptions of `macro resume` that still say it accepts only a paused or stopped run, after the ownership fix made it adopt a running run too."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-08T15:57:42Z
updated: 2026-12-08T15:57:42Z
status: open
reported-by: Andreas Hoffmann
---

# Correct the stale resume help text

## Goal

Every user-facing description of `macro resume` states that it also adopts a `running` run left behind by a restart, matching the behaviour the ownership fix shipped. Three strings still say "paused or stopped" only, so an operator reading the CLI usage, the `/macro` help, or the README's CLI table is told that a stalled run cannot be resumed.

## Context

- `harness-plugins/opencode_v2/macro-loop/src/cli.ts` renders the usage line `resume <run> [--repo DIR] [--server URL|local]   (paused or stopped)`.
- `harness-plugins/opencode_v2/macro-loop/src/command.ts` renders the `/macro` `Runs:` help line `... | resume <run> (paused or stopped) | ...`.
- `harness-plugins/opencode_v2/macro-loop/README.md`'s CLI table says `resume a paused or stopped run`; its `/macro resume` line and `## Restart and ownership` section already carry the corrected wording.
- `src/service.ts`'s `not paused or stopped` error is correct as written: `resume` handles a `running` run in the branch above it, so that message never describes a running run.
- The gap was found by the `git_auto_review` round on branch `macro-loop-liveness` (run `run-20261208150101-4317be`, step `s7@r1`) and left open because those lines sit outside that branch's diff. That run is finishing tasks 2 and 3 on the same branch.
- **Do not start before the branch lands.** Apply this in the landing pass, after `macro-loop-liveness` merges into `main`, so the edit lands with the branch's manifest changes instead of beside them.

## Approach

1. Confirm branch `macro-loop-liveness` has landed on `main` and that the working tree is clean; this task starts only after that merge.
2. Correct the three strings to name both the paused-or-stopped path and the adoption of a `running` run left by a restart, keeping each line within its existing width.
3. Run `make plugin-test` (the change is inside a plugin package) and `make lint`.

**Out of scope:** `src/service.ts`'s error text, which is reachable only for a status that is neither running, paused, nor stopped; and any change to `resume`'s behaviour, which is already correct.

## Acceptance

1. `src/cli.ts`, `src/command.ts`, and the `README.md` CLI table each say that `resume` also adopts a `running` run left by a restart.
2. A repository search for `paused or stopped` returns only `src/service.ts`'s error string.
3. `make plugin-test` and `make lint` pass.
