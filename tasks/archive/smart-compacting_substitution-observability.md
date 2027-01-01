---
description: "Make smart-compacting substitutions observable: enable the plugin log in the deployed config and persist substitution counters in request state."
scope: harness-plugins/opencode_v2/smart-compacting
created: 2026-12-31T13:23:01Z
updated: 2027-01-01T16:24:54Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Make smart-compacting substitutions observable

## Goal

Make the plugin's substitution decisions observable so a later analysis can answer whether the plugin avoided gateway rejections. Enable the plugin's `log` option in the deployed configuration (`~/.config/opencode/smart-compacting.json`) for per-event logging, and persist substitution counters in the session's request state so the count survives without a log reader.

## Context

- The plugin calls `info()` in `src/index.ts` at these sites, gated on `options.log` (`if (options.log) console.log("[smart-compacting]", ...args)`): `summary reused`, `skipping unchanged failed summary preparation`, `summary prepared`, `substituted compacted request`, and `recorded rejected request; forcing next substitution`. It emits no line for the skip decisions (`skipped-warm`, `skipped-no-summary`, `skipped-below-trigger`) or when the `compaction` hook serves a summary, so those outcomes are observable only through the persisted `lastDecision` and `compactionHookServes` counters. No config file exists, so `options.log` is undefined and every line is dropped: the 2026-12-17..31 analysis could not tell whether a rejection followed a substitution or how many substitutions occurred.
- The deployed copy reads options from `~/.config/opencode/smart-compacting.json` when `ctx.options` is absent (README "Where options are read"). A `{"log": true}` file activates per-event logging; the durable fix adds counters that do not depend on log retention.
- This task also retains the log lines in `~/.local/share/opencode/log/smart-compacting.log`. That path follows OpenCode's data-dir convention: `~/.local/share/opencode` is OpenCode's data directory (`../../wiki/entities/sst-opencode.md`), `~/.local/share/opencode/log/` holds `opencode.log` on this machine, and the sibling `macro-loop` package keeps its registry at `~/.local/share/opencode/macro-loop/registry`. The archived deferred task [smart-compacting_post-instrumentation-remeasure.md](smart-compacting_post-instrumentation-remeasure.md) records the 14-day re-measurement question and reads its counts from this retained file: ISO-dated `[smart-compacting]` lines, the `force` flag on the substitution line, a line per `compaction` hook serve, and the rejection limit class (`token-limit`, `byte-limit`, `unknown-size`).
- The design history is in [smart-compacting_plugin.md](smart-compacting_plugin.md) (the cold-trigger rule and the fallback asymmetry) and [smart-compacting_warm-summary-request.md](smart-compacting_warm-summary-request.md) (warm-only preparation).
- The substitution condition is `const force = requestState.force === true` and the `else if (estimate >= options.triggerSize)` branch in `src/index.ts`.
- The gateway's client-facing cold-rejection message has been generic (`prompt is too long`, 413 `context_length_exceeded`) since 2026-12-24 (commit 029012b); a live 1,400,000-byte new-session request through the gateway on 2027-01-01 answered that generic body, and the unit/count/limit detail goes to the gateway operator log. The 13 `unknown-size` rows in the 2026-12-17..31 window are the post-2026-12-24 rejections; the pre-2026-12-24 bodies carried `prompt is too long: N tokens > 350000 maximum` or `N bytes > 1260291 maximum`.

## Approach

