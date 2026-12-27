---
description: "Emit macro-loop's generic Summary token hint only for the repeat step whose verb the predicate reads, not for every step in a prose-token repeat."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-27T22:03:33Z
updated: 2026-12-27T22:03:33Z
status: open
reported-by: "Andreas Hoffmann"
---

# Scope the Summary token hint to the deciding repeat step

## Goal

`renderPrompt` in `harness-plugins/opencode_v2/macro-loop/src/prompt.ts` emits the generic "Summary token" line only when `predicateSummaryHint` applies to the step's verb, so non-deciding steps inside an `audit_stamped`, `findings_zero`, `review_clean`, or `no_bugs` repeat no longer receive a misleading summary rule.

## Context

- `renderPrompt` calls `predicateSummaryHint(instance, state, instance.roundEndIndex)` and, when it returns null, still emits the generic line for any instance with `instance.repeat !== null` whose `until` is one of `audit_stamped`, `findings_zero`, `review_clean`, or `no_bugs`.
- Run `run-20261220224439-6e8721` gave the line to commit step `s9@t1.r1` inside repeat `s7` with `until: review_clean`, although the repeat predicate reads only the review return. A sweep found the same in runs `07f697`, `fde32a`, `143cf3`, and `40fcce`.
- `predicateSummaryHint` in `src/prompt.ts` already maps the predicate to the step that decides it.

## Approach

1. Gate the generic "Summary token" line on the step's verb being the one `predicateSummaryHint` (or the predicate's deciding verb) applies to, instead of emitting it for every step in the repeat.
2. Keep the deciding review/audit step's hint intact and keep `status_is(...)` repeats unchanged (they emit no generic line).
3. Add prompt tests asserting a commit step in a `review_clean` repeat has no Summary token line while the review step does, plus coverage for an audit predicate.

## Acceptance

- A non-deciding step in a repeat with a prose-token `until` receives no "Summary token" line; the deciding review or audit step still receives it.
- A `status_is(...)` repeat still emits no generic line.
- `make test-packages PKG=macro-loop` and `bun run typecheck` in `harness-plugins/opencode_v2/macro-loop` pass.
