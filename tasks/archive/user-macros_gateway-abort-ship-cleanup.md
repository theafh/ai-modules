---
description: "Remove the redundant trailing commit and give the implement/audit repeat headroom in the gateway-abort-reconcile-burst-floor-ship user macro."
scope: "opencode user macros"
created: 2026-12-22T09:00:21Z
updated: 2026-12-24T16:48:51Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Clean up the gateway-abort-reconcile-burst-floor-ship macro

## Goal

The `gateway-abort-reconcile-burst-floor-ship` user macro no longer dispatches a redundant trailing commit after its review repeat, and its implement/audit repeat has headroom above the three rounds the observed run needed so one further gap does not stop the run.

## Context

- The macro lives at `~/.config/opencode/macros/gateway-abort-reconcile-burst-floor-ship.macro`.
- Its review repeat already ends with `step commit`, so the trailing `step commit` after `until review_clean` runs on a clean tree: in `run-20261221191210-07f697` and the earlier run, the extra child returned `nothing to commit` while spending 150,312 tokens and 60 seconds.
- Its implement/audit repeat is `repeat max_rounds=3 on_unmet stop`; the observed run needed all three rounds, so one further gap would have stopped the run through `on_unmet stop`.

## Approach

1. Delete the trailing `step commit` after the review repeat; the repeat's own commit already commits review fixes.
2. Raise the implement/audit repeat's `max_rounds` above 3 (for example 5) while keeping `on_unmet stop`, and note the headroom in the header comment.
3. Run `macro_validate` on the macro and read the edited macro source (or `macro_show`) to confirm the step list, the budget, and the absence of a trailing commit after the review repeat.

## Acceptance

- `rg "step commit" ~/.config/opencode/macros/gateway-abort-reconcile-burst-floor-ship.macro` shows no commit step after the review repeat's `until review_clean`.
- The implement/audit repeat's `max_rounds` is greater than 3 and keeps `on_unmet stop`.
- `macro_validate` accepts the macro, and the edited macro source (or `macro_show` output) shows the expected step list and budget with no trailing commit after the review repeat.
- The header comment at the top of the macro (the `#` lines above `macro gateway-abort-reconcile-burst-floor-ship`) notes the implement/audit repeat's round headroom above 3, verified by reading those header lines in the edited macro source.
