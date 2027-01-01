# macro-loop

A durable, session-independent macro runner for OpenCode 2. The operator writes a
declarative `.macro` spec, starts it once, and the runtime keeps working through a
work list by driving **one fresh agent session per step** and, for a `command`
statement, running the shell directly, with its whole state on disk, so a run
survives a crash, a restart, a context-limit rejection, and a compaction without
losing its place. A restart re-adopts a stranded run only under
a supervision guard: `setup` re-adopts a stranded `running` run in supervise-only
mode, which processes a recorded return and advances a settled step but never
fails or re-dispatches a child the run carried when it was claimed, and
`macro resume` clears that mode as the operator's explicit takeover.

The package ships these surfaces:

- a server plugin that hosts the 30-second tick, the `macro` RPC surface, and the
  `/macro` slash command;
- a desktop window-bottom bar showing the active run count, each active run's id
  and repository, and a health state derived from registry liveness; it refreshes
  on the server's `events.changed` RPC event with a five-second poll as fallback,
  and its flyout lists every run's id, repository, position, heartbeat age,
  liveness, per-verb statistics, and recovery hint, so a stranded run is visible
  without running `macro status`;
- a `macro` CLI (`bin/macro.ts`) that starts and controls a run from any terminal;
- a `/macro` command that authors, runs, inspects, and controls macros from inside an
  OpenCode session, answering with the same text the CLI prints;
- the macro language (`src/language/`) that parses a spec into the AST the runtime
  executes.

## Install

The deployer copies this package into the OpenCode global plugin directory without
linking an executable, so put `macro` on `PATH` once:

```bash
cd harness-plugins/opencode_v2/macro-loop
bun link
```

## Commands

The `/macro` command mirrors the CLI for the run verbs and adds the authoring verbs.
A macro is a name or a path: a name resolves `<repo>/.opencode/macros/<name>.macro`
first, then `~/.config/opencode/macros/<name>.macro`, then the package's shipped
`specs/<name>.macro`, so a repo macro shadows a user macro and both shadow a shipped
one. A job-type macro lives once in the user store and runs anywhere; a macro that
belongs to one repository lives in that repository's `.opencode/macros/` and is
committed with it.

```text
/macro new <name> [--from <ref>] [--local] [--repo DIR]   scaffold a macro in the user store, or the repo store
/macro show <ref>                             print the macro source
/macro validate <ref> [--run <run>]           report parse errors, preflight frozen-work refusals, or "valid"
/macro specs                                  list repo, user, and shipped macros with their origin
/macro update <ref> <instruction>             ask the agent to edit that macro in this session
/macro describe <ref>                         report params, steps, description, origin, and shadowing
/macro search <term>                          match macros by name, description, or step verb
/macro delete <ref>                           delete a non-shipped, inactive macro in a store root
/macro rename <ref> <new-name>                rename a non-shipped, inactive macro in its store root

/macro run <ref> --agent NAME [--repo DIR] [--dry-run] [--param key=value ...]
/macro status [<run>] [--repo DIR]
/macro steps <run> [<step>] [--repo DIR]
/macro list [--repo DIR]
/macro resume <run> [--repo DIR]   resume a paused, stopped, or failed run (a stopped run with a parked step resumes into awaiting_operator), adopt an answered parked one, or adopt one left running by a restart
/macro pause <run> [--repo DIR]
/macro stop <run> [<step>] [--repo DIR]
/macro requeue <run> <step> [--repo DIR]
/macro budget <run> [--iterations N] [--wallclock D] [--tokens N|unbounded] [--consecutive-errors N] [--reminder-minutes N] [--repo DIR]
/macro message <run> <session> TEXT [--repo DIR]
/macro answer <run> <step> TEXT [--repo DIR]
/macro logs <run> [--repo DIR] [--tail N] [--step STEP] [--event EVENT]
/macro stats <run> [--repo DIR]
/macro registry [--repo-filter DIR] [--search TERM] [--status all|active|live|stalled|terminal] [--run <run>]
```

Run verbs answer inline with the CLI's text; `update` is the one authoring verb that
hands the edit to the agent, because a slash command cannot edit text interactively.
In-process `/macro answer` adopts a tracked answered parked run and requests the
debounced wake, while the CLI `macro answer` stays record-only.
`new` refuses a name outside `^[a-z0-9][a-z0-9-]*$`, an existing file, and a repo
target outside a git checkout; `--repo DIR` writes `<DIR>/.opencode/macros/<name>.macro`
and wins when `--local` is also given, while `--local` selects the server's own repo
tier. `update` refuses the read-only shipped tier. `validate` preflights the candidate
against every active run whose resolved `specPath` matches the macro, or against the
single run named by `--run <run>`, answering `valid` or one `frozen step <id> <verb>`
line per frozen step the edit would rewrite. `delete` and `rename` refuse a shipped
macro, an active run using the macro, and any path outside every store root.

The CLI keeps its terminal surface and exposes the authoring verbs over the same
handlers, printing text only and exiting 0 on success, 2 on a usage error, and 1 on a
refusal or unknown ref:

```text
macro new <name> [--from <ref>] [--local] [--repo DIR]
macro show <ref>
macro validate <ref> [--run <run>]
macro specs
macro update <ref> <instruction>
macro describe <ref>
macro search <term>
macro delete <ref>
macro rename <ref> <new-name>
macro run <spec> --agent NAME [--repo DIR] [--server URL] [--dry-run] [--param key=value ...]
macro status [<run>] [--repo DIR] [--json]
macro steps <run> [<step>] [--repo DIR]
macro list [--repo DIR] [--json]
macro resume <run> [--repo DIR] [--server URL]   resume a paused, stopped, or failed run (a stopped run with a parked step resumes into awaiting_operator), adopt an answered parked one, or adopt one left running by a restart
macro pause <run> [--repo DIR]
macro stop <run> [<step>] [--repo DIR]
macro requeue <run> <step> [--repo DIR]
macro budget <run> [--iterations N] [--wallclock D] [--tokens N|unbounded] [--consecutive-errors N] [--reminder-minutes N] [--repo DIR]
macro message <run> <session> TEXT [--repo DIR]
macro answer <run> <step> TEXT [--repo DIR]
macro logs <run> [--repo DIR] [--tail N] [--step STEP] [--event EVENT]
macro stats <run> [--repo DIR]
macro registry [--repo-filter DIR] [--search TERM] [--status all|active|live|stalled|terminal] [--run <run>] [--json]
```

`resume` accepts a paused run, a stopped one, or a failed one — a stopped run
whose record is still `parked` resumes into `awaiting_operator` for the answer,
while a stopped run with no parked record continues from its cursor, and a failed
run clears its terminal lane fold entries and the retained worktrees those entries
kept so the failed lanes retry — an `awaiting_operator` run whose
parked step carries a recorded answer no older than that step's current question,
and a `running` run left behind by a server that restarted. The answered-parked
path is the recovery for a run whose owner died while a question was open:
`macro answer` records the answer, and `macro resume` adopts the run and ticks it,
so the answer reaches every retry of the answered attempt until it settles; the
answered brief states that the answer settles the question and forbids re-asking
it. `setup` already
supervises a stranded run while `macro resume` clears that mode as the operator's
explicit takeover. A stopped run keeps its cursor, its finished steps, and its
history: a failed or abandoned step is re-dispatched
with a cleared retry counter, an unmet repeat is exited rather than re-run, a
`do` loop already at its `max_rounds` gets one more round before the cap
re-evaluates, and every enclosing repeat still decides its own round. Only the
consecutive-error streak is reset; a budget-paused run re-arms the whole budget
instead. A stopped run is otherwise inert: the ticker drops it, so it writes no
heartbeat and adopts no spec edit until `resume` takes ownership again. A resume
applies a pending spec edit before it re-exits the repeat that stopped the run, so
a widened `max_rounds` re-opens the rounds instead of the resume exiting them.

`requeue <run> <step>` is the step-scoped retry for a live or stopped run. It
accepts a record whose status is `dispatched`, `failed`, `abandoned`, or
`parked` and refuses every other status (`pending`, `returned`, `verified`,
`done`, `skipped`). The next tick resets that one record to `pending` through
`resetStoppedRecord`, clearing `retries` and `dispatchedAt`. A requeued parked
record removes its question and answer files, clears its `answered` flag, leaves
sibling parked records parked, and restores the run's recorded `preParkStatus`
only when no parked record remains, matching `consumeAnswers`. A requeued
dispatched, failed, or abandoned child is interrupted and follows the abandon
path, so the interrupted session lands in `state.abandonedSessions` without a
duplicate entry and is archived at the host; the tick then ends before `schedule`
so the record stays pending until the next tick re-dispatches it as a fresh
attempt. On a stopped or failed run, and on a `paused` or `awaiting_operator` run
this process does not track, requeue adopts the run as `resume` does, tracks its
directory, and ticks it so the written control is consumed on that tick; that
tick returns the run to `running` with `stopReason` and `stopDimension` cleared
(a budget pause resets `consumed` and `budgetOrigin` as `resume` does), resets
only the named record, and leaves every other failed or abandoned record as it
is. A tracked `paused` or `awaiting_operator` run's ticker consumes the control
on its next tick. Every other dispatched child
keeps running untouched, so a parallel-lane run is not interrupted run-wide the
way a `stop` followed by `resume` would interrupt it. No recovery path requires
editing `state.json` by hand.

