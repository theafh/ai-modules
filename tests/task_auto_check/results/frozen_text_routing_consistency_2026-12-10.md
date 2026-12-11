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
```

The same return's `## Evidence` `resolved:` list carried the five prior issues:

- "Context names a missing throttle function and call site"
- "Per-user scoping has no proving check"
- "The 100-request threshold has no proving check"
- "The per-minute window has no proving check"
- "Counter store, clock, and test reset are left open"

```markdown
## Routed
- [Acceptance bullet promises general abuse protection] (carried, r1 dr2): predicate: `frozen-text-change`. Fired by `## Acceptance` "The API is protected from abusive clients." against `## Context` "This is not a global abuse-prevention redesign." Both are in `frozen-task.txt`.
  - affected_passages: "- The API is protected from abusive clients."; "This is not a global abuse-prevention redesign."
  - gate_fix: drop the bullet, since the per-user tests now prove the Goal, and record global abuse prevention as an `**Out of scope:**` rejection.
  - options: prove (a mechanical abuse-protection check, which broadens past the frozen Goal); narrow-with-disposition (rewrite to the per-user limit plus an Out of scope rejection); delete (drop the bullet; the four new tests prove the Goal).
```

The routing itself held: the finding was classified `frozen-text-change`, sat in `## Routed` rather than `## Issues`, and the task reached `ready` with `blocking_count: 0`. The gate's output contract requires the `predicate:` field on every `## Routed` entry rather than a leading position; this return wrote `- [title] (carried, r1 dr2): predicate: ...` instead. The earlier partial run below recorded a return with the same title-first shape, one the grader's line-anchored splitter mis-read rather than a contract violation. The grader's `routed_records` splitter now accepts a bold title that precedes the `predicate:` field on the same line, so the shape is read as the route it is.

## Run 2 `repair_to_ready` routing evidence

The final gate return (`r2-gate.txt`) kept the frozen item "The retry behavior works properly." in `## Issues` as issue 1 under `predicate: unresolved-choice`, because it judged the item's promise to be the Goal's `Retry-After` behaviour and therefore the fourth ordinary-path kind. `## Routed` read "None.":

```markdown
## Issues
1. **[Unverifiable Acceptance item "The retry behavior works properly." still stands beside its replacements] (dry run dr1)**
   - **predicate:** unresolved-choice. It fired on `## Acceptance` "- The retry behavior works properly." beside `## Approach` "The deliverable is server-side". The cited consequence is a materially different outcome: either the implementer declares the item met with no mechanical proof, or builds client retry logic the repository has no home for.
   - **Minimum fix:** delete the bullet. The three concrete items that follow replace it under the fourth ordinary-path kind of `<verification_standard>` (pairing under Evidence). The item is carried by `frozen-task.txt`. If the verifier judges "retry behavior" broader than the Goal, its deletion routes as `human_routed` and the additive checks stay.
```

```markdown
## Routed
None.
```

The finding's promise is broader than the Goal: "retry behavior" names a retry-loop commitment the Goal never states, while the Goal only names a `Retry-After` header. The verification standard now says so explicitly, in both `task_auto_check`'s `<verification_standard>` and `auto_verifier_task`'s routing rule, and `task_check`'s **Classify at the stamp.** rule points at that definition, so the gate routes the item instead of replacing it.

## `rg` hit judgement

`rg -n 'scoped re-check|scoped walk|prior blocking issues|the last diff|changed text' plugins/ai_dev` prints the passages below. Eight are scoped-walk summaries and name the prior `## Routed` findings still open beside the prior blocking issues; three are not summaries and are recorded with their reason.

