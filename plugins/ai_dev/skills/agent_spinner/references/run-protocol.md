# Run protocol

This reference is the procedure behind `agent_spinner`'s run-state blocks. It
covers the capability tier table, the run directory, the ledger floor, the six
parts P1 to P6, and the ledger's command reference. The ledger program sits at
`<skill dir>/scripts/run_ledger.py`. Invoke it by that absolute path, built from
the skill directory, as `python3 -B <skill dir>/scripts/run_ledger.py <verb>`.

The checks this reference points at are C1 to C10 in `references/checks.md`.
Quote them by number; that file owns their text.

## Capability tier table

Key each row by the rung the run reached and by the delivery property the probe
recorded. **Batch delivery** means a batch of spawns returns together inside
the turn. **Notice delivery** means a spawn returns at once and completion
arrives later as a notice, with or without its result. `harness_portability`
records which host shows which property. Batch and notice delivery both spawn
through the host's own sub-agent surface, the only route a helper runs on.

| Rung and delivery | What the orchestrator does | Ledger calls |
| --- | --- | --- |
| Inline floor | Run each pass from its brief file to its return file before the next brief. Label every check recall-limited, because the one context has already seen what it checks. | `brief`, `dispatch --delivery inline`, then `accept`; cross sessions at wave ends with `attach`. |
| Batch delivery | Send one wave per batch. For each helper row, write the brief and dispatch it with a one-line pointer prompt, then accept its return. Follow with `diff --add-checks` and the checker wave. The batch is the barrier, so the next step waits for the whole batch, and the gates close the wave. | `brief`, `dispatch --delivery batch`, `accept` or `accept --stdin`, then `diff --add-checks`. |
| Notice delivery | Record `dispatch LABEL` before the pass, then dispatch in the background and attach the host helper id with `dispatch LABEL --helper-id ID` without a new attempt, and wait inside the turn in bounded `accept <label> --wait` polls. A late notice re-runs `accept`, which changes nothing on an accepted row. Where the notice carries no result, send read-only helpers as a foreground batch. | `dispatch`, then `dispatch --helper-id` after spawn, `accept <label> --wait`, `accept` again on a late notice. |

There is no headless-worker row. Helpers run only as sub-agents of the host the
orchestrator runs in. `references/degradation-examples.md` works one job at the
inline floor, batch delivery, and notice delivery rows.

## Run directory

The ledger keeps one open run per working root under `.agent_spinner/`. Every
verb takes `--root DIR` to select the working root explicitly, defaulting to the
current directory; a git directory resolves to its toplevel and a
non-repository directory falls back to itself. `init` refuses while a run is
open and names `attach`.

A read-only ask that forbids writing inside the repository runs from a
non-repository temporary working root, selected with `--root DIR` on every verb
or by changing to that directory before `init`. Copy each repository file the
ask reads into the temp root before `init`, then pass the copied file's
root-relative path to `brief --target`, `snapshot`, and `--acceptance`. Path
resolution stays anchored at the working root, which holds the only copies the
ledger reads and the only files it writes, so the hashed-walk baseline covers
the copied corpus. When the working root is not a repository, `init` stores the
hashed-walk baseline and records a narrowing saying the hashed walk stands in
for the repository baseline. Write no ledger files by hand: drive every verb
through the ledger with `--root DIR` or from inside the temp root.

The directory holds `run.json`,
`roster.tsv`, `ledger.jsonl`, the baseline copies and hashes, `briefs/`,
`attempts/`, `returns/`, `snapshots/`, `diffs/`, `gates/`, `controls/`, `access/`,
`kinds/`, `items/`, `scratch/`, and `history/`. `attempts/` holds a superseded
brief once a second `brief` call re-renders a label. `.agent_spinner/scratch/` is
the orchestrator's own scratch area, where the intermediate files it keeps for
itself belong. Its own `.gitignore` hides it from git.

Every brief keeps its helper out of the directory, apart from the helper's own
brief, start marker, and return, the relayed upstream return at
`.agent_spinner/returns/<relay>.md`, and the recorded copies under
`snapshots/inputs/<label>/` and the baseline copies under
`baseline/inputs/<label>/` and `baseline/copies/`, plus any path its permission
block permits. A brief admits no live working-tree path. No brief lets a helper
run the ledger. Query the directory only
through `status`, `show <label>`, and `search`, whose Python pattern search
carries its own positive control. Host search tools may skip the directory.

The gate-scope check works like this. At `init` the ledger plants a known
positive, a file carrying a known defect, and runs each named gate at the
baseline. It records whether the gate reported the planted file. For a gate
that sees the directory, `gate` drops findings under its path and says so on
the gate line. A gate the filter cannot handle is named as a narrowing, a check
the run drops or shrinks. `init` refuses to register an auto-fix gate while run
state exists. Every recipe's orient step, where the orchestrator reads the
governing documents, runs this check before dispatch.

## Ledger floor

The ledger needs Python 3.9 or newer and checks its version at start. Where the
host cannot run python3, or asks approval for each command, keep the same files
by hand under `.agent_spinner/`: write the roster to
`.agent_spinner/roster.tsv`, one brief file per item under
`.agent_spinner/briefs/`, and a return file per accepted return under
`.agent_spinner/returns/`. Perform the same checks against the
roster, and label each mechanical check `unenforced` in the closing report. If
the ledger itself errors, record the error as a run event, continue by hand
with those same files, and label each check left unenforced.

## P1, open the run

**Trigger.** Every new run, before its first item brief. An open run re-enters
through P4 instead.

Two reasons the body leaves out. A label comes from a stable per-item slug,
because a repeated label leaves a dead helper unattributable. A nested entry
returns as a finding, because a helper handed it edits a generated surface or
fans out on its own.

1. Establish the four capabilities through `init --probe`, which renders the
   fixed probe brief and opens no run. Spawn the probe brief once per distinct
   route through the host's own sub-agent surface, covering the cheapest route
   it offers plus each registered role the host's spawn surface lists or
   accepts by name, deduplicated so a repeated route gets one row and one
   brief; never search home or configuration directories for definition files,
   and read no environment variable, configuration file, credential file, or
   secret store, and run no command that prints one. The delegation-surface
   capability records whether the host's spawn surface accepted and spawned
   through the probed route: an accepted spawn records `delegation_surface` as
   `established` on that route's probe entry, distinct from the helper's own
   nested-spawn capability. The probe brief names the canonical capability keys
   `delegation_surface`, `depth_control`, and `concurrency`, leaves the
   read-only lever to route metadata, and records no other key whose name
   contains `delegat` or `spawn`.
