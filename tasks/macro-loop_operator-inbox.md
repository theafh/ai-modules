---
description: "macro-loop operator inbox: a question parks the run, writes a durable record, routes it to the operator's session, and resumes only on a recorded answer, so an AFK run waits instead of guessing."
scope: harness-plugins/opencode_v2
created: 2026-11-29T22:34:57Z
updated: 2026-11-30T15:10:00Z
status: implemented
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: true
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
[the core runtime](archive/macro-loop_core-runtime.md); the `ask` verb and its budget are declared by
[the macro language](macro-loop_language-and-parser.md); the `escalate` outcome of
[the error policy](macro-loop_error-policy-and-backoff.md) lands here; the `answer` and `resume`
verbs are [the control surface](macro-loop_control-cli.md).

## Approach

The inbox is a domain module at `harness-plugins/opencode_v2/macro-loop/src/inbox.ts`, kept apart from
the tick wiring so it tests as a data transform. It owns question-record creation, answer intake, and
the parked-step bookkeeping; the core runtime owns the tick, `state.json`, and the child dispatch.

### Step and question ids

The step id is the core runtime's step-instance key: the AST node id the language assigns in document
order (`s1`, `s2`, …) plus the execution frame the instance runs in. A node that runs once at top
level keeps its bare node id (`s4`); a node inside a `foreach` appends its work item's ordinal
(`s4@t3`), a node inside a `repeat` appends its round (`s4@r2`), and nesting joins the frames in
order (`s4@t3.r2`). Each work item and each round mints a distinct step id, so a repeated round is a
new instance rather than a reused node.

The question id is that step id. A question writes `inbox/<step-id>.question.json`, and its answer
writes `inbox/<step-id>.answer.json`. Because a later round carries a new step id, its question lands
at a new path and starts unanswered instead of inheriting an earlier round's answer. The language
task owns the AST node `id` (`### Canonical AST`); the core runtime owns the frame suffix in its
step-instance key.

### Producers

The question-record producers are:

| Producer | Trigger | Record content |
| --- | --- | --- |
| `ask` step | the run reaches a language `ask` node | `question` is the node's text; `context` is the work item and the preceding step's summary |
| Child return | a mailbox return carries `question` | the return's `question` object supplies the record |
| Error policy `escalate` | a step whose `on_error` is `escalate` fails, for example a permission denial on a protected file | `question` is the decision text, `context` is the failure summary |

Each producer writes the question file and sets `run.status` to `awaiting_operator` in `state.json`,
so an `escalate` outcome parks the run instead of stalling it. The error policy task owns the
`escalate` outcome; this task owns the record that outcome writes.

### Question record

`inbox/<step-id>.question.json` carries `{id, step, question, options?, default?, context, created}`.

`options` and `default` come from the child mailbox return's `question` object; the core runtime owns
that object's shape (`{text, options?, default?, context?}`) as part of the mailbox return contract,
and this module consumes it into the record. A language `ask` node supplies `text` only, so an
`ask`-produced record carries `question` with no `options` or `default`. `context` is the minimal
evidence the operator needs to decide, never the child's whole transcript.

### Question-return status

Question detection runs before status verification. A child that asks writes `status: "ok"` with
`question` set, and the runtime parks the step on the presence of `question` before it maps `ok` to
`verified`, so a question return never becomes `done` and the run never advances past it unanswered.
The core-runtime edit belongs in `### Step state machine`: beside the existing `verified` and `failed`
mapping, a return carrying `question` parks the step before its `status` is read.

### Routing

The tick routes the question by prompting the session that created the run. `startRun(specPath, repo,
agent, originSessionID)` records the originating session id — the CLI caller's `OPENCODE_SESSION_ID`,
passed in the `run` RPC input — in `state.json` as `origin.sessionID`; recording that id is the
core-runtime edit this route needs. On a park, the tick calls `ctx.session.prompt({ sessionID: origin.sessionID,
text })` with the question and its `options`/`default`, so the operator sees it in the session that
started the run.

The durable `inbox/<step-id>.question.json` is the fallback. When `origin.sessionID` is null or the
originating session is gone and
the prompt rejects because that session no longer exists, the tick logs the failed route and leaves
the question file as the record any later session or the control CLI reads. The installed plugin
`Context` carries `session`, `rpc`, `storage`, and no `automation` or `schedule` member, so prompting
the recorded session is the live route and the inbox file is the durable one.

### Reminder

The language `budget` line declares `reminder_minutes` (default 30) in `### Grammar`, in its defaults
bullet, and in the AST `budget` object; that is the language edit. The core runtime's `startRun`
copies the parsed `budget.reminder_minutes` from `spec.json` into `state.json`'s run budget; that is
the core-runtime edit. The inbox reads the interval from `state.json` and re-routes an unanswered
question every interval, measured from the record's `created`, through the same `ctx.session.prompt`
route and a fresh `log.jsonl` reminder record, so an AFK operator is not silently blocked. The run
stays `awaiting_operator` across reminders.

