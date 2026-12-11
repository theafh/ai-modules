---
description: "Make macro status and the registry position name the active do-loop iteration instead of the pending placeholder index, so a run deep inside a loop does not read as step 1 of 92."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-08T23:17:24Z
updated: 2026-12-11T10:22:02Z
status: implemented
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Report a do loop's real position in status

## Goal

`macro status` and the registry entry report the step a run is actually executing inside a `do` loop, not the loop placeholder's index, so a run that has completed dozens of steps inside a loop does not read as "step 1/92" for hours. The flat `positionOf` value keeps driving scheduling unchanged; a display-only position names the active iteration and step.

## Context

- `src/state.ts` `positionOf` returns the lowest instance index whose record is not terminal. A `do` placeholder stays `pending` for the life of its loop, so its index is the lowest non-terminal one and the position never advances while inner iterations run.
- Incident: run `run-20261207144653-ace7d2` reported `step 1/92` from `2026-12-07T14:46` to the stop at `2026-12-08T22:01`, while its log carried `39 done` records and the registry loop line read `s2 iterations 1 handled 1`. The instance `s2@t1` is a `verb: "do"` placeholder under the `git_lane` `foreach`, and its record stayed `pending` throughout.
- `src/snapshot.ts` `snapshotOf` builds the status and registry position from `positionOf`; `src/registry.ts` publishes the same `stepIndex`. `state.instances` carries `doIteration.placeholderId` and `doIteration.iteration` on a spliced inner instance, which is the data a display position needs.
- The misread is real: the operator read the headline as a stalled run while the run was executing inner steps, and the bound-edit refusal (the real stall) sat beside a position that never moved.

## Approach

1. **Add a display position.** Add `displayPositionOf(state)` beside `positionOf` in `src/state.ts`. Start from the flat `positionOf` index and, while that instance is a `do` placeholder with a live iteration, step into the lowest-index non-terminal instance whose `doIteration.placeholderId` names that placeholder, so the walk recurses past a nested `do` placeholder to the innermost executing step. A live iteration is the reading `tick.ts` already uses: `state.doLoops?.[placeholderId]` with `iterations > 0`. When a `foreach … parallel N` inside the body leaves several inner instances non-terminal at once, the lowest-index one is the reported one, the same lowest-non-terminal convention `positionOf` uses. Report that instance's id, verb, and iteration; fall back to the instance at the flat `positionOf` index when the walk finds no inner instance.
2. **Use it for display only.** Let the instance `displayPositionOf` returns supply the published index: `RunSnapshot.stepIndex` and `RegistryEntry.stepIndex` name the active inner instance rather than the placeholder, so `snapshotOf` selects `instance` from that index, `entryOf` and `overlaySnapshot` select it from `snapshot.stepIndex`, and `currentStep` and `currentWorkItem` continue to be derived from that same instance. The render sites that read the index are `formatSnapshot`, `formatRunList`, `src/summary.ts` `flyoutRows`, `registry.ts` `overviewLine`, and `formatRegistryDetail`; `flyoutRows` builds its `position` from `entry.stepIndex` through `positionOf`, so it follows the display index while keeping its compact `step N/M` token and taking no `iteration K` label, the same rule `formatRunList` follows. For a live `do` iteration the position token is the active iteration number, rendered as `iteration K` in place of the `step N/M` token at `macro status`'s step line, the registry overview line, and the registry detail block; a run whose display position is not a live `do` iteration keeps the `step N/M` count. **Carry the iteration on the published step view.** Add an optional `loopIteration?: number` to `RunSnapshot.currentStep` and to `RegistryStep`, set by `snapshotOf` from the display instance's `doIteration.iteration` when the walk lands on a live `do` iteration and left absent otherwise; `entryOf` and `overlaySnapshot` copy `snapshot.currentStep.loopIteration` into their `currentStep` literal, and a formatter renders `iteration K` only when that field is present. The field stays optional so the hand-built `RunSnapshot` and `RegistryEntry` literals in `test/snapshot.test.ts`, `test/registry.test.ts`, `test/panel.test.ts`, `test/summary.test.ts`, and `test/recovery.test.ts` keep type-checking, and the name `loopIteration` stays distinct from `RunSnapshot.iterations`, the budget view. `formatRunList` keeps its `step N/M` token and takes no `iteration K` label, because the run list sits outside the Goal's `macro status` and registry surfaces. `positionOf(state)` in `src/state.ts` stays the scheduler's input so dispatch and settlement are untouched; no scheduler or dispatch path reads `stepIndex`, and the RPC `status` output is an open object schema (the `macro-loop_status-position-label` precedent), so redefining the published value is a view change rather than a schema break.
3. **Keep the loop line.** The existing loop progress line (`s2 iterations N handled M`) stays; the new label names the inner step beside it.
4. **Test the seam.** Build a `do` loop with one completed inner step and a live second iteration, assert the status and registry label name the inner step and its iteration, and assert a non-`do` run keeps the flat index.

**Out of scope:** changing `positionOf` or any scheduling behaviour; the loop-progress line's existing shape; and the `iteration K` label on the `list` line (`formatRunList`), which keeps its `step N/M` token.

## Acceptance

1. A test with a `do` loop whose placeholder is pending, whose first iteration's inner step is done, and whose second iteration's inner step is dispatched asserts the `macro status` line, the registry overview line, and the registry detail block read `iteration 2` in place of the `step N/M` count (so the line no longer reads `step 1/…` or `step 2/…`), that the detail block names the inner step id, and that `status --json` and the registry entry carry `stepIndex` as the active inner instance's index, so the published `stepIndex` and `currentStep` name the same instance, that `currentStep.loopIteration` reads `2` in both `status --json` and the registry entry, and that a `flyoutRows` row for the run takes its `position` number from the display index rather than the placeholder's index.
2. A test with a linear spec asserts the label keeps the flat `positionOf` index, and that its `currentStep` carries no `loopIteration`.
3. A test asserts `positionOf` still returns the placeholder index for scheduling, so the display change does not move dispatch.
4. Every passage in `harness-plugins/opencode_v2/macro-loop/README.md` that states the position format or its derivation states the display rule the change introduces — the position names the active `do` iteration while `positionOf` still drives scheduling — and each is checked: the `macro_status` row's "with its position as `step N/M`", the pool passage's "the position is derived from the lowest non-terminal record rather than stored", and the registry overview's "`step N/M`". `wiki/concepts/macro-loop-run-registry.md` records the display position, with its `updated:` bumped and one `wiki/log.md` entry.

5. A test with a `do` inside a `do` body whose outer placeholder is pending and whose inner placeholder has a live iteration asserts the label names the innermost iteration's step rather than the inner placeholder, and a test with a `foreach … parallel 2` inside a `do` body asserts the label names the lowest-index non-terminal inner instance.