2. Count the read-only lever, a host setting that blocks a helper's writes, as
   established only from the host's spawn-surface role metadata for that route.
   Declare each such route with `init --probe --readonly-route ROUTE`, and a
   route without that declaration records the lever as `unverified`, never as
   `established` or `assumed_absent`. The probe's own filesystem writes settle
   nothing about this lever. Count model and depth as observed only where the
   host's spawn surface exposes the helper's settings, and otherwise state
   rigour as behaviour.
3. Establish concurrency from the first real wave, through the filesystem times
   of each file-writing helper's `.agent_spinner/returns/<label>.start` marker and its return
   file. Cap the wave size at the largest batch `harness_portability` records
   for the host until the run's waves show more.
4. Record the delivery property, whether a notice carries its result, whether
   the session offers a goal tool, and whether the host gives a later turn.
   Record each capability as established, assumed absent, or unverified.
5. Next, write orient rows for the governing documents and the requirement
   sources, each read in full. The governing documents are `CHARTER.md` in
   full, the procedure pages, and the owning skill of each touched artifact
   class.
6. Scout and validate the inventory: no blank or repeated entries, category
   counts that sum, and every exclusion counted with a reason.
7. Then run `init` over the validated inventory, orient rows included. It opens
   the run and records the baseline and each gate's gate-scope result. Every
   git call passes `--no-optional-locks`, status reads pass
   `--porcelain -z --untracked-files=all`, and diff reads pass
   `--no-ext-diff --no-textconv --no-color`.
8. Split the user's hypothesis into its readings.
9. Read the request for each pre-dispatch gate's answer, proceed on a stated
   answer, and quote it in the announcement. A pre-dispatch gate is a question
   for the user that the run settles before it sends helpers. Record a fork the
   orchestrator raises itself, such as a widening, an estimate above the stated
   guideline, or a scope question, through
   `dispose --open-fork ID --issue TEXT --question TEXT`, with the question
   stating the decision in full and naming the count and scope it turns on,
   before any write it would govern; the open user gate holds dispatch, and the
   fork record is the one `render_packet` renders once the run disposes that ID
   `surfaced` with `--packet`. On a host with no later turn, an unanswered fork
   or gate stops the run before dispatch: run `stop` so `STOP` is written,
   record its decision packet, and run `close --stopped`. A run on such a host
   uses the inline floor or batch delivery only.
10. Pilot two or three items to price the per-item cost.
11. Put every unanswered gate to the user: forks, widening, and the
    verification scope with its estimate beside any size guideline the host or
    user states (checks.md C7).
12. Write the plan before any item brief. It holds two to four helper phases,
    each one verb plus one clause naming the earlier returns it reads.
    Scouting, calibration, deterministic gates, scripted merges, validation,
    and reporting are listed as orchestrator steps. The plan holds a model and
    an effort per role, recorded with `dispatch --model M --effort E`. Where the
    host exposes a model choice, a checker may run on a model other than its
    producer's, and the report names that benefit as unmeasured. It holds the
    wave size, the bound, and the exclusions. It also holds a context
    estimate against the host window `harness_portability` records, with a
    session boundary at the first wave end past half the window. Where the
    reference records no batch or window for the host, or omits the host, use a
    fallback figure: the figure the request states, otherwise the smallest
    figure the reference records for any host. Name that figure as unverified
    in the announcement.
13. Announce all of it.

**Checks.** The probe brief names the nested `capabilities` object inside the
JSON block and that a flat top-level capability key is also accepted, and the
rendered probe brief carries the containment block naming its admitted inputs
and forbidding run state, other returns, the ledger, and writes. The
probe rows and `probe.json` show all four capabilities, each
established, assumed absent, or unverified; `accept --probe` refuses a probe
return missing any required capability, naming each missing one and leaving
`probe.json` and the roster unchanged; and the read-only lever carries a
`read_only_source` of `role-metadata` when a declared route established it and
`none` otherwise. `run.json` records the delivery
property and the goal-tool answer. The roster holds an orient row per governing
document before any item row. `run.json` carries a baseline commit, the gate
records carry their gate-scope result, and the announcement names the tier, the
plan, and the fallback figure where one was used.

## P2, render every brief from files

The run directory keeps the inputs every brief is built from: `request.txt`
verbatim, `intent.md` with its hash, and a preamble with tiered settled facts
and an unverified-premises block (checks.md C10). Each settled fact carries its
evidence tier, and the unverified-premises block lists the claims nobody has
verified yet. The directory also keeps one access file per phase, one rules file
a producer and its checker share, kind notes for classes of item that need
different treatment, and item briefs.

`brief` renders each brief from those blocks and appends the closing block.
For each non-withheld `--relay`, it copies the relayed return and the run's
`request.txt` and `intent.md` into `snapshots/inputs/<label>/` and renders the
absolute path of each copy in the brief; a `--withheld` row or a brief with no
`--relay` copies and renders none of them. Those copies, at
`snapshots/inputs/<label>/request.txt`, `snapshots/inputs/<label>/intent.md`,
and `snapshots/inputs/<label>/returns/<relay>.md`, are reserved, so `snapshot`
and a reader-row `brief --target` refuse a path resolving to one of them.
That block carries the role's return template, the return channel P3 assigns,
the END line, the no-delegation clause, the capabilities as facts, the bound,
and a labelled brief token. The brief token is a short code the return repeats
in its `brief` key. A file-writing helper's closing block carries the return
channel and the END line in one instruction, with no start-marker instruction.

Relay upstream material, meaning earlier returns, by path with a read-in-full
instruction, or paste it below a stated cap listing the trimmed identifiers. A
brief that pastes a producer's accepted finding names it with
`--pasted-from LABEL`, so the ledger tags its confirmations recall-confirmed
the way a relay's are. A relay refuses until its upstream row is accepted. The
spawn prompt is one line pointing at the brief file. Lint every brief for
byte-identical shared blocks within a phase and against its producer, relayed
or pasted, wherever the two rows sit, and for no path or command both forbidden
and permitted. Keep text a blind pass must not see out of the workspace until
that pass returns, with only its hash on the roster.

**Checks.** Every item row has a brief file under `.agent_spinner/briefs/`
before its dispatch or pass, including an inline check at the floor; a check
brief carries the approved-edit list and its edit ids when one exists. Shared
blocks hash identically within a phase and against the row's producer. No brief
lists a path or command under both permits and forbids. Each brief carries the
return template with its labelled brief token, the return channel that names
the END line as the last line, and the bound. A blind row's `input_versions`
carries only the withheld hash.

