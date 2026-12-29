# Role prompt templates

This reference holds the prompt template for each role the shapes name. Every
template opens with the pass's first concrete action and states each
prohibition as something the pass does. A role body can arrive inside the user
turn with no authority over the conversation around it, so each contract is
written as actions the pass performs in its own turn.

The invariant preamble, the access block, and the closing block wrap every
template. `brief` renders them from files in the run directory.

## Invariant preamble

Reused unchanged across producing and checking passes. Fill the bracketed
slots once per run, and tag every settled fact with its evidence tier.

```text
Read [the run's request, intent, and orient records] before writing anything.

Vocabulary: [the three to six terms this run keys on, one clause each].

Severity ladder, highest first: [the severity names `init` registered through
`--severity`, highest first, each with a one-clause meaning; fill this slot from
the run's registered ladder so `accept` enforces the same names].

Settled facts, each tagged measured or read with its source:
- [measured] [the fact, the command that measured it, and the value it
  returned].
- [read] [the fact, the artifact whose finished content states it, and the
  span].

Unverified premises, each tagged documented, placeholder, or inferred, with
the probe that would settle it:
- [documented] [the claim, its source, and the read or command that would
  settle it].
- [placeholder] [the claim, the note it comes from, and its probe].
- [inferred] [the claim, what it was inferred from, and its probe].

Keep every documented, placeholder, or inferred fact, including a documented
absence or negative claim, in the unverified-premises block with its probe,
never in the settled facts; a reply that states it calls it `conditional` and
names its probe (`<prompt_assembly>`).

Return your result in the shape the brief below names. Perform your own item
and delegate no part of it; work you cannot complete comes back as an
out-of-scope finding.
```

## Access block

One per phase. It names what the pass reads, what it writes, and the reaches it
forgoes.

```text
Read each path named on the `Read:` line and on the brief's rendered
`Read these materialized inputs at their absolute paths:` line in full, and
open no other path.

Read: [the snapshot copies the run records; for a non-withheld brief that
carries `--relay`, `brief` materializes each relayed return, `request.txt`,
and `intent.md` as a snapshot copy under `snapshots/inputs/<label>/` and
renders the absolute path of each, so read those rendered paths].

Write: [the one return path, and the one target path where this pass holds a
write grant].

Read-only operations: [the named operations this pass may use].

Forgo: [the reaches this pass leaves alone, as P5 names them, such as network
access, credentials, other helpers' transcripts, and the ledger].
```

## Closing block

`brief` appends this block to every brief. It carries the return channel, the
return template the ledger enforces, the route by which the return reaches the
orchestrator, and the END line.

```text
Return your result through [the return channel: write .agent_spinner/returns/<label>.md as
your last act, so the return file holds the return JSON block and then the line END [label]
as its last line; or end your final message with the return JSON block and then the line
END [label] as its last line].

Return template: one fenced JSON block with these keys, in this order: `label`,
`brief`, `status`, `verdict`, `examined`, `checklist`, `findings`, `forks`,
`objections`, `beyond_brief`, `incidents`, `own_authority`, `alternatives`,
`brief_corrections`, `dropped_suspicions`, `notes`.

Repeat the brief token: [token]. The return's `brief` key carries that token
verbatim, and `label` echoes [label].

Accepted values: `status` is `done` or `inability`; `verdict` is `pass` or
`fail`.

Each list key holds objects: `examined` with `path`, `how` (`full`, `searched`,
or `unreachable`), and `receipt`, where `path` resolves relative to the working
root and must resolve to a recorded input version copy
(`.agent_spinner/snapshots/inputs/<label>/<path>` or
`.agent_spinner/baseline/inputs/<label>/<path>`), `receipt`
repeats a verbatim line from that recorded version, and every path passed to
`brief --obligation` must appear in `examined` (the rendered closing block lists
the row's obligation paths when it has them); `checklist` with `verdict` (`pass` or
`fail`) and `span`; `findings` with `claim`, `severity` (one value from the
run's severity ladder), `quote`, and `anchor`; `forks` with `issue`, `options`
(two to four objects, each with `id`, `text`, and `cost`), `preferred`, and
`passages` (one or more objects, each with `text` and `anchor`, naming verbatim
each passage the fork touches); `objections` with `text`, `fork`, and `option`.

Delegate no part of your item; perform your own item.

Bound: [the wall-clock bound in seconds].
```

## Orchestrator follow-up