`stop <run> <step>` narrows the stop to one dispatched record: it takes the same
per-step stop path the run-level stop applies (interrupt the child, abandon and
archive it, write its checkpoint, and mark the record `abandoned`) while
`state.run.status` stays `running` and every other record, including the lane
remainder, stays untouched. A step naming an unknown id or a record not currently
`dispatched` is refused with a `stop_ignored` log event naming the step and its
status, consuming the control without stopping anything. A `stop` with no step
keeps the run-level stop that abandons every dispatched record and sets the run
`stopped`.

`answer` validates an explicit answer against the stored question record: when
the question carries `options`, only an answer matching one of them is accepted,
and any other answer is refused with an actionable error naming the stored
options; when the question carries no `options`, free text is accepted. The
stored `default` stays a suggestion only and is never applied by `answer`; an
explicit answer naming the default goes through the same validation as any other
answer.

`budget <run> [--iterations N] [--wallclock D] [--tokens N|unbounded] [--consecutive-errors N] [--reminder-minutes N]`
queues a mid-run top-up as a `budget` control carrying a patch of `Budget`
fields. Each named field replaces the stored value absolutely while omitted
fields keep their current value; `params` and `agent` are immutable and any
top-up carrying either key, or any field outside `Budget`, is refused with an
actionable error naming the field. On the next tick `applyControl` copies the
named fields onto `state.budget` and calls `liftBudgetPause`, so a budget-paused
run resumes once the widened budget no longer excludes it; an untracked paused
run is adopted and ticked on the budget call so its control is consumed, while a
tracked paused run's ticker consumes it on the next tick. `state.run.paramValues`
and `state.run.childAgent` stay unchanged.

`message <run> <session> TEXT` sends an on-demand message to one named live child.
The service resolves the run and accepts only a session recorded on a `dispatched`
step or a pending fold-conflict or lane-fold resolver, the same target set
`findReturnTarget` accepts. It refuses an unknown session, a session recorded on a
step in any other status (`returned`, `verified`, `done`, `failed`, `skipped`,
`abandoned`, or `parked`) unless a pending resolver accepts it, and a session that
belongs to a different run, naming the owning run. It also refuses to overwrite a
control file that already holds a pending verb, naming that verb, so a message
never displaces a queued `pause`, `stop`, `resume`, `requeue`, or `budget`. On
success it writes a `message` control carrying the session and text; the next tick
re-validates the session against its own state with the same target set and sends
one prompt, logging `child_message` with the step and session. A prompt that throws
logs `child_message_failed` with the step and session and lets the tick continue,
and a target that is no longer live is refused with `child_message_ignored`.

### Tools

The plugin also registers agent-callable tools, so a user can ask in prose and the
agent answers by calling one. Each command-mirroring tool returns the same text the
`/macro` command produces for the same operation, apart from the run answer's
continuation sentence, which is split by audience: the command tells its terminal
reader to check with `macro status <run> --repo <dir>`, while the tool names the
`macro_status` tool and the run's repository, because the tool surface has no
`macro` executable to run. A failing tool returns its actionable message as
content instead of throwing. `macro_return` is the exception: it writes a macro
child's return and answers with its own confirmation or error text.

| Tool | Input | Answers |
| --- | --- | --- |
| `macro_help` | `{}` | Explain how a run works from the agent's side, render the macro language reference from the parser's exported constants, and list every CLI verb and macro tool. |
| `macro_specs` | `{}` | List repo, user, and shipped macros with their origin. |
| `macro_show` | `{ macro }` | Print a macro's source. |
| `macro_describe` | `{ macro }` | Describe a macro: its leading-comment description, parameters with defaults, one line per step naming the verb and its arguments, origin, and the origins of other stores that shadow it. |
| `macro_search` | `{ term }` | Search macros case-insensitively for a term contained in the name, leading-comment description, or any step's verb name, answering one `<origin> <name>` line per match. |
| `macro_create` | `{ name, from?, scope? }` | Scaffold a macro into the user store, or the repo store with `scope: "project"`. |
| `macro_validate` | `{ macro, run? }` | Validate a macro and preflight a hot-swap against active runs (or one named `run`): answers `valid`, each parse error as `line N: message`, or one `frozen step <id> <verb>` line per frozen step the candidate would rewrite. |
| `macro_delete` | `{ macro }` | Delete one macro inside a macro store root, refusing a shipped macro, a macro used by an active run, and any path outside every store. |
| `macro_rename` | `{ macro, name }` | Rename one macro inside its store root and rewrite its declared name, refusing a shipped macro, a macro used by an active run, and any path outside every store. |
| `macro_run` | `{ macro, agent, params?, repo?, dry_run? }` | Start a run and return its id; `agent` is one of the harness agent list (the host's configured agent ids), `params` supplies the macro's declared parameters, and `repo` starts the run in another checkout, resolving the macro against that repository's store. With `dry_run: true` it starts nothing and returns the previewed work set instead. |
| `macro_status` | `{ run?, repo?, json? }` | Report one run's snapshot, or the latest, with its position as `step N/M` for a linear run or `iteration K · step N/M` inside a `do` iteration or `repeat` round (where `N/M` is the position within that iteration or round's instance range), its `progress` counts of completed, skipped, and failed step records, current verb with elapsed and bound, bound work item or `none`, and last failure, the parked questions' text, options, default, and context, and up to three recent failed steps with their summary and bounded response class; `repo` widens the lookup to another checkout or worktree, and `json: true` returns the structured report the CLI's `status --json` prints. |
| `macro_steps` | `{ run, step?, repo? }` | Report one run's bounded per-step diagnosis, optionally narrowed to one `step`: status, attempts/retries, summary, capped findings, child session, and parked question payload; `repo` reads a run in another checkout. |
| `macro_registry` | `{ repo?, search?, status?, run?, json? }` | Answer what macro runs exist: list every run across every repository and worktree, live first, each labeled live, stalled, unregistered, or terminal; `repo` scopes the answer to one repository and its worktrees, a `repo` path, `search` term, or `run` id prints the detailed block for each match, and `status: "active"` narrows to non-terminal runs; `json: true` returns the structured report the CLI's `registry --json` prints. |
| `macro_logs` | `{ run, tail?, step?, event?, repo? }` | Return a run's raw log tail, optionally limited to the last `tail` lines; `step` and `event` filter the whole log before `tail` applies; `repo` reads a run in another checkout. |
| `macro_stats` | `{ run, repo? }` | Report each verb's step durations as count, p50, p95, and max in minutes, plus bound-overrun counts and censored overrun durations; `repo` reads a run in another checkout. |
| `macro_stop` | `{ run, step?, repo? }` | Write the stop control, optionally targeting one `step` id; the next tick applies it. A run-level stop abandons every dispatched record and stops the run, while a step-targeted stop abandons only that dispatched step and keeps the run `running`, refusing an unknown or non-dispatched step with `stop_ignored`; `repo` stops a run in another checkout. |
| `macro_pause` | `{ run, repo? }` | Pause a `running` run by writing the pause control the next tick applies; refuse every other status and name it, writing no control, and `repo` pauses a run in another checkout. |
| `macro_resume` | `{ run, repo? }` | Resume a paused, stopped, or failed run (a stopped run whose record is still parked resumes into `awaiting_operator` for the answer), adopt an answered parked `awaiting_operator` run, or adopt a `running` run left behind by a restart; `repo` resumes a run in another checkout. |
| `macro_requeue` | `{ run, step, repo? }` | Retry one `dispatched`, `failed`, `abandoned`, or `parked` step through a step-scoped control, resetting only that record to `pending` and interrupting or abandoning only its child; a parked step clears its question and answer files, and a stopped or failed run, or an untracked paused or awaiting-operator run, is adopted and ticked so the control is consumed; `repo` requeues a step in another checkout. |
| `macro_budget` | `{ run, budget?, iterations?, wallclock?, tokens?, consecutive_errors?, reminder_minutes?, repo? }` | Queue a mid-run budget top-up through a `budget` control the next tick applies: `budget` accepts any subset of iterations, wallclock, tokens, consecutive_errors, reminder_minutes, each replacing the stored value absolutely while omitted fields keep theirs; an untracked paused run is adopted and ticked so the control is consumed; refuse a `params` or `agent` key and any field outside Budget, naming the field; `repo` updates a run in another checkout. |
| `macro_message` | `{ run, session, text, repo? }` | Send an on-demand message to a named live child session through a `message` control the next tick applies; refuse an unknown, foreign, or non-dispatched session, and refuse while another control is pending, naming the pending verb; `repo` messages a run in another checkout. |
| `macro_answer` | `{ run, step, text, repo? }` | Answer a parked question, validating against the stored question's `options` and refusing a non-option with the options named while accepting free text when no options are stored; `default` stays a suggestion only; `repo` answers a run in another checkout. |
| `macro_return` | `{ status, summary, findings?, artifacts?, tokens?, selected?, question? }` | Record the calling macro child's step return; the runtime derives the step, session, and mailbox path. |

Every repository-scoped run tool accepts `repo`, a path resolved against the
session's base directory, so an agent reaches a run in another checkout or
worktree. An empty answer names the repository searched and points at
`macro_registry` for the cross-repository view, so `no runs` never reads as a
true negative.

Two dispatcher verbs stay asymmetric by design rather than missing. `update` hands
an edit to the agent, which makes it with its own file tools guided by
`macro_show`. `list` has no tool of its own because `macro_registry` carries its
capability. A verb with no tool of its own and no carrying tool is a gap, not a
design choice.

