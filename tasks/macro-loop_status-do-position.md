---
description: "Make macro status and the registry position name the active do-loop iteration instead of the pending placeholder index, so a run deep inside a loop does not read as step 1 of 92."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-08T23:17:24Z
updated: 2026-12-08T23:17:24Z
status: open
reported-by: Andreas Hoffmann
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

1. **Add a display position.** Add a function beside `positionOf`, for example `displayPositionOf(state)`, that returns the active inner instance when the lowest non-terminal index is a `do` placeholder with a live iteration: find the non-terminal instance whose `doIteration.placeholderId` names that placeholder, and report its id, verb, and iteration. Fall back to the flat `positionOf` result when no such iteration exists.
2. **Use it for display only.** Feed `displayPositionOf` into `snapshotOf`'s step label and the registry's `currentStep` and `stepIndex`-derived text; leave `positionOf` as the scheduler's input so dispatch and settlement are untouched.
3. **Keep the loop line.** The existing loop progress line (`s2 iterations N handled M`) stays; the new label names the inner step beside it.
4. **Test the seam.** Build a `do` loop with one completed inner step and a live second iteration, assert the status and registry label name the inner step and its iteration, and assert a non-`do` run keeps the flat index.

**Out of scope:** changing `positionOf` or any scheduling behaviour; and the loop-progress line's existing shape.

## Acceptance

1. A test with a `do` loop whose placeholder is pending and whose inner step is dispatched asserts the status and registry label name the inner step id and iteration, and do not read as the placeholder's index.
2. A test with a linear spec asserts the label keeps the flat `positionOf` index.
3. A test asserts `positionOf` still returns the placeholder index for scheduling, so the display change does not move dispatch.
4. The README's status passage states that the position names the active iteration, and `wiki/concepts/macro-loop-run-registry.md` records the display position, with its `updated:` bumped and one `wiki/log.md` entry.