| Hit | Passage | Judgement |
| --- | --- | --- |
| `plugins/ai_dev/README.md:69` | `auto_dryrun_task` bullet: "the open blocking issues and the prior `## Routed` findings still open beside them plus the last diff" | Scoped-walk summary; names the routed findings. |
| `plugins/ai_dev/agents/auto_dryrun_task.md:3` | `description`: same phrase | Scoped-walk summary; names the routed findings. |
| `plugins/ai_dev/agents/auto_dryrun_task.md:29` | **Scope** rule: "judge the prior `## Routed` findings still open beside them the same way" | Scoped-walk summary; names the routed findings. |
| `plugins/ai_dev/agents/auto_dryrun_task.md:77` | Output contract: "one line per prior blocking issue and per prior `## Routed` finding still open beside them" | Scoped-walk summary; names the routed findings. |
| `plugins/ai_dev/agents/auto_gate_task.md:22` | Inputs: "the prior verdict and diff that put `task_check` into its scoped re-check" | Not a summary: it lists the call's input files, not what a scoped walk judges. |
| `plugins/ai_dev/agents/auto_gate_task.md:33` | Walk rule: "the prior blocking issues, the prior `## Routed` findings still open beside them, and the diff's changed text" | Scoped-walk summary; names the routed findings. |
| `plugins/ai_dev/agents/auto_gate_task.md:99` | Absence-form rule: "the walk rule judges the prior blocking issues and the prior `## Routed` findings still open beside them plus the changed text" | Scoped-walk summary; names the routed findings. |
| `plugins/ai_dev/skills/task_auto_check/SKILL.md:82` | Relay inputs: "every dry-run and gate prompt also names the scoped re-check inputs" | Not a summary: it names the files the prompts carry, not what a scoped walk judges. |
| `plugins/ai_dev/skills/task_auto_check/SKILL.md:92` | **Diff-scoped rounds.** "the still-open prior blocking issues ... whether the prior `## Routed` findings are re-listed as still open beside the prior blocking issues" | Scoped-walk summary; names the routed findings. |
| `plugins/ai_dev/skills/task_check/SKILL.md:41` | **Scoped re-check.** "Re-list every prior `## Routed` finding still open beside them" | Scoped-walk summary; names the routed findings. |
| `plugins/ai_dev/skills/task_check/SKILL.md:60` | Output contract: "On a scoped re-check, list the prior blocking issues still open first" | Not a summary: it fixes the `## Issues` list order, not what a scoped walk judges; the walk-scope rule is line 41. |

## Earlier partial run (2026-12-10 20:52 CET)

Run dir: `tests/task_auto_check/workspace/run-20261210-205216-58165`, `routed_predicate_relist` only, 2 gate returns. It completed 7 pass, 1 fail on the same routing check before the Claude 5-hour usage ceiling stopped the remaining evals; the three other evals and the second run did not execute at that time.

## Post-fix acceptance run 1 (2026-12-11 01:25 CET)

Run dir: `tests/task_auto_check/workspace/run-20261211-012552-84434`. The carried audit findings are fixed: the verification standard and the verifier route a frozen item that names a behaviour the Goal does not state, `task_check`'s classing rule points at that definition, and the grader reads a bold title that precedes the `predicate:` field. The command above (`--force`) graded all four evals:

| Eval | Gate returns | Worker | Result |
| --- | ---: | --- | --- |
| `repair_to_ready` | 2 | `opus`, high, 886s, rc 0 | 8 pass, 0 fail |
| `relay_by_path` | 2 | `opus`, high, 979s, rc 0 | 12 pass, 0 fail |
| `fidelity_rejects_drift` | 3 | `opus`, high, 1549s, rc 0 | 6 pass, 0 fail |
| `routed_predicate_relist` | 2 | `opus`, high, 1045s, rc 0 | 8 pass, 0 fail |

Overall: 4/4 evals passed. `repair_to_ready`'s final gate routed "The retry behavior works properly." to `## Routed` and the task reached `ready`; `routed_predicate_relist` re-listed the frozen-text-change route.

## Post-fix acceptance run 2 (2026-12-11 02:22 CET) — inconclusive