## P3, return files and the acceptance gate

A return holds optional prose and one fenced JSON block that echoes the label
first and repeats the brief token. A helper whose brief grants writes writes
`.agent_spinner/returns/<label>.md` as its last act; that return file holds the
block and then the line `END <label>` as its last line. A helper whose lever or
brief withholds writes ends its final message with the block and then the line
`END <label>` as its last line.
The orchestrator pipes that message verbatim into
`accept --probe probe:<slug> --stdin` for a probe row and plain
`accept <label> --stdin` for every other row, with the label ahead of `--stdin`
in both forms, and the closing report names every relayed return with the
literal word `relayed` and its row id as `<reporting>` requires. The template opens
with the echoed `label` and lists its keys and their shapes as the shipped
ledger renders them.

`accept` applies every rejection rule below. A rejected return's retry policy is
`SKILL.md`'s `<helper_failure>`, which also fixes when the row ends failed. A
helper that reports it cannot do its item returns status `inability`, which is
a completed result with no retry.

- Missing `END <label>` line.
- A block count other than exactly one.
- An unreadable JSON block, or one that is not an object.
- An echoed label that disagrees with the row.
- A missing or mismatched brief token.
- Any required key missing.
- A status outside `done` and `inability`.
- A verdict outside `pass` and `fail`.
- An examined entry that is not an object, a placeholder path, a `how` outside
  `full`, `searched`, and `unreachable`, or a placeholder receipt. A placeholder
  is a value that is empty, `...`, a bare identifier slot such as `<path>`, or
  only a marker word (`TODO`, `TBD`, `FIXME`, `XXX`) with optional punctuation
  or brackets; a sentence that contains a marker word passes. An HTML comment
  with text is a quoted line, an empty or whitespace-only comment is a
  placeholder, and an examined receipt found in the recorded input version skips
  the marker-only and slot placeholder check, while an empty or whitespace-only
  comment is refused even there. Paths and option ids take the marker-only rule
  with no recorded-input exemption.
- An examined path with no recorded input version, or a receipt missing from
  that recorded version.
- An examined path that resolves outside the working root's recorded input
  tree, naming the path.
- An examined path whose recorded snapshot was taken after the row was
  dispatched: a row's input snapshot must be made before dispatch, and a
  snapshot taken after `dispatched_at` is refused at `accept`.
- An examined list that does not cover an obligation.
- A checklist entry that is not an object, a verdict outside `pass` and `fail`,
  a placeholder span, or a passing line with no span.
- A finding that is not an object, a placeholder claim, severity, quote, or
  anchor, or a severity outside the ladder.
- A fork that is not an object, a placeholder issue, fewer than two or more than
  four options, an option with no stable `id` or no `cost`, a placeholder
  preferred end state, or no anchored `passages` entry: a fork carries one or
  more passages, each with its own `text` and `anchor`, and a passage with no
  text or no anchor is refused.
- An objection that is not an object, a placeholder text, a `fork` field naming
  no fork of the return, or an `option` field naming no option id of that fork.
- A blind row returning the withheld text it must not see.

Also use `accept --classify` for a free-text return, which records a classified
row that covers no path until a narrowing's `--drops` list names it; manifests
for large outputs, joins by identifier only, recall tagging from recorded
relays, and `accept --observed-model M --observed-effort E`.

`accept --log PATH` reads a host log in place of standard input. Add
`--log-format FILE` and the call becomes audit-only: the ledger reads the
helper's own tool calls through the description in that file, writes no
`.agent_spinner/returns/<label>.md`, and re-validates no return. The description is the
host's log-format description from `harness_portability`'s delegation
reference, written to a file under the run directory before the call. It
records each path the log shows read in full as tool evidence, each read
outside the row's admitted inputs — the recorded copies under
`snapshots/inputs/<label>/` and `baseline/inputs/<label>/` or
`baseline/copies/`, the relayed upstream return at
`.agent_spinner/returns/<relay>.md`, the run's per-file diffs under `diffs/`,
the row's own brief, start marker, and return, and any path its permission
block permits, never a live working-tree path named only in the brief — each
shell command
that invokes the ledger, and each spawn call. On a
row already accepted, the audit adds its records and
leaves the row's state unchanged. At the inline floor, where one context runs
every pass, `--own-session` audits the orchestrator's own session log: it skips
the description's `match` filter, records no containment incident and no
outside read, and counts only the records inside the row's own window. An
unreadable log, or a description that fails to parse or matches no call, is
refused with a non-zero exit naming what to fix, and the row's coverage stays
claimed by receipt.

**Checks.** Every accepted row has a source of `file`, `relayed`, or `log`. A
rejection is recorded as an `accept_reject` record and leaves the row at
`violation` or `failed`. A relayed row's source is `relayed` and the report
names it. `show <label>` prints the accepted records in full.

## P4, completion, waves, stop, and resume

Completion is an accepted return, and anything else is a hint to run `status`.
Before waiting on a predicate, such as a file appearing, confirm it can become
true. Poll with `accept <label> --wait`, at most 90 seconds per call. Waiting
stops at the stated bound: `accept <label> --wait` marks every attached or
inline/batch dispatched row past its bound `unreturned` rather than leaving it
`dispatched`, while an unattached notice-delivery row is excluded from that
settlement and stays `dispatched` (reported as unattached, not timed out), and
the report states
that the run stopped waiting at the bound and that the row passed its bound. Inline and batch rows remain running rows even with no helper id. A row past its bound earns the same single
re-invocation: at the inline floor it runs inline with no `dispatch` call and
records no new return or `accept` for the row, so the row keeps `unreturned`;
on a spawned tier `dispatch` moves the `unreturned`
row back to `dispatched` for its second attempt, and once that attempt also
passes its bound the next `accept <label> --wait` marks it `unreturned` again, with no
third dispatch. Work in waves, the
batches of helpers sent together: writers first, then checkers and gates, with
pending checks ahead of queued writes. A phase sized by earlier returns gets its
rows from `rows` before dispatch, and every accepted finding record is imported
and turned into its own verify row through `rows --phase verify --from-records`
before any verifier brief is written; the orchestrator refutes no finding inline
by its own read. The verdict, each stamp hand-off (checks.md
C9), and the report wait for every checker row they rest on.

