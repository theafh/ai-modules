---
description: "Add a do-while loop that re-resolves its selector each iteration, so tasks that become ready or are created mid-run enter the work set and task_select gates each item."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-02T08:09:48Z
updated: 2026-12-02T15:35:04Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: true
---

# Loop over a live work set

## Goal

A macro can loop over a selector that is re-resolved at the top of every iteration and stop when it yields no unhandled item. The check runs before the body, so an empty set never runs an iteration. A task that becomes `ready`, or is created, while the run is working is picked up without restarting the run, and the `select` step gates each item instead of decorating a frozen list.

## Context

A `foreach` selector is resolved exactly once, during expansion, and the runtime can only advance over the instance array that expansion produced. `startRun` calls `expand`, builds `state.instances`, and writes it; the first child session is created later inside a tick. No code path re-resolves a selector after `startRun`, and `state.instances` is never reassigned.

That is why the aurora run `run-20261201195601-71fcde` worked a handful of items from a frozen backlog snapshot while its `select` child returned a ranking, a premise check, and a next action that the runtime never read. The only readers of a step's `summary` are a repeat's `until` predicate and the failure classifier; `select` sits in no repeat, and its return status is `ok`, so neither path touches it. A skip does not choose the next task either: `afterWorkItem` jumps by index inside the frozen array.

Instance identity is positional — `t${index + 1}` plus the node id — so a live set must record each iteration's work item identifier and dedupe by it, even though the instance frame stays positional. A task archived mid-run leaves the selector and stays in the handled set, so it cannot be reselected; an iteration already in flight keeps its frozen `WorkItem` snapshot.

The smallest construct reuses the existing frame and policy machinery: a new `do` node whose body is not pre-expanded, a placeholder instance the runtime intercepts, and a back-edge that reuses `finishRound`'s policy branches.

## Approach

1. **Grammar.** Add `do <selector> as <var> [max_rounds=N] [on_unmet stop|skip|escalate] … until <predicate>`. Reuse `parseSelector` and the `as <var>` handling, and reuse `parseRepeatOptions` for the space-separated `on_unmet <policy>` form it already parses. Give `do` its own defaults rather than reusing `repeat`'s `max_rounds = 3` / `on_unmet = "stop"` pair: an omitted `max_rounds` leaves the round cap unset, while an omitted `on_unmet` defaults to `stop`. The `do` frame therefore carries `max_rounds: number | undefined`. Add a `do` frame kind and make `until` close a `repeat` or a `do`. Descend into `do.body` for the has-step check.
2. **Predicate split.** Add `no_work_left` to the predicate vocabulary and split the allowlist into top-tested (`no_work_left`) and return-tested (`audit_stamped`, `findings_zero`, `review_clean`, `no_bugs`, `status_is(...)`). A `repeat` naming `no_work_left` is a parse error, and a `do` naming a return predicate is a parse error.
3. **Expansion.** Emit one placeholder instance per `do` node with verb `do` and no work item, and do not walk the body. Export a body-expansion function that materializes one iteration's instances against the resolved item, with a positional `w<iteration>` path frame and a `{varName, item}` entry carrying the `do` variable and that iteration's item recorded on `instance.foreachs` — the field `resolveArgs` already reads — with `foreachVar` set to the `do` variable. Set `instance.workItem` to the iteration's item as well, so the brief's `Work item:` line renders. `resolveArgs` then resolves `$<var>` through the frame rather than through its `workItem` fallback, so `$task` renders the item id; the loop record still carries the iteration's item id for dedupe and resume. This leaves the fallback unreached, so the binding survives [the parameterized task](macro-loop_parameterized-macros.md) step 3, which replaces that fallback with an unresolvable-name error; name that task as co-editor of `resolveArgs` in `src/prompt.ts`.
4. **Runtime.** Intercept the `do` placeholder in `advance` beside `checkpoint`: resolve the selector, drop ids already handled, append the iteration's resolved set to the loop record and mark its item handled at entry, and either stop when nothing is unhandled or splice the iteration's instances after the placeholder and move the cursor onto them. `until no_work_left` is top-tested only: the placeholder is the one check site, and an empty unhandled set stops the loop before a body iteration runs. When the cursor reaches the iteration's last instance, apply the round cap and `on_unmet` through the existing round-policy branches only when the `do` frame holds a `max_rounds`; with the cap unset, back-edge to the placeholder and let `budget.iterations` be the only ceiling. The two counters measure different things — the round cap counts `do` iterations, while `budget.iterations` counts dispatches (`exceedsBudget` compares `consumed.iterations` against `budget.iterations`, whose default is `200` in `src/language/ast.ts`), so a three-step body reaches the dispatch budget after roughly a third as many iterations. Marking at entry means a skipped, escalated, or early-exited iteration is handled by construction and cannot be reselected. Change `applyFailure`'s skip branch to detect a `do` frame and back-edge to the placeholder, so a skipped item abandons its iteration instead of advancing one instance.
5. **Dedupe and resume.** Key the handled set by `WorkItem.path ?? WorkItem.id`. Persist each iteration's resolved set and selected item before dispatching its first child, so a restart mid-iteration replays the same body against the same set.
6. **State and rendering.** Add the `do` verb, the iteration frame, and the loop record to `StepInstance`/`RunState`, and own the `STATE_VERSION` raise: `startRun` writes the constant and the constant becomes `2`, and the one v1→v2 reader in `readState` normalizes a v1 state as having no `do` loops, no iteration frame, and no loop record. This task owns that raise and the single v1→v2 reader. A later sibling adds one slot to that reader — `run.paramValues` backfill for [the parameterized task](macro-loop_parameterized-macros.md), record backfill for [the concurrency task](macro-loop_concurrent-session-pool.md) — and inherits `STATE_VERSION` `2` rather than raising it again: the concurrency task's step 2 "raise the constant" and the parameterized task's step 4 "Keep the state shape at `version: 1`" are each revised against this ownership when that task lands, so version 2 carries one migration with a slot per landing. Keep every fixture the `test/fixtures/runs/*/state.json` selector returns loadable. Add a `do` branch to `language/render.ts`, and give `snapshot.ts` a handled/iteration line so its `totalSteps` does not silently grow as iterations splice. A splice inserts instances mid-array, so it must renumber every absolute index the later instances and records carry: `roundStartIndex`, `roundEndIndex`, `repeatEndIndex` on `StepInstance`, and `nextCursor` on `StepRecord`. Renumbering is the minimum; making those ranges relative to their instance removes the class. This task ships before [the concurrency task](macro-loop_concurrent-session-pool.md), while `state.cursor` (`src/state.ts`) and `StepRecord.nextCursor` still exist. The concurrency task deletes the stored position altogether, so whichever lands second must not reintroduce an absolute index.
7. **Selection wording.** Update the `select` rule in `prompt.ts` so it no longer says "the work item the foreach yielded"; a `do` body has no `foreach`, and the rule must name the iteration's item.

