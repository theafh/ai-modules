---
description: "Do not re-log consumed or terminal step answers as answer_rejected when another step is parked."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-22T10:31:20Z
status: open
reported-by: Andreas Hoffmann
---

# Stop logging consumed answers as rejected

## Goal

A consumed or terminal step's answer file is not re-logged as `answer_rejected` when another step is parked; an answer for an unknown or still-relevant id keeps its existing rejection line.

## Context

- `src/tick.ts` `consumeAnswers` filters to currently parked records and returns early only when none is parked; otherwise it iterates every durable `*.answer.json` in `inbox/`.
- An answer whose step is no longer parked falls into the `!match` branch and logs `answer_rejected` once per id via `state.rejectedAnswers`, with no check for a consumed or terminal step's answer.
- Answer files are never deleted, so the rejection fires on any tick where another step is parked; the dedupe bounds it to one log line per answer id.

## Approach

1. In `consumeAnswers`, skip an answer whose step is already answered, consumed, or terminal, leaving the answer file on disk, so it cannot reach the rejection branch.
2. Keep the rejection log for an answer id that matches no known step or an unanswerable record.
3. Add tests in `test/inbox.test.ts` covering a consumed answer beside a newly parked step and an unknown id.

## Acceptance

- A test consumes an answer for step A, parks step B, ticks, and asserts `log.jsonl` carries no `answer_rejected` for A's answer id.
- A test with an unknown answer id still logs `answer_rejected` once.
- The package tests and type check pass.