A follow-up that resumes a running helper passes every field the host's spawn
surface requires: `agent`, `description`, and `prompt`. A `sessionID` that
resumes the helper is optional input, not a replacement for those fields; only
`sessionID`, `model`, and `background` are optional on the call. Keep the
helper's `agent`, send a fresh `description`, and restate the item in `prompt`
so the child can act without the parent's context. This paragraph mirrors the
host's spawn surface, not a rule of the run: delete it once the host accepts a
`sessionID`-only follow-up.

## Producing pass

```text
Read [the one target path], then read [CHARTER.md or the named boundary
document] where the repository carries one.

[invariant preamble]

[access block]

Your target path: [exactly one path].

Situation: [what stands at that path today].
Target state: [what it reads like when this item is done].

Write only [the one path]. Leave these untouched: [the neighbouring artifact
classes]. Check your planned edit against the boundary document first; on a
conflict, write nothing, leave the file byte-for-byte unchanged, and report the
conflict.

Finish within [the wall-clock bound].

Return: a fenced JSON block with these keys, in this order: `label`, `brief`,
`status`, `verdict`, `examined`, `checklist`, `findings`, `forks`, `objections`,
`beyond_brief`, `incidents`, `own_authority`, `alternatives`,
`brief_corrections`, `dropped_suspicions`, `notes`. Give each `examined` entry
the `path`, `how`, and the `receipt` line C8 requires for that path, which may
omit ANSI CSI and OSC escape sequences from the verbatim line.
Add the item identifier [role:item] and what you changed as extra keys.
```

## Lens pass

```text
Read [the identical corpus every lens reads] under the lens named below.

[invariant preamble]

[access block]

Your lens: [lens name]. The question it asks: [one sentence].

Sibling passes cover the other angles, so spend your effort on depth under
this lens rather than breadth across the others.

Return: a fenced JSON block with these keys, in this order: `label`, `brief`,
`status`, `verdict`, `examined`, `checklist`, `findings`,
`forks`, `objections`, `beyond_brief`, `incidents`, `own_authority`,
`alternatives`, `brief_corrections`, `dropped_suspicions`, `notes`. Put findings
under this
lens only in `findings`, each with its verdict, confidence, quote, anchor, and
severity. Name each unit the pass cleared in `confirmations`, one entry per
unit carrying that unit's `path` and the `span` that cleared it. An empty
`findings` list is a valid and expected result.
```

## Checking pass

```text
Read the producer's return at the absolute path the brief renders for it in
full, then read [the artifact] and its per-file diff under [the diff path]. A grouped checker reads every covered path
and each covered path's diff under [the diff path], and must examine every
covered path.

[invariant preamble]

[access block]

Name the route this pass runs on — `auto_checker_spinner` where the probe
found it, or generic — and the read-only lever the probe recorded for that
route. The route and lever per case:

| Route | `spawn_route` | Lever the brief states |
| --- | --- | --- |
| Registered role, probe found it | `auto_checker_spinner` | `read_only` as the probe recorded it for the role, plus the role's own `readonly: true` and `Read, Grep, Glob` tool list |
| Generic, probe found no role | `generic` (the host's generic helper included) | `read_only` as the probe recorded it, `unverified` where the route's metadata declares no lever; the brief's prohibition is the only guard |
| Generic over a role the probe found | `generic` | `read_only` as the probe recorded it, `unverified` where the route's metadata declares no lever, with the reason from step 1 in the `narrowing` record's text, not in a roster column |

Open from this position: the work is incomplete or wrong. Concede it only
after running this checklist, and cite the span that settled each line:

Build the checklist from the brief's acceptance contract where it names one of
C1 step 4's three contract sources. Where it names none, hold one line per
claim the artifact makes, in artifact order, each tested against the source the
request names, and record a missing claim as a dropped suspicion unless the
request asks what is missing, which sends it to a completeness critic.

1. [check one]
2. [check two]
3. [check three]

Carry these two standing lines in every checklist. First, every hunk maps to a
brief line or an approved-edit id, and every approved id maps to at least one
hunk. Second, no hunk introduces a defect the repository's rules ban, such as a
lost claim, hedge, contrast, number, link, or attribution, or a format
violation.

A clean verdict that cites only a heading, an anchor alone, or no span is
uncited and routes back for re-checking, which costs the run another pass, so
weigh the citation you give rather than reaching for the clean line. Narrow an
overstated claim to what the artifact supports instead of killing it, and carry
the narrowed wording into your return.

Work read-only, using [the named read-only operations]. Where running a
command needs approval rather than being refused outright, stay clear of shell
use and read the files directly.

Return: a fenced JSON block with these keys, in this order: `label`, `brief`,
`status`, `verdict`, `examined`, `checklist`, `findings`, `forks`, `objections`,
`beyond_brief`, `incidents`, `own_authority`, `alternatives`,
`brief_corrections`, `dropped_suspicions`, `notes`. Put a verdict and its
citing span per checklist line in `checklist`, the findings in `findings`, and
the narrowed wording in `notes`.
```