Create the stop file the moment a stop or pause request arrives. On a host with
no later turn, a stop file planted before a wave pauses the run the same way.
After a stop, abort, or resume, settle in-flight rows from the net diff before
re-dispatch. Re-entry from a completion notice, a user message, or a fresh
session runs `status`, then `attach`, accepts every pending return, and then
dispatches the next open phase row with `dispatch LABEL` or opens a gate before
doing anything else. Record every row's `dispatch` before its pass runs with its
delivery marking — `dispatch LABEL --delivery inline` for an inline-floor pass,
`dispatch LABEL --delivery batch` for a batch-delivery helper, and bare
`dispatch LABEL` (notice delivery, the default) for a notice-delivery helper —
including an inline-floor pass the orchestrator performs itself; the ledger
still accepts a pending row without a dispatch record, so the orchestrator
must record `dispatch` before every pass. No roster row stays pending with no
dispatch and no gate after a re-entry turn; the reply names every open row and
gate. Resuming a helper is a separate path from
that run re-entry: a follow-up call that passes the helper's existing
`sessionID` still carries the host's required `agent`, `description`, and
`prompt`, with the item restated in `prompt`. A turn ends with the closing
report or the interim report. A reply claiming nothing is left while rows or
gates are open is a reporting error.

Where the session offers a goal tool, the continuation step arms one goal per
run, with the run directory in its objective and the run's end as its
completion condition, met when `close` exits 0 or `close --stopped` ends a
stopped run; a goal never answers a gate. Where the session offers none,
re-entry through `status` and `attach` carries the run.

**Checks.** `status` lists each open row with its deadline and each open gate.
`STOP` exists before the first post-stop dispatch, and `dispatch` refuses while
it exists. A resumed turn appends an `attach` record. A late notice accepted
again leaves the row's state unchanged.

## P5, keep shared state still

No pass runs a whole-tree version-control state command: stash, reset, clean,
commit, bulk staging, a branch switch, or a checkout or restore of other paths.
Every reading pass reads a snapshot, a file copy under `snapshots/inputs/<label>/`
made by `snapshot`, and a blind pass reads `snapshot --base`. A pass's admitted
inputs are the recorded copies under `snapshots/inputs/<label>/` and the
baseline copies under `baseline/inputs/<label>/` and `baseline/copies/`, the
relayed upstream return at `.agent_spinner/returns/<relay>.md`, the run's
per-file diffs under `diffs/`, the row's own brief, start marker, and return,
and any path its permission block permits; a brief admits no live working-tree
path. One `snapshot` call
records every path it names for the row, so a pass that reads several committed
files carries a receipt for each. The run writes no ref, tree, commit, or object
into the user's repository.

A reading brief names its files and reads each in full or searches it by
explicit path. It never searches a directory under the run directory. It
forbids scripts, network access, credentials, other helpers' transcripts, the
ledger, and any write beyond its return channel. The orchestrator holds its own
writes while a reader is out. Every pass is guarded by the baseline git reads,
and a change outside the write set stops the run.

**Checks.** `run.json` records the baseline commit and `diff` reports any
`<HEAD>` or `<stash>` change. Every reading row's brief names its files and
forbids the ledger and other helpers' transcripts. `snapshot` copies exist for
each reading row's inputs. The report states, for each snapshot a reader used,
whether the final file differs from it.

## P6, the findings ledger, decision packets, and the report

P6 holds the reading and disposition rules `<aggregation>` states, a
decision packet per fork, and the report built from the tally block. Render
each decision packet with `show --packet ID` from the records `dispose`
surfaced, rather than by hand: the fork itself is disposed `surfaced` with
`--packet PACKET-ID`, and a finding disposed `surfaced` under the same packet
id renders as a recorded objection; the report's decision packet carries that
same ledger id, including a load-bearing objection disposed `surfaced` and any
fork opened with `dispose --open-fork`. When a verify batch's known-false
control is confirmed, dispose the control finding `refuted` with its settling
`--span` and in the same batch add the re-verification rows with
`rows --phase verify --role verify --from-records <control-record-id>`, briefing each under
a new refute-by-default framing that names the record id rather than
re-rendering the failed verify brief. Coverage comes from tool evidence (checks.md
C8), and verification and confirmations are split by provenance (checks.md
C10). The report lint flags an assertion word from the table at
`report-shapes.md` `## Provenance tags` that carries no provenance tag in its
sentence. The orchestrator writes the report prose into `report.md` first with
an opening sentence carrying the answer, the tier, and helpers dispatched
against returned, runs `close`, and completes that opening sentence's
close-outcome clause in place from the exit it observed: on exit 0 it records
that `close` exited 0 (the clean-close path, where `close` runs once), and when
`close` refuses it records that there is no clean close, naming the open
condition, with a further `close` after the condition clears.

**Checks.** Every finding, incident, alternative, objection, beyond-brief,
own-authority, and dropped-suspicion record carries its disposition, and an
own-authority record written by `dispose --fork` carries its decision. Every
fork's close state follows condition 6 in the `close`
reference below, the one place the completion rule is stated. `close` writes
the current tally block into `report.md` verbatim before it evaluates the close
conditions, and every assertion word outside it
shares its sentence with a `## Provenance tags` tag. The orchestrator writes
the report prose into `report.md` first with an opening sentence carrying the
answer, the tier, and helpers dispatched against returned, runs `close`, and
completes that opening sentence's close-outcome clause in place from the exit
it observed: on exit 0 it records that `close` exited 0 (the clean-close path,
where `close` runs once), and when `close` refuses it records that there is no
clean close, naming the open condition, with a further `close` after the
condition clears.

## Command reference

Every entry below is the shipped ledger's own behaviour. Where a description and
the program differ, the program governs.

### `init`

Open a run over an enumerated list. `init --probe` prepares probe briefs and
opens no run; it needs `--cheapest ROUTE` or one or more `--role ROUTE`.

- `--unit role:item` (repeatable): one roster row, labelled `role:item`.
- `--unit-path LABEL=PATH`: the row's target path.
- `--exclude LABEL:REASON`: a counted exclusion.
- `--gate NAME=COMMAND`: registers a gate whose COMMAND carries a `{controls}`
  placeholder, and `init` refuses a COMMAND without one with an error naming
  the gate. The gate runs at the baseline for its gate-scope result.
- `--auto-fix-gate NAME`: refused; the ledger registers no auto-fix gate while
  run state exists.
- `--owned-target PATH:FAMILY:GATE`: a path whose field a named gate owns.
- `--counter NAME=PATTERN`: a counter, stored with its pattern and the
  `control` verdict the pattern earns against the ledger's known positive; a
  pattern that misses the positive is stored with `control: false` rather than
  refused.