1. Enable and retain the log: write `{"log": true}` to `~/.config/opencode/smart-compacting.json` on this machine, and rewrite the README "Where options are read" passage in place to add the `log` option, the retained log file path, and its `OPENCODE_SMART_COMPACTING_LOG` override beside the already-documented config path and `OPENCODE_SMART_COMPACTING_CONFIG`; rewrite the README "Operator preconditions" sentence "The plugin changes nothing outside its own package." in place to state that the plugin additionally appends its log lines to `~/.local/share/opencode/log/smart-compacting.log`. Prefix every line emitted by the `options.log`-gated `info()` helper in `src/index.ts` with an ISO-8601 timestamp and append each such line to `~/.local/share/opencode/log/smart-compacting.log` (creating the directory when absent). The retained file covers the `info()` lines only: the ungated `warn` and `logError` helpers and the `setup` config-load `console.warn("[smart-compacting] config load failed; using defaults", error)` keep their current console-only output and write nothing to the retained file. Resolve the retained log path through a `logFilePath()` helper in `src/options.ts` beside `configFilePath()`, honouring `OPENCODE_SMART_COMPACTING_LOG` with the same `~` expansion and defaulting to `~/.local/share/opencode/log/smart-compacting.log`, and have the `bun test` log assertions point that variable at a temp path so the suite never writes the real retained file. Add the fields the sibling re-measurement reads: the `force` flag on the `substituted compacted request` line, a line when the `compaction` hook serves the held summary through `event.result`, and the rejection's limit class on the `recorded rejected request; forcing next substitution` line (`token-limit` when the 4xx body names the 350,000-token limit, matching the existing `namesLimit` check; `byte-limit` when the body names a byte limit in the gateway's observed format `prompt is too long: <n> bytes > <m> maximum` (e.g. `prompt is too long: 1784948 bytes > 1260291 maximum`), matched by `/\d+ bytes > \d+ maximum/`; `unknown-size` otherwise). The gateway's current generic body therefore yields `unknown-size`; the `token-limit` and `byte-limit` branches match the pre-2026-12-24 body formats.
2. Persist counters in the session's request state (`RequestState` in `src/index.ts`): `substitutions` (count of requests where `substitute` was true), `forcedSubstitutions` (count where the `force` branch substituted), `lastDecision` (one of `substituted`, `skipped-warm`, `skipped-no-summary`, `skipped-below-trigger`), `lastDecisionAt` (`clock()` epoch milliseconds, matching `lastRequestAt` and `lastRejectionAt`), and `compactionHookServes` (count of `compaction` hook calls that set `event.result` to serve the held summary; a call that returns early because no summary is held or the held summary is stale leaves it unchanged). The two hooks persist through the `updateRequestState` merge helper in `src/index.ts`: the `context` hook increments `substitutions`, `forcedSubstitutions`, `lastDecision`, and `lastDecisionAt` in its merge write, and the `compaction` hook increments `compactionHookServes` through the same merge helper when it sets `event.result`.

   Set `lastDecision` from the substitution condition in `src/index.ts` (`const force = requestState.force === true` and the `else if (estimate >= options.triggerSize)` branch), one row per branch:

   | `force` | `estimate >= triggerSize` | `autoCompact` | `cold` | `valid` | `lastDecision` |
   | --- | --- | --- | --- | --- | --- |
   | true | any | any | any | true | `substituted` |
   | true | any | any | any | false | `skipped-no-summary` |
   | false | false | any | any | any | `skipped-below-trigger` |
   | false | true | true | any | true | `substituted` |
   | false | true | true | any | false | `skipped-no-summary` |
   | false | true | false | true | true | `substituted` |
   | false | true | false | true | false | `skipped-no-summary` |
   | false | true | false | false | any | `skipped-warm` |

3. Ship this task after [smart-compacting_force-flag-clear.md](smart-compacting_force-flag-clear.md) and [smart-compacting_request-state-lost-update.md](smart-compacting_request-state-lost-update.md) (both `ready`): the `context` hook's counter increment rides on the merge write the lost-update task adds there, beside the conditional `force: false` the force-flag task puts there, rather than replacing that write, so a concurrent `http.response` write is not lost and the `force` clear stays conditional on `substitute`.
4. Add tests for the counter increments and the decision labels.
5. The deployed plugin copy at `~/.config/opencode/plugins/smart-compacting/` is installed by `make deploy`, which the repo rules gate on the operator asking; leave the deploy and the live next-session log observation to the operator after this task ships.

**Out of scope:** changing the substitution condition, the trigger, or the summary logic; building a dashboard; log rotation.

## Acceptance

- `~/.config/opencode/smart-compacting.json` holds `{"log": true}`, and `bun test` proves the `options.log`-gated `info()` output that config enables (item 2). The live `[smart-compacting]` line on the next session request is the operator's post-deploy observation after `make deploy`.
- With `log` true, every `options.log`-gated `[smart-compacting]` `info()` line carries an ISO-8601 timestamp and is appended to `~/.local/share/opencode/log/smart-compacting.log`, resolved through `OPENCODE_SMART_COMPACTING_LOG` in tests so the suite writes a temp file; `warn`, `logError`, and the config-load warning write nothing to the retained file; the substitution line carries `force`, the `compaction` hook serve emits a line, and the rejection line carries the limit class (`token-limit`, `byte-limit`, or `unknown-size`). `bun test` covers each field and the console-only helpers write nothing to the retained file.
- A `context` hook call that substitutes increments `substitutions` and sets `lastDecision: "substituted"` in the persisted request state; a warm request above the trigger with `autoCompact: false` sets `lastDecision: "skipped-warm"`; a cold request above the trigger with no valid summary sets `lastDecision: "skipped-no-summary"`. A forced `context` hook call (`force: true`) with a valid summary increments `forcedSubstitutions`, and every `context` hook decision sets `lastDecisionAt`. A warm request below `triggerSize` sets `lastDecision: "skipped-below-trigger"`. `bun test` covers each case and each row of the Approach step 2 decision table.
- A `compaction` hook call that returns the held summary increments `compactionHookServes`.
- A `compaction` hook call that returns early — no held summary, or a held summary that is not fresh — leaves `compactionHookServes` unchanged. `bun test` covers it.
- README "Where options are read" names `log`, the config file path, the retained log file path, and `OPENCODE_SMART_COMPACTING_LOG`, and README "Operator preconditions" states that the plugin additionally appends its log lines to `~/.local/share/opencode/log/smart-compacting.log`.
- A counter write preserves the request-state fields the hooks already own: after a counter increment the persisted `force`, `lastRejectionAt`, and `lastRequestAt` hold the values the force-flag and merge-write siblings set, so no counter increment resets `force` or drops a concurrent response-hook write.