**Out of scope:** letting the `select` child choose the item. Widening the mailbox return with a chosen id would add a new untrusted input and a new brief shape; the runtime takes the first unhandled item in selector order and `select` remains an accept/reject gate. Splitting a `do` body across lanes is not covered by [the concurrency task](macro-loop_concurrent-session-pool.md), whose grammar adds `parallel` to `foreach` only; it is a later extension of that task.

## Acceptance

1. A parser test accepts `do tasks(status=open) as task max_rounds=200 on_unmet stop … until no_work_left`, and rejects `until no_work_left` on a `repeat` and `until audit_stamped` on a `do`.
2. An expander test proves the `do` body is not pre-expanded: a spec with three body steps yields one placeholder instance, not three per item.
3. A state-machine test runs a `do` over a fake selector that yields three items, then yields a fourth on the next resolution, and asserts the fourth runs before `no_work_left` stops the loop.
4. A test archives an item between iterations and asserts it is not reselected, while an in-flight iteration still completes against its frozen snapshot.
5. A restart-between-ticks test asserts the iteration's persisted resolved set is reused rather than re-resolved, and that no handled item runs twice.
6. A test asserts a skip inside a `do` body back-edges to the placeholder and that the skipped item is not reselected on the next resolution.
7. A test asserts a new run writes `STATE_VERSION` `2`, that a v1 state loads through the one `readState` reader with no `do` loops, no iteration frame, and no loop record, that every fixture the `test/fixtures/runs/*/state.json` selector returns loads, and that `snapshot.ts` reports a handled/iteration line rather than only a growing total.

8. A brief-render test runs a `do` body step carrying `$task` and asserts the rendered brief shows the iteration's item id for `$task` and a `Work item:` line naming that item, rather than a literal `$task` or a missing line.

9. A test runs a `do` written with no options over a selector that yields five items and asserts all five run, proving the parser's `repeat` default of three rounds does not cap the loop; a parser assertion records that an omitted `on_unmet` defaults to `stop`, and a companion assertion records that `budget.iterations` (dispatch count) is the only ceiling a defaulted `do` meets.