- `--bound SECONDS`: the per-helper bound, default 900.
- `--wave N`: the writer cap, default 2; the cap bounds unchecked writes,
  counting writers in flight plus written writers whose path no accepted check
  from another row covers.
- `--phase NAME`: the first phase, default `work`.
- `--request PATH`, `--intent PATH`: the verbatim request and the intent.
- `--severity NAME` (repeatable): the severity ladder.
- `--role ROUTE` (repeatable), `--cheapest ROUTE`: probe routes, one probe row
  per distinct route.
- `--readonly-route ROUTE` (repeatable): a probe route the host's spawn surface
  declares read-only, which is the only source the read-only lever is read from.
  It applies to `--probe` alone, and `init` refuses it otherwise.
- `--probe`: prepare probe briefs only.
- `--root DIR`: the working root that holds `.agent_spinner/`, accepted by
  every verb and defaulting to the current directory. A non-repository temp
  root records the hashed-walk narrowing at `init`; a read-only ask copies each
  repository file it reads into that root and passes the root-relative path to
  `brief --target`, `snapshot`, and `--acceptance`.

### `attach`

Re-enter an open run. It prints the run id, the state, whether HEAD moved, the
tree guard, and each pending return, and appends an `attach` record.

### `brief`

Write one helper's instructions and record its brief hash and token. A writer
row whose target is an owned target is refused until an answered fork names
that path: a `fork` record whose `path` field names the target, together with
the `gate_answered` record whose `gate_id` names that fork's id or the packet
id its `surfaced` disposition carries. An `own_authority` record never counts
as that answer, and an answer the request supplies is recorded as that
`gate_answered`.

- `label` (positional): the roster row.
- `--phase NAME`: the phase this brief belongs to.
- `--body TEXT`, `--body-file PATH`: the per-item brief.
- `--shared-file PATH`: the shared block, default the run preamble.
- `--relay LABEL` (repeatable): an accepted upstream return to relay; on a
  non-withheld row `brief` copies it to
  `snapshots/inputs/<label>/returns/<LABEL>.md` along with `request.txt` and
  `intent.md`, records their versions, and renders their absolute paths.
- `--pasted-from LABEL` (repeatable): an accepted producer whose finding the
  brief pastes below its stated cap, so its confirmations are recall-confirmed.
- `--withheld`: read withheld text from standard input and record only its hash.
- `--obligation PATH` (repeatable): a path the return's examined list must cover.
- `--permit-path PATH`, `--forbid-path PATH`, `--permit-command CMD`,
  `--forbid-command CMD` (each repeatable): the permission block.
- `--checker`: mark the brief as a checking pass and warn on steering words.
- `--kind KIND`: the row's kind.
- `--depth N`: the row's depth.
- `--target PATH`: the row's target path; an absolute target is resolved before the copy, so an in-project absolute path is recorded relative to the project root and a target that resolves outside the project is refused with a named error.
- `--stamp-owner NAME`: the record id this row's stamp belongs to.
- `--acceptance PATH[#Heading]`: the acceptance source the numbered checklist
  must cover. `brief` reads the source's list items, or the section the
  heading names, and refuses a checklist with fewer lines than items or one
  whose lines omit an item, naming each unmatched item. It records the
  source's version on the row.

Every check pass, including an inline check at the floor, opens on its own
brief file under `.agent_spinner/briefs/` written with `brief` before the pass
runs. When an approved-edit list exists, the checker brief carries the
approved-edit list and its edit ids, and the checker maps every hunk to a brief
line or an approved-edit id.

A second `brief` call for one label keeps the earlier text at
`attempts/<label>.<n>.txt`, outside the `briefs/` tree, writes the new text to
`briefs/<label>.txt`, and appends a `rebrief` ledger event carrying both hashes.
A corrected re-brief is therefore a recorded event, not a brief a second call
silently overwrote.

A non-probe row's brief is its dispatch prerequisite: the brief file under
`.agent_spinner/briefs/<label>.txt` and the row's recorded `brief_hash` must
both exist, and `dispatch` refuses a non-probe row whose brief file is missing
or whose `brief_hash` is empty.

### `dispatch`

Record that a helper was sent, or that an inline-floor pass is starting on the
row. Every row's pass begins with its `dispatch` record, including a pass the
orchestrator performs inline. Record `dispatch LABEL` before the pass, then
attach the host helper id afterward with `dispatch LABEL --helper-id ID`
without starting a new attempt: on an already-`dispatched` row, a supplied
`--helper-id`, `--model`, `--effort`, `--route`, or `--delivery` that differs
from the row's recorded value updates that field, keeps `attempts` and
`dispatched_at`,
and appends an attach record. A plain repeat `dispatch` on a `dispatched` row,
including one carrying only values already recorded, is refused and leaves the
row unchanged. A writer row on an owned target is refused on the same terms
as `brief`, so no dispatch follows a brief the refusal held. `dispatch`
refuses a non-probe row whose brief file `briefs/<label>.txt` is missing or
whose `brief_hash` is empty, leaving the roster and ledger unchanged; only the
`phase: probe`, `kind: probe` row `init --probe` writes is exempt.

- `label` (positional): the roster row.
- `--helper-id ID`: the host's identifier for the helper, attached to the
  same attempt on an already-`dispatched` row.
- `--delivery notice|inline|batch`: the dispatch delivery, stored on the row
  and the `dispatch` record. `notice` is the default; an `inline` or `batch`
  row counts as a running row even with no helper id, while a dispatched
  `notice` row with no helper id is unattached.
- `--model M`, `--effort E`: the requested model and effort.
- `--route ROUTE`: the spawn route.

### `accept`

Take in a helper's return. A row's input snapshot must be made before
dispatch: `accept` refuses an examined path whose recorded snapshot was taken
after the row's `dispatched_at`, while an equal or earlier snapshot time, a
brief-written copy with no recorded snapshot time, and a row with no
`dispatched_at` stay accepted.

- `label` (positional): the roster row.
- `--stdin [LABEL]`: read the verbatim final message or a piped host log from
  standard input; records the return as relayed.
- `--source relayed|log`: the source tag for a stdin return.
- `--log PATH`: read a host log file instead of stdin.
- `--log-format FILE`: audit the helper's own log through the caller's
  description file. It writes no return and re-validates nothing, and it
  records tool evidence, outside reads, ledger calls, and spawn calls.
- `--own-session`: audit the orchestrator's own session log at the inline
  floor. It skips the description's `match` filter and records no containment
  incident and no outside read.