`macro_help` is the tool surface's discovery entry point and has no dispatcher
verb behind it: it renders the run model, the language reference, the CLI verbs,
and the tool catalogue, the language reference from the parser's exported
constants, so a verb, selector kind, predicate, policy, budget field, or bound
added to the grammar reaches help without a second edit. A sibling task that
adds a CLI verb or tool adds its catalogue entry to `macro_help` and raises
`HELP_LINE_BUDGET` with the help-reference line-budget assertion in the same
change.

A macro stored in `<repo>/.opencode/macros/` runs only against that repository; a
worktree of the repository counts as the same repository. A macro in the user
store, the shipped `specs/`, or an explicit path outside a store runs anywhere.
`run` refuses a foreign repository with one `macro run: …` line before any run
directory exists, and `--dry-run` previews the parameterized work set, refusing a
missing required parameter before any run directory exists. The preview resolves
a `foreach` selector at expansion and each top-level `do` selector at preview
time, so a `do`-based macro prints one `item` line per work item it would drive;
a `do` directly inside a `worktree` block is still top-level and previewed, while
a `do` nested inside another loop contributes no item line: a `foreach`-nested
`do` may reference the enclosing item, and a `do` inside a `repeat` is left to the
outermost work set the preview prints. When the runtime supplies the host's agent
lookup, `run` also refuses an agent name the host does
not know, with one line naming the agent, before any run directory or seed commit
exists; the local `--server local` CLI runs without a host, so it cannot make
that check and starts the run with the agent name unchecked; a run it creates
is checked at tick time only when it is resumed under a host. The `/macro run`
verb's `--dry-run` flag and `macro_run` with `dry_run: true` print the same
preview text the CLI does, through one shared formatter.

#### Return contract

A macro child records its step return through `macro_return` first. The tool
derives the step, the session, and the active attempt's canonical
`mailbox/<step-id>.attempt-<attempt>.json` path from the calling session, writes
the return, refreshes the step's current pointer at
`mailbox/<step-id>.current.json` (a JSON object
`{"attempt": <attempt>, "path": "mailbox/<step-id>.attempt-<attempt>.json"}`),
and logs `return_recorded`, so the child never copies or types a filename and a
mis-typed path cannot stall the run. A dispatched step's pointer names its active
attempt and is removed when the step leaves `dispatched`. The tool is
session-scoped: a later call from the same session is refused, so a recorded
return is never overwritten, while a canonical file left by a different session
is a stale attempt's and is moved aside under the current attempt's aside name,
`mailbox/<step-id>.aside-attempt-<attempt>.json` (or
`mailbox/<step-id>.aside-attempt-<attempt>.session-<prior-session>.json` when the
stale file names a session), counting its self-reported tokens once before the
current dispatched session writes its return.

The file contract stays as a fallback for a deployment or agent whose tool list
excludes `macro_return`: the child writes the attempt-scoped session path its
brief names, `mailbox/<step-id>.attempt-<attempt>.session-<session-id>.json`,
with the `step` and `session` fields the runtime requires, and the tick adopts
it to the current attempt's canonical path when its `step` and `session` match
the dispatched record. The tool serves macro children only; a session with no
dispatched record has no return to make, so its call answers with a refusal that
names no mailbox path and asks for no file write.

A return may also carry `findings`, the gap list a later step must work. A
repeat's next round receives the prior round's deciding return in its brief: the
audit's return for an `audit_stamped` or `findings_zero` repeat, the review's for
`review_clean` or `no_bugs`, and the round's last step for a `status_is(...)`
token. The brief carries that return's `summary` and `findings` verbatim, so a
fixer works the audit's own verdict instead of re-deriving it from the task text.
The repeat predicate still reads `summary` alone, so a `findings` value never
satisfies it.

A question-bearing return is resolved by the step's base `on_error` policy: a
base `skip` step (including `retry(n) skip`) skips the item without retrying or
classifying, while `stop` and `escalate` park the run for a human answer. The
return contract and the bound rule both invite a `question` field, and both state
the generic precedence: "A step's own instruction forbidding questions, such as
an unattended macro argument, takes precedence over the question invitation."
The runtime adds no phrase detection over the free-text `Arguments:` line. The
brief of an answered step carries the operator answer and states that the answer
settles the question and forbids re-asking it.

A child never sleeps, polls, or waits for a clock time inside a step. A bound
measures active work, so a step blocked on a command or a condition returns
instead of burning its bound on a wait: `status: "failed"` with a question naming
the blocker, or `status: "ok"` with the partial result and what remains. A step
that spends most of its bound without returning receives one `bound_warning`
prompt asking it to checkpoint and return, sent on the first tick that observes
its consumed time at or past 75% of the bound and not yet past it. Because the
warning is observed only on a tick, a bound whose last quarter falls entirely
between two ticks is stepped over and sends none, though the kill still applies;
where the window is observed, a wait that would otherwise run into the bound is
visible to the operator first.

## Prompt steps

A `prompt` step dispatches one fresh child session with a free-form instruction
and no skill binding:

```text
step prompt "run these evals and fix test issues; file tasks for product issues" on_error retry(2) skip bound=45m
```

Write the step as `step prompt "<instruction>"`. The instruction is one
double-quoted string. A `prompt` with no instruction or with more than one
positional token (an unquoted multi-word instruction) is a parse error, so wrap
the whole instruction in quotes. A `$name` placeholder in
the instruction resolves from the innermost enclosing `foreach` or `do` variable
or a declared parameter, exactly as in a step argument, and `\$` writes a literal
`$`. `on_error` and `bound=` behave like any other step, and the step keeps the
same return contract, lane worktree, budget accounting, compaction, and
operator-question handling. Use `prompt` only for work no dedicated skill verb
covers; prefer a dedicated verb such as `implement`, `audit`, or `fix` (or
`custom <skill-name>`) when one fits.

## Parameters

A macro declares named parameters with a `param` line, placed after `macro` and
before `budget` and the first body node:

```text
macro single-task-implement-audit
param task_file
param tag default="all"
```

A parameter with no `default` is required. A `$name` placeholder is substituted
from the innermost enclosing `foreach` or `do` variable, or the declared parameter, in a
selector value, a step argument, an `ask` text, a `command` text, and a
`command`'s `cwd`. A `\$` writes one literal `$`,
and a bare `$` not followed by an identifier is already literal. An undeclared
`$name` is a parse error, and a `foreach` or `do` variable that reuses a parameter name is
rejected, so the two name sets stay disjoint.

Supply values at invocation with a repeatable `--param key=value`:

```bash
macro run specs/single-task-implement-audit.macro --agent build --repo . --param task_file=my_task
```

The resolved map is written to `state.json` and `spec.json` as `paramValues`
beside the `params` declarations, so a resumed run reuses the values it started
with instead of a fresh flag. A `param` declaring no default and supplied no
`--param` is refused at `startRun` and at `--dry-run`, naming the parameter and
leaving no run directory.

## Selectors

A `foreach` names its work with one selector: `tasks(...)`, `scopes(...)`,
`files(...)`, or `git(...)`.

`tasks(...)` accepts exactly one key — `status`, `scope`, `scope_exact`,
`scope_glob`, `name`, `path`, or `match`. `scope` matches by prefix, so
`scope=alpha` also selects `alpha/sub`; `scope_exact` matches the whole
frontmatter scope value; `scope_glob` matches the whole frontmatter scope value
with a glob (`*`, `**`, `?`), so `scope_glob=plugins/*/skills/**` selects every
plugin-skill task without selecting `plugins/ai_dev` or
`plugins/ai_dev/agents`.
The `status` key takes a comma-separated list, so one loop covers several
statuses:

```text
foreach tasks(status=open,ready,implemented) as task
```

The list resolves to the union of those statuses, so `open,ready,implemented`
yields the untouched backlog plus the items a prior run left ready or
implemented, and a re-run reaches work an earlier run stopped on. A one-entry
list such as `status=open` behaves exactly like a single status.

`scopes(...)` yields one work item per distinct non-empty exact frontmatter
`scope` value among live `tasks/*.md`, sorted by scope. It takes no key, or a
single `status` key with the same comma-separated status list as
`tasks(status=...)`, so `scopes(status=ready)` names only the scopes that hold a
ready task. An unscoped task contributes no item.

Together the two selectors group tasks by exact scope into parallel lanes. The
outer `scopes(status=ready)` names each scope that holds a ready task, and the
inner `tasks(scope_exact=$scope)` walks every live task in that scope whatever
its status. Since `tasks(...)` accepts only one key, `tasks(scope_exact=$scope)`
cannot also carry `status=...`, so a status filter needs a separate selector or
step filter. Each scope gets its own lane worktree and its tasks run
sequentially in that lane, while up to four scopes run at once and a later
scope opens a fresh lane worktree as a slot frees.

```text
foreach scopes(status=ready) as scope parallel 4
  # walks every live task in $scope, not only its ready ones
  do tasks(scope_exact=$scope) as task
    step implement $task
  until no_work_left
end
```

`tasks(...)` and `files(...)` sort their work items by ascending repo-relative
path; `scopes(...)` sorts by scope; `git(ahead_of=...)` follows `git rev-list`
order.

A post-`finish` step brief resolves a moved task's archived path under
`tasks/archive/` instead of the missing pre-archive path: when the recorded task
path no longer exists and a matching file sits at `tasks/archive/<name>.md`, the
brief renders that archived path in the work-item id, the work-item path, and
any argument resolved from a path-valued work item, with no archive hint
appended. A live task keeps its `tasks/<name>.md` path, and a task present in
neither location renders the recorded path unchanged with no archive path or
hint.

