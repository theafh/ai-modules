---
description: "macro-loop canonical specs: ship the operator's real loops (stacked backlog, single-task implement/audit, git review, AFK skip-and-continue) as validated .macro files mapping onto the existing skills."
scope: harness-plugins/opencode_v2
created: 2026-11-29T22:34:57Z
updated: 2026-12-01T05:45:24Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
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
loop is: "for all tasks that dont nead an decision from me --> run a loop from task select ... then
task implement the top task (as sub agent) then git commit, then run task audit skill as subagent,
do implement and audit eacha ssub agents in a loop until thask is redy, then finish task git commit
again, run git auto review then git commit and pus, on any error you stop this loop, if a task is
not redy run task auto check loop also, iterate over all task files until you must stop on an error
you could not solve alone". The single-task loop is: "Implement and audit tasks/<x>.md in sub-agents
until one audit stamps the task audited". The git loop is: "run a git auto review loop ... commit
and push after every round ... until no bugs and issues remain". The AFK loop adds "try to solve
issues on your own ... if a task could not made ready try the next one".

Those quotes illustrate the loops; `## Approach` is the single statement of each spec's step order,
policies, and exit predicate.

The language is [the macro language](macro-loop_language-and-parser.md); the runtime is
[the core runtime](macro-loop_core-runtime.md); `macro run --dry-run` is
[the control surface](macro-loop_control-cli.md); the specs' proofs are
[the test harness](macro-loop_test-harness.md); `on_error` is defined by
[the error and retry policy](macro-loop_error-policy-and-backoff.md) and `on_unmet` by
[the macro language](macro-loop_language-and-parser.md)'s repeat bullet. The loop contracts the specs
drive are [the autonomous implement loop](../task-family_autonomous-implement-loop.md),
`git_auto_review`, `task_auto_check`, and `task_select`.

## Approach

Build order: the core-runtime task creates the `macro-loop` package, the language task adds the
parser and validator, the control CLI adds `macro run --dry-run`, then this task's specs land, and
the test-harness task adds `specs.test.ts` and its fixtures last, once the specs exist. The harness
task writes the test files and this task names the behaviours they prove; the harness task is
extended to cover the stacked node list, the AFK AST diff, the single-task and git-review node
lists, the per-step policy assertions, and the every-`foreach`-has-selector check that `## Acceptance`
below names.

Ship one file per loop under `harness-plugins/opencode_v2/macro-loop/specs/`, each a valid `.macro`.
This task also adds `specs/` to the package's `files` allowlist and a specs row to the package
`README.md`, coordinated with the core-runtime owner that creates both files.

- `stacked-task-loop.macro` — `foreach tasks(status=open)`: `step select on_error skip`; `step custom
  task_auto_check`; `repeat { implement; commit; audit } until audit_stamped`; `step finish`; `step
  commit`; `step review`; `step commit`; `step push`. The review is a single `review` step because
  `git_auto_review` runs its own review-and-fix loop; the standalone git-review spec below wraps it
  in a repeat.
- `single-task-implement-audit.macro` — a template whose selector is `foreach
  files(glob=tasks/<name>.md)`: `repeat { implement; audit } until audit_stamped`, then `step
  finish`. The operator edits the glob to the one target task before each run, and the file
  documents that edit point in a leading comment. The placeholder glob is the template's channel for
  its target, and this one file is exempt from the no-frozen-list rule as a template: it ships as a
  template the operator edits per run rather than a frozen run set.
- `git-review-loop.macro` — `repeat { review; commit; push } until review_clean` with `on_unmet
  stop`.
- `afk-backlog.macro` — the stacked loop with `on_error retry(2) skip` on the readiness step,
  `on_error skip` on the implement and audit steps, and `on_unmet skip` on the implement/audit
  repeat, so a task that cannot become ready, implement, or audit advances the run to the next work
  item; a `skip` abandons the rest of that item's steps, and the readiness step keeps its retries
  before it falls back to that skip.

`select` ranks the item the `foreach` yields, leaving the item's identity to the `foreach`; the
`foreach` iterates its selector's items in the order the selector yields them, and the selector
materializes once per run, so the AFK loop visits each work item once. The operator's "tasks that
don't need a decision" filter is an exclusion, not a ranking: the core runtime's `select` step
prompt instructs the child to return `status: failed` with summary `needs_operator_decision` when the
item carries an unresolved decision, and the `select` step's `on_error skip` turns that into a skip,
so the runtime advances to the next work item without implementing a task that needs the operator.
Every spec that starts with `select` carries `on_error skip` on that step for this reason. The
implement/audit repeat exits on `audit_stamped` only.