- `--observed-model M`, `--observed-effort E`: record the observed values.
- `--wait`: poll up to 90 seconds for dispatched rows to return. An unattached
  notice-delivery row (a dispatched row with no helper id and notice delivery)
  is reported as unattached and is neither waited on nor timed out: naming one
  with no return file at `.agent_spinner/returns/<label>.md` exits non-zero
  naming it unattached and leaves it `dispatched`, and its next move is to
  retry the spawn and attach the host id with `dispatch <label> --helper-id ID`
  (which updates the already-`dispatched` row without a new attempt), or
  `close --stopped` when the run stops without that spawn. An attached row
  past its bound is marked `unreturned` and waiting stops at the stated bound;
  inline and batch rows remain running rows and settle the same way. An inline
  re-invocation of that row calls no `dispatch`, records no new return or
  `accept`, and leaves it `unreturned`, while on a spawned tier `dispatch`
  moves it back to `dispatched` for its second attempt and a further
  `accept <label> --wait` marks it `unreturned` again with no third dispatch.
- `--classify TEXT`: accept a free-text return as a classified row. The
  classification text closes the row, and the row covers no path until a
  narrowing's `--drops` list carries its label; `close` refuses a changed path
  whose only check is a classified row no narrowing names.
- `--probe`: accept a probe return, record its capabilities from a nested `capabilities` object or flat top-level capability keys, refuse a return missing any required capability naming each missing one, and import the return's record lists as plain `accept` does.

### `rows`

Add rows for a later phase.

Every accepted finding record is imported and turned into its own verify row
through `rows --phase verify --from-records <pattern>` before any verifier
brief is written, and the orchestrator refutes no finding inline by its own
read. The scope is every accepted finding record, including a survey return's
findings and findings that drive no write; even when no writer brief follows,
every accepted finding record still gets its verify row before the run reports.

- `--phase NAME`: required.
- `--from-records PATTERN`: one row per matching finding, incident,
  own-authority, or confirmation record.
- `--from-repair-list`: one row per repair-list entry.
- `--from-gaps LABEL`: one row per gap record from that row.
- `--role ROLE`: the new rows' role, default `check`.
- `--add ROLE:ITEM` (repeatable): append a new-phase `role:item` row with the
  field set `init` writes, recording a `row_added` ledger event. It refuses a
  label already on the roster and a case-folded slug collision with any
  existing or same-batch row before writing anything, and it is mutually
  exclusive with `--from-records`, `--from-repair-list`, and `--from-gaps`.
- `--unit-path LABEL=PATH`: the added row's target path, spelled `LABEL=PATH`
  on the command line (for example
  `--unit-path draft:structure=docs/structure.md`).

### `dispose`

Record what became of each record.

- `--id PATTERN`: the record ids to dispose.
- `--disposition applied|refuted|surfaced|deferred`: the disposition.
- `--tag TAG`, `--span SPAN`, `--packet PACKET`, `--pointer POINTER`: its detail.
  A `surfaced` disposition carries the `--packet PACKET` id the report's
  decision packet names.
- `--recommend TEXT`, `--why TEXT`: the recommendation and reason a surfaced
  packet closes with.
- `--path PATH`, `--routed GATE`: record `routed` as a changed-path disposition
  for a path `init` recorded as stamped or marked. The gate must be the owner
  `init` recorded for that path. With `--open-fork`, `--path PATH` needs no
  `--routed`: it is recorded on the fork record as the changed path the fork is
  about, so a fork raised over a stamped or marked changed path clears `close`
  condition 10 once that fork is answered.
- `--path PATH`, `--outside-source REASON`: record an `outside_source` path
  disposition for a path the run did not write, with the non-empty `REASON` the
  orchestrator gives. It requires `--path PATH` and a non-empty reason, and is
  mutually exclusive with `--routed` and `--open-fork` on the same call. `diff`
  attributes the path to `outside source` when no writing row owns it, `close`
  condition 3 accepts it as covering the changed path, and `close` condition 5
  accepts it as disposing the stray path; a writing row's attribution and check
  requirement still win on a path it owns.
- `--narrowing TEXT`, `--drops LABEL[,LABEL...]`, `--rows LABEL[,LABEL...]`: a
  named narrowing, the roster labels its `--drops` list carries, and the
  pending rows it retires as `dropped`. `--narrowing` alone records a narrowing whose
  `--drops` list is empty. `--drops` splits on commas, refuses a
  label no roster row carries, and stores the resolved labels. The list records
  coverage only and changes no row's state: a check row closed by
  `--classify` covers its path only when this list names that row. Every label
  `--rows` names must be a pending roster row; the verb refuses the whole call
  otherwise and changes nothing. A narrowing is check-removing when any
  `--rows` or `--drops` label names a roster row for which `row_is_checker`
  holds, covering kind `check`/`checker`/`recheck` and role
  `check`/`checker`/`verify`/`verifier`/`recheck`. A check-removing narrowing opens one
  `user_gate` before its narrowing and dropped records, with a deterministic
  `narrowing:<n>` id never reused across answered or open gates; the narrowing
  record carries that id as `gate`, and the gate's `question` names the
  narrowing text, the dropped labels, and the dropped label count. Answer the
  gate with `dispose --gate ID --answered TEXT`; `close` and `close --stopped`
  refuse it as an unanswered user gate until then. A narrowing that removes no
  check row opens no gate.
- `--open-fork ID`, `--issue TEXT`, `--question TEXT`: record a fork the
  orchestrator raises itself as a `fork` record and an open `user_gate` under
  the same `ID`, before any write it would govern. `--issue` is the fork's
  issue sentence, and `--question` is the gate's full question, naming the
  count and scope the decision turns on. Repeatable `--option ID=TEXT` and
  `--passage TEXT` fill the packet body, with the request recorded as each
  passage's anchor; when no `--passage` is given, the issue stands as the
  request passage. Repeatable `--cost ID=COST` gives one `--option` its cost,
  which the packet renders beside that option. `--path PATH` records the
  changed path the fork is about on the fork record, which is what clears
  `close` condition 10 for a fork raised over a stamped or marked path once
  that fork is answered. The verb refuses an `ID` the ledger already holds,
  and a `--cost` that names no `--option` id.
- `--open-gate ID`, `--question TEXT`: open a user gate.
- `--gate ID`, `--answered TEXT`: answer a user gate. Naming a surfaced
  fork's packet id answers that fork, and it also answers the user gate
  `dispose --open-fork` opened under the fork's id, so the packet route alone
  clears the gate and lets the run close.