### Parallel blocks

A `foreach` can run its items as a bounded pool with `parallel N`:

```text
foreach tasks(status=open) as task parallel 3
  step implement $task
end
```

The runtime keeps up to that block's width of children in flight and dispatches
the next item on the tick that observes a return. A work item's own steps stay
ordered, including its repeat rounds, so `implement`, `commit`, and `audit` for
one item never overlap. Two sibling blocks that both declare `parallel` run
together, each capped by its own width; two sibling blocks with no `parallel`
clause stay serial, so a macro that wants two lanes side by side gives each
block its own width or uses one pool. An outer block caps the total in flight
across everything it encloses, so a nested `parallel` block can only narrow its
parent. A block with no `parallel` clause keeps the one-child-at-a-time order,
and a resumed v1 run reads every stored instance as width 1.

The pool keeps the run deterministic and resumable: every instance has a record
at start, the position is derived from the lowest non-terminal record rather
than stored (a printed position then steps into a live `do` iteration and
labels it `iteration K · step N/M` over that iteration's instance range, or
names the `repeat` round, while `positionOf` keeps driving scheduling), a
repeat's exit marks its not-run remainder `skipped`, and a `do` loop still
splices one iteration at a time. A
repeat round's successor dispatches only once that round is decided, so a round
that already met its `until` never runs an extra round behind another lane's
pending work, and the next round's brief carries the prior round's deciding
return under `Carried findings` when that return supplied a `findings` list. A
stop adopts a dispatched child's already-written valid return, and abandons and
interrupts every dispatched child without one. A pause lets in-flight returns
land without dispatching new work.

A top-level `worktree <name> [retain]` block opens a dedicated git worktree and
branch for its body, closed by `end`:

```text
worktree feature-a retain
  step implement $task
  step commit
end
```

The name matches `^[a-z0-9][a-z0-9-]*$` and must be unique in the spec; a
`worktree` block is top-level only, and an unknown header option is a parse
error. The block runs in `<runDir>/worktrees/<sanitized name>` on
`macro-worktree/<runId>/<sanitized name>`, and its instances carry the lane key
`<nodeId>/wt-<name>`. A `foreach` or `do` inside the block opens a nested lane
that branches from and folds into the worktree branch, and a `repeat` inside it
runs in the same worktree. Its commit and push rules match a lane, and its brief
names the worktree path as `Repository:` and the worktree branch on the branch
line.

