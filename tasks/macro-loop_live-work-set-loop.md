---
description: "Add a do-while loop that re-resolves its selector each iteration, so tasks that become ready or are created mid-run enter the work set and task_select gates each item."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-02T08:09:48Z
updated: 2026-12-02T09:26:00Z
status: open
reported-by: Andreas Hoffmann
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

1. **Grammar.** Add `do <selector> as <var> [max_rounds=N] [on_unmet stop|skip|escalate] … until <predicate>`. Reuse `parseSelector` and the `as <var>` handling, and reuse `parseRepeatOptions` for the space-separated `on_unmet <policy>` form it already parses. Add a `do` frame kind and make `until` close a `repeat` or a `do`. Descend into `do.body` for the has-step check.
2. **Predicate split.** Add `no_work_left` to the predicate vocabulary and split the allowlist into top-tested (`no_work_left`) and return-tested (`audit_stamped`, `findings_zero`, `review_clean`, `no_bugs`, `status_is(...)`). A `repeat` naming `no_work_left` is a parse error, and a `do` naming a return predicate is a parse error.
3. **Expansion.** Emit one placeholder instance per `do` node with verb `do` and no work item, and do not walk the body. Export a body-expansion function that materializes one iteration's instances against a resolved item with a positional `w<iteration>` frame; the loop record carries that iteration's item id, so the frame stays path-safe while the item identity stays in the record.
4. **Runtime.** Intercept the `do` placeholder in `advance` beside `checkpoint`: resolve the selector, drop ids already handled, append the iteration's resolved set to the loop record and mark its item handled at entry, and either stop when nothing is unhandled or splice the iteration's instances after the placeholder and move the cursor onto them. `until no_work_left` is top-tested only: the placeholder is the one check site, and an empty unhandled set stops the loop before a body iteration runs. When the cursor reaches the iteration's last instance, apply `max_rounds`/`on_unmet` through the existing round-policy branches, and otherwise back-edge to the placeholder. Marking at entry means a skipped, escalated, or early-exited iteration is handled by construction and cannot be reselected. Change `applyFailure`'s skip branch to detect a `do` frame and back-edge to the placeholder, so a skipped item abandons its iteration instead of advancing one instance.
5. **Dedupe and resume.** Key the handled set by `WorkItem.path ?? WorkItem.id`. Persist each iteration's resolved set and selected item before dispatching its first child, so a restart mid-iteration replays the same body against the same set.
6. **State and rendering.** Add the `do` verb, the iteration frame, and the loop record to `StepInstance`/`RunState`, and raise `STATE_VERSION` by changing `startRun` to write the constant rather than the literal `version: 1`. Add a v1 read that treats a state as having no `do` loops, and keep the six `test/fixtures/runs/*/state.json` fixtures loadable. Add a `do` branch to `language/render.ts`, and give `snapshot.ts` a handled/iteration line so its `totalSteps` does not silently grow as iterations splice. A splice inserts instances mid-array, so it must renumber every absolute index the later instances and records carry: `roundStartIndex`, `roundEndIndex`, `repeatEndIndex` on `StepInstance`, and `nextCursor` on `StepRecord`. Renumbering is the minimum; making those ranges relative to their instance removes the class. The concurrency task deletes the stored position altogether, so whichever lands second must not reintroduce an absolute index.
7. **Selection wording.** Update the `select` rule in `prompt.ts` so it no longer says "the work item the foreach yielded"; a `do` body has no `foreach`, and the rule must name the iteration's item.

**Out of scope:** letting the `select` child choose the item. Widening the mailbox return with a chosen id would add a new untrusted input and a new brief shape; the runtime takes the first unhandled item in selector order and `select` remains an accept/reject gate. Splitting a `do` body across lanes is not covered by [the concurrency task](macro-loop_concurrent-session-pool.md), whose grammar adds `parallel` to `foreach` and `repeat` only; it is a later extension of that task.

## Acceptance

1. A parser test accepts `do tasks(status=open) as task max_rounds=200 on_unmet stop … until no_work_left`, and rejects `until no_work_left` on a `repeat` and `until audit_stamped` on a `do`.
2. An expander test proves the `do` body is not pre-expanded: a spec with three body steps yields one placeholder instance, not three per item.
3. A state-machine test runs a `do` over a fake selector that yields three items, then yields a fourth on the next resolution, and asserts the fourth runs before `no_work_left` stops the loop.
4. A test archives an item between iterations and asserts it is not reselected, while an in-flight iteration still completes against its frozen snapshot.
5. A restart-between-ticks test asserts the iteration's persisted resolved set is reused rather than re-resolved, and that no handled item runs twice.
6. A test asserts a skip inside a `do` body back-edges to the placeholder and that the skipped item is not reselected on the next resolution.
7. A test asserts a new run writes the raised `STATE_VERSION`, the v1 fixtures still load, and `snapshot.ts` reports a handled/iteration line rather than only a growing total.
