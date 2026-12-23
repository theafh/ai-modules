---
description: "Decide a do iteration's later repeat rounds when a step-level skip abandons it, so settleRounds does not apply on_unmet to left work."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-23T20:25:39Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Decide later repeat rounds on a skipped do iteration

## Goal

A step-level skip inside a `do` iteration marks that iteration's later repeat rounds decided, matching how a `foreach` item's skip is handled, so `settleRounds` does not apply those rounds' `on_unmet` policy to work already left behind.

## Context

- In `src/tick.ts`, the skip branch of `applyFailure` calls `abandonDoIteration` (which marks pending records skipped) and returns `"done"` before `markLaneSkipped` runs its `decidedRounds` loop.
- Later repeat rounds of the abandoned iteration therefore stay undecided and `settleRounds` evaluates them, applying their `on_unmet` policy including `stop`.
- `README.md` `## Failure policies` states that a `do` iteration is abandoned the same way as a `foreach` item, which includes deciding its later repeat rounds.
- Preferred direction: record the decided rounds in the skip branch after `abandonDoIteration`, using the skipped instance's index as `from` in the same `ref.start <= from` lane-scoped repeat walk `markLaneSkipped` uses, so the failing round itself stays undecided and `abandonDoIteration`'s signature is unchanged.

## Approach

1. In `src/tick.ts`, in the `if (instance.doIteration)` skip branch after `abandonDoIteration(state, runDir, instance.doIteration)`, record `decidedRounds` for the repeat rounds after `instanceIndex(state, instance.id)` in the do iteration's lane, using that index as `from` in the same `ref.start <= from` lane-scoped walk as `markLaneSkipped`, and leave `abandonDoIteration`'s signature unchanged.
2. Keep the `foreach` skip path and repeat advancement unchanged.
3. Add a test in `test/do-loop.test.ts` with a do iteration containing a repeat whose later rounds would hit `on_unmet stop`.

## Acceptance

- A test runs a `do` iteration whose round-1 step fails under `skip` and whose repeat carries `on_unmet stop`; it asserts the later rounds are decided, the run does not stop, and `log.jsonl` carries no `repeat_unmet` or `stop` event for that loop.
- The existing `foreach` test `test/parallel.test.ts` "a skipped implement abandons its task without stopping on the review repeat" still passes, proving a `foreach` lane's skip still decides its later repeat rounds.
- The existing repeat tests in `test/do-loop.test.ts` — `a repeat that encloses a do still decides its own round exit` and `an unmet repeat that encloses a do applies its on_unmet stop` — still pass.
