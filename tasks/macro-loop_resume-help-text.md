---
description: "Correct the three user-facing descriptions of `macro resume` that still say it accepts only a paused or stopped run, after the ownership fix made it adopt a running run too."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-08T15:57:42Z
updated: 2026-12-09T00:38:32Z
status: ready
reported-by: Andreas Hoffmann
---

# Correct the stale resume help text

## Goal

Every user-facing description of `macro resume` states that it also adopts a `running` run left behind by a restart, matching the behaviour the ownership fix shipped. The descriptions that still say "paused or stopped" only — three today, in `src/cli.ts`'s `USAGE`, `src/command.ts`'s `COMMAND_USAGE`, and the fenced block under the README's `The CLI keeps its terminal surface:` lead-in — leave an operator reading the CLI usage, the `/macro` help, or the README's CLI block told that a stalled run cannot be resumed.

## Context

- `harness-plugins/opencode_v2/macro-loop/src/cli.ts` renders the usage line `resume <run> [--repo DIR] [--server URL|local]   (paused or stopped)`.
- `harness-plugins/opencode_v2/macro-loop/src/command.ts` renders the `/macro` `Runs:` help line `... | resume <run> (paused or stopped) | ...`.
- `harness-plugins/opencode_v2/macro-loop/README.md`'s CLI block — the fenced `text` block under `The CLI keeps its terminal surface:` — says `resume a paused or stopped run`; its `/macro resume` line and `## Restart and ownership` section already carry the corrected wording.
- `src/service.ts`'s `not paused or stopped` error is correct as written: `resume` handles a `running` run in the branch above it, so that message never describes a running run.
- The gap was found by the `git_auto_review` round on branch `macro-loop-liveness` (run `run-20261208150101-4317be`, step `s7@r1`) and left open because those lines sit outside that branch's diff.

## Approach

1. Confirm `src/service.ts` in the working tree carries the `running`-run adoption branch — the `state.run.status === "running"` case that precedes the `not paused or stopped` guard — and that no uncommitted change sits under `harness-plugins/opencode_v2/macro-loop`; a dirty path elsewhere in the repo does not block this task.
2. Correct the three strings to name both the paused-or-stopped path and the adoption of a `running` run left by a restart.
3. Run `make plugin-test` (the change is inside a plugin package) and `make lint`.

**Out of scope:** `src/service.ts`'s error text, which is reachable only for a status that is neither running, paused, nor stopped; and any change to `resume`'s behaviour, which is already correct.

## Acceptance

1. Every `resume` description in `src/cli.ts`'s usage text, `src/command.ts`'s `/macro` help, and the README's CLI block states both that `resume` accepts a paused or stopped run and that it adopts a `running` run left by a restart.
2. Every occurrence of `paused or stopped` in the three sites named in `## Goal` sits on a line that also names the `running`-run adoption; the only other hits are `src/service.ts`'s error string and the README passages that already name the adoption, with this task file excluded.
3. `make plugin-test` and `make lint` pass.
