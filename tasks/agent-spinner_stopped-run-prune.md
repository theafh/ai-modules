---
description: "Stop close --stopped pruning changes whose path has no roster row and then reporting the same path as a condition-5 stray, which leaves a stopped run unclosable."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-11-30T06:57:20Z
updated: 2026-11-30T06:57:20Z
status: open
reported-by: Andreas Hoffmann
---

# agent_spinner stopped-run close: stop pruning into a stray

## Goal

Make `close --stopped` able to close a run that touched a file with no roster row. Today it drops that
file from the recorded changes, then the tree guard reports the same file as a condition-5 stray, so a
stopped run can never close.

## Context

In `plugins/ai_dev/skills/agent_spinner/scripts/run_ledger.py`, the stopped-run settlement iterates the
recorded changes and drops any change whose path has no roster row (`if path not in row_paths:
continue`), then writes the pruned list back. `close_open_items` builds its `known` set from the
remaining changes and reports any tree path not in it as a condition-5 stray. A path that was pruned
is therefore exactly the path the tree guard then refuses on.

Reproduced: init one row over a file, modify that file and a second unrowed file, run `diff` so both
are recorded, then `stop` and `close --stopped`; the close refuses with
"condition 5: tree guard sees <path> with no disposition". No documented verb disposes an unrowed
changed path, so the only escape is to delete the run directory by hand.

This is distinct from the second item of
[the existing ledger-defects task](agent-spinner_init-probe-after-close.md): that item is about the
closed flag never being set, while this one is about a stopped close that is refused by the tree guard
before it can close. Check both against the same reproduction.

## Approach

- Keep unrowed changes in the recorded change list through stopped-run settlement, or record them as
  explicitly disposed, so the tree guard sees them as handled rather than stray.
- Ensure `settle_stopped` and `close_open_items` agree on what counts as a disposed path.
- Add a regression test that drives the reproduction above and asserts a clean `close --stopped`.

## Acceptance

- A test stages a run with one roster row and one modified unrowed file, runs `stop` then
  `close --stopped`, and asserts the command exits zero with no condition-5 refusal.
- A test asserts the unrowed path is reported in the close output as disposed, not silently dropped.
- `make lint` and `tests/agent_spinner/run_all.sh` pass, and the deployed skill copy matches the repo
  source.
