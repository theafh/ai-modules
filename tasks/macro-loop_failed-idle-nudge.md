---
description: "Fail a macro-loop child that is already idle-failed on a non-policy error instead of sending it a return nudge and restarting the turn."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-27T22:03:33Z
updated: 2026-12-27T22:03:33Z
status: open
reported-by: "Andreas Hoffmann"
---

# Do not nudge an already idle-failed child

## Goal

Reconcile skips the return nudge and takes the missing-return failure path when a dispatched child is already idle with `outcome === "failed"` and its idle error classifies to a non-policy response such as `run_backoff`, so the runtime stops restarting a turn that never executed its brief.

## Context

- The reconcile nudge branch in `src/tick.ts` prompts any definite idle child with no background work and no return when `record.nudgedAt` is unset and the grace elapsed; it does not inspect `childState.outcome` or classify `childState.idleError`.
- In run `run-20261226225828-40fcce`, attempts 2-4 of `s5@w2.r1` each went idle failed at +240s, received `return_nudged` at +330s, failed again at +570s, and hit `return_missing` at +600s: 720s of extra provider wait and three extra rejected prompts. A sweep found a second instance in `run-20261223223759-fde32a` `s5@w129.r2` attempt 3 (nudge at 10:30:03.489Z).
- `childStateFrom` in `src/child-state.ts` already carries `outcome` and `idleError`; `classify` in `src/error-policy.ts` can classify that error.

## Approach

1. In the reconcile nudge branch, when `childState.outcome === "failed"` and `classify(childState.idleError ?? "")` returns a non-policy response (for example `run_backoff`), skip the nudge and call `failMissingReturn` for the step so the failure takes its classified policy path.
2. Keep the single nudge for a child that is not idle-failed on a classified non-policy error, including a child with no idle error or a policy-classified failure.
3. Add tests covering the `40fcce` shape: an idle-failed child with a `run_backoff` idle error produces no `return_nudged` event and goes straight to the missing-return failure; existing nudge tests and the single-nudge-per-dispatch rule stay green.

## Acceptance

- A child idle with `outcome: "failed"` and a `run_backoff`-classified idle error receives no nudge and is settled through `failMissingReturn` on that tick.
- A genuinely idle child still gets exactly one `return_nudged`, and the bound/grace behavior is unchanged.
- `make test-packages PKG=macro-loop` and `bun run typecheck` in `harness-plugins/opencode_v2/macro-loop` pass.
