---
description: "Emit macro-loop's generic Summary token hint only for the repeat step whose verb the predicate reads, not for every step in a prose-token repeat."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-27T22:03:33Z
updated: 2026-12-29T13:43:00Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Scope the Summary token hint to the deciding repeat step

## Goal

`renderPrompt` in `harness-plugins/opencode_v2/macro-loop/src/prompt.ts` emits the generic "Summary token" line only when `predicateSummaryHint` applies to the step's verb, so non-deciding steps inside an `audit_stamped`, `findings_zero`, `review_clean`, or `no_bugs` repeat no longer receive a misleading summary rule.

## Context

- `renderPrompt` calls `predicateSummaryHint(instance, state, instance.roundEndIndex)` and, when it returns null, still emits the generic line for any instance with `instance.repeat !== null` whose `until` is one of `audit_stamped`, `findings_zero`, `review_clean`, or `no_bugs`.
- Run `run-20261220224439-6e8721` gave the line to commit step `s9@t1.r1` inside repeat `s7` with `until: review_clean`, although the repeat predicate reads only the review return. A sweep found the same in runs `07f697`, `fde32a`, `143cf3`, and `40fcce`.
- `predicateSummaryHint` in `src/prompt.ts` already maps the predicate to the step that decides it.

## Approach

1. Emit the generic "Summary token" line only for the deciding step whose predicate token the line names (`audit_stamped`'s `audit` step, `review_clean`/`no_bugs`'s `review` step, via `decidingVerb` in `src/prompt.ts`), and remove the `else if (summaryHint === null)` fallback in `renderPrompt` that gives the line to every step of the repeat. The deciding `audit_stamped`/`review_clean`/`no_bugs` step keeps its predicate-specific `Repeat rule:` hint from `predicateSummaryHint` alongside the generic line. The deciding `findings_zero` audit step keeps its `Repeat rule:` hint (`"no findings"`) and receives no generic line, because the generic line names only `"audited"` and `"clean"` and the `findings_zero` predicate rejects `"audited"`.
2. Keep the deciding review/audit step's predicate-specific `Repeat rule:` hint intact and keep `status_is(...)` repeats unchanged (they emit no generic line).
3. Add prompt tests asserting a commit step in a `review_clean` repeat has no Summary token line while the review step does, plus coverage for an audit predicate.

## Acceptance

- A non-deciding `commit` step in a repeat with a prose-token `until` receives neither a `Summary token:` line nor a `Repeat rule:` hint; the deciding review or audit step keeps its `Repeat rule:` hint (`a passing summary must begin with "clean"` for `review_clean`/`no_bugs`, `"audited"` for `audit_stamped`, `"no findings"` for `findings_zero`). The deciding `audit_stamped`, `review_clean`, and `no_bugs` step also receives the generic `Summary token:` line; the deciding `findings_zero` audit step receives no generic `Summary token:` line.
- A `status_is(...)` repeat still emits no generic line.
- `make test-packages PKG=macro-loop` and `bun run typecheck` in `harness-plugins/opencode_v2/macro-loop` pass.
