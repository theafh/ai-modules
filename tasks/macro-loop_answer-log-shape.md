---
description: "Give the answer, park, and answer_rejected log events a consistent step field, drop the duplicate ids, and log an answered ask step's completion."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-13T17:25:31Z
updated: 2026-12-13T22:25:04Z
status: checked
reported-by: Andreas Hoffmann
---

# Make the answer, park, and rejection log events name the step once

## Goal

Every operator-question log event names the step in one `step` field, carries no field that merely repeats that id, and records an answered `ask` step's completion, so `log.jsonl` reads consistently without adding answer or question text.

## Context

- The `answer` event logs `{ event: "answer", step: match.id, answer: answer.id }`. Both values are the step id: `match.id` keys a step record, and `answer.id` is a question id that is also the step id — `QuestionRecord`'s `/** The step id, which is also the question id. */`, `makeQuestionRecord`'s `id: input.stepId`, `consumeAnswers`' `parked.find((record) => record.id === answer.id)`, and `answerMatches`' `answer.id === stepId` — so the `answer` field always equals `step`. The answer record's own `id` field and its doc comment stay as they are; only the event's `answer` field goes.
- The `park` event logs `{ event: "park", step: record.id, question: saved.id }`. `QuestionRecord.id` is the step id (`src/inbox.ts`, the `QuestionRecord` doc comment), so `question` always equals `step`.
- The `answer_rejected` event logs `{ event: "answer_rejected", answer: answer.id }`. The value is a step id, the field is named `answer`, and the event carries no `step` field. The rejected set (`state.rejectedAnswers`) dedupes by id and persists, and the live runs log each rejected id exactly once, so the defect is the field shape, not a repeated line.
- An answered `ask` step sets `match.status = "done"` in `consumeAnswers` with no `appendLog`. The only per-step `done` event is written in `settleAll` under `record.owedAction === "reset"`, which the `ask` branch never sets, so an answered `ask` step's log ends at `answer` with no completion line. The `settleAs` terminal branches in the same block have the same gap.
- The log contract (`tasks/archive/macro-loop_core-runtime.md`, the sentence beginning `log.jsonl` — an append-only event log) keeps `log.jsonl` to identifiers, statuses, and counts, never prompt, answer, summary, or question text. This task keeps that rule.

## Approach

1. Drop the duplicate `answer` field from the `answer` event, because `step` already carries the id.
2. Drop the duplicate `question` field from the `park` event, for the same reason.
3. Rename the `answer_rejected` event's `answer` field to `step`, so all three events name the step the same way.
4. Append one `done` event for an answered `ask` step in the `ask` branch, and for a `settleAs` terminal branch, matching the `done` line the settle path writes. The `ask` branch sets the record terminal directly, so no second `done` line can follow.
5. Update `test/inbox.test.ts` to prove each new shape: in the "an ask step parks, routes the question, and dispatches no child" test, read the `park` event and assert it carries `step: "s1"` and no `question` key; in the "a matching answer advances an ask step and logs the answer once" test, assert the `answer` event carries `step: "s1"` and no `answer` key and that exactly one `done` event carries `step: "s1"`; and in the "an answer with another id is rejected and the run stays parked" test, replace the `.some(…)` check with a read of the `answer_rejected` event asserting it carries `step: "s9"` and no `answer` key. In `test/resume.test.ts`'s "an outer repeat at maxRounds parks the deciding step when its policy escalates" test, after the answer tick, read the log and assert exactly one `done` event carries `step: "s4@r1.r1"`, so the `settleAs` branch's completion line has its own observing check.
6. Keep every event free of answer and question text.

## Acceptance

1. An `answer` event carries `step` and no duplicate `answer` field, proved by the ask-answer test's assertions that the event carries `step: "s1"` and no `answer` key.
2. A `park` event carries `step` and no duplicate `question` field, proved by the ask test's assertions that the event carries `step: "s1"` and no `question` key.
3. An `answer_rejected` event carries `step` and no `answer` field, proved by the rejection test's assertions that the event carries `step: "s9"` and no `answer` key.
4. An answered `ask` step logs exactly one `done` event, proved by the ask-answer test's count of `done` events for `step: "s1"`; a `settleAs` terminal branch does too, proved for the `settleAs === "done"` outcome by `test/resume.test.ts`'s "an outer repeat at maxRounds parks the deciding step when its policy escalates" test asserting exactly one `done` event for `step: "s4@r1.r1"`.
5. `test/inbox.test.ts` passes with the updated assertion, and no event in a driven run carries answer or question text.
6. Every `appendLog` call site in `src/tick.ts` that logs an operator-question event — the sites in `routeQuestion`, `park`, `consumeAnswers`, `routeReminders`, and the `recover_fresh` site in `handleDispatchError` — carries `step` and no second field repeating the step id, checked by enumerating those sites with `rg -n 'appendLog\(runDir, \{ event:' src/tick.ts` and reading each question-site payload.
