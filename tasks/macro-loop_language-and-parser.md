---
description: "macro-loop language: a small line-oriented macro DSL (selectors, steps, repeat-until, on_error, ask, budget) with a parser, validator, and canonical JSON AST that the runtime executes."
scope: harness-plugins/opencode_v2
created: 2026-11-29T22:34:57Z
updated: 2026-11-29T22:34:57Z
status: open
reported-by: Andreas Hoffmann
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
owned by [the canonical specs task](macro-loop_canonical-specs.md). The verbs map onto existing skill
contracts, chiefly [the autonomous implement loop](task-family_autonomous-implement-loop.md).

## Approach

### Grammar

One statement per line; `#` starts a comment. `foreach` and `repeat` open a block; `end` closes a
`foreach`, and `until <predicate>` closes a `repeat`. The statement set:

```text
macro <name>
budget iterations=<n> wallclock=<duration> tokens=<n> consecutive_errors=<n>
foreach <selector> [as <var>]
  step <verb> [<arg>...] [on_error <policy>]
  repeat [max_rounds=<n>] [on_unmet <policy>]
    step <verb> [<arg>...] [on_error <policy>]
  until <predicate>
  ask <quoted text>
  checkpoint
end
```

- `selector` picks the work set at run time: `tasks(status=open)`, `tasks(label=bugfix)`,
  `files(glob=...)`, `git(commits_ahead=main)`. The parser records the selector, never a frozen list.
- `verb` is one of the skill verbs `select check implement audit fix review commit push finish`, or
  `custom <skill-name>` for any other skill. Each verb names the skill it drives and the return
  contract it expects.
- `repeat ... until <predicate>` runs its body again until the predicate holds after a round. This is
  the construct that expresses the dominant loop: `repeat { implement; audit } until audit_stamped`.
  `max_rounds` (default 3) bounds the rounds; when the predicate never holds by the last round, the
  `on_unmet` policy (default `stop`) applies.
- `predicate` is a named test the runtime evaluates on a step's return: `audit_stamped`,
  `status_is(ready)`, `findings_zero`, `review_clean`, `no_bugs`. Unknown predicates are rejected.
- `policy` is `stop`, `skip`, `retry(<n>)`, or `escalate`, resolved by the error policy task.
- `budget` fields are all optional; an omitted field takes a default (iterations 200, wallclock 8h,
  tokens unbounded, consecutive_errors 3).
- `ask` pauses the run for an operator answer (the inbox task).

### Canonical AST

The parser emits one JSON object stored as `spec.json`: `{name, budget, body:[...]}`, where each
node is `{kind:"foreach"|"repeat"|"step"|"ask"|"checkpoint", ...}`. A `foreach` node holds
`selector`, `var`, and `body`; a `repeat` node holds `until`, `max_rounds`, `on_unmet`, and `body`;
a `step` node holds `verb`, `skill`, `args`, and `on_error`. A `render` function serializes the AST
back to canonical source, so the parser and renderer are inverses. The AST is the only form the
runtime reads; the source text is kept for display and hashed for change detection.

### Validation

Reject, with a line-numbered error and a non-zero exit, before any run starts: an unknown verb, an
unknown predicate or policy, an unbalanced `foreach`/`repeat`/`until`, a `step` outside any block
when it references the loop variable, a `budget` with a non-positive value, and a spec with no
`step`. A valid spec produces a deterministic AST so the same source always yields the same
`spec.json`.

### Example

The operator's stacked loop compiles to:

```text
macro stacked-task-loop
budget iterations=200 wallclock=10h consecutive_errors=3
foreach tasks(status=open) as task
  step select on_error retry(2)
  repeat max_rounds=3 on_unmet stop
    step implement on_error retry(2)
    step audit on_error retry(2)
  until audit_stamped
  step commit on_error stop
  step finish on_error skip
  repeat max_rounds=5 on_unmet stop
    step review on_error retry(1)
  until review_clean
  step push on_error stop
end
```

## Acceptance

- The parser is a pure function from source text to the canonical AST; a test parses the example
  above and asserts the `foreach`, `repeat`, and `step` nodes, the selector, and the `until`,
  `max_rounds`, and `on_error` values.
- The parser is deterministic: parsing the same source twice yields byte-identical `spec.json`.
- A `repeat` test asserts `repeat { implement; audit } until audit_stamped` runs implement then audit
  and repeats until the predicate holds, and that an unmet predicate after `max_rounds` applies
  `on_unmet`.
- A validation test rejects each of: an unknown verb, an unknown predicate, an unknown policy, an
  unbalanced `foreach`/`repeat`, and a spec with no step, each with a line-numbered message and a
  non-zero exit.
- A selector test asserts a selector is stored as a selector, not expanded to a frozen file list, so
  adding a task file between parse and run changes the work set.
- A round-trip test renders the AST back to canonical source with `render` and re-parses it to an
  equal AST.
- The parser handles the operator's four loop shapes (stacked, AFK, single-task, git-review) as valid
  ASTs.
