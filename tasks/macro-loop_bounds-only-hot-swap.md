---
description: "Apply a bound-only hot swap to a running macro even when the affected steps are frozen, so an operator can extend a too-short bound before it kills a live child."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-08T09:39:08Z
updated: 2026-12-08T22:40:46Z
status: implemented
implemented-by: Andreas Hoffmann
design-extended: false
reported-by: Andreas Hoffmann
---

# Apply a bounds-only hot swap to frozen macro work

## Goal

A hot swap whose only change is a step's `bound=` applies to a running macro even when the affected steps are frozen, so an operator can extend a too-short bound before it kills a live child. The new bound lands on every matching instance, in-flight and pending, and on the `do` body a future iteration will splice from. Every other change to frozen work stays refused as a whole, exactly as it is today. The concrete case: a 3h `implement` bound killed work before it was ready, and the edit to 5h was rejected every tick as `hot_swap_rejected reason: "frozen"` because the bound sits inside a frozen `do` placeholder's body.

## Context

- [`hot-swap.ts`](../../harness-plugins/opencode_v2/macro-loop/src/hot-swap.ts) builds a `definitionKey` per instance from `verb`, `skill`, `args`, `onError`, `boundMs`, `lane`, `frames`, work item, `foreach` identity, `blocks`, `doIteration`, and the whole `do` frame including its `body`. The frozen set is every instance whose record is not `pending`, plus a `do` placeholder while its current iteration still has live work.
- Step 2 of `hotSwap` refuses the entire swap with `rejectFrozen` (log `hot_swap_rejected`, `reason: "frozen"`, offending step id) when a frozen instance's key differs. A `bound=` edit inside a `do` body therefore changes the frozen placeholder's `do.body` and is refused, even though only a timing value changed. The refusal writes no state and no hash, so it retries on every tick.
- The applied plan lives in `state.instances`: each instance carries `boundMs`, the value `reconcile` enforces, and a `do` placeholder carries `do.body`, the AST a later iteration splices from. A spliced iteration such as `s8@t1.w1.r1` is an instance in `state.instances`, not a re-expansion, so a merged plan that carries it must update its `boundMs` explicitly.
- The bound string parses through `parseDuration` in [`language/ast.ts`](../../harness-plugins/opencode_v2/macro-loop/src/language/ast.ts), the same helper the expander uses to set `boundMs`.
- The reload sits after `reconcile` in the tick order, so a bound applied by a swap governs the next tick's `reconcile`; an edit must land at least one tick before the old bound expires. This is the existing reload point and this task keeps it.
- The finished [hot-swap task](archive/macro-loop_hot-swap-spec-reload.md) defines the frozen key and merge this task extends, and the finished [step-bound task](archive/macro-loop_step-bound-pause.md) defines the paused-excluded `boundElapsedMs` read the kill check uses. Re-read `src/hot-swap.ts`, `src/state.ts`, `src/expander.ts`, and `test/hot-swap.test.ts` before editing.
- The current test `refuses an edit to an in-flight step's bound and keeps the original bound` in [`test/hot-swap.test.ts`](../../harness-plugins/opencode_v2/macro-loop/test/hot-swap.test.ts) pins the opposite behaviour and becomes false under this task.

## Approach

1. **Compare structure without bounds.** In `src/hot-swap.ts`, add a `structuralKey(instance)` beside `definitionKey` that carries every field `definitionKey` does except `boundMs`, and drops the `bound` field from every step reached by walking the `do` body recursively through nested `repeat` and `do` bodies. Use `structuralKey` for the frozen-work refusal in Step 2 and for the pending-definition-changed decision in Step 4, so a bound edit is never treated as a structural rewrite. Keep `definitionKey` for any other caller that genuinely needs the bound.

2. **Accept a bounds-only swap.** In Step 2, compare frozen instances with `structuralKey`; a frozen instance whose structural key matches is accepted even when `boundMs` or a body `bound` differs. A structural difference still calls `rejectFrozen` and returns, so every other frozen rewrite stays refused as a whole.

