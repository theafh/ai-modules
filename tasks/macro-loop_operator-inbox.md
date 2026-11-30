---
description: "macro-loop operator inbox: an ask step parks the run, writes a durable question, routes it to the operator's session, and resumes only on a recorded answer, so an AFK run waits instead of guessing."
scope: harness-plugins/opencode_v2
created: 2026-11-29T22:34:57Z
updated: 2026-11-29T22:34:57Z
status: open
reported-by: Andreas Hoffmann
---

# macro-loop operator inbox and question routing

## Goal

Deliver the operator-question path of `macro-loop`: when a macro step needs a decision the operator
reserved for themselves (the operator's own phrase is "tasks that dont nead an decision from me"),
the run parks, records the question in a durable inbox, routes it to the operator, and resumes only
when an answer is recorded. This is the piece that lets an unattended run survive an operator who is
away for hours, instead of stalling inside one session or guessing a decision.

## Context

An operator question does park and resume inside one session: the store shows a question at 17:37
answered at 20:18, 2 h 41 min later, and the loop continued. The gap is that the park lives in that
session's transcript, so when the session ends, compacts, or is replaced, the question and its answer
are gone. The operator runs long AFK loops ("im AFK for the next hours try to finish as much tasks as
possible in the meantime ... if a task could not made ready try the next one"), so the question must
survive the session that asked it. The runtime that owns the run directory and the tick is
[the core runtime](macro-loop_core-runtime.md); the `ask` verb and its budget are declared by
[the macro language](macro-loop_language-and-parser.md); the `escalate` outcome of
[the error policy](macro-loop_error-policy-and-backoff.md) lands here.

## Approach

### Question record

An `ask` step, or a child return carrying `question?`, writes
`inbox/<step-id>.question.json` with `{id, step, question, options?, default?, context, created}`
and sets `run.status` to `awaiting_operator` in `state.json`. The run stops dispatching new steps
but stays resumable. `context` is the minimal evidence the operator needs to decide, never the
child's whole transcript.

### Routing

Route the question two ways, so an answer is possible from any client: (a) the tick's automation
code action returns `send: { prompt }` to steer the creating session with the question, so the
operator sees it in the session that started the run; and (b) the inbox file is the durable record,
readable by any later session or the control CLI. A reminder re-routes an unanswered question every
`reminder_minutes` (default 30, read from `state.json` and overridable in the spec `budget` line) so
an AFK operator is not silently blocked.

### Answer and resume

An answer is recorded either as `inbox/<step-id>.answer.json` with `{id, answer, by, at}` or through
the control CLI (`macro answer <run> <step> "<answer>"`). On the next tick the runtime reads the
answer, appends it to `log.jsonl`, sets `run.status` back to `running`, and continues from the step
that asked. An answer is scoped to its question id and cannot answer a different one.

### Hold, never guess

An unanswered question holds the run: no writer step dispatches, and the runtime never falls back to
a default answer on its own. A `default` recorded on the question is a suggestion shown to the
operator, not a value the runtime applies while waiting. This mirrors the task family's rule that a
surfaced decision waits for the user's explicit answer.

## Acceptance

- A park test runs a macro to an `ask` step and asserts `run.status` becomes `awaiting_operator`,
  `inbox/<step-id>.question.json` exists, and no later step dispatches.
- An AFK test leaves the question unanswered across a simulated restart and asserts the run stays
  parked and resumable with no session holding it open.
- An answer test records an answer file and asserts the next tick resumes from the asking step,
  appends the answer to `log.jsonl`, and does not re-ask.
- A scoping test records an answer with the wrong id and asserts the runtime rejects it and keeps the
  run parked.
- A no-guess test leaves the question unanswered past the reminder interval and asserts the runtime
  re-routes a reminder and never applies the `default` value on its own.
- A child-question test has a step's child return `question?` and asserts the same inbox flow parks
  the run at that step.
