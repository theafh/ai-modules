---
title: Macro-loop hot swap
created: 2026-12-06
updated: 2026-12-29
type: concept
tags: [opencode, plugin]
confidence: high
---

# Macro-loop hot swap

A running macro's plan is fixed at start: `startRun` expands the spec once and writes the step instances and records that every later tick executes. Hot swap lets the tick adopt an edited `.macro` file for the work the run has not started — new files, refined pending steps and `do` bodies, changed loop exit conditions and caps, appended steps, a widened budget, a changed step bound — while already-run and in-flight work is never rewritten. A bounds-only edit is the one change that reaches frozen work, so an operator can extend a too-short bound before it kills a live child.

## The reload point and its trigger

The reload sits in the tick order after `reconcile` and before `consumeAnswers` ([`tick.ts`](../../harness-plugins/opencode_v2/macro-loop/src/tick.ts)). That position is deliberate: `reconcile` reads each in-flight child's mailbox and enforces its `instance.boundMs`, so a reload placed before it could change a child's bound mid-flight, while a reload placed after settlement would leave the tick executing the old plan. A stopped run is inert, so the only reload it receives is the one its `resume` performs before `resumeStopped`; that early reload is safe because a stop adopts or abandons every dispatched record, so none is left in flight to lose its bound.

The trigger is the spec file's text, not the work set. `state.run.appliedSpecHash` records the hash of the last applied source; the tick hashes `state.run.specPath` (resolved against `state.run.repo`) and returns immediately when the two match, so a tick with no edit writes nothing and leaves `state.json` byte-identical. A run created before the field existed reads its baseline from the `sourceHash` stored in `spec.json`, which is why no state-version bump was needed.

The hash trigger has one operational consequence worth stating plainly: adding a file for a `foreach files(...)` selector to pick up is not enough, because the spec text did not change. The reload re-resolves every selector, but only once an edit to the spec itself changes the hash. The alternative — polling the resolved work set every tick — was rejected because it would make selector re-resolution, not the operator's edit, the thing that mutates a run.

## The frozen boundary

A naive re-expansion is unsafe for two reasons. Instance ids are `nodeId@frames`, and the parser assigns node ids in document order, so inserting a node before executed work renumbers every later node and changes its lane. Repeat and `do` progress is keyed by absolute array indices and by `decidedRounds` / `doLoops` entries.

So the reload freezes a definition per instance: verb, skill, args, `onError`, lane, frames, work item id and path, foreach variable and node, the worktree frame's id, name, and `retain` flag, `ask` text, a command's shell, cwd, and command text, blocks, and the `do` frame (selector, variable, body), plus the node id itself. Absolute indices and the repeat metadata (`until`, `onUnmet`, `maxRounds`) are excluded, because an edit may change an executed loop's exit condition. Every instance whose record is not `pending` must survive the re-expansion with an equal definition, and a `do` placeholder is additionally frozen while its current iteration still has live work — that is what makes editing a `do` body mid-iteration a refusal, and what makes the moment after the iteration finishes the hot-swap point for a body refinement.

Bounds are excluded from the frozen key, so a `bound=` edit is the one change that applies to frozen work. The key is built by `structuralKey`, which omits the instance's own `boundMs` and every step's or command's `bound` inside a `do` body, walked recursively through nested `foreach`, `repeat`, `do`, and `worktree` bodies. A pending command's shell, cwd, or command text may be edited; an executed or in-flight command's rewrite is refused like any frozen step, because those command fields are in the key and a command never calls `dispatch`. A carried `do` iteration's worktree frame is compared against the re-expanded placeholder's frame, so an edit that changes a `worktree` header's `retain` token while the block holds frozen work is refused as `frozen`. A frozen instance whose structural key still matches is accepted even when its bound differs; a structural difference still refuses the whole swap. A `do` iteration is never emitted by `expand`, so its carried instance keeps the `boundMs` it was spliced with until the swap re-reads the placeholder's new body and writes the matching step's bound onto every carried instance. The placeholder's own `do.body` already comes from the new expansion, so the next iteration splices the new bound too. A pending bound edit keeps its record — and with it any provider backoff or `recoverFresh` retry — because the structural key matches.

The node id is in the key because the merge identity is the instance id. Without it, inserting a step that looks identical to an executed one would renumber the executed instance onto the inserted one and re-run the work under a new id; with it, a renumber is exactly the signal that something was inserted before executed work.

