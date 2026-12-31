---
description: "Re-measure smart-compacting after substitution instrumentation lands: 14 days of recorded substitutions, then decide keep versus remove."
scope: harness-plugins/opencode_v2/smart-compacting
created: 2026-12-31T13:23:01Z
updated: 2026-12-31T13:23:01Z
status: open
reported-by: Andreas Hoffmann
---

# Re-measure the plugin after instrumentation and decide keep versus remove

## Goal

Record a 14-day re-measurement of the plugin once substitution logging and counters are live, and write the keep-or-remove decision with its numbers into the README "When it is worth enabling" section. The 2026-12-17..31 assessment could not answer whether substitutions avoided rejections (logging was off, no counters, kv keeps only the latest summary); after the instrumentation task lands, collect 14 days of recorded substitutions, forced substitutions, and rejections and apply the keep/remove decision rule.

## Context

- The first assessment found 43 gateway rejections across 37 sessions in 14 days (24 token-limit, 8 byte-limit, 11 unknown-size), 45 compactions, 3 of 45 compactions supplied the held summary, and the substitution path unobservable. The plugin's options and behaviour are in the package README.
- The instrumentation is the sibling task [smart-compacting_substitution-observability.md](smart-compacting_substitution-observability.md): enable `{"log": true}` in the deployed config and persist counters in `RequestState` (substitutions, forced substitutions, last decision, compaction-hook serves).
- The plugin's design and its accepted asymmetry (one uncompacted request absorbed by native overflow recovery) are in [smart-compacting_plugin.md](archive/smart-compacting_plugin.md); the warm-only preparation design is in [smart-compacting_warm-summary-request.md](archive/smart-compacting_warm-summary-request.md).

## Approach

1. Wait until the instrumentation task has been deployed and has run for 14 days of sessions.
2. Re-run the window analysis: count rejections by limit type, compactions, recorded substitutions and forced substitutions, and compactions served by the held summary; compare the rejection rate per covered log day with the 24 token-limit rows over 14.22 covered days (1.69/day) from the first window.
3. Apply the decision rule: keep if the recorded substitutions avoided rejections at a cost the user accepts; remove if logged substitutions show no useful rejections avoided while the same rejection class persists. Record the numbers and the decision in the task and in the plugin README "When it is worth enabling".

**Out of scope:** changing plugin code; the estimator or trigger re-derivation.

## Acceptance

- The recorded analysis states the window dates, the rejection count by limit type, the compaction count, the recorded substitution count, the forced-substitution count, and the compaction-hook serve count, each from a named query over the session store or the plugin log.
- The decision (keep or remove) follows the stated rule and is recorded with the numbers; a removal lists what it loses (guardrail pinning and the compaction-hook summary reuse).
- The README "When it is worth enabling" carries the re-measured basis with its date.