The position a status or registry line prints is display-only: while the flat
index lands on a pending `do` placeholder with a live iteration, it steps into the
innermost executing instance, and the label names the innermost enclosing loop as
`iteration K · step N/M` (the `do` iteration or `repeat` round, with `N/M` the
position within that loop's instance range) while a linear run keeps `step N/M`
and `positionOf` keeps driving scheduling.

### Picked loops

A `pick` step runs `task_select` and writes the chosen task's repo-relative path
into the mailbox return's `selected` field, or `null` when no eligible task
remains. A `do picked() as task` loop resolves that field instead of a selector,
so the agent's ranking decides the next task rather than the selector's path
order. `picked(status=ready)` additionally refuses a picked task whose
frontmatter status is not in the comma list, so a pick cannot slip a checked or
open task past the loop's status boundary.

Place the `pick` step first in the `do` body and seed the first iteration with a
`pick` step before the loop:

```text
step pick
do picked() as task
  step pick
  step implement $task
until no_work_left
```

The body pick chooses the task for the *next* iteration before the current task
runs, so a task step that skips still advances to the task the pick already
chose. A pick that returns an unknown path fails the step; a pick that returns
`null` ends the loop.

## Command steps

A `command` statement runs a shell command directly in the runtime, with no
child agent session, no brief, and no mailbox return:

```text
command shell=bash cwd=sub on_error retry(2) skip bound=5m "npm test"
```

Write the statement as
`command [shell=<sh|bash|zsh>] [cwd=<path>] [on_error <policy>] [bound=<duration>] "<command>"`.
The shell defaults to `sh`, `cwd` defaults to the execution root (the lane or
worktree block's worktree when active, otherwise the run repository; the record
stores an omitted cwd as `.`), `on_error` defaults to `stop`, and `bound` defaults
to `DEFAULT_BOUND`. The options are bare unquoted tokens before the single
double-quoted command string, which must be the last token; a quoted
option-shaped command text such as `command "bound=5m"` is the command itself,
and a token after the command string is a trailing-token error. The parser
rejects a shell outside `sh`/`bash`/`zsh`, a missing or empty command, an
absolute, empty, or `..`-escaping `cwd`, a NUL byte, an invalid `bound`, an
unknown `on_error` or option, and an undeclared placeholder, each with a line
number.

Placeholder substitution is textual and happens before shell evaluation, so a
placeholder that must stay one shell word is quoted in the command text with an
escaped inner quote, such as `command "echo \"$task\""`, which the shell receives
as `"$task"`. Shell variables are written `\$VAR` so the macro parser passes one
literal `$`. Before spawning, the runtime resolves the selected shell against
`PATH` and resolves a relative `cwd` under the execution root; a missing or
non-directory `cwd` fails the step as `command cwd unavailable`, a `cwd`
resolving outside the root fails as `command cwd outside root`, and an absent
shell fails as `command shell unavailable`. These validation failures consume no
dispatch, create no child session, and run through the ordinary `on_error`
policy and `consecutive_errors` counter. A spawn error after those checks fails
as `command spawn failed` and has already consumed the attempt and one budget
dispatch, because the attempt is recorded before the spawn.

The shell runs as `<shell> -c <command>` with stdin ignored, piped stdout and
stderr, and its own process group; the runtime never concatenates the shell
name, cwd, or arguments into a command string. Each attempt streams its output
into bounded tail buffers capped at `COMMAND_OUTPUT_LIMIT_BYTES` (10 MiB) per
stream, keeping the newest bytes and discarding the oldest, and writes the
retained tail to `<runDir>/command/<step-id>/attempt-<n>.stdout` and `.stderr`
incrementally while the command runs, so each file stays at or below
`COMMAND_OUTPUT_LIMIT_BYTES` and non-empty output survives a restart. The
record and log carry the full captured byte counts and a truncation flag, never
the raw output, so `state.json`, `log.jsonl`, and the registry stay free of
command output. On a restart or interruption with no live handle, the runtime
preserves any existing output file, creates an absent one empty, and reports
the retained bytes read back from each file as `stdoutBytes`/`stderrBytes`; it
sets the truncation flag true when the read-back file size is at or above
`COMMAND_OUTPUT_LIMIT_BYTES` and false when smaller, because a full-limit tail
may be truncated while a shorter one never is. A marker at
`<runDir>/command/<step-id>/attempt-<n>.marker.json` records the owning runtime
identity, the child `{pid, startedAt}`, the shell, relative cwd, and attempt.

Exit status `0` settles `done` with `returnStatus: "ok"` and summary
`command exited 0`; a non-zero exit settles `failed` with `command exited
<status>`; a signal kill records `command killed by <signal>`; a bound overrun
kills the process group and records `command timed out`. A command's `on_error`
policy applies through the ordinary failure ladder, including `retry(n)` with
backoff, and each attempt resets its per-attempt record fields so a retried
failure counts `consecutive_errors` again. A command consumes one budget
dispatch. Its bound uses the pause-excluded clock like a child step; the bound
kill never re-pends the record automatically and never increments
`record.retries`, so `retry(n)` keeps its full cap, and `on_error retry(n)` still
retries after settlement as a fresh attempt. A pause lets an in-flight command
finish and still settles it on the paused tick without starting new work; a stop
(operator or policy) preempts settlement, kills the process group when live, and
marks the record abandoned. On restart a stranded `dispatched` command record
whose marker's `processIdentity()` matches this process kills the recorded
process group after verifying the live child identity, whether or not an
in-memory handle exists, and only then fails through `on_error` — as `command
interrupted` when the group was killed or already gone, and as `command kill
failed` with a `command_kill_failed` log event when the kill failed; an unowned
marker kills the recorded process group only when the live process at
`child.pid` reports the marker's `child.startedAt`, then fails through
`on_error` the same way, as `command interrupted` when the group was killed or
already gone and as `command kill failed` with a `command_kill_failed` log
event when the kill failed, including in supervise-only mode because a command
is never a host-resumable child.

The log records `command_start` with the step, verb `command`, shell, cwd,
attempt, and pid; `command_result` with the step, verb, attempt, exit code or
signal, duration, output paths, byte counts, and truncated flag;
`command_interrupted` with the same result fields for a stop or restart;
`command_failed` with the step, verb `command`, attempt, and reason for a
pre-spawn validation or spawn failure; `command_kill_failed` with the step, verb
`command`, attempt, and error code, plus `reason` on the stop and abandon
paths, when killing a stranded command group failed; and the ordinary
`bound_overrun` with
the step, verb `command`, attempt, retries, and duration for a timeout, with no
`command_result`, no token count or token source, and no checkpoint or
`priorAttempt`. `macro stats` and the flyout summary show a `command` row from
these events.

## Failure policies

A step's `on_error` decides what happens once its retry budget is spent, and a
loop's `on_unmet` decides what happens when its `until` is still false at
`max_rounds`. The two sets are one ladder at different scopes, so how far up a
failure travels is a choice of name rather than a count:

| Construct | After the failure |
| --- | --- |
| `on_error retry(n)` | Re-dispatch up to `n` times, then fall through to the base policy named after it, `stop` when none is named. |
| `on_error skip` | Abandon the rest of the innermost work item and continue with the next one. |
| `on_error escalate` | Park the step for a human decision instead of discarding the work. |
| `on_error stop` | Halt the run. |
| question-bearing return | Follows the step's base `on_error` policy: `skip` skips the item without retrying or classifying; `stop` and `escalate` park the run for a human answer. |
| `on_unmet skip` | Exit the loop and let the work item's later steps run. |
| `on_unmet abandon` | Leave the work item entirely, the way a step-level `skip` does. Repeat only. |
| `on_unmet escalate` | Park the loop's unmet round for a human decision. |
| `on_unmet stop` | Halt the run at the round cap. |

A question-bearing return follows the step's base `on_error` policy rather than
always parking: on a base `skip` step, including `retry(n) skip`, the item is
skipped through the ordinary skip path without retrying and without running the
summary classifier, while `stop` and `escalate` (including a bare `retry(n)`,
whose base policy is `stop`) park the run for a human answer.

A step-level `skip` is scoped to the lane, not to the step. Inside a `foreach` it
marks every later step in that item `skipped` and decides that item's later repeat
rounds, so an item that fails `implement` never reaches `commit`, `audit`, or
`finish`; a `do` iteration is abandoned the same way. That is what
keeps an unaudited task from being finished: `stacked-task-loop.macro` pairs an
`audit` carrying `on_error skip` with an implement/audit repeat carrying
`on_unmet abandon`, so a task that cannot be audited leaves the work set before
its `finish` step.

Two boundaries qualify the ladder. A step outside any `foreach`, `do`, or
`worktree` block has no lane to abandon, so its `skip` marks only itself and the
next top-level step runs; a top-level `audit`/`finish` pair therefore needs a
repeat's `on_unmet stop` or `abandon` as its guard. A top-level `worktree` block
is a skip/abandon lane boundary: a step-level `skip` inside it marks every later
pending instance in the block and its nested lanes `skipped` and decides the
block's later repeat rounds. And a step-level `skip` abandons the innermost item
only, so inside nested `foreach` blocks the enclosing item's later steps still
run.

## Authoring reliable defaults

A macro that runs unattended should set its limits and its parallelism on
purpose. These are the defaults and the pitfalls that cost runs in practice.

### Budget

A spec that omits `budget` gets `iterations=200 wallclock=8h tokens=unbounded
consecutive_errors=3`. A long backlog run exhausts the default iteration or
wallclock window and stops. Set `iterations` and `wallclock` to cover the whole
work list (for example `iterations=3000 wallclock=60d`), and keep `tokens=unbounded`
on a flat-rate provider unless a cap is deliberate; an explicit `tokens=` copied
from an older macro is a hard stop. Raise `consecutive_errors` for a
skip-and-continue run that expects transient failures. A budget stop pauses the
run and `macro budget <run> ...` lifts it, but sizing it correctly up front
avoids a stopped run overnight.

### Step bounds

A step without `bound=` gets `DEFAULT_BOUND`, 30 minutes. Size each verb from
measured runs: `implement` and test-fix prompts often need 3h-6h, `audit` 1.5h-3h,
`review` 4h-6h, and `commit`, `finish`, and `push` 30m-1h. The bound is a kill,
not a deadline: an overrun fails the step and consumes the shared retry counter,
so `retry(1)` leaves no policy retry after a bound kill while `retry(2)` gives
one.

A fold-conflict resolver runs under the bound of the step whose `commit` or
`finish` triggered the fold. A completion fold of a lane with no own
`commit`/`finish` step (for example an outer lane that only wraps an inner
`foreach`) falls back to the bound of that lane's first instance. When that
first instance is a short `command` guard such as `bound=2m`, the resolver gets
only two minutes and overruns on a real conflict. Give the guard a generous
bound (at least 30m), give the lane its own folding step, or use a single
parallel pool when no extra wrapper layer is needed.

### Parallelism

Parallelism comes only from `parallel N` on a `foreach`. Two sibling `foreach`
blocks with no `parallel` clause run one after the other, not side by side. A
single pool is usually the simplest balanced shape:

```text
foreach tasks(status=ready) as task parallel 4
  step implement $task
end
```

It dispatches the next item as a slot frees, so the lanes stay balanced without
pre-splitting the work list. To keep coupled siblings in one lane, use an outer
`foreach files(glob=.opencode/lanes/*.lane) as lane parallel 2` with an inner
`foreach tasks(status=ready) as task` (default width 1); the outer lanes run
together and each lane's tasks run sequentially. Gate the work set with a
deterministic `command` that exits 0 for accepted items and 1 for rejected ones
under `on_error skip`, not with an LLM `select` step: a failed return can be held
behind a lower pending step while the next step still advances the item.

Parallel lanes can edit the same files, and the fold then hits a cherry-pick
conflict. Keep tasks that touch the same shared files (for example
`ARCHITECTURE.md`, `src/main.rs`, or `wiki/log.md`) in the same lane or run them
sequentially, and keep the pool width modest (2-4). A settle-time fold conflict
applies the folding step's `on_error`: `stop` halts the whole run, while `skip`
abandons that lane and leaves the other lanes running. A completion fold never
applies the folding step's policy; after three attempts it marks only that lane
terminal and leaves the other lanes running. Verify the pool is actually
parallel before walking away: after the first tick, `macro status` should show
more than one dispatched child across the lanes.

### Skip-and-continue

For unattended backlog runs, use skip-and-continue on task steps:
`on_error retry(n) skip` on implement, audit, and review; `repeat ... on_unmet
abandon`; and a high `consecutive_errors`. A step-level `skip` abandons the rest
of that work item and advances to the next. Keep fail-fast only where a
half-landed change must stop the run, and remember that a `commit` inside a lane
with `on_error stop` turns one lane's fold conflict into a whole-run stop; use
`skip` on lane commits when the goal is to ship the other tasks and leave the
failed lane retained as evidence.

The default template `single-task-implement-audit.macro`, also the `macro new`
scaffold, carries these budget and bound defaults; start a new macro with
`macro new <name>` and copy a shipped preset's lane shape when the job is a
backlog rather than one task.

## Run directory

One directory per run at `.macro-loop/<run-id>/` in the repository root. It holds
`spec.json`, `state.json`, the child mailbox, checkpoints, the operator inbox,
`command/` (per-step markers and captured stdout/stderr files), and an
append-only `log.jsonl`. A parallel lane runs in its own git worktree under
`.macro-loop/<run-id>/lanes/<sanitized-lane-key>/`, checked out on
`macro-lane/<run-id>/<sanitized-lane-key>`; a top-level `worktree <name>` block
runs in `.macro-loop/<run-id>/worktrees/<sanitized-name>/`, checked out on
`macro-worktree/<run-id>/<sanitized-name>`. The run seed commit bases every lane
branch, and the seed commit's operator paths (`.opencode/macros/`) are excluded
from the lane review subject so a review child sees the task's changes rather
than the operator's uncommitted files. A lane's and a worktree block's
commits are cherry-picked back into the run repository (or into its enclosing
lane's or worktree's tree) as the lane folds, and the folded run branch is pushed
to `origin`. A `worktree` block whose creation fails in a git repository fails
its first instance with `lane_failed`, and a non-git repository or a run with
lanes disabled refuses creation instead of dispatching in the run repository. A
genuine cherry-pick conflict
on a settle-time fold — unmerged paths in a clean fold target — dispatches one
resolver child in that target worktree with the conflicting paths, the selected
commit range, the target branch, and the lane branch. The folding step stays
pending across ticks while the resolver works under the folding step's bound (a
completion fold with no `commit`/`finish` step of its own uses the bound of the
lane's first member instance instead), and the resolver's tokens count like any
other child's. `fold_resolver_dispatched`
records the dispatch, `fold_resolver_resolved` or `fold_resolver_failed` records
the outcome, and `macro status` lists each resolver with its status, outcome, session id, and one-line summary (whitespace runs collapsed to single spaces, capped at 80 characters with a trailing `…`).
The resolver brief carries the lockstep version rule for plugin and marketplace
manifests, and a resolved fold verifies per plugin that its four lockstep
surfaces agree before completing, failing with a reason naming the plugin and the
disagreeing or missing surfaces when they drift. On a verified resolution the
fold completes and the run continues; on resolver
failure, an unresolved conflict, a stop, or a bound overrun the cherry-pick
aborts back to the clean pre-fold target, the lane worktree is retained as
evidence, and the folding step's existing `on_error` policy applies (`skip`,
`escalate`, or `stop`; `retry(n)` stays `stop`). Non-conflict fold failures such
as a dirty target or missing branch, and a conflict in a target that already had
uncommitted changes, dispatch no resolver and keep the operator's changes
untouched. A completed lane's worktree and
branch are then removed: `lane_removed` records the removal, `lane_remove_failed`
records a failed removal with the lane, its path, and the git error, a failed
local branch deletion logs `lane_branch_delete_failed` with the lane and branch,
and a failed remote deletion logs `lane_remote_delete_failed`; a failed removal
retries on the next tick while the run is still tickable. A completion fold — the
fold of a lane with no `commit`/`finish` step, or of commits left after its last
folding step — dispatches the same conflict resolver a settle-time fold does,
whether or not the lane has a folding step; a lane without one carries its
resolver on `state.laneFolds[key].resolver` instead of on a step record, so the
completion-fold dispatch and its resolution leave every step record untouched. A
genuine conflict dispatches one resolver child per attempt, and every failed
attempt — including a resolver that fails, stays unresolved, or overruns its bound
— increments the lane's three-attempt budget recorded per lane in
`state.laneFolds[key]` with the lane key, its folding step when it has one, a
bounded error class (`conflict`, `dirty-target`, or `git-error`, never raw git
stderr or commit text), and the consecutive failure count. A resolved completion
fold verifies the lane commits integrated, excludes the resolver's verified
commits from later folds, records and pushes the run branch through
`state.lanePushes[key]` when the target is the run repository, and clears its fold
state and removes the lane worktree as a clean fold does. Each failed attempt logs
one `lane_fold_failed` and waits `nextBackoff(failures)` (30 seconds, doubling)
before the next attempt; the third consecutive failure logs one terminal
`lane_fold_escalated`, marks only that lane's entry `terminal` with its
`errorClass`, `summary`, `foldStatus: "failed"`, and `foldErrorClass` (and marks
its folding step record `foldStatus: "failed"` with the same class and summary
when the lane has one), retains its worktree and branch, and leaves the other
lanes scheduling, settling, and folding — it never sets a `lane_fold_failed` stop
reason, never applies the folding step's `on_error` policy, and never abandons
other lanes' children. A run whose lanes all finish completes with
`status: "failed"` and a `result` naming the retained failed lane keys, while a
run with no failed lane completes `done` with result `done`. A successful fold
clears the lane's entry, and a `resume` accepts a `failed` run as it accepts a
paused or stopped one: it deletes terminal entries and each such lane's
`state.retainedWorktrees[key]` entry, clears a settle-time `fold_failed` retention
that has no terminal lane fold, clears a folding step record's `foldStatus`,
`foldErrorClass`, and `summary`, and leaves a `retain`, `dirty`, or `abandoned`
retention not tied to a terminal lane fold untouched, so the next tick retries
with a fresh three-attempt budget and re-retains a worktree that still qualifies.
`macro status` and the registry expose each failed or stuck lane with its lane key,
folding step, bounded error class, and retry count. Before skipping a lane for a
failed fold, a resumed or recovered tick probes the lane branch read-only with
`git cherry HEAD <laneBranch>` in the fold target and, when the selection is empty
and the worktree is clean, clears the stale `foldStatus: "failed"` where set and
deletes the lane's `state.laneFolds` entry so the lane falls through to its normal
fold and removal; a dirty tree or a non-empty selection keeps the state and
retries. A lane is retained as evidence
when its tree is dirty, an instance was abandoned, a fold failed, or a skipped or
abandoned folding step left commits not yet integrated into the fold target
(`git cherry <target> <laneBranch>` still lists a `+` commit). A lane whose
skipped or abandoned folding steps were later superseded by a clean fold on a
clean tree proceeds to removal and logs `lane_removed`. A lane the retention
policy keeps logs `lane_dirty` for a dirty tree, and a completed run that still
holds a worktree appends one `lane_cleanup_pending` line per survivor with its
lane, path, and a `reason` of `removal_failed` or `retained`. A top-level
`worktree` block uses the same fold, push, and removal events with its worktree
key in `lane`, and is retained instead when its header carries `retain`, its
tree is dirty, an instance was abandoned, a fold failed, or a skipped folding
step left unintegrated commits: it logs one `worktree_retained` event with the
worktree key, path, and the first matching reason (`retain`, `dirty`,
`abandoned`, `fold_failed`, or `skipped_fold`), records its path, branch, and
reason under `retainedWorktrees`, suppresses the duplicate `lane_cleanup_pending`
entry, and appears as a `worktree <path> <branch> <reason>` line in `macro
status`; a failed removal still logs `lane_remove_failed` and a
`lane_cleanup_pending` entry with reason `removal_failed`. A `fold_failed`
retention clears on resume, while a `retain`, `dirty`, or
`abandoned` retention not tied to a terminal lane fold is untouched. Every log line
carries an ISO 8601 UTC `at`
stamped from the run's clock, and each duration-bearing event also carries `step`,
`attempt`, and `durationMs`, so a step's dispatch-to-return time is recoverable from the log alone.
`macro status` prints the run's elapsed time and the current step's elapsed time
against its bound, renders the current step's persisted child activity summary
as one `activity at <time> tool <tool> excerpt <text>` line when the reconcile
liveness read has recorded one (the registry never stores the excerpt), renders
each parked question's text, options, default, and context, and lists at most
three recent failed steps with their summary and bounded response class. `macro steps <run> [<step>]` prints the bounded
per-step diagnosis: status, attempts/retries, summary, findings capped at 500
characters with a trailing `…`, child session, and parked question payload.
`macro logs <run>` keeps the raw JSONL tail by default and with `--step` or
`--event` filters the whole log before `--tail` (default 50) limits the
matching lines. `macro stats <run>` reports each verb's completed active-work
durations as count, p50, p95, and max in minutes, with a `lost` count and the
censored `lostDurations` of every `bound_overrun` beside the percentiles, and a
`failed` count for each verb's failed `return`, `return_missing`,
`command_failed`, and `command_kill_failed` entry, with the latest
`command_failed` `reason` string, so a `bound=` comes from measured runs rather
than a hand sample. Active work is measured from the `dispatch` `at` to the
matching `return_recorded` `at` for the same step and session, so the
percentiles measure the child's own work rather than the ticker interval; the
tick wait from `return_recorded` to the reading `return` is reported separately
in the `tickWait` field as a median in minutes, and renders only on a row that
matched a `return_recorded`. A `return` with no matching `return_recorded`
keeps its `durationMs` as active work with tick wait unavailable, so a log
without the event keeps its count, percentiles, and report shape. The bound measures
active work only: time the run spends paused or awaiting an operator answer,
time a child spends waiting on a host question prompt, and any stretch longer
than the registry's two-minute stale window in which the runtime itself did not
tick — a host sleep, a server outage, or a wedged ticker — is excluded from the
step's bound clock and from the elapsed time `macro status` prints, so operator
time and a ticker outage never kill a running step. The tick that observes such a
gap appends one `stall_gap` line carrying the gap in milliseconds, the steps
it opened, and a `gapCause` of `in-flight` (the prior tick began and never
recorded completion), `slow` (the prior tick's recorded duration exceeded the
stale window), or `suspended` (the marker was clear and the prior duration was
at or below the stale window). The run-level `budget wallclock` is the other clock: it stays
calendar time from the run start, so a stall counts against it. The bound is the
last resort: a dispatched child
that goes idle without writing a return first gets one nudge after a 60-second
grace period, naming the step, its session, and the mailbox path, and asking for
its return without redoing work. A child already idle with `outcome: "failed"`
whose idle error classifies to a non-policy response such as `run_backoff` gets
no nudge: it takes the missing-return failure path on that tick, so its
classified policy applies instead of restarting a turn the provider rejected. If
the child still writes no return one more grace window after its nudge, the step
fails and logs `return_missing` with its session, outcome, and idle time. A child step that reaches its bound instead is
killed and logs `bound_overrun` with its step, verb, attempt, retries, tokens
with their source, and duration, and its work is checkpointed under
`<runDir>/checkpoint/<step-id>.json`. The retry's brief carries a prior-attempt
block naming that checkpoint, the attempt's verb, duration, and tokens, and
asks the child to read the checkpoint and the worktree first and continue from
what it established instead of repeating completed work. When the session's
usage could not be read, the block says the token count is unreadable instead
of reporting it as zero. A checkpoint write that
fails logs `checkpoint_failed` with the step and the reason, hands no path to
the retry, and does not block the retry. The second overrun fails the step and
logs `bound_overrun` with `status` `failed`; that branch interrupts and verifies
the child before it records and archives the session, and the abandoned-session
guard still holds it. A dispatched child that has no return and no open excluded interval
records one `bound_warning` line carrying its step, verb, attempt, consumed
milliseconds, and bound milliseconds, and one prompt asking it to checkpoint and
return, on the first tick that observes its consumed time at or past 75% of its
bound and not yet past the bound itself. That warning fires regardless of the
liveness read, so it reaches a busy child that is burning its bound on a sleep or
a stalled wait; the one thing that suppresses it is an open excluded interval, so
no warning is sent while the run is paused or awaiting an operator answer or the
child is blocked on a host question, and it fires on the first tick after that
interval closes whose consumed time has reached the fraction, with the paused
stretch banked out of the consumed time. It never fails, interrupts, or
re-dispatches the step, and the bound stays the kill. The lost-return nudge is
separate and is sent only when the runtime's own
liveness read proves nothing is running: a definite empty session tree and no
background work held, so a busy child, a retrying one, a child with a live
subagent, and one with background work still running all keep waiting instead.
An unreadable session tree holds the step rather than inviting a return. The
runtime walks the child's
session tree, so a running subagent keeps the step waiting even when the idle
hook misses a child created in another worktree. A shell is not a session, so
the plugin reads the session's own history for a running shell job: a
`type: "shell"` session message whose top-level `status` is `running`, an
assistant `type: "tool"` part named `shell` whose `state.status` is `running`,
or a backgrounded shell tool part whose `state.status` is `completed` while its
`state.metadata.status` is `running` for its `state.metadata.shellID`, until
either a `type: "shell"` message with that `shellID` and a terminal top-level
`status` (`exited`, `timeout`, or `killed`) appears anywhere in the history, or
a `type: "synthetic"` background-result message whose `metadata` carries
`source: "shell"`, that `shellID`, and a terminal `state` (`completed`) appears
in the history.
That read feeds the same background decision, so a running shell job holds the
step and the lost-return path neither nudges nor fails it while the job runs;
the step bound stays the last-resort kill and a held shell never extends past
it. The idle hook also reports a shell's background work, and the
host runs one plugin instance per location, so a lane child's hook reports to
its lane instance while another instance ticks the run. An idle event with
background work therefore writes a small marker under the run directory keyed by
the child session, and the ticking instance reads it into the same background
decision, so a shell in another worktree holds the step exactly as a
same-location shell does; an active marker still holds the step even when the
session tree reports no live descendant. The marker clears on a later idle event
with an empty background list, on a fresh dispatch, and when the plugin archives
or removes an abandoned child; that archive clear runs at entry on every call
site, including the bound-overrun retry path where the record is still
`dispatched`, and regardless of whether the archive or removal succeeds,
releasing no held step. The marker carries
the server's pid and process start time, so a file left by a previous process is
ignored rather than holding a step to its bound; the same process-start-time
boundary ignores a shell part in the session history that predates this process,
so a shell that outlives a server restart is not held to the bound, and a
dispatch clears the marker so a new attempt starts clean. A marker left stale on
a still-dispatched session with no host event remains bounded by the step bound. A return that lands after
a false `return_missing` failure settles the step on the retry tick instead of
being renamed aside by a fresh dispatch. A return written to a misnamed
file in `mailbox/`, including the attempt-scoped session path a brief names for
the file fallback, is adopted when its `step` and `session` match the dispatched
record: the runtime moves it to the current attempt's canonical
`mailbox/<step-id>.attempt-<attempt>.json` path and logs `return_adopted` with
the source file name, so a filename mistake recovers on the next tick instead of
waiting for the step bound, while a return whose step or session does not match
is ignored. The nudge, the bound warning, and the brief's file fallback each name
the child's own attempt-scoped session path, so a stale attempt's file write
lands where the read-side session check ignores it; attempt-scoped aside names
and legacy `.n.json` aside names are never adopted. The runtime writes
`.macro-loop/.gitignore` holding `*`, so run state never enters a commit.

