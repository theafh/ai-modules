---
description: "macro-loop language: a small line-oriented macro DSL (selectors, steps, repeat-until, on_error, ask, budget) with a parser, validator, and canonical JSON AST that the runtime executes."
scope: harness-plugins/opencode_v2
created: 2026-11-29T22:34:57Z
updated: 2026-12-01T05:45:24Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: true
---

# macro-loop language and parser

## Goal

Deliver the macro language of `macro-loop`: a small, line-oriented DSL that expresses the operator's
loops declaratively, a parser that turns it into the canonical JSON AST the runtime executes, and a
validator that rejects an unknown verb, an unbalanced block, or a missing selector before any child
session is spawned. The language is deliberately small: it captures the operator's real loops,
including the dominant "implement then audit, repeat until the audit stamps" cycle, not a general
programming language.

## Context

The language is derived from the prompts the operator actually wrote, not invented. The dominant
prompt is: "for all tasks that dont nead an decision from me --> run a loop from task select of
tasks that are bugifxes (in a sub agent) then task implement the top task (as sub agent) then git
commit, then run task audit skill as subagent, do implement and audit eacha ssub agents in a loop
until thask is redy, then finish task git commit again, run git auto review then git commit and
pus, on any error you stop this loop, if a task is not redy run task auto check loop also, iterate
over all task files until you must stop on an error you could not solve alone and from context or if
the backlocg is done." The variants add an AFK form ("im AFK for the next hours try to finish as much
tasks as possible in the meantime ... if a task could not made ready try the next one"), a
single-task form ("Implement and audit tasks/<x>.md in sub-agents until one audit stamps the task
audited"), and git forms ("run a git auto review loop ... until no bugs and issues remain").

The runtime that executes the AST is [the core runtime](macro-loop_core-runtime.md); the error
policy tokens this language names are defined by [the error and retry policy](macro-loop_error-policy-and-backoff.md);
the `ask` verb is defined by [the operator inbox](macro-loop_operator-inbox.md); the shipped specs are
owned by [the canonical specs task](macro-loop_canonical-specs.md). The verbs map onto shipped
skills: `select` → `task_select`, `check` → `task_check`, `implement` → `task_implement`, `audit` →
`task_audit`, `fix` → `task_fix`, `finish` → `task_finish`, `review` → `git_auto_review`, and
`commit` → `git_commit`; `push` runs `git push` directly. [The autonomous implement loop](../task-family_autonomous-implement-loop.md)
is the open task that describes the implement/audit cycle these verbs drive.

## Approach

The deterministic tests these behaviours need are owned by [the test harness](macro-loop_test-harness.md),
the single owner of every `test/*.test.ts` file: this task writes no test file, and each
`## Acceptance` item below names a behaviour the harness's `parser.test.ts` or `specs.test.ts`
proves.

### Package home and ownership

This task's code lives in `harness-plugins/opencode_v2/macro-loop/src/language/`: `ast.ts` (the AST
types), `parser.ts` (source to AST), `render.ts` (AST to canonical source), `validate.ts` (the
validation errors), and `selector.ts` (the selector parser, its `{kind, args}` form, and the resolver
that maps a selector to its ordered work set). [The core
runtime](macro-loop_core-runtime.md) creates the package scaffold, its `package.json`, the workspace
registration, and the `bun.lock` refresh; this task lands after that scaffold and edits no
`package.json` or workspace file. [The test harness](macro-loop_test-harness.md) owns
`test/parser.test.ts` and `test/specs.test.ts`.

### Grammar

One statement per line; `#` starts a comment. `foreach` and `repeat` open a block; `end` closes a
`foreach`, and `until <predicate>` closes a `repeat`. `foreach`, `repeat`, `ask`, `checkpoint`, and
`step` are all legal at top level, and blocks nest: a `foreach` or `repeat` body may hold further
`repeat`, `step`, `ask`, and `checkpoint` statements. The statement set:

```text
macro <name>
budget iterations=<n> wallclock=<duration> tokens=<n|unbounded> consecutive_errors=<n> reminder_minutes=<n>
foreach <selector> [as <var>]
  step <verb> [<arg>...] [on_error <policy>] [bound=<duration>]
  repeat [max_rounds=<n>] [on_unmet <policy>]
    step <verb> [<arg>...] [on_error <policy>] [bound=<duration>]
  until <predicate>
  ask <quoted text>
  checkpoint
end
```