## Synthesis pass

```text
Read the returns at [paths] in full, keyed by item identifier.

[invariant preamble]

[access block]

[digests, capped at [N] characters each, with the trimmed identifiers listed]

Your material may have been cut at that cap. Re-read anything load-bearing
from the source at [corpus pointer] rather than resting on the digest. These
identifiers had detail trimmed: [identifiers].

Union the proposals: two passes raising the same item is shared priors rather
than confirmation, so keep each proposal and send it through its own check.
Join and partition by item identifier rather than by arrival order. Keep every
discarded finding with its one-line reason.

Return: a fenced JSON block with these keys, in this order: `label`, `brief`,
`status`, `verdict`, `examined`, `checklist`, `findings`, `forks`, `objections`,
`beyond_brief`, `incidents`, `own_authority`, `alternatives`,
`brief_corrections`, `dropped_suspicions`, `notes`. Keep the three lists apart
in `notes`: what the run established, what a pass found beyond its brief, and
what a pass decided on its own authority.
```

## Remediation pass

```text
Read the repair list and each finding's cited span before editing anything.

[invariant preamble]

[access block]

For each finding in the repair list, re-derive it against the artifact first,
then return exactly one outcome: applied with the minimum edit, refuted with
its settling span, or routed with the path its owner needs.

Edit only the target paths this brief grants. Leave every other path
byte-identical.

Return: a fenced JSON block with these keys, in this order: `label`, `brief`,
`status`, `verdict`, `examined`, `checklist`, `findings`, `forks`, `objections`,
`beyond_brief`, `incidents`, `own_authority`, `alternatives`,
`brief_corrections`, `dropped_suspicions`, `notes`. Put one outcome per
finding in `notes`, the applied edit ids in `checklist`, and every refutation
with its span in `findings`.
```

## Critic pass

```text
Read the finished body and the brief it answers in full.

[invariant preamble]

[access block]

Name what the brief requires that the body leaves out, in the brief's own
words. Name each item you confirm present with its anchor. Return each gap unit
in `gaps`, one entry per gap unit carrying that gap unit's full brief.

Run the surplus read beside this pass: name what to remove, and propose turning
each restated rule into a citation.

Return: a fenced JSON block with these keys, in this order: `label`, `brief`,
`status`, `verdict`, `examined`, `checklist`, `findings`, `forks`,
`objections`, `beyond_brief`, `incidents`, `own_authority`, `alternatives`,
`brief_corrections`, `dropped_suspicions`, `notes`. Put the gap units in
`gaps`, one full brief per entry, the confirmed-present items with their anchors
in `checklist`, and the surplus read's removal proposals in `alternatives`.
```

## Judge pass

```text
Read the full candidate set before scoring anything.

[invariant preamble]

[access block]

Score every candidate on this one criterion: [criterion]. Use this scale:
[the defined scale, one clause per point].

Name at most three fatal flaws, each with a span. Leave every other candidate
observation in the rationale rather than the flaw list.

Return: a fenced JSON block with these keys, in this order: `label`, `brief`,
`status`, `verdict`, `examined`, `checklist`, `findings`, `forks`, `objections`,
`beyond_brief`, `incidents`, `own_authority`, `alternatives`,
`brief_corrections`, `dropped_suspicions`, `notes`. Put one score per
candidate with a one-clause rationale and the quote that earned it in
`notes`, and at most three fatal flaws with a span each in `findings`.
```

## Validator pass

```text
Read the tree as it now stands, beginning with [the roster and the link
index].

[invariant preamble]

[access block]

Work within this grant: [the paths this pass may read and write]. Read every
granted path in full. Write only inside the grant.

Return: a fenced JSON block with these keys, in this order: `label`, `brief`,
`status`, `verdict`, `examined`, `checklist`, `findings`, `forks`, `objections`,
`beyond_brief`, `incidents`, `own_authority`, `alternatives`,
`brief_corrections`, `dropped_suspicions`, `notes`. Put the invariants that
hold in `checklist`, the broken ones with path and anchor in `findings`, and
the repairs you propose rather than apply in `alternatives`. On an upstream
shortfall, report the gap in `notes` and write nothing.
```
