---
description: "Make smart-compacting substitutions observable: enable the plugin log in the deployed config and persist substitution counters in request state."
scope: harness-plugins/opencode_v2/smart-compacting
created: 2026-12-31T13:23:01Z
updated: 2026-12-31T13:23:01Z
status: open
reported-by: Andreas Hoffmann
---

# Make smart-compacting substitutions observable

## Goal

Make the plugin's substitution decisions observable so a later analysis can answer whether the plugin avoided gateway rejections. Enable the plugin's `log` option in the deployed configuration (`~/.config/opencode/smart-compacting.json`) for per-event logging, and persist substitution counters in the session's request state so the count survives without a log reader.

## Context

- The plugin logs every decision through `info()` in `src/index.ts`, gated on `options.log` (`if (options.log) console.log("[smart-compacting]", ...args)`); no config file exists, so `options.log` is undefined and every line is dropped. Substitutions are therefore invisible: the 2026-12-17..31 analysis could not tell whether a rejection followed a substitution or how many substitutions occurred.
- The deployed copy reads options from `~/.config/opencode/smart-compacting.json` when `ctx.options` is absent (README "Where options are read"). A `{"log": true}` file activates per-event logging; the durable fix adds counters that do not depend on log retention.
- The design history is in [smart-compacting_plugin.md](archive/smart-compacting_plugin.md) (the cold-trigger rule and the fallback asymmetry) and [smart-compacting_warm-summary-request.md](archive/smart-compacting_warm-summary-request.md) (warm-only preparation).
- The substitution condition is `const force = requestState.force === true` and the `else if (estimate >= options.triggerSize)` branch in `src/index.ts`.

## Approach

1. Enable the log in the deployed config: write `{"log": true}` to `~/.config/opencode/smart-compacting.json` on this machine, and document the path and the `log` option in the README "Where options are read" section.
2. Persist counters in the session's request state (`RequestState` in `src/index.ts`): `substitutions` (count of requests where `substitute` was true), `forcedSubstitutions` (count where the `force` branch substituted), `lastDecision` (one of `substituted`, `skipped-warm`, `skipped-no-summary`, `skipped-below-trigger`), `lastDecisionAt`, and `compactionHookServes` (count of `compaction` hook returns). Increment them in the `context` and `compaction` hooks and write them in the same request-state write.
3. Write the counter fields through the `updateRequestState` merge helper so a concurrent `http.response` write is not lost.
4. Add tests for the counter increments and the decision labels.

**Out of scope:** changing the substitution condition, the trigger, or the summary logic; building a dashboard; retaining log files.

## Acceptance

- `~/.config/opencode/smart-compacting.json` holds `{"log": true}` and the plugin logs `[smart-compacting]` lines on the next session request.
- A `context` hook call that substitutes increments `substitutions` and sets `lastDecision: "substituted"` in the persisted request state; a warm request above the trigger with `autoCompact: false` sets `lastDecision: "skipped-warm"`; a cold request with no valid summary sets `lastDecision: "skipped-no-summary"`. `bun test` covers each case.
- A `compaction` hook call that returns the held summary increments `compactionHookServes`.
- README "Where options are read" names `log` and the config file path.
- The existing request-state fields keep their behaviour: `force`, `lastRejectionAt`, `lastRequestAt` are unchanged after the counter writes.