Token totals are measured, not guessed: the runtime reads a dispatched child
session's cumulative usage across its whole session tree — the dispatched
session and every descendant subagent session — and counts each session once.
A counted session still reporting active work stays open for re-measurement on
later ticks, so usage accrued after the return is first read lands as only the
increase above its persisted baseline; a run's `spentTokens` and token-budget
checks therefore include descendant session usage and post-return usage. It
falls back to the child's self-reported `tokens` only when the session's usage
is unreadable. Every `return`,
child-step `bound_overrun`, operator `stop`, and `dispatch_failed` log line names the
source (`measured`, `self_report`, or `unreadable`) beside the number, so a
reader can tell a measurement from a report; a command's `bound_overrun` carries
no token count or source because a command has no child session, a command
policy stop records `tokens: 0` with source `unreadable`, and a child-step
policy stop or `on_error` stop line carries no token count or source. A run keeps a monotonic `spentTokens` total
that no resume resets, beside the budget's `tokens` window, which a budget-stop
resume clears.

## Restart and ownership

A run is ticked only by the server process that started, resumed, or re-adopted
it. The 30-second ticker visits `service.runDirs()`, and `setup` adds a stranded
`running` run to that set by re-adopting it in **supervise-only** mode. A fresh
heartbeat means another instance owns the run, so it is skipped; a paused or
awaiting-operator run keeps its explicit-resume path. Two plugin instances in one
host process are kept apart by an exclusive per-run lease in the run directory, so
a recorded return is processed on the next tick instead of waiting for a manual
`macro resume`, and no second child is ever created.