- `--fork ID`, `--own-decision TEXT`: record an own-authority decision.
- `--flag LABEL`, `--reason TEXT`: flag a row.

### `diff`

Measure what changed against the baseline. Each changed path is attributed to a
writing row, `orchestrator`, or `outside source`; an outside-source path
disposition gives `outside source` only where no writing row owns the path.

- `--add-checks`: add a `check:<slug>` row per changed path. A homogeneous
  class of changed paths whose edits share one edit kind and one acceptance
  contract may instead take one grouped check row through `--group`, whose
  checker reads every covered path's diff against the baseline; a grouped path
  gets no per-path `check:<slug>` row, and every changed path outside the named
  groups keeps its own. New ignored residue is the exception: it lands as one
  aggregate `<ignored-residue>` change carrying the integer `ignored_total`
  and a capped `diffs/ignored-residue.diff` that lists the first 50 paths, and
  it creates no `check:` row, so the `new-ignored-residue` flag stays visible
  in the diff record while a large ignored tree stays one record rather than
  one dispatchable row per file. A changed path whose `check:<slugify(path)>`
  label matches an existing grouped check row that does not cover it is refused
  rather than attached to that row.
- `--group NAME=PATH[,PATH...]` (repeatable, valid only with `--add-checks`):
  create one `check:<slugify(NAME)>` roster row with kind `check` and an empty
  single `path`, append one ledger `check` record carrying `paths` as the
  ordered covered-path list, and attach that label to each covered path's
  change. Every named path must be a current non-angle-bracket change, appear
  in no other group, carry no per-path `check:<slugify(path)>` row, and carry
  no other grouped check row; each group name must be non-empty, its slug
  unique among groups, and its slug different from every changed path's slug.
  A refusal leaves the roster, ledger, and `run.json` changes unchanged.
  Re-running the same group with the same covered paths re-attaches its label
  without adding a second row or check record; a group that changes an existing
  grouped row's covered paths is refused.
- `--approved-edits PATH`: map changed blocks to approved edits.
- `--count`: print each counter's known-positive count, failing closed on a
  pattern that misses the positive and storing each counter it accepts with
  `control: true`.
- `--counter NAME=PATTERN` (repeatable): register a counter.

### `gate`

Run a check command.

The contract: a `{controls}` placeholder in the ARGV is replaced with the
gate's recorded controls directory before the command runs, an ARGV without one
runs verbatim with exactly its own arguments, and an ARGV after `--` that is
empty selects the registered argv. The registered argv is the gate's control
re-run: it renders `{controls}` against the same recorded controls directory
`init` planted the known positive in, so its expected exit status is that
gate's recorded `baseline_rc`.

- `name` (positional): the gate's name.
- `--expect exit0|nonempty|count`: what makes the gate pass. `count` passes only
  when at least one registered counter carries `control: true`; a run with
  counters but none passed records `ok: false` and exits non-zero.
- `--on-baseline`: record the result as the baseline.

### `snapshot`

Make read copies for one row. Each copy lands at
`snapshots/inputs/<label>/<path>`, the location `recorded_input_path` reads and
`brief --target` writes, so one call records every mandated input of a reading
row and `accept` finds a recorded version for each examined path. A row's
input snapshot must be made before dispatch: each call records a UTC ISO 8601
`snapshotted_at` timestamp with microseconds under
`run["snapshots"][<label>]` and appends a ledger event carrying the same time,
and `accept` refuses an examined path whose recorded snapshot time is later
than the row's `dispatched_at`. A path
resolving to a reserved brief input copy (`request.txt`, `intent.md`, or
`returns/<relay>.md` under the same label) is refused with a named error before
anything is copied. A path resolving outside the project is refused with a named
error before anything is copied, so copies stay under the run directory; an
absolute path inside the root is normalized to a root-relative path and copied
under the label.

- `label` (positional): the snapshot label.
- `paths...` (positional): the files to copy; one call records them all.
- `--base`: copy each path at the baseline commit instead of the working tree.

### `status`

Show where the run stands: run id, open or closed, the tally, each open row
with its deadline, each open gate, the repair list, each stamped path awaiting
routing with its owning gate, the open packet ids, each blind row with its
derived label, the stray paths block, the resume hashes, and the
start-to-return intervals. An unattached notice-delivery row is reported as
unattached rather than as a running helper: `status` counts only attached and
inline/batch dispatched rows as dispatched running rows, prints the unattached
dispatched rows separately as `unattached dispatched rows: N`, and marks each
unattached row's open-row line with the token `unattached`. The stray paths block lists the working-root paths
git reports as untracked that the run recorded no disposition for and that the
baseline status did not already carry; it leaves tracked paths to `close`'s
condition 5, which refuses every undisposed path.

### `show`

Print one row's records in full. Takes `label` (positional), or
`--packet ID` to render the decision packet surfaced under that id in the
shape `references/report-shapes.md` defines. It refuses an id with no surfaced
fork, and refuses a fork that carries no anchored passage, naming the missing
passage.

### `search`

Run a pattern search over the run directory. Takes `pattern` (positional). It
plants its own positive control and fails when the control does not match.

### `stop`

Create `STOP` so nothing new is dispatched.

### `close`

End the run. It prints the tally block, then one
`incident: <id> [<disposition>] <text>` line per incident record in ledger
order, and refuses with a non-zero exit while any close condition holds:

1. A row that is not terminal. `close --stopped` is the exception: it settles each
   `pending` row to `dropped` and each `dispatched` or `unknown` row to
   `unreturned`, recording the original state and a reason on a `stopped`
   record, and a `violation` row still refuses.
2. A finding, incident, alternative, objection, beyond-brief, own-authority,
   or dropped-suspicion record has no disposition. An own-authority record
   written by `dispose --fork --own-decision` carries its decision and is its
   own disposition; one imported from a return takes `dispose --id`.
3. A changed path has no accepted check, gate, or taken-on-word disposition.
   An accepted grouped check row covers every changed path its check record's
   `paths` list names, and an unaccepted grouped row covers none of them; a
   row closed by `accept --classify` covers its path only when a narrowing's
   `--drops` list names it. An outside-source path disposition covers a changed
   path that no writing row owns; a writing-row path still requires its accepted
   check or gate.
4. A change is unattributed.
5. The tree guard sees an undisposed path, HEAD moved, or the stash changed. An
   outside-source path disposition disposes the path it names, so a stray path
   carrying that disposition is no longer reported.