A `commit` step is a successful no-op when the tree is clean, so a review round that changes nothing
does not fail the git-review loop's `commit` step before `until review_clean` can hold; the language
verb table owns that contract, the core runtime's `commit` prompt instruction delivers it, and the
harness proves the rendered prompt plus the loop reaching `until review_clean`.

Every spec names only the verb, and the parser and runtime supply the rest: the parser's verb table
maps each verb to its skill and the runtime renders the fixed return contract (the language task's
`### Grammar` and `### Canonical AST`; the core runtime's "a fixed return contract").

Per-step policies:

| Step (stacked, in order) | `on_error` | `on_unmet` |
| --- | --- | --- |
| `select` | `skip` | — |
| `custom task_auto_check` | `retry(2)` | — |
| `implement` | `retry(2)` | — |
| `commit` | `stop` | — |
| `audit` | `retry(2)` | — |
| `repeat … until audit_stamped` (`max_rounds=3`) | — | `stop` |
| `finish` | `skip` | — |
| `commit` | `stop` | — |
| `review` | `retry(1)` | — |
| `commit` | `stop` | — |
| `push` | `stop` | — |

`afk-backlog.macro` carries the same rows with exactly four changes: `implement` and `audit` are
`skip`, the readiness step is `retry(2) skip` (retry twice, then skip the item), and the
implement/audit repeat is `on_unmet skip`.

| Step (single-task, in order) | `on_error` | `on_unmet` |
| --- | --- | --- |
| `implement` | `retry(2)` | — |
| `audit` | `retry(2)` | — |
| `repeat … until audit_stamped` (`max_rounds=3`) | — | `stop` |
| `finish` | `skip` | — |

| Step (git-review, in order) | `on_error` | `on_unmet` |
| --- | --- | --- |
| `review` | `retry(1)` | — |
| `commit` | `stop` | — |
| `push` | `stop` | — |
| `repeat … until review_clean` (`max_rounds=5`) | — | `stop` |

**Out of scope:** the validation machinery the specs are checked by — the language parser and
validator, the control CLI's `macro run --dry-run`, and the test harness's `specs.test.ts`. Those
three tasks own it; this task ships the spec files and names the behaviours that prove them.

## Acceptance

- The harness's `specs.test.ts` loads every `specs/*.macro` file and asserts each parses to a
  non-empty AST.
- `macro run --dry-run --agent NAME` on each spec parses and validates the spec, resolves each
  selector against the harness's fixture task tree, prints the resolved plan, and creates no run
  directory, proven by `cli.test.ts`; the single-task template is run with its glob edited to a
  fixture task. The same suite proves `run --dry-run` exits non-zero on a spec the language parser
  rejects.
- `specs.test.ts` asserts the stacked spec's node list in order: a `foreach` carrying the
  `tasks(status=open)` selector; `select`; `custom task_auto_check` with skill `task_auto_check`; a
  `repeat` whose body is `implement`, `commit`, `audit` with `until audit_stamped`; `finish`;
  `commit`; `review`; `commit`; `push`. The same
  assertion checks each step's `on_error` and each repeat's `on_unmet` against the policy table.
- `specs.test.ts` asserts the single-task spec's node list: one `foreach` carrying the
  `files(glob=tasks/<name>.md)` selector, one `repeat` whose body is `implement` and `audit` with
  `until audit_stamped`, then `finish`; it checks each step's `on_error` (`implement` and `audit`
  `retry(2)`, `finish` `skip`) and the repeat's `on_unmet stop` against the policy table.
- `specs.test.ts` asserts the git-review spec's node list: one `repeat` whose body is `review`,
  `commit`, `push` with `until review_clean` and `on_unmet stop`; it checks each step's `on_error`
  (`review` `retry(1)`, `commit` and `push` `stop`) against the policy table.
- `specs.test.ts` asserts `afk-backlog.macro` differs from `stacked-task-loop.macro` only in
  `on_error skip` on the `implement` and `audit` steps and `on_unmet skip` on the implement/audit
  repeat, proven by an AST diff of the two bodies with the macro `name` field excluded.
- `specs.test.ts` asserts every `foreach` node in every spec carries a selector.
- A harness test proves the `select` exclusion: the rendered `select` prompt carries the
  `needs_operator_decision` instruction, and a fixture task carrying an unresolved decision makes
  the `select` step return `status: failed` with summary `needs_operator_decision`, so the step's
  `on_error skip` advances past it without implementing that task.
- A harness test proves the `commit` no-op: the rendered `commit` prompt carries the "nothing to
  commit" instruction, a `commit` step over a clean working tree returns `status: ok`, and the
  git-review loop reaches `until review_clean` instead of stopping on a failed commit.
- The package publishes the specs: the `macro-loop` `package.json` `files` entry includes
  `specs/*.macro`, so a packed file set contains every spec, and the package `README.md` carries a
  specs row; proven by listing the packed file set and reading the README row.
