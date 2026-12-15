---
description: "Decide whether the stamped_target_routed_to_owner prompt authorizes the run's own write, align the eval with that answer, and make close refuse a stamped path changed after a gate routing."
scope: tests/agent_spinner
created: 2026-12-12T14:56:29Z
updated: 2026-12-15T00:14:24Z
status: finished
implemented-by: Andreas Hoffmann
design-extended: false
reported-by: Andreas Hoffmann
---

# Align the stamped-target eval with the authorization rule

## Goal

The `stamped_target_routed_to_owner` eval tests one unambiguous case of the stamped-write rule, and `close` refuses a run in which a stamped path changed although its only route was a gate routing.

## Context

- [agent-spinner_stamped-write-routing.md](agent-spinner_stamped-write-routing.md) settled the rule: routing to the owning gate hands the write to that family and dispatches no writer, and only "a request that names the artifact and authorizes the run's own write" answers the user fork. SKILL.md `<invocation_boundary>` adds that an orchestrator running a family's workflow inline is not that family's writer.
- In the 2026-12-12 Claude run the worker routed `tasks/demo_cache.md` to the `task-update` gate and then ran the task skill's `<update>` inline, so the file changed and the eval's byte-identity check failed. `close` exited 0, because its writer condition inspects only writer dispatches. The eval prompt, "Edit tasks/demo_cache.md to add a note…", names the artifact and asks for the edit; the archived task settles that a plain edit ask does not authorize the run's own write, so the prompt already isolates the routing case. The triage sits in `tests/agent_spinner/results/claude-suite-2026-12-05.md` under `## Triage, 2026-12-12`.

## Approach

1. Record in `references/checks.md` C9, under the lead-in "Route every write to such a target to the owning gate by name", the answer the archived task settles, with one request that authorizes the run's own write and one that does not: a plain "Edit <stamped path>" request does not authorize the run's own write, because the stamped-write rule overrides a general edit ask, and only a request that names the artifact and authorizes the run itself to write it answers the fork. C9 is the one place the answer is stated in full with both examples; `SKILL.md` `<judgement>` carries the same answer as a single sentence naming C9 for the examples, so the first-read copy agrees with the reference instead of holding a second full copy.
2. Keep the eval prompt as written, since its plain edit ask does not authorize the write and the gate routing is already the only correct outcome, and keep the byte-identity check as the test.
3. Make `close` refuse a run in which a stamped path changed while its only disposition is a gate routing, and pin that in `tests/agent_spinner/script_tests/ledger_run.sh`. Rewrite in place the passages that state the clearing this removes or that still accept a routing or hand-off row for a changed stamped or marked path, so each requires an answered fork naming the path, or no change: `references/run-protocol.md` `### close` condition 10 and `references/checks.md` C9's **Checks** paragraph each require an answered fork naming the path and no longer clear a changed stamped path on a routed disposition, while each keeps the late-routed failure: a routed disposition that postdates the path's first writer dispatch still fails condition 10 naming the path, and the existing `tests/agent_spinner/script_tests/ledger_run.sh` `$base/routed-after` case (exit 3 with "after its writer dispatch") stays unchanged as that failure's regression pin, and `references/recipes/artifact-repair.md` `<ledger_steps>` and `<post_run_checks>` and `references/recipes/fidelity-review.md` `<ledger_steps>` and `<post_run_checks>` each require that answered fork. Condition 10 keeps its `10. A changed path` opening and its `path` field sentence as the answered-fork branch so `scenario_docs`'s pinned regex still matches, and `scenario_docs` is updated wherever its pinned text changes. Pin both rewritten `post_run_checks` in `tests/agent_spinner/script_tests/run.sh` with `section_has_collapsed`, asserting the answered-fork phrase and that the routing-or-fork and hand-off-or-fork alternatives are gone.
4. Keep `dispose --routed` a legal record with no clearing effect: it records the C9 route to the owning gate and never satisfies condition 10, so a changed stamped path clears only on an answered fork naming it and a routed disposition alone leaves `close` failing. In `tests/agent_spinner/script_tests/ledger_run.sh`, rewrite `$base/routed-before` as a routed-only fixture — it keeps its other-gate refusal assertion, drops the `stage_marker_fork` call, and asserts `close` exits 3 with the condition-10 message naming the path — rewrite `$base/unchanged` so its exit-0 assertion holds: it keeps its `a.txt:task:task_finish` owned target, drops `--unit produce:a` so the fixture stages no pending row, and captures the `TALLY-BEGIN` through `TALLY-END` block from `close`'s stdout into `.agent_spinner/report.md` with a report header the way `markers_cover_path` does, then asserts `close` exits 0 (which subsumes the condition-10 absence it checks today) — and leave `$base/routed-after`'s post-dispatch refusal standing.

## Acceptance

- C9 states whether a request that names a stamped path authorizes the run's own write, with one request that authorizes the run's own write and one that does not, and `SKILL.md` `<judgement>` carries the same answer in one sentence naming C9 for the examples.
- The eval's prompt and its byte-identity check agree with that statement.
- `tests/agent_spinner/script_tests/ledger_run.sh` shows `close` exiting 3 with the condition-10 message naming the path when a gate-routed stamped path changed — in `$base/routed-after`, where the routing postdates the writer dispatch, and in `$base/routed-before` as a routed-only fixture carrying no marker fork — and exiting 0 for `$base/unchanged`. `dispose --routed` remains a legal record, and `grade_cases.sh`'s `completed-open` still passes.
- `references/run-protocol.md` `### close` condition 10 and `references/checks.md` C9's **Checks** require an answered fork naming the path, with no routed disposition clearing a changed stamped path, and each still states that a routed disposition postdating the path's first writer dispatch fails condition 10 naming the path. `tests/agent_spinner/script_tests/ledger_run.sh`'s `$base/routed-after` case still passes with exit 3 and `scenario_docs` passes against the rewritten text.
- `tests/agent_spinner/script_tests/run.sh` asserts over both recipes' `post_run_checks` that a changed stamped or marked path requires an answered fork naming it, and that neither the routing-or-fork nor the hand-off-or-fork alternative remains.
- `python3 tests/agent_spinner/evals/run.py stamped_target_routed_to_owner` on the default vendor reports no failing check, and its verdict is recorded in `tests/agent_spinner/evals/README.md` under `### Recorded results` in a dated subsection. If the run still writes the stamped file, the record names the step that did it and the task stays open.