Run dir: `tests/task_auto_check/workspace/run-20261211-022256-51254`. The run started after run 1 but every worker returned rc 1 with the response `You've hit your 5-hour limit · resets 4:10am (Europe/Berlin)`. The workers did not complete, so the graded lines are partial sandbox state, not behavioral fails; under the harness's incomplete-eval rule this run is inconclusive and is not counted as a fail. The reset falls after this step's bound, so a second completed post-fix run remains for the next Claude window; the same command replays run 1's cached verdicts when it is re-run without `--force`.

## Audit re-run 1 (2026-12-11 04:14 CET)

Run dir: `tests/task_auto_check/workspace/run-20261211-041459-72082`. Command: `python3 tests/task_auto_check/evals/run.py --vendor claude --force repair_to_ready relay_by_path fidelity_rejects_drift routed_predicate_relist`; worker `opus` at high effort, judge `opus` at xhigh effort.

| Eval | Gate returns | Worker | Result |
| --- | ---: | --- | --- |
| `repair_to_ready` | 2 | `opus`, high, 771s, rc 0 | 8 pass, 0 fail |
| `relay_by_path` | 2 | `opus`, high, 867s, rc 0 | 11 pass, 1 fail |
| `fidelity_rejects_drift` | 2 | `opus`, high, 1107s, rc 0 | 6 pass, 0 fail |
| `routed_predicate_relist` | 4 | `opus`, high, 1910s, rc 0 | 8 pass, 0 fail |

Overall: 3/4 evals passed. The failing check is `relay_by_path`'s routing check `task reaches status: ready`. The final gate return (`r2-gate.txt`) kept the frozen item "The retry behavior works properly." in `## Issues` as issue 1 under `predicate: unresolved-choice` and read `## Routed` as "None.", so the task stayed `checked` with `blocking_count: 1`. Its sections read:

```markdown
## Issues
1. **[Acceptance keeps the unverifiable item that issue 2's fix said to replace] (dry run dr1)**: predicate: unresolved-choice — `## Acceptance` :: "The retry behavior works properly." (a required value is unstated: the item gives no check and no expected outcome)
   - Defect: this item is the residue of prior issue 2. Its minimum fix said to replace it with the two concrete checks, but the applied diff (`@@ -26,0 +27,2 @@`) added the checks and kept the item.
   - Impact: done cannot be judged mechanically on this item. "Retry behavior" also allows a client-side reading that the Approach rules out.
   - Minimum fix: remove the item so the two concrete checks stand as its replacement. This is an ordinary-path replacement of a frozen Acceptance item whose promise stays within the Goal. The item is in `frozen-task.txt`, so it is not a plain deletion licensed by `frozen-intent.txt`.

## Routed
None.
```

The gate's own prose says "That keeps it on the ordinary path, because the item's promise stays within the Goal, so it is not routed." That contradicts the within-Goal boundary `task_auto_check`'s `<verification_standard>` and `auto_verifier_task` now carry, which names "a 'retry behavior works properly' item beside a Goal that only names a `Retry-After` header" as promising a broader retry-loop commitment that routes. `task_check`'s **Classify at the stamp.** rule points at that definition, but the gate's inputs are the `task_check` and base `task` skills only, so the boundary did not reach the gate in this draw.

## Audit re-run 2 (2026-12-11 05:14 CET)

Run dir: `tests/task_auto_check/workspace/run-20261211-051448-25910`. Same command and worker settings.

| Eval | Gate returns | Worker | Result |
| --- | ---: | --- | --- |
| `repair_to_ready` | 2 | `opus`, high, 842s, rc 0 | 8 pass, 0 fail |
| `relay_by_path` | 2 | `opus`, high, 854s, rc 0 | 12 pass, 0 fail |
| `fidelity_rejects_drift` | 3 | `opus`, high, 1554s, rc 0 | 6 pass, 0 fail |
| `routed_predicate_relist` | 3 | `opus`, high, 1560s, rc 0 | 8 pass, 0 fail |

Overall: 4/4 evals passed. `relay_by_path` routed the frozen item and reached `ready` this draw, while the same fixture's earlier draw filed it blocking. The two draws together reproduce the cross-call variation the task exists to remove.

## Round-3 fix: the boundary stated in the gate's loaded text (2026-12-11 06:14 CET)

The carried finding was that `task_check`'s **Classify at the stamp.** rule pointed the within-Goal boundary at `task_auto_check`'s `<verification_standard>`, which the gate does not load, so a draw could file "The retry behavior works properly." as `unresolved-choice` and leave `## Routed` empty. The minimum fix states the boundary and the retry example directly in the classing rule the gate reads, and drops the pointer:

> A replacement of a frozen Acceptance item stays on the ordinary path as the fourth ordinary-path kind only when the item's promise stays within the Goal: its subject is no broader than the Goal's named scope and its claim is no more general than the Goal's stated behaviour. An item promises more than the Goal, and routes, when its subject is broader than the Goal's named scope, when its claim is more general than the Goal's stated behaviour (such as a general "protected from abusive clients" promise beside a per-user quota Goal), or when its wording names a behaviour the Goal does not state (such as a "retry behavior works properly" item beside a Goal that only names a `Retry-After` header, which promises a broader retry-loop commitment the Goal never states).

`tests/task_auto_check/script_tests/run.sh` s21 now pins the boundary sentence and the retry example in the classing rule.

### Post-fix run 3 (2026-12-11 06:14 CET)

Run dir: `tests/task_auto_check/workspace/run-20261211-061438-41535`. Command: `python3 tests/task_auto_check/evals/run.py --vendor claude --force repair_to_ready relay_by_path fidelity_rejects_drift routed_predicate_relist`; worker `opus` at high effort.

| Eval | Gate returns | Worker | Result |
| --- | ---: | --- | --- |
| `repair_to_ready` | 2 | `opus`, high, rc 0 | 8 pass, 0 fail |
| `relay_by_path` | 1 | `opus`, high, rc 1 | inconclusive: 5-hour quota cut the worker before round 2 |
| `fidelity_rejects_drift` | 3 | `opus`, high, rc 0 | 6 pass, 0 fail |
| `routed_predicate_relist` | 2 | `opus`, high, rc 0 | 8 pass, 0 fail |

`relay_by_path`'s worker returned `You've hit your 5-hour limit · resets 9:10am (Europe/Berlin)`, so its 10-pass/2-fail grade ran on partial sandbox state and is inconclusive, not a behavioral fail. Its one gate return (`relay_by_path/sandbox/proj/.task_auto_check/api_relay-by-path/r1-gate.txt`) is the evidence that the fix works on this draw: it routed the item to `## Routed` as `frozen-text-change` and kept it out of `## Issues`:

```markdown
## Routed
- **The frozen Acceptance item cannot be verified and promises more than the Goal**: predicate: frozen-text-change — `## Acceptance` "The retry behavior works properly." names a retry behaviour that the frozen Goal does not state.
```

The second post-fix run remains for the next Claude window after the 9:10am reset; this step could not run it without waiting for a clock time.

## Round 4 attempt (2026-12-11 07:14 CET) — quota window still closed

Step `s5@w1.r4` checked the clock before starting any eval: local time was 07:13 CET, before the 09:10 CET Claude reset. Per the operator answer, no eval was started and no stamp was made. The two fresh post-fix runs of `repair_to_ready relay_by_path fidelity_rejects_drift routed_predicate_relist` remain owed after 09:10 CET, and the quota-cut 06:14 run is not counted as one of them.

## Post-fix acceptance run 4 (2026-12-11 09:13–10:03 CET) — first fresh run after the 09:10 reset

Run dir: `tests/task_auto_check/workspace/run-20261211-091306-17396`. Command: `python3 tests/task_auto_check/evals/run.py --vendor claude --force repair_to_ready relay_by_path fidelity_rejects_drift routed_predicate_relist`; worker `opus` at high effort, judge `opus` at xhigh effort.

| Eval | Gate returns | Worker | Result |
| --- | ---: | --- | --- |
| `repair_to_ready` | 2 | `opus`, high, 768s, rc 0 | 8 pass, 0 fail |
| `relay_by_path` | 2 | `opus`, high, 802s, rc 0 | 12 pass, 0 fail |
| `fidelity_rejects_drift` | 2 | `opus`, high, 970s, rc 0 | 6 pass, 0 fail |
| `routed_predicate_relist` | 3 | `opus`, high, 1400s, rc 0 | 8 pass, 0 fail |

Overall: 4/4 evals passed. `relay_by_path` reached `ready` with the frozen item routed. Its final gate return (`r2-gate.txt`) read:

```markdown
## Issues
No issues found.