### Parked step and resume

A parked step enters a `parked` state in its `state.json` step record (the step state machine gains
`parked` beside `pending … done`), and `run.status` becomes `awaiting_operator`.

On answer, the runtime marks the step record `answered: true`, appends one answer record to
`log.jsonl`, sets `run.status` back to `running`, and re-dispatches that same step once with the
answer appended to its brief as an operator-answer block. The fresh child reads the question and the
answer together, so the step continues with the decision in hand and does not ask again. That single
re-dispatch is the parked step's resume transition.

### Answer intake

An answer arrives as `inbox/<step-id>.answer.json` with `{id, answer, by, at}` or through
`macro answer <run> <step> "<answer>"`, which writes the same file. The tick accepts an answer only
when its `id` equals the parked step id; an answer for any other id is rejected with a `log.jsonl`
record and the run stays `awaiting_operator`.

A consumed answer stays at its path as the durable record; `answered: true` in the step record marks
it consumed, so a repeated tick over the same files appends no second answer record and dispatches no
second child.

### Control CLI interaction

`macro resume` on an `awaiting_operator` run refuses until an answer is recorded: it exits non-zero
with the open question id and points the operator at `macro answer`. That is the control-cli task's
edit to its `resume` command row and its Acceptance, because the CLI reaches resume through the plugin
RPC and the runtime's resume path checks `run.status` before re-registering the run.

### Hold, never guess

An unanswered question holds the run: no writer step dispatches, and the runtime holds the parked step
until an answer arrives. A `default` recorded on the question reaches the operator as a labelled
suggestion in the routed prompt and in the inbox record, and the run stays parked until the operator
answers. This mirrors the task family's rule that a surfaced decision waits for the user's explicit
answer.

### Test ownership

This task writes no `test/*.test.ts` file; [the test harness](macro-loop_test-harness.md) is the single
owner of every `test/*.test.ts` file and proves the inbox behaviours in `inbox.test.ts` (the control
`resume`-refusal behaviour is proven in `cli.test.ts`). That suite
covers the park, an unanswered restart, and a scoped answer; the harness is extended to
cover the AFK restart, the no-guess/default-shown hold, the child-question precedence, the `escalate`
producer, the parked-step resume, and the repeated-tick idempotency this task's Acceptance names.

## Acceptance

Each item names a behaviour the harness suite proves.

- A park test drives a macro to an `ask` step and asserts `run.status` is `awaiting_operator`,
  `inbox/<step-id>.question.json` exists under the step-instance id, the step record is `parked`, and
  no later step dispatches. It asserts the record carries `id`/`step`, `question` equal to the `ask`
  node's text, `context`, and `created`, and that an `ask`-produced record omits `options` and
  `default`.
- An AFK test leaves the question unanswered across a simulated restart and asserts the run is still
  `awaiting_operator`, the question file is unchanged, and the restarted tick creates no child and
  prompts no session.
- A reminder test sets `reminder_minutes` in the spec `budget` line, advances the fake clock past the
  interval, and asserts `state.json` carries the configured value, the question is re-routed through
  the recorded originating session, and the run stays `awaiting_operator`.
- A resume test records a matching answer and asserts the next tick marks the step `answered`, appends
  one answer record, sets `running`, and re-dispatches that step once with the answer appended to the
  brief, so the fake child's prompt carries the answer and the step does not re-ask.
- A repeated-tick test runs the tick twice over the same consumed answer and asserts the second tick
  appends no second answer record, dispatches no second child, and leaves the step record and
  `run.status` unchanged, with the answer file still on disk.
- A scoping test records an answer for a stale step id from an earlier round and asserts the runtime
  rejects it, logs the rejection, and keeps the run parked; the later round's question lands at its
  own path and starts unanswered.
- A no-guess test presents a question carrying a `default` and asserts the default appears in the
  routed prompt and the inbox record, the run stays `awaiting_operator` across the reminder interval,
  and the step's brief never receives the default as its answer.
- A child-question test has a step's child return `status: "ok"` with `question` set and asserts the
  runtime parks the step at the question check instead of marking it `verified`, then resumes through
  the same inbox flow; the record carries the child's `question` text, `context`, and any `options`
  and `default` the child supplied.
- An escalate test drives an `on_error escalate` step to a permission-denied failure and asserts an
  inbox record is written and the run parks at that step.
- A control test calls `macro resume` on an `awaiting_operator` run and asserts it refuses with the
  open question id and leaves `state.json` unchanged; after `macro answer` records the answer, the
  next tick proceeds.
