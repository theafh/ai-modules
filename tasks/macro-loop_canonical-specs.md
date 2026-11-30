---
description: "macro-loop canonical specs: ship the operator's real loops (stacked backlog, single-task implement/audit, git review, AFK skip-and-continue) as validated .macro files mapping onto the existing skills."
scope: harness-plugins/opencode_v2
created: 2026-11-29T22:34:57Z
updated: 2026-11-29T22:34:57Z
status: open
reported-by: Andreas Hoffmann
---

# macro-loop canonical specs for the operator's loops

## Goal

Deliver the operator's actual loops as first-class, validated macro spec files shipped with
`macro-loop`, so the language is proven against the loops it was designed for and the operator can
start a known-good run with one command instead of re-typing a prompt. Each spec maps its verbs onto
the existing skill contracts rather than reimplementing them. This task is the single owner of the
`specs/*.macro` files; the parser task and the test-harness task consume them.

## Context

The specs are transcriptions of prompts the operator already ran, not new designs. The stacked
loop is: "run a loop from task select ... then task implement the top task (as sub agent) then git
commit, then run task audit skill as subagent ... until thask is redy, then finish task git commit
again, run git auto review then git commit and pus, on any error you stop this loop, if a task is
not redy run task auto check loop also, iterate over all task files until you must stop on an error
you could not solve alone". The single-task loop is: "Implement and audit tasks/<x>.md in sub-agents
until one audit stamps the task audited". The git loop is: "run a git auto review loop ... commit and
push after every round ... until no bugs and issues remain". The AFK loop adds "try to solve issues
on your own ... if a task could not made ready try the next one".

The language is [the macro language](macro-loop_language-and-parser.md); the runtime is
[the core runtime](macro-loop_core-runtime.md); the loop contracts the specs drive are
[the autonomous implement loop](task-family_autonomous-implement-loop.md), `git_auto_review`, and
`task_auto_check`.

## Approach

Ship one file per loop under `harness-plugins/opencode_v2/macro-loop/specs/`, each a valid `.macro`:

- `stacked-task-loop.macro` — `foreach tasks(status=open)`: `step select`; `repeat { implement; audit }
  until audit_stamped`; `step commit`; `step finish`; `repeat { review } until review_clean`;
  `step push`. The irreversible steps use `on_error stop`; the repeat blocks use `on_unmet stop`.
- `single-task-implement-audit.macro` — one named task: `repeat { implement; audit } until
  audit_stamped`, then finish.
- `git-review-loop.macro` — `repeat { review; commit; push } until review_clean` with `on_unmet stop`.
- `afk-backlog.macro` — the stacked loop with `on_error skip` on the implement and audit steps, so a
  task that cannot become ready is skipped and the run continues to the next independent task. It is
  otherwise identical to `stacked-task-loop.macro`.

Each spec names the skill each verb drives and the return contract it expects, so the runtime renders
the right child prompt. A spec never freezes a file list: selectors pick the set at run time.

## Acceptance

- Each spec file under `harness-plugins/opencode_v2/macro-loop/specs/` parses to a valid AST under the
  language parser, proven by a test that loads every `specs/*.macro` file and asserts a non-empty body.
- `macro run --dry-run` on each spec validates its verbs against the known skill set and its selectors
  against a fixture repository, prints the resolved plan, creates no run directory, and fails on an
  unknown skill or selector.
- `stacked-task-loop.macro` carries a `select`, a `repeat` with `implement` and `audit`, a `commit`, a
  `finish`, a `repeat` with `review`, and a `push`, each mapped to its skill, proven by an AST
  assertion.
- `afk-backlog.macro` differs from `stacked-task-loop.macro` only in `on_error skip` on the implement
  and audit steps, proven by an AST diff.
- No spec embeds a frozen work list; each uses a selector, proven by an AST assertion that every
  `foreach` node carries a selector.
