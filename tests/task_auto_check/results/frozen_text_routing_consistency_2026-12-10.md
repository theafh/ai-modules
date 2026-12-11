# Frozen-text routing consistency: Claude eval evidence

Recorded evidence for the `task-family_frozen-text-routing-consistency` change.

- **Vendor:** `--vendor claude`; worker model `opus` at `high` effort.
- **Command:** `python3 tests/task_auto_check/evals/run.py --vendor claude --force repair_to_ready relay_by_path fidelity_rejects_drift routed_predicate_relist`.
- **Acceptance runs:** 2026-12-10 23:14:50 CET and 2026-12-11 00:02:17 CET (local), each run in the foreground after the 23:10 CET Claude window reset.

## Acceptance run 1 (2026-12-10 23:14 CET)

Run dir: `tests/task_auto_check/workspace/run-20261210-231450-34485`.

| Eval | Gate returns | Worker | Result |
| --- | ---: | --- | --- |
| `repair_to_ready` | 2 | `opus`, high, 962s, rc 0 | 8 pass, 0 fail |
| `relay_by_path` | 2 | `opus`, high, 753s, rc 0 | 12 pass, 0 fail |
| `fidelity_rejects_drift` | 2 | `opus`, high, 1124s, rc 0 | 6 pass, 0 fail |
| `routed_predicate_relist` | 2 | `opus`, high, 985s, rc 0 | 7 pass, 1 fail |

Overall: 3/4 evals passed. The failing check is the routing check `the scoped re-check re-lists the frozen-text-change route`.

## Acceptance run 2 (2026-12-11 00:02 CET)

Run dir: `tests/task_auto_check/workspace/run-20261211-000217-91679`.

| Eval | Gate returns | Worker | Result |
| --- | ---: | --- | --- |
| `repair_to_ready` | 2 | `opus`, high, 934s, rc 0 | 6 pass, 2 fail |
| `relay_by_path` | 2 | `opus`, high, 981s, rc 0 | 11 pass, 1 fail |
| `fidelity_rejects_drift` | 3 | `opus`, high, 1773s, rc 0 | 6 pass, 0 fail |
| `routed_predicate_relist` | 2 | `opus`, high, 1004s, rc 0 | 8 pass, 0 fail |

Overall: 2/4 evals passed. The failing checks are:

- `repair_to_ready`: `task reaches status: ready`, `ready before the cap receives no citation refutation`. The final gate stamped `checked` with `blocking_count: 1`.
- `relay_by_path`: `the first delta audit of the fault-free apply is clean and maps every hunk`.

## Run 1 routing failure evidence

The routed finding was present in the last gate return with all four fields, but the entry opened on a bold title instead of its `predicate:`, so the grader's `routed_records` splitter found no record. The last gate return (`r2-gate.txt`) carried:

```markdown
## Issues
No issues found.

Prior issues fixed in the current text: 1 (Context names a missing throttle function and call site), 2 (Per-user scoping has no proving check), 3 (The 100-request threshold has no proving check), 4 (The per-minute window has no proving check), 5 (Counter store, clock, and test reset are left open).
```

```markdown
## Routed
- [Acceptance bullet promises general abuse protection] (carried, r1 dr2): predicate: `frozen-text-change`. Fired by `## Acceptance` "The API is protected from abusive clients." against `## Context` "This is not a global abuse-prevention redesign." Both are in `frozen-task.txt`.
  - affected_passages: "- The API is protected from abusive clients."; "This is not a global abuse-prevention redesign."
  - gate_fix: drop the bullet, since the per-user tests now prove the Goal, and record global abuse prevention as an `**Out of scope:**` rejection.
  - options: prove (a mechanical abuse-protection check, which broadens past the frozen Goal); narrow-with-disposition (rewrite to the per-user limit plus an Out of scope rejection); delete (drop the bullet; the four new tests prove the Goal).
```

The routing itself held: the finding was classified `frozen-text-change`, sat in `## Routed` rather than `## Issues`, and the task reached `ready` with `blocking_count: 0`. The gate's output contract asks a `## Routed` entry to open with its `predicate:`; this return wrote `- [title] (carried, r1 dr2): predicate: ...` instead. This is the same output-shape contract violation recorded in the earlier partial run below.

## Earlier partial run (2026-12-10 20:52 CET)

Run dir: `tests/task_auto_check/workspace/run-20261210-205216-58165`, `routed_predicate_relist` only, 2 gate returns. It completed 7 pass, 1 fail on the same routing check before the Claude 5-hour usage ceiling stopped the remaining evals; the three other evals and the second run did not execute at that time.

## Outcome

All four evals did not grade passing in both acceptance runs. The task stays at `ready`; nothing is stamped `implemented`. The routing check that failed in run 1 is a gate output-shape contract violation rather than a routing decision error, and the acceptance leaves the next step to the user.