- `selector` picks the work set at run time and the parser records it, never a frozen list. An
  omitted `on_error` defaults to `stop`, so an error the operator did not name a policy for halts
  the loop rather than advancing. The selectors and their resolution:
  - `tasks(status=<status>)` — task files whose frontmatter `status` equals the value.
  - `tasks(scope=<prefix>)` — task files whose frontmatter `scope` starts with the prefix.
  - `tasks(name=<stem>)` — task files whose filename stem equals the value.
  - `tasks(path=<glob>)` — task files whose repo-relative path matches the glob.
  - `tasks(match=<text>)` — task files whose `description` frontmatter or filename stem contains the
    text, case-insensitive; this carries the operator's "bugfix" intent.
  - `files(glob=<glob>)` — repo-relative paths matching the glob.
  - `git(ahead_of=<ref>)` — commits reachable from HEAD but not from `<ref>`.

  The `selector.ts` resolver maps a selector to its ordered work set at run time, against task
  frontmatter, files, and git; the core runtime's `startRun` calls that resolver once per `foreach`
  selector and materializes the result, and the control CLI's `run --dry-run` prints the resolved
  plan. The order is fixed: `tasks(...)` and `files(...)` sort by ascending repo-relative path, and
  `git(ahead_of=)` follows `git rev-list` order.
- `verb` is one of `select check implement audit fix review commit push finish`, or `custom
  <skill-name>`. The step node's `skill` field carries the skill name: `select`→`task_select`,
  `check`→`task_check`, `implement`→`task_implement`, `audit`→`task_audit`, `fix`→`task_fix`,
  `finish`→`task_finish`, `review`→`git_auto_review`, `commit`→`git_commit`; `push` carries
  `skill: null` and runs `git push`; `custom <skill-name>` consumes the next token as `skill` and
  leaves the remaining tokens for `args`. A `commit` step is a successful no-op when the working
  tree is clean, returning `status: ok`, so a commit step never fails a loop for having nothing to
  commit. Every step's return
  contract is the runtime's mailbox `{step, session, status, summary, artifacts, question?, tokens?}` with `status` in
  `ok|failed`, and the `until` predicate is evaluated on that return.
- A `step` is legal at top level or inside a block. A top-level step runs once; a step inside
  `foreach` runs once per work item and that item is its implicit work item. `$<var>` in an argument
  resolves to the current item's identifier, and a `$<var>` outside the `foreach` that declares
  `<var>` is rejected.
- `repeat ... until <predicate>` runs its body again until the predicate holds after a round. This is
  the construct that expresses the dominant loop: `repeat { implement; audit } until audit_stamped`.
  `max_rounds` (default 3) bounds the rounds; when the predicate never holds by the last round, the
  `on_unmet` policy (default `stop`) applies.
- `predicate` is a named test the runtime evaluates on a step's return: `audit_stamped`,
  `status_is(ready)`, `findings_zero`, `review_clean`, `no_bugs`. Unknown predicates are rejected.
  A predicate reads the return of the step whose verb it tests — `audit_stamped` and `findings_zero`
  read the `audit` step, `review_clean` and `no_bugs` read the `review` step, and `status_is(...)`
  reads the step whose return last carried the status — so a multi-step repeat such as
  `repeat { review; commit; push } until review_clean` tests the `review` return, not the `push`
  return. A predicate that names no step reads the round's last step return.
- `policy` is `stop`, `skip`, `retry(<n>)`, or `escalate`; a `retry(<n>)` cap may name the
  fallback that applies once the cap is spent (`retry(2) skip`), resolved by the error policy
  task.
- `budget` fields are all optional; an omitted field takes a default (iterations 200, wallclock 8h,
  tokens unbounded, consecutive_errors 3, reminder_minutes 30).
- `wallclock` and a step's `bound` are durations: one or more `<integer><unit>` segments summed, with
  units `s`, `m`, `h`, and `d` (`30m`, `90s`, `1h30m`, `10h`), and no decimals. `tokens=unbounded`
  (or an omitted `tokens`) parses to `null` in `spec.json`; any other token value is a positive
  integer.
- `ask` pauses the run for an operator answer (the inbox task).
- `checkpoint` dispatches no child and marks the point where the runtime writes a wind-down
  checkpoint.

### Canonical AST

The parser is a pure function from source text to `{ast, sourceHash}`: `ast` is
`{name, budget, body:[...]}`, and `sourceHash` is the hash of the source text. The parser writes no
file; [the runtime](macro-loop_core-runtime.md)'s `startRun` writes `spec.json` as
`{...ast, sourceHash}`. Every node carries an `id` assigned in document order (`s1`, `s2`, …). Node
shapes:

- `foreach` — `{kind:"foreach", id, selector, var, body}`; `var` is the `as <var>` name, or `task`
  when the clause is omitted.
- `repeat` — `{kind:"repeat", id, until, max_rounds, on_unmet, body}`.
- `step` — `{kind:"step", id, verb, skill, args, on_error, bound}`; an omitted `on_error` defaults
  to `stop`, and `bound` is a duration string that defaults to `30m`; the parser fills `bound: "30m"`
  when the node omits it, so the AST always carries a value.
- `ask` — `{kind:"ask", id, text}`; `text` is the quoted question.
- `checkpoint` — `{kind:"checkpoint", id}`.