6. A fork carries a `surfaced` disposition and no answer record, a fork is not
   surfaced and carries no own-authority decision, or a user gate is
   unanswered. An answer record is a `gate_answered` record whose `gate_id`
   names the fork's gate id or the packet id its surfaced disposition carries,
   and it clears a surfaced fork; an own-authority decision clears only a fork
   the run never surfaced. A check-removing narrowing opens such a user gate,
   and `dispose --gate ID --answered TEXT` answers it before `close` or
   `close --stopped` passes.
7. `report.md` does not carry the current tally block. `close` writes the
   current tally block into `report.md`, replacing an existing `TALLY-BEGIN` to
   `TALLY-END` region or inserting one, before it evaluates these close
   conditions, so a normal `close` writes the current tally block while
   `close --stopped` writes the settled block.
8. An accepted, inability, or failed row has no recorded source.
9. A checker sits below its producer with no flag naming it.
10. A changed path `init` recorded as stamped or marked has no answered fork
    naming the path, whatever the write changed; a routed disposition alone
    never clears it. A routed disposition that postdates the path's first writer
    dispatch fails this condition naming the path, and a `path` field on a fork
    record clears the path only as that answered fork.
11. The report carries an assertion word from the table at
    `references/report-shapes.md` `## Provenance tags` in a sentence with no
    provenance tag, outside the tally block. The lint matches each word as a
    whole word, case-insensitively, ignores hyphenated compounds, judges prose
    only, and exempts every line from `TALLY-BEGIN` through `TALLY-END`. The
    code and path shapes it skips are stated once in
    `references/report-shapes.md` `## Provenance tags`.

`close --stopped` settles the non-terminal rows before it evaluates these
conditions: `pending` becomes `dropped` under `close --stopped`, `dispatched`
and `unknown` become `unreturned` under `close --stopped`, and both paths write
their tally block into `report.md` before evaluating the close conditions, a
normal `close` writing the current tally block and `close --stopped` the
settled block; `close --stopped` prints the modified, untouched, unknown, not
dispatched, and violation rows.
The `unknown` and `not dispatched` lists show each settled row's pre-settlement
state from its `stopped` record. For a changed path that no accepted check,
gate, or taken-on-word disposition covers, the path-level `stopped` record
`close --stopped` appends is the disposition that clears condition 3.

### Roster columns

`label`, `phase`, `role`, `item`, `path`, `kind`, `state`, `attempts`,
`brief_hash`, `input_versions`, `helper_id`, `spawn_route`, `model_req`,
`effort_req`, `model_obs`, `effort_obs`, `dispatched_at`, `start_marker_time`,
`returned_at`, `source`, `stamp_owner`, `verdict`, `read_only_declared`
(`readonly` on a probe row whose route the host declares read-only, empty
otherwise), `delivery` (`notice`, `inline`, or `batch`, defaulting to `notice`).

The states are `pending`, `dispatched`, `violation`, `accepted`, `inability`,
`failed`, `unreturned`, `unknown`, and `dropped`.

### Return contract

A writing helper's return file holds optional prose, exactly one fenced JSON
block, and the line `END <label>` as its last line; a read-only helper's final
message ends with the same block and the line `END <label>` as its last line.
The block is an object with these keys: `label`, `brief`,
`status` (`done` or `inability`), `verdict` (`pass` or `fail`), `examined`,
`checklist`, `findings`, `forks`, `objections`, `beyond_brief`, `incidents`,
`own_authority`, `alternatives`, `brief_corrections`, `dropped_suspicions`,
`notes`.

- `examined` is a list of objects with `path`, `how` (`full`, `searched`, or
  `unreachable`), and `receipt`, which repeats a verbatim line from the recorded
  input version and may omit ANSI CSI and OSC escape sequences from it. `accept`
  resolves each `path` relative to the working root with `norm_path`: an absolute
  in-root path normalizes to its root-relative form, a path resolving outside the
  working root is refused as outside the recorded input tree, and the normalized
  path must name a recorded input copy (snapshot, baseline input, or baseline
  copy), never the live file. Every path passed to `brief --obligation` must
  appear in `examined`; the rendered closing block lists the row's obligation
  paths when it has them. A path under the row's own
  `snapshots/inputs/<label>/` or `baseline/inputs/<label>/` maps to the
  repo-relative file it copies, and `accept` records and counts that original
  path.
- `checklist` is a list of objects with `verdict` (`pass` or `fail`) and `span`.
- `findings` is a list of objects with `claim`, `severity` (on the ladder),
  `quote`, `anchor`, `verdict` (confirmed, narrowed, refuted, or right diagnosis
  with a different fix), `confidence` (high, medium, or low), and `claim_type`
  (defect, residual, class, or receipt). The last three are optional on a
  legacy return; `accept` records each default it applied in the finding's
  `defaults` list.
- `gaps` is an optional list beside `findings`, one object per gap unit
  carrying that gap unit's full brief.
- `confirmations` is an optional list beside `findings`, one object per cleared
  unit carrying the unit's `path` and the `span` that cleared it.
- `forks` is a list of objects with `issue`, two to four `options`,
  `preferred`, and `passages`. Each option object carries a stable `id`, its
  `text`, and its `cost`. `passages` is a list of one or more objects each
  holding `text` and `anchor`, naming verbatim each passage the fork touches; a
  fork that touches only the request names the request sentence as its passage.
  `accept` refuses a fork that carries no anchored passage, and `show --packet`
  refuses to render one. A fork whose change touches a stamped or marked path
  carries `path`, the path the fork names; that `path` field clears condition 10
  for the path it names only once the fork is answered, which also lets the
  path's writer `brief` and `dispatch` through, so the owning gate is handed
  the choice rather than the orchestrator silently editing a stamp another family owns.
- `objections` is a list of objects with `text`, a `fork` field naming the fork
  the objection answers, and an `option` field carrying an option id of that
  fork. `accept` refuses an entry whose `option` names no option id of the fork
  its `fork` field names, and names that option.
- `own_authority` is a list of objects whose optional `page` field names the
  page the entry covers. `<skill dir>/scripts/run_ledger.py` attributes a
  changed path to the accepted writing row whose return names that path in
  `examined` or in an `own_authority` entry's `page` field when no writing row
  carries the path.

Channels are `file` (a helper that may write leaves `.agent_spinner/returns/<label>.md`),
`relayed` (a withheld helper's final message piped to `accept --stdin`), and
`log` (a host log read through `accept --log` or a piped log). A file-writing
helper writes a `.agent_spinner/returns/<label>.start` marker as its first act; the ledger
records its time.