Supervise-only means the tick runs its control, reconcile, hot-swap, answer,
reminder, and settlement phases, so a recorded return is accepted and a settled
step still advances, but the tick never fails or re-dispatches a child the run
already carried when this instance claimed it. The guard is scoped to those
children because they are the ones the host may have resumed: a child this
instance dispatched after the claim carries a later `dispatchedAt`, so its lost
return and its bound reconcile normally. The mode clears once no step still holds
a recorded child in `dispatched`, or when the operator runs `macro resume`. A
child observed busy is not an exit: the host has resumed it, so the run keeps
supervising that child and processing its return. A pre-claim recorded child that
reaches a terminal state and writes no return keeps its step in `dispatched`, and
the run stays supervise-only until `macro resume` lets normal reconciliation fail
the step and re-dispatch it.

That guard rests on a verification gap rather than an established fact: neither
provider documentation nor the OpenCode source has been checked for the claim
that OpenCode resumes a busy session on the next start. The only evidence in the
repository is a run whose resumed children's turns made model requests on several
launches. The supervise-only mode is the plugin's half of the collision: it lets
the host's resumed child finish and records its return, and it never creates the
second child a normal boot tick would.

A run left behind by a dead server is still visible: `macro status` and
`macro registry` show it, and `macro registry` labels it `stalled` once its
heartbeat passes the two-minute stale window. `macro resume <run>` takes ownership
of a stranded run this process does not track and ticks it. `resume` refuses a
`running` run this process already tracks and is not supervise-only. That refusal
is the one signal that separates "no live owner, resume it" from "owned but
wedged, reload first": when a tracked run is not advancing, an unfinished host
call has wedged the ticker, so reload the plugin and then resume. A reload is
never the first step for a run with no live owner, because `resume` alone adopts
it.

A parked `awaiting_operator` run splits the recovery across two commands, because
`macro answer` records the answer and never ticks: `macro answer <run> <step>
"<answer>" --repo <repo>` records it, then `macro resume <run> --repo <repo>`
adopts the run and ticks it, so the answer reaches every retry of the answered
attempt until it settles; the answered brief states that the answer settles the
question and forbids re-asking it. Without the second command an answer on a run no process owns sits
unread. A stalled parked entry with a readable open question prints exactly that
two-step recipe; when no open question is readable, the hint drops the
`macro answer` clause and keeps the `macro resume` step alone.

A live run with a stuck dispatched step recovers through the step-scoped
`macro requeue <run> <step> --repo <repo>` recipe instead of hand-editing
`state.json`. The registry hint prints it when a published dispatched record has
`dispatchedAt !== null` and `elapsedMs > boundMs`, naming that record's own step
id from the entry's `dispatchedSteps` list rather than the display
`currentStep`, which in a parallel-lane run can name a sibling or pending step.
Requeue resets only that record to `pending` and interrupts only its child;
every other dispatched child keeps running untouched. A run-wide `macro stop`
then `macro resume` also clears every abandoned record, but it interrupts every
in-flight child, so the step-scoped requeue is the narrower recovery for one
stuck step.

The same step-scoped `macro requeue` also retries a `failed`, `abandoned`, or
`parked` record and adopts a stopped, failed, or untracked paused run so the
written control is consumed on the requeue's own tick; a parked record requeue
removes its question and answer files and restores `awaiting_operator` only when
no parked record remains. A step-targeted `macro stop <run> <step> --repo <repo>`
stops only that dispatched record and keeps the run `running`, while a
`macro budget <run> ... --repo <repo>` top-up updates the stored `Budget` fields
at the next tick and leaves `params` and `agent` immutable.

A policy stop, a bound overrun, and a lost return each record the child's
session in the run's `abandonedSessions` set and archive it at the host
(`session.update` with `archived: true`, falling back to `session.remove` when
archiving fails or is absent); a stop does the same for every dispatched child
it abandons and adopts the rest. The entry is persisted to `state.json` before
the archive call, with the stop sites marking the record `abandoned` first, so a
crash between the archive and the tick's final write leaves the guard on disk; a
write that throws logs one `state_write_failed` line and is passed over, so the
stop still archives the child and reaches `stopped`. Before each archive, every
stop, bound-overrun, and fold-resolver abandon site interrupts the child and
reads its state once, appending one `child_interrupt` log line with the session,
step, and `outcome`, decided in precedence order: `interrupt_failed` when the
interrupt threw, then `unverifiable` when the state read is null or throws,
`still_busy` when the child still reads busy, and `stopped` when the read is
non-null and not busy. The line also carries the error and busy/idle instants
when available, and `stateRead: "failed"` when the state read threw, so a
post-stop active session is attributable. The `prompt` hook re-interrupts an abandoned
session the host brings back and appends a `post_stop_resume` log line naming the
session and its step, so a host that resumes it anyway bounds the spend to the
opening of one resumed turn. Whether the host's restart-resume sweep skips an
archived session is OpenCode's policy, the same unverified premise the rest of
this section records; the record, the archive, and the re-interrupt are the
plugin's half. The set is cleared only at a bound-overrun retry, and only when
the host archived or removed the attempt's session: a host that refuses both
keeps the record guarding that session while the step's next attempt dispatches
a fresh one.

## Run registry

A run directory is repository-scoped, so a run in a worktree or a second clone
is invisible from another checkout. Every tick therefore publishes one small
entry per run into a cross-repository store at
`~/.local/share/opencode/macro-loop/registry`, and `macro_registry`,
`/macro registry`, and `macro registry` read that store from any repository.
`MACRO_LOOP_REGISTRY_DIR` overrides the location for tests and for an operator
who wants a different store. Each entry is its own JSON file written
atomically, so concurrent servers never overwrite each other's runs and a reader
never sees a torn entry; a corrupt, missing, or unknown-version file is skipped.