`budget` is `{iterations, wallclock, tokens, consecutive_errors, reminder_minutes}`, each omitted
field defaulted. `selector` is stored as its parsed form `{kind:"tasks"|"files"|"git", args:{...}}`
and is never expanded to a work list. `args` is the step's argument list after the verb. The first
non-comment line is `macro <name>`; a spec without it is rejected. `render` serializes the AST back
to canonical source, so `render` then `parse` yields an equal AST. The AST is the only form the
runtime reads; the source text is kept for display and hashed for change detection.

### Validation

Reject, with a line-numbered `{line, message}` error object and no exit code, before any run starts:
an unknown verb, an unknown predicate or policy, an unbalanced `foreach`/`repeat`/`until`, a missing
selector on a `foreach`, a `$<var>` reference outside the `foreach` that declares `<var>`, a `budget`
with a non-positive value, and a spec with no `step`. The validator returns its errors; the control
CLI's `macro run` turns them into a non-zero exit (see [the control surface](macro-loop_control-cli.md)).
A valid spec produces a deterministic AST so the same source always yields the same AST JSON and
source hash.

### Example

A simplified stacked loop — the canonical file in [the specs task](macro-loop_canonical-specs.md)
carries the full `task_auto_check` step, the in-repeat `commit`, and the post-finish and post-review
commits — compiles to:

```text
macro stacked-task-loop
budget iterations=200 wallclock=10h consecutive_errors=3
foreach tasks(status=open) as task
  step select on_error skip
  repeat max_rounds=3 on_unmet stop
    step implement on_error retry(2)
    step audit on_error retry(2)
  until audit_stamped
  step finish on_error skip
  step commit on_error stop
  step review on_error retry(1)
  step push on_error stop
end
```

## Acceptance

- The harness's `parser.test.ts` asserts the parser is a pure function from source text to
  `{ast, sourceHash}`: parsing the example above yields the `foreach`, `repeat`, and `step` nodes,
  the selector, and the `until`, `max_rounds`, and `on_error` values. The same test parses a fixture
  with an `ask`, a `checkpoint`, a `1h30m` duration, and an omitted `budget` field, and asserts the
  `ask` `{kind, id, text}` and `checkpoint` `{kind, id}` shapes, the summed duration value, the
  defaulted budget fields (iterations, wallclock, tokens, consecutive_errors, and
  `reminder_minutes`), `tokens` as `null` when unbounded, the `bound` default of `30m`, and the
  `on_error` default of `stop`. A second fixture carries one step per verb plus a `custom
  <skill-name>` step and asserts every verb's `skill` mapping (`select`→`task_select`,
  `check`→`task_check`, `implement`→`task_implement`, `audit`→`task_audit`, `fix`→`task_fix`,
  `finish`→`task_finish`, `review`→`git_auto_review`, `commit`→`git_commit`, `push`→`skill: null`,
  and `custom <skill-name>`→that name), and asserts document-order ids on the block and step nodes,
  not only on `ask` and `checkpoint`.
- `parser.test.ts` asserts determinism: parsing the same source twice yields byte-identical AST JSON
  and an identical source hash, which the runtime writes as `spec.json`.
- `parser.test.ts` asserts `repeat { implement; audit } until audit_stamped` parses to a `repeat`
  node recording `until`, `max_rounds`, and `on_unmet`, with the two steps in its body, and that a
  top-level `repeat` (as in the git-review spec) parses at the top level; it also asserts that a
  multi-step repeat records its predicate name (`until: "review_clean"` on
  `repeat { review; commit; push }`). Which step's return the predicate reads, and the runtime
  execution of the repeat, are behaviours owned by [the core runtime](macro-loop_core-runtime.md)
  and proven by the harness suite.
- `parser.test.ts`'s validation suite rejects each of: an unknown verb, an unknown predicate, an
  unknown policy, an unbalanced `foreach`/`repeat`, a stray `until` with no open `repeat`, a missing
  selector on a `foreach`, a `$<var>` reference outside its declaring `foreach`, a `budget` with a
  non-positive value, and a spec with no step, each with a line-numbered `{line, message}` error; the
  control CLI's `macro run` exits non-zero on the same spec, proven by the CLI suite.
- `parser.test.ts` asserts a selector is stored as its `{kind, args}` object, not expanded to a
  frozen file list, and that `selector.ts`'s resolver turns every selector form into an ordered work
  set against a fixture task tree and a fixture git repo; the core runtime's `startRun` calling that
  resolver once is proven by the harness's work-set test.
- `parser.test.ts` asserts a round-trip: rendering the AST back to canonical source with `render` and
  re-parsing it yields an equal AST.
- `specs.test.ts` loads every loop shape in the canonical `specs/*.macro` files and asserts each
  parses to a valid AST.