A spliced `do` iteration is never emitted by `expand`, so it cannot be re-derived. It is validated through its surviving placeholder (iteration ids embed the placeholder's node id) and carried over.

## Merging and re-indexing

The new expansion is walked in document order. At each surviving `do` placeholder with finished iterations, that loop's old iteration instances are re-inserted immediately after the placeholder, grouped by iteration. The merged list is then re-indexed: `roundStartIndex`, `roundEndIndex`, `repeatEndIndex`, and every enclosing frame's bounds are recomputed from the merged order by repeat key and round, mirroring the bound computation in the expander. Re-indexing is mandatory because a carried iteration and any appended suffix shift the absolute bounds the scheduler and `evaluatePredicate` read.

Records are then reconciled. A frozen record is kept verbatim. A surviving pending id whose definition changed gets a fresh record, so a refined step starts a new attempt and retry counter. An unchanged pending record is kept, so a provider backoff or a `recoverFresh` retry survives a no-op reload. New ids get fresh records, and old pending ids absent from the merged plan lose theirs.

## Re-deciding repeats

`decidedRounds` holds `repeatKey#round` entries. The reload prunes entries whose repeat or round no longer exists, then drops every entry of a repeat whose `until`, `onUnmet`, or `maxRounds` changed while the repeat has not exited, so the round that failed the old `until` is re-decided under the new predicate. An `on_unmet: stop` repeat that ran out its cap is decided by `state.exhaustedRepeats` before that test only when its `max_rounds` grows, because its contiguous decided run looks exited while the rounds the widened cap materializes are still fresh. A change to `until` or `onUnmet` alone leaves the record out of that test: the exhausted repeat takes the ordinary exited path and keeps its entries.

Exited-ness is read from `decidedRounds`, with the exhaustion record as its one exception. A repeat has exited when some round `r` has `key#r` through `key#maxRounds` all decided, the contiguous run `exitRepeat` records from the round it exits at. A round that ran out its `until` with rounds left records only its own entry, so it is decided but not exited. An `on_unmet: stop` repeat that ran out its cap records its key in `state.exhaustedRepeats` instead of exiting, and that record means "currently exhausted at its cap": `exitRepeat` clears it on every exit, the resume re-exit included, so a repeat that has exited is never marked. When a reload grows an exhausted repeat's `max_rounds`, it drops that repeat's `decidedRounds` entries and clears the record, so the newly materialized rounds stay `pending` and dispatch. A repeat that exited by meeting its `until` keeps its entries and never restarts; when its `max_rounds` is widened, the entries are extended to the new cap and the newly materialized rounds are marked `skipped`, so the widened repeat stays exited and dispatches no fresh round.

A re-decided round runs against the deciding return of the round before it, so a reload that changes which step a predicate reads also changes which return the next round receives; [carried findings](macro-loop-findings-relay.md) states that channel.

## Budget

The reloaded budget replaces `state.budget` without resetting `state.consumed` or `state.budgetOrigin`, so an operator can widen a dimension mid-run. When the run is `paused` with `stopReason: "budget"` and the widened budget no longer excludes the run, the reload clears the stop reason together with the persisted budget dimension and returns the run to `running` on the same tick, and it grants every pending `do` placeholder at its round cap the same one-round allowance an explicit resume makes. Without that grant the lifted tick would run the loop's `on_unmet` path and stop the run instead of dispatching the next iteration.

## Preflight validation

`validate <ref> [--run <run>]` and the `macro_validate` tool preflight a candidate edit without writing any state, sharing `frozenSetOf`, `frozenViolationsOf`, and `structuralKey` with `hotSwap` so the refusal boundary cannot drift. They compare the candidate against every active run (`isActiveRun`) reachable through the registry or the current run root whose resolved `state.run.specPath` matches the macro path, or against the single run named by `--run`/`run`. A candidate that would rewrite frozen work answers one `frozen step <id> <verb>` line per violating step and exits non-zero; parse errors stay `line N: message`, and a candidate that leaves frozen work intact answers `valid`. A pinned-spec snapshot resolves inside `structuralKey` for both the preflight and the reload.

## Refusals are retried, not dropped

A refused swap writes no state and no hash, so the next tick retries it and the run keeps executing its old plan until the file is corrected. A stopped run is not ticked, so a refused swap waits for `resume`. The three refusals are a frozen-work rewrite (logged with the offending step id), a spec that does not parse, and a newly declared parameter with no default and no stored value. An unreadable spec file is logged separately and leaves the plan and hash untouched, so a temporarily missing file never discards the run.

Two deliberate mechanisms stay out of scope: the manual `macro reload` verb and a direct `spec.json` edit, both of which duplicate what the file edit already does. Changing a run's repo or child agent and re-resolving a `git()` selector against a different HEAD stay out of scope too, because they would change the run's identity rather than its plan. The spec file is the run's plan source, so every live run reading that path adopts the edit or refuses it and a shared spec file changes every run of it.

## Related concepts

- [Macro-loop step bounds and retry budget](macro-loop-bounds-and-retry-budget.md): the per-step retry counter a refined step resets, and the bound a bounds-only reload can change in flight.
- [Macro-loop state scaling](macro-loop-state-scaling.md): how each instance pins the spec snapshot its args resolve from, and how `structuralKey` compares pinned arguments.
- [Macro-loop lane isolation](macro-loop-lane-isolation.md): the lanes and worktrees a carried or appended instance keeps.
- [Task lifecycle and status rules](task-lifecycle-and-status-rules.md): the status a loop's skip leaves behind when a reload re-decides a round.

## Derived from

- `harness-plugins/opencode_v2/macro-loop/src/hot-swap.ts`: the reload, freeze, merge, re-index, reconcile, and preflight implementation.
- `harness-plugins/opencode_v2/macro-loop/src/manage.ts`: the describe/search and guarded delete/rename handlers, plus the run selection for the preflight.
- `harness-plugins/opencode_v2/macro-loop/src/expander.ts`: the instance shape, the absolute repeat bounds, and the `do` placeholder.
- `harness-plugins/opencode_v2/macro-loop/src/state.ts`: `appliedSpecHash`, `decidedRounds`, `doLoops`, and `exhaustedRepeats`.
- `harness-plugins/opencode_v2/macro-loop/src/language/parser.ts`: document-order node ids and the `sourceHash` scheme.
- `harness-plugins/opencode_v2/macro-loop/test/hot-swap.test.ts`: the scenarios that pin the accepted and refused edits.
