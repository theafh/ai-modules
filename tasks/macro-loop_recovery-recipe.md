---
description: "Make macro status and macro resume name the right recovery: resume alone adopts a stranded run, and a plugin reload is only for a run this process owns but is not advancing."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-10T08:57:03Z
updated: 2026-12-10T09:19:22Z
status: checked
reported-by: Andreas Hoffmann
---

# Make the recovery recipe tell the operator which stall it is

## Goal

The operator-facing recovery path names the right action for the run's actual state: `macro resume` alone adopts a stranded run with no live owner, while a plugin reload is only for a run this process already owns but is not advancing because a tick is wedged. `macro status` and `macro registry` say which case a stalled run is in and print the matching command.

## Context

- `service.resume` already adopts a `running` run this process does not track and refuses one it does, with `run is running` (`src/service.ts:147-157`). That refusal is the only signal that separates "no owner, resume it" from "owned but wedged, reload first".
- The registry labels liveness from a two-minute stale window (`src/registry.ts:28`, `413-420`) and prints `heartbeat <age>` in `overviewLine` (`src/registry.ts:532-541`) and `formatRegistryDetail` (`src/registry.ts:544`). `formatRegistryReport` assembles the report text (`src/registry.ts:592`).
- The README's `## Restart and ownership` passage states the ownership rule and the resume path, and `wiki/concepts/macro-loop-run-ownership.md` records the same decision.
- The recipe in use, "force a plugin reload, then macro resume", over-broadens: for ownership loss the reload does nothing because `resume` is the adoption verb. The reload matters only when a hung tick holds the per-run `inFlight` gate (`src/ticker.ts:26-37`), where `resume` reports `run is running` and changes nothing.
- The supervise-only adoption path that changes what a stranded run does on reload is owned by `macro-loop_supervise-only-readoption.md`; this task owns the message that names each state.

## Approach

1. **Make the refusal diagnostic.** In `service.resume`, keep refusing a tracked running run, and return a message that names the state and the next step: the run is already owned by this process, and if it is not advancing the ticker is wedged by an unfinished host call, so reload the plugin and then resume. Keep the `run is running` phrase greppable.
2. **Add the hint to the stalled report.** In `formatRegistryReport`, `overviewLine`, and `formatRegistryDetail`, append a recovery hint for a `stalled` entry: when the run is not in this instance's `runDirs()`, `no live owner; run 'macro resume <id>' to adopt`; when it is, `owned but not advancing; reload the plugin, then resume`. Compute ownership from `service.runDirs()` at format time rather than from disk.
3. **Rewrite the recipe once.** Replace the README's recovery passage and the wiki page's recovery statement with the resume-first recipe and the reload-only condition, keeping one canonical statement. Bump the wiki page's `updated:` and add one `wiki/log.md` entry.
4. **Pass it through every surface.** The CLI `macro resume` and the `macro_resume` tool return the service message unchanged, so the diagnostic reaches both.

**Out of scope:** changing adoption behavior, which `macro-loop_supervise-only-readoption.md` owns; changing the two-minute stale window.

## Acceptance

1. A test asserts `resume` on a tracked running run returns the diagnostic naming the reload-then-resume path, and `resume` on an untracked running run still adopts it.
2. A test asserts a `stalled` unowned entry's overview and detail output carry the `macro resume <id>` hint, and a `stalled` owned entry's output carries the reload hint.
3. The README and `wiki/concepts/macro-loop-run-ownership.md` carry one canonical resume-first recipe and no passage that presents the reload as the first step for ownership loss.
4. `bun test`, `bun run typecheck`, and `make plugin-test` pass in the package.
