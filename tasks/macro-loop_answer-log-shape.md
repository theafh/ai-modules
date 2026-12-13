---
description: "Give the answer, park, and answer_rejected log events a consistent step field, drop the duplicate ids, and log an answered ask step's completion."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-13T17:25:31Z
updated: 2026-12-13T17:25:31Z
status: open
reported-by: Andreas Hoffmann
---

# Make the answer, park, and rejection log events name the step once

## Goal

Every operator-question log event names the step in one `step` field, carries no field that merely repeats that id, and records an answered `ask` step's completion, so `log.jsonl` reads consistently without adding answer or question text.

## Context

- The `answer` event logs `{ event: "answer", step: match.id, answer: answer.id }`. The `answer` field is the question id, and `AnswerRecord.id` is the step id (`src/inbox.ts`, the `AnswerRecord` doc comment), so it always equals `step`.
- The `park` event logs `{ event: "park", step: record.id, question: saved.id }`. `QuestionRecord.id` is the step id (`src/inbox.ts`, the `QuestionRecord` doc comment), so `question` always equals `step`.
- The `answer_rejected` event logs `{ event: "answer_rejected", answer: answer.id }`. The value is a step id, the field is named `answer`, and the event carries no `step` field. The rejected set (`state.rejectedAnswers`) dedupes by id and persists, and the live runs log each rejected id exactly once, so the defect is the field shape, not a repeated line.
- An answered `ask` step sets `match.status = "done"` in `consumeAnswers` with no `appendLog`. The only per-step `done` event is written in `settleAll` under `record.owedAction === "reset"`, which the `ask` branch never sets, so an answered `ask` step's log ends at `answer` with no completion line. The `settleAs` terminal branches in the same block have the same gap.
- The log contract (`tasks/archive/macro-loop_core-runtime.md`, the sentence beginning `log.jsonl` — an append-only event log) keeps `log.jsonl` to identifiers, statuses, and counts, never prompt, answer, summary, or question text. This task keeps that rule.

## Approach

1. Drop the duplicate `answer` field from the `answer` event, because `step` already carries the id.
2. Drop the duplicate `question` field from the `park` event, for the same reason.
3. Rename the `answer_rejected` event's `answer` field to `step`, so all three events name the step the same way.
4. Append one `done` event for an answered `ask` step in the `ask` branch, and for a `settleAs` terminal branch, matching the `done` line the settle path writes. The `ask` branch sets the record terminal directly, so no second `done` line can follow.
5. Update `test/inbox.test.ts`'s `expect(answerEvents[0].answer).toBe("s1")` assertion to the new shape.
6. Keep every event free of answer and question text.

## Acceptance

1. An `answer` event carries `step` and no duplicate `answer` field.
2. A `park` event carries `step` and no duplicate `question` field.
3. An `answer_rejected` event carries `step` and no `answer` field.
4. An answered `ask` step logs exactly one `done` event, and a `settleAs` terminal branch does too.
5. `test/inbox.test.ts` passes with the updated assertion, and no event in a driven run carries answer or question text.
