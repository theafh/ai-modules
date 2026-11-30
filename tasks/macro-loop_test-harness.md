---
description: "macro-loop test harness: deterministic bun tests for the parser, state machine, resume, error policy, inbox, and CLI over fixture run directories and a fake child, plus one optional live eval."
scope: harness-plugins/opencode_v2
created: 2026-11-29T22:34:57Z
updated: 2026-11-29T22:34:57Z
status: open
reported-by: Andreas Hoffmann
---

# macro-loop test harness

## Goal

Deliver the test harness that proves the macro runtime's behaviour without a model: a fake child
that writes a mailbox return on cue, a fake clock, fixture run directories, and deterministic
`bun test` suites for the parser, the state machine, resume, the error policy, the inbox, and the
CLI. One optional live eval exercises a real subagent end to end. The harness is what lets the
runtime be changed safely and what lets `make plugin-test` gate the package.

## Context

The repo's testing rules live in the standing `TESTING.md` and the Harness plugin packages rules;
`make plugin-test` runs each package's `test` and `typecheck` scripts, so a new package must register
both in the workspace `harness-plugins/opencode_v2/package.json`. The built sibling package
`request-concurrency-queue` is the layout precedent; `smart-compacting` is a sibling task, not a
built package. This task is the single owner of every `test/*.test.ts` file: the runtime tasks
describe behaviours and this task writes the tests that prove them, so a sibling's acceptance names a
behaviour this suite covers rather than a test file the sibling writes. The behaviour under test
is specified by [the core runtime](macro-loop_core-runtime.md), [the macro language](macro-loop_language-and-parser.md),
[the error policy](macro-loop_error-policy-and-backoff.md), [the operator inbox](macro-loop_operator-inbox.md),
and [the control surface](macro-loop_control-cli.md). The harness drives the same fake child the
runtime's fresh-session driver talks to, so the driver is tested without spawning a model.

## Approach

### Fake child and fake clock

A fake child is a script that, given a step prompt and a run directory, writes
`mailbox/<step-id>.json` after a configurable delay or not at all (to simulate a lost child). A fake
clock lets backoff, bounds, and the AFK reminder be tested without real waiting. The runtime's child
spawn is injected behind one interface so the test substitutes the fake child.

### Fixtures

Under `harness-plugins/opencode_v2/macro-loop/test/fixtures/`: a fixture task tree for the
`tasks(...)` selector, a fixture git repo for the `git(...)` selector, and a pre-populated run
directory in each interesting state (dispatched, returned, failed, awaiting operator,
budget-exhausted). The canonical specs under `specs/` (owned by the canonical-specs task) are the
inputs the specs test loads.

### Suites

One `bun test` file per behaviour: `parser.test.ts`, `state-machine.test.ts`, `resume.test.ts`,
`error-policy.test.ts`, `inbox.test.ts`, `cli.test.ts`, `specs.test.ts`. Each test asserts a
behaviour a mutation would break, not that a function was called. One optional `live.eval.ts` drives
a real subagent and is skipped unless an environment flag enables it.

## Acceptance

- The workspace `package.json` registers the package's `test` and `typecheck` scripts so
  `make plugin-test` discovers them, and a test asserts the registration entries exist.
- The fake child and fake clock exist and are injected through one interface, so every deterministic
  suite runs with no model and no real waiting.
- `resume.test.ts` kills and restarts the runtime over a fixture run directory and asserts it
  resumes at the first non-terminal step with no duplicate dispatch.
- `error-policy.test.ts` covers one row per classifier table entry and fails against a classifier
  keyed on log level.
- `inbox.test.ts` parks, survives a restart unanswered, and resumes on a scoped answer.
- `cli.test.ts` proves `status`, `pause`, `stop`, `answer`, and `list` against a fixture run
  directory, and that the CLI never mutates `state.json` directly.
- `specs.test.ts` loads every `specs/*.macro` and asserts each parses to a non-empty AST.
- The optional live eval is skipped by default and, when enabled, drives one macro step through a
  real subagent and asserts the mailbox return advances the run.