3. **Apply the new bound to non-spliced instances.** The merged instance list comes from `expand`, so a frozen or pending non-spliced instance already carries the new `boundMs`. Step 4 keeps the frozen record verbatim, which is correct: the record's `dispatchedAt`, `sessionID`, retry counter, and backoff survive, and `reconcile` reads the new `instance.boundMs`.

4. **Apply the new bound to spliced `do` iterations.** Step 3 carries each spliced iteration from `state.instances`, which still holds the old `boundMs`. After merging, walk every `do` placeholder's new `do.body` recursively through nested `repeat` and `do` bodies, map each `step.id` to `parseDuration(step.bound) ?? 30 * 60 * 1000`, and set that `boundMs` on every carried instance whose `nodeId` matches. Leave a carried instance whose `nodeId` has no step in the new body unchanged, because its structural key already had to match to reach this point.

5. **Update the placeholder body for future splices.** The merged `do` placeholder comes from `expand` and therefore already carries the new `do.body`, so a later iteration splices the new bound. Confirm the placeholder's `do.body` in `state.instances` is the new body and the spliced instances were updated in step 4, so both the live iteration and the next one read the same bound.

6. **Keep records stable on a pending bound edit.** A pending instance whose only change is `boundMs` keeps its existing record, so a provider backoff or `recoverFresh` retry survives the reload; a structural change to the same pending instance still gets a fresh record as today.

7. **Document the exception.** Rewrite the `## Hot swap` section of the package `README.md` so it states that a `bound=` edit applies to frozen work while every other frozen change is refused. Rewrite `## The frozen boundary` in [`wiki/concepts/macro-loop-hot-swap.md`](../../wiki/concepts/macro-loop-hot-swap.md) so `bound` is no longer listed as frozen, and correct the `## Related concepts` sentence that calls it "the bound a reload refuses to change in flight". Bump that page's `updated:` date and append one `update` entry to `wiki/log.md` naming the page and what changed.

**Out of scope:** any frozen change other than a bound (prompt, args, verb, skill, `onError`, lane, `blocks`, selector, repeat metadata, or structure), which stays refused; a manual `macro extend` or `macro bound` control; moving the reload point before `reconcile`; auto-calibrating bounds; and propagating the bound to other runs of the same macro. A shortened bound applies the same way and can end a child at the next `reconcile`; that is a deliberate operator choice, not a separate behaviour.

## Acceptance

1. The test `refuses an edit to an in-flight step's bound and keeps the original bound` in `test/hot-swap.test.ts` is rewritten to the new contract: an in-flight `implement` step inside a `do` body's nested `repeat` takes a `bound=` edit, the tick logs a `hot_swap` line and no `hot_swap_rejected`, the spliced instance's `boundMs` reads the new value, the placeholder's `do.body` carries the new bound, and the record keeps its `sessionID`, `dispatchedAt`, and `status: "dispatched"`.
2. A test dispatches a `do` iteration's step at a short bound, writes a spec whose body step carries a longer `bound`, ticks before the old bound, advances the clock past the old bound but under the new one, and asserts the record stays `dispatched` with no `lost_child`, proving the extended bound governs the next `reconcile`.
3. A test edits a frozen step's `args` in the same spec and asserts the swap is still refused with `hot_swap_rejected`, `reason: "frozen"`, and the offending step id, and that the plan in `state.instances` and `state.steps` is unchanged.
4. A test edits a pending step's bound and asserts its record survives the swap with its retry counter and backoff intact and its `boundMs` set to the new value.
5. A test leaves a `do` placeholder frozen by a live iteration, edits a step bound inside a nested `repeat` body, and asserts the carried in-flight instance's `boundMs` and the placeholder's `do.body` carry the new bound; after the live iteration finishes, the next spliced iteration's instance carries the new `boundMs`.
6. The `README.md` `## Hot swap` passage and `wiki/concepts/macro-loop-hot-swap.md` `## The frozen boundary` each state the bound exception and no longer list `bound` as frozen; the wiki page's `updated:` is bumped and `wiki/log.md` carries the matching entry.