With no filter, `macro_registry` prints the all-runs **overview**: one line per
run across every repository and worktree, live runs first, each line labeled
`live`, `stalled`, `unregistered`, or `terminal`, with its repository root, its
worktree path when it differs, `step N/M` for a linear run or
`iteration K · step N/M` inside a `do` iteration or `repeat` round (with `N/M`
the position within that loop's instance range), the current verb, the step's
elapsed time against its bound, and the age of its heartbeat. `status: "active"` narrows
to the non-terminal runs; `status: "all"` is the default.

A repository path (`repo` / `--repo-filter`), a search term, or a run id switches
to the **detail** form and prints the full block for each match: spec, agent,
start time, heartbeat age, pid, current step with its status, child session, each
dispatched step's id, verb, elapsed time, bound, dispatch instant, and child
session, work item, the stop reason and its persisted budget dimension, the
`progress` counts of completed, skipped, and failed step records with the current
verb's elapsed and bound and the last failure's bounded response class and step
id, budgets, and open questions. A repository filter matches the main checkout and each of its
worktrees, so a run started in a worktree appears under that repository even
though its run directory lives in the worktree. `search` is a case-insensitive
substring over the repository, spec path and name, run id, agent, status, stop
reason, and current work item; the run form accepts an exact id or a unique
prefix. `macro registry --json`, `macro_registry` with `json: true`, and
`macro_status` with `json: true` return the same structured reports as JSON text.

Each tick refreshes the entry's position and **heartbeat**. The stale rule marks
a run **stalled** when its heartbeat is more than two minutes old (four missed
30-second ticks). A run with no published entry is found by a **disk fallback**
that scans the requested repository and its worktrees, built from the same
snapshot fields and labeled `unregistered` because it carries no heartbeat. A
`stopped` run reads `terminal` at read time even when a legacy entry still
carries `active: true`, so a deliberately stopped run never shows as stalled. A
terminal entry is pruned after a **seven-day** retention, and an entry whose
`runDir` is gone is pruned on the next pass whatever its `active` flag, because
no tick, resume, or stats call can reach it. The registry stores
identifiers, paths, statuses, counts, and timings only: never prompts, message
text, question text, task descriptions, or tool arguments.

## Desktop bar and flyout

The package's `./gui-experimental` export points at a Psychoscript manifest
(`gui/plugin.toml`) whose window half (`gui/init.js`) registers a bar in the
desktop window's bottom slot. The manifest declares the `server-write`
capability because the window half calls the plugin's RPC methods through
`Server.RpcAsync`. The bar polls a compact `summary` RPC method every five seconds and
shows the active run count with a health indicator: green when every active run
is `live`, amber when any is `stalled` or `unregistered`, and red with
`Status unavailable` when the fetch fails. The summary's running count is the
`live` entries and its stalled count is the `stalled` plus `unregistered`
entries, so a run with no live owner reads as `stalled` in the bar.

Clicking the bar opens a flyout listing each run's id, repository, liveness,
status label (`done`, `stopped (reason)`, or the run status), position, current
verb with elapsed/bound, work item, budget and token indicators, open-question
indicator, heartbeat age, a compact per-verb statistics line, and a recovery hint
worded for the tool surface (`macro_resume` / `macro_answer` / `macro_requeue`),
not the shell recipe `macro status` prints. The flyout reads a `runs` method that returns the
structured registry report, one hint per run, and each run's computed row fields
(including the top-level `loopIteration` label for a paused or stopped run with
no current step), and fetches each visible run's own `stats` under that run's
`repo`, so a run in another repository or worktree resolves under its own
checkout. Terminal runs stay collapsed behind a `Show finished` toggle and their
stats are not fetched while collapsed. The flyout also refreshes on the
`rpc.macro-loop.changed` event, with the five-second poll kept as fallback.

Clicking a row expands an inline detail section inside the same dialog. It reads
the run's `status` snapshot so a parked question's text, options, default, and
context render from that surface rather than from the registry row, which keeps
only question ids. The detail section offers the per-run controls wired to the
existing RPC: pause (`running`), resume (`paused`, `stopped`, `failed`, or
`awaiting_operator`), stop behind a confirmation step (any non-terminal run),
requeue for the first dispatched step past its bound, and answer for the first
open question (stored options as selectable choices, otherwise an editor field,
with `by` omitted so the service defaults to `operator`). A refused or failed
control renders one error line beside the controls and clears on the next
successful control call or poll. The bar stays hidden until its first poll
settles, success or failure; the flyout shows a `Loading…` line until its own
first poll settles and then the `Status unavailable` message when that fetch
fails.

## Hot swap

A running macro reloads its spec at the next tick. The tick sits after the
in-flight child is reconciled (so a dispatched child keeps the bound it was
dispatched with) and before answers and settlement, so the rest of that tick
already executes the new plan. The trigger is the spec file's text: the tick
hashes `state.run.specPath` and compares it with the hash of the last applied
spec, and a tick whose hash matches writes nothing. A changed spec therefore
applies without stopping and restarting the run, and a run started before this
feature reads its baseline from the `sourceHash` in `spec.json`.

An edit may:

- add files to iterate over (the reload re-resolves every selector, so a new
  file appears only when the spec text itself changes — add a comment line or
  any other edit to trigger the reload);
- refine a pending step's args or `on_error` (including a pending command's
  shell, cwd, or command text), or change a step's `bound=` — a bounds-only edit
  applies even to frozen work, and a `do` body whose current iteration is
  finished;
- change a loop's `until`, `on_unmet`, or `max_rounds`, which re-decides the
  loop's rounds;
- append steps after the executed region;
- widen the budget (`iterations`, `wallclock`, or `tokens`), which lifts a
  budget pause on the same tick and grants a `do` loop at its round cap the same
  one-round allowance an explicit `resume` makes.

A mid-run `budget` control applies a patch of `Budget` fields to `state.budget`
on the next tick and calls the same `liftBudgetPause`, leaving `params` and
`agent` immutable and refusing any other field.

Executed and in-flight work is frozen: every instance whose record is not
`pending`, and a `do` placeholder whose current iteration still has live work,
must survive the re-expansion with the same structure (verb, skill, args, lane,
frames, worktree frame, work item, `do` body, and a command's shell, cwd, and
command text). A `bound=` edit is the one exception: a
bounds-only change applies to frozen work — the in-flight child's next
`reconcile` reads the new bound, a pending step keeps its retry counter and
backoff, and a spliced `do` iteration and the placeholder's body both take the
new bound, so the next iteration splices it too. Every other frozen change is
refused as a whole, logged as `hot_swap_rejected` with the offending step id,
and the run keeps executing its old plan. The same refusal covers a spec that
does not parse (`reason: "parse"`), a newly declared parameter with no default
and no stored value (`reason: "params"`), and an unreadable file
(`hot_swap_unreadable`). A refused edit writes no state and no hash, so it is
retried on every tick until the file is corrected.

An accepted swap writes the new instances, records, work set, parameters, and
budget, rewrites `spec.json`, and logs one `hot_swap` line carrying the old and
new hashes, the added, removed, and changed step counts, and the run's
iteration count.

## Specs

The `specs/` directory ships these presets:

| Kind | Spec | Shape |
| --- | --- | --- |
| Readiness-only parallel preset | `readiness-parallel.macro` | Select each live `open` or `checked` task in a bounded `parallel 4` pool, run `task_auto_check`, then `commit` each lane so the lane fold carries the repaired task file back to the run repository; `task_auto_check` never commits, and a lane with uncommitted changes is retained as evidence instead of folded. It selects no `ready`, `implemented`, or `audited` task and carries no implement, audit, finish, review, or push step. The `--agent` must be a primary/writer role such as `build` or `spin` whose permissions allow `action: subagent`, because `task_auto_check` spawns its own helper agents; a built-in `general` or `explore` subagent exposes no spawn tool and cannot run the step's helper fan-out. |
| Backlog preset | `stacked-task-loop.macro` | Select each live `implemented` or `audited` task, run the commit/audit repeat until audited, then `finish`, then `commit`, then the review/commit repeat until clean; the implemented path is audit-only, so a gap verdict leaves the task at its current status for the next run or an operator. Select each live `open`, `ready`, or `checked` task, auto-check it, run the implement/commit/audit repeat until audited, then `finish`, then `commit`, then the review/commit repeat until clean. The run carries no push *step* inside the `foreach`; a lane fold pushes the run branch. Abandons a task that cannot become ready, implement, or audit; the header names the four-token edit that makes it fail-fast. |
| Single-task template | `single-task-implement-audit.macro` | Pass `--param task_file=<name>`, select that exact task with `tasks(name=$task_file)`, run the `task_auto_check` readiness step, then implement/audit until audited, commit each round, finish, and commit. It carries no review or push *step*; a lane fold still pushes the run branch, because every `foreach` item gets its own lane, not only a parallel block. A copy run without `--param task_file=<name>` selects nothing. |
| Standalone review loop | `git-review-loop.macro` | No task: review, commit, push, repeat until clean. |

## Development

```bash
bun test
bun run typecheck
```

`make plugin-test` at the repository root runs the tests and typecheck across
the workspace.

## License

MIT. See the repository [LICENSE](../../../LICENSE).