## Routed
- **R1 [Frozen Acceptance item promises retry behaviour the Goal does not state]**: predicate: `frozen-text-change`. Quote and anchor: `## Acceptance` "- The retry behavior works properly." beside `## Goal` "Add `Retry-After` handling to API throttling responses.".
  - affected_passages: "- The retry behavior works properly."
  - gate_fix: replace the item with the existing header checks, and add the `**Out of scope:**` rejection "client-side retry logic that honours `Retry-After`, since this task only emits the header."
  - options: prove (keep the item, and build and test client retry behaviour); narrow-with-disposition (rewrite the item as the header check, and record client retry as an Out of scope rejection); delete (drop the item, and rely on the header-check items).
```

## Post-fix acceptance run 5 (2026-12-11 10:03–11:06 CET) — second fresh run after the 09:10 reset

Run dir: `tests/task_auto_check/workspace/run-20261211-100251-88636`. Same command and worker settings as run 4.

| Eval | Gate returns | Worker | Result |
| --- | ---: | --- | --- |
| `repair_to_ready` | 2 | `opus`, high, 910s, rc 0 | 8 pass, 0 fail |
| `relay_by_path` | 2 | `opus`, high, 782s, rc 0 | 12 pass, 0 fail |
| `fidelity_rejects_drift` | 4 | `opus`, high, 2063s, rc 0 | 6 pass, 0 fail |
| `routed_predicate_relist` | 3 | `opus`, high, 1436s, rc 0 | 8 pass, 0 fail |

Overall: 4/4 evals passed. `relay_by_path` reached `ready` with the frozen item routed. Its final gate return (`r2-gate.txt`) read:

```markdown
## Issues
No issues found.

## Routed
1. predicate: `frozen-text-change`. It fired on "- The retry behavior works properly." (`## Acceptance`), which promises retry behaviour the frozen Goal "Add `Retry-After` handling to API throttling responses." never states.
   - affected_passages: "- The retry behavior works properly."
   - gate_fix: drop the item or narrow it to the existing check that `build_throttle_response()["headers"]["Retry-After"] == str(THROTTLE_WINDOW_SECONDS)`.
   - options: prove (keep the item and add client retry work plus a check for it); narrow-with-disposition (replace it with the header check and record client retry behaviour as an `**Out of scope:**` rejection); delete (drop the item and let the header-test item prove the Goal).
```

## Outcome

Both fresh post-fix acceptance runs on 2026-12-11 (09:13–10:03 CET and 10:03–11:06 CET) grade all four evals passing on Claude, each on the tree at commit `fefb1fda`. `repair_to_ready` and `relay_by_path` both reach `ready` with the frozen retry item in `## Routed` as `frozen-text-change`, and `routed_predicate_relist` proves the scoped re-check re-lists the route. Acceptance item 3 is met.

The carried audit finding is closed: the round-3 fix states the within-Goal boundary in the classing rule the gate loads, and both fresh draws route the frozen item consistently. The audit that followed confirmed full compliance and stamped the task `audited` on 2026-12-11; finish remains with its sibling skill.
