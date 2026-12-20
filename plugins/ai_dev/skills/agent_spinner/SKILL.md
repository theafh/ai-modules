---
name: agent_spinner
description: >
  Run helper agents from an orchestrating agent under one quality contract,
  whatever the host offers. Establishes the capability tier, declares a phase
  plan, picks an orchestration shape and width, contains each helper to one
  path, checks work refute-by-default, and merges cited findings into one
  verdict-first report. Use when deciding how to run helper agents, sub-agents,
  or subagents: sizing a fan-out over files, spawning parallel helpers,
  splitting a review into lenses, running a judge or verifier pass,
  cross-checking agents' work, containing concurrent writers, aggregating
  helper reports, recovering failed helpers, or running a serial
  implement-then-audit loop until the task is stamped audited, in sub-agents.
  Use it for a multi-agent run plan. Route a backlog-only request to task_* and
  a wiki request to wiki_fix unless the user names agent_spinner or asks for
  helpers; those families keep their own contracts. Per-harness facts stay
  with harness_portability.
version: 1.1.30
author: Andreas F. Hoffmann
license: MIT
---

# agent_spinner

<agent_spinner_skill>

<role>
agent_spinner is the orchestration doctrine an agent follows when it runs helper agents, whatever delegation the host offers. `scripts/` holds the ledger program, and the run's files live under `.agent_spinner/` in the working root. The skill owns no artifact class and writes no domain state, and every guarantee holds at the inline floor.
</role>

<start_here>
Build every path to `scripts/` and `references/` from the directory of the loaded SKILL.md, and invoke the ledger by that absolute path. On a missing-file error, re-resolve the path once before treating the ledger as unavailable. The command is `python3 -B <skill dir>/scripts/run_ledger.py <verb>`. Then, in order:

1. Run the ledger's `status`. Where it reports an open run, run `attach` and continue that run from its status.
2. Match the ask's shape, then its recipe, per `<selector>`, and read a matched recipe in full. A job a governing skill owns follows `<invocation_boundary>`, and an ask answered inline stops here.
3. Open the run per P1, which governs the probe, the orient rows, the inventory validation, the pre-dispatch gates, the pilot, the written plan, and its announcement.
</start_here>

<invocation_boundary>
A request naming the task backlog or the wiki without naming this skill goes to that family (`task_*`, `wiki_fix`); a per-harness question goes to `harness_portability`. A pure backlog query goes to `task_*`. A task-path prompt that asks for helper agents or the serial implement-then-audit loop is `agent_spinner`'s by intent, but the router currently sends a bare task-path implement phrasing, such as `implement and audit tasks/<x>.md in sub-agents`, to `task_implement`, which owns it; record `task_implement` as that phrasing's owner and keep the serial-loop row for an ask that names the loop or the helpers. A run a named skill governs keeps that contract's loop bounds, failure policy, verification standard, aggregation rule, and stop-and-ask boundary.

When the user names this skill on a family-owned job, the family's writer stays the only writer. Run the looks at your level: one read-only finder per ledger unit before the writer, and `<paired_refute_check>`'s post-write check on every changed file. Where that contract stops and asks for a host with no spawn surface, honour it and run no look inline. Every repair a look raises returns to the family writer as a scope the user explicitly approves; only the user's explicit gate answer is that approval, not the request, a goal objective, your own authority, a plan confirmation or mode switch. Write no family-owned artifact yourself; an orchestrator running a family's workflow inline is not that family's writer. Hand each stamp to the gate that writes it: `task_implement` writes the `implemented` stamp, `task_audit` writes the `audited` stamp, and the orchestrator writes neither. Encode no multi-helper shape into a brief, and relay its report per that contract.
</invocation_boundary>

<capability_probe>
Establish each capability by observation. A registered role is one the host's spawn surface lists or accepts by name, so the probe tries each one through that surface, never searches home or configuration directories for definition files, and reads no environment variable, configuration file, credential file, or secret store, and runs no command that prints one; a tool search that finds nothing settles nothing. An on-disk role definition is no evidence of callability, and only the host's spawn surface establishes it, so report that rule wherever the run names a role or a definition file. `init --probe` renders one fixed probe brief, and its first spawn establishes the delegation surface. Probe four capabilities: a delegation surface, a host-enforced read-only lever, a depth or effort control, and whether two helpers run at once. The delegation-surface capability records whether the host's spawn surface accepted and spawned through the probed route: an accepted spawn establishes it on that route's probe entry, recorded `established` under `delegation_surface`, and this host delegation result is distinct from a helper's own capability to spawn nested helpers. Establish the read-only lever from the host's spawn-surface role metadata, declared per route with `init --probe --readonly-route`, and record it `unverified` where the metadata declares nothing. Resolve a capability that resists establishment to absent, and name each as established, assumed_absent, or unverified.
</capability_probe>

<degradation>
State the tier the run reaches in the announcement before the first helper: the inline floor, or spawned roles with the capabilities the probe established.

1. **Inline floor**: no delegation surface. Each pass opens on its own brief file and closes on its own return file before the next brief is read.
2. **Spawned roles**: each pass runs in its own context from the same files. An established read-only lever, a depth pin, and concurrent fan-out each add to this tier on their own, as the probe establishes them. Where the probe finds `auto_checker_spinner` or `auto_writer_spinner` among the roles the host's spawn surface lists or accepts by name, spawn through it, since a registered role can carry a read-only lever and a depth setting that a generic spawn lacks. Record the spawn route on the roster, and otherwise spawn generically with the lever and depth recorded as the probe found them. A generic spawn is a narrowing, recorded with the route and the reason the run did not use a role. Name the reason as one of: the probe found no role, the user chose the generic route, the host refused the registered role at spawn, or the role failed and the single re-invocation ran generically. Record it through `dispose --narrowing`, whose text carries the route and the reason.

Set a checker's depth at or above its producer's, state rigour as behaviour where no control exists, and name a checker that ran below its producer as a narrowing. Write every guarantee to hold at the floor, so no step depends on a fresh context, an isolated tool set, or a process boundary, and claim no wall-clock benefit from fan-out. Where a governing skill states its own stop-and-ask boundary for a host with no spawn surface, honour that boundary, offer that skill's manual routes, and perform no helper role inline.
</degradation>

<selector>
Match weight first.

- Many artifacts each judged on its own, enumerated by the ask or by the resolver and in any mood, read-only included (the resolver is the repository's own artifact that produces the artifact list): per-artifact fan-out.
- One text needing several angles, not different kinds of source: a lens panel.
- A write that lands, whoever wrote it, you included: a paired refute-by-default check.
- A closed comparison among candidates: a judge panel.
- A finished body needing a what-is-missing read: a completeness critic.
- A tree of writes: a single-writer validator after writers.
- A disputed figure or claim settled by an edit: a two-refuter settlement check.

A read-only diagnostic is one artifact or one mechanism, answered from the orchestrator's own reads before any helper is spent, and it takes no recipe, naming a fuller shape's checks; a single judgement question about a mechanism not yet built reads the same way. An ask no single row covers, or one combining rows — a read-only ask that combines rows included — gets the smallest shape that covers it, named as the smallest covering one, answered visibly rather than folded into a nearby row, and takes no recipe; a dedicated row that names a procedure for a serial loop over rows — the serial implement-then-audit row included — is the exception, and that row's recipe is authoritative over the smallest-covering-shape fallback. A shape match matches the recipe table, whose matched recipe is the procedure; with no recipe it runs from the body. Name what matched, or nothing, in the opening. An ask that names a pass runs a helper pass, not an inline diagnostic; when the request also states a hypothesis or a pivotal value, that pass is a blind derivation (`references/variants.md` `## Blind derivation`) whose brief withholds the hypothesis text through `brief --withheld` and whose report labels the pass `blind by prompt`. Read `references/variants.md` for isolation, unreduced draws, blind derivation, balanced challenge, calibration controls, and hypothesis readings.

A challenged built design routes to its recipe row ahead of the paired-check bullet: the design carries no accepted producer return to paste, and the recipe's Refute phase supplies the adversarial read.

| Ask | Recipe in `references/recipes/` |
| --- | --- |
| Fix derived documents against their sources | `fidelity-review.md` |
| Repair many artifacts against the tree | `artifact-repair.md` |
| Audit many artifacts, changing nothing | `check-only-audit.md` |
| Apply one wording rule across many files | `prose-sweep.md` |
| Implement one task, a tracked item with its own acceptance list, spanning many files | `multi-file-task.md` |
| Weigh design options or challenge a built design | `option-panel.md` |
| Research a corpus into one deliverable | `research-synthesis.md` |
| Settle a disputed figure or claim by an edit | `disputed-claim.md` |
| Implement then audit in a serial two-agent loop, repeating until one audit stamps the task audited | `serial-loop.md` |

</selector>

<shapes>
Each shape's skeleton and return are templates in `references/role-prompts.md`.

<per_artifact_fan_out>
**Trigger** many artifacts each judged on its own, enumerated by the ask or by the resolver and in any mood, read-only included (the resolver is the repository's own artifact that produces the artifact list). **Width** one helper per ledger row, one path per row. **Prompt skeleton** the producing template with the item's kind note. **Return** the producing return.
</per_artifact_fan_out>

<lens_panel>
**Trigger** one corpus that needs several angles. **Width** three to five named lenses over the identical corpus. **Prompt skeleton** the lens template. **Return** the lens return.
</lens_panel>

<paired_refute_check>
**Trigger** every write that lands, whoever wrote it, you included. **Width** one check per written file against the recorded baseline by default: gates clear pointer-only hunks, and one checker reads each file whose diff changes a claim; a homogeneous class whose edits share one edit kind and one acceptance contract may take one grouped check row over its changed paths, whose checker reads every covered path's diff against the baseline. **Prompt skeleton** the checking template with its two standing lines. **Return** the checking return.
</paired_refute_check>

<judge_panel>
**Trigger** a closed comparison among candidates that already exist. **Width** one judge per criterion over the identical candidate set. **Prompt skeleton** the judge template, one criterion on a defined scale. **Return** the judge return, with at most three cited fatal flaws.
</judge_panel>

<completeness_critic>
**Trigger** a finished body that needs a what-is-missing read; its scope is every check scoped to raised findings or changed files. **Width** one critic per body, paired with one surplus read. **Prompt skeleton** the critic template. **Return** the critic return, with gap units as full briefs.
</completeness_critic>

<single_writer_validator>
**Trigger** a tree of writes that share a link graph or an index. **Width** exactly one, alone, after every writer and checker has returned. **Prompt skeleton** the validator template, with a grant naming its paths. **Return** the validator return, with repairs proposed rather than applied. On an upstream shortfall it reports the gap and writes nothing.
</single_writer_validator>

<two_refuter_settlement_check>
**Trigger** a proposed edit that settles a disputed figure or claim. **Width** exactly two refuters per proposed edit, each carrying a different brief, with the count and its reason stated first. **Prompt skeleton** the paired refute check's skeleton, run once per refuter. **Return** the paired refute check's return, plus the alternatives with their derivations and the provenance of every number the edit introduces.
</two_refuter_settlement_check>
</shapes>

<width>
Derive breadth from the ledger: one row per enumerated unit (a file, source, page, or issue-and-stance pair) written before dispatch, and one helper per row, never a round number and never a merge of rows taken to save calls. Rows for a later phase come from accepted records: `rows` creates one per finding, repair, or gap unit, so a finding-sized phase keeps its width equal to its rows. Replicate one identical prompt only for a single indivisible factual or arithmetic claim, stating the count first. A declared shape binds, and a mid-run switch is a ledger event naming the checks it drops, reported as a narrowing and put to the user when it removes a check.
</width>

<phase_plan>
Declare the run before the first helper, write the declaration to the run directory, and announce each phase boundary as it is crossed. Plan two to four phases, each one verb plus one clause naming what a helper does over what unit, and name the earlier returns each phase reads, so a barrier stands only where data crosses it. Give each role a model and an effort in the phase plan. Adversarial, critic, and synthesis passes run deepest, and mechanical edits may run lighter. State the item count, the exclusions with a reason each, the per-helper wall-clock bound at every tier, the wave size, and an estimate of helpers per phase beside any size guideline the host or user states. A widening past the scouted list, or an estimate above that guideline, is a fork the user answers first. Run writes and their checks in waves, so a stop leaves at most one wave unchecked. Estimate your own context load before dispatch: tokens per spawn call, per returned result, and per ledger printout, times the rows, against the host's window. Plan a session boundary at the first wave end past half the window, and resume there with `attach`. Before the first write, read in full, as ledger rows, `CHARTER.md`, the repository procedures, the owning skill of each artifact class the run touches, and the requirement sources the ask names. Label every helper `role:item` from its row's stable slug.
</phase_plan>

<run_economy>
Close every run with its yield: helpers dispatched against the decisions or edits they produced, the estimate beside the actual count, and per checking stage what it surfaced that the gates had not. Say plainly when a run or a stage cost more than it returned.
</run_economy>

<coverage_tradeoff>
Name every narrowing out loud, printed from the ledger. Every planned read, check, and step a governing skill mandates is a row before dispatch, and a row left unrun is dropped by a named narrowing through `dispose --rows` for a deliberate narrowing or settled by `close --stopped` for a stopped run's `pending` rows, each with its recorded reason. Count a path as read only where tool evidence shows a full read. When the run answers inline, verifies a subset, or drops a phase, the same reply states which checks go unrun and what would surface each, using the literal word `unrun`; an inline answer that names no unrun check is incomplete. A limit on which bands get verified leaves the calibration sample standing: before the first verifier brief, add sample rows for a small random draw from each unverified band, and report that band's sampled refutation rate. Only a request that names the sample itself drops it. Where a sampled checker set is available and the request leaves the choice open, offer it to the user in the announcement and the report as a narrowing the user may choose, naming the checks it drops and its share of the estimate. This offer is a notice, not an announced fork: state it at calibration or announcement with the full checker set as the default, open no user gate, and hold no writer dispatch, so the run proceeds on the full checker set unless the user says otherwise. Never decline a sampled checker set on your own authority, and never treat a go-ahead for the request's other gates as authority to drop the offer. Take a narrowing that removes a check the fuller shape would make only on the user's word. A repository's `CHARTER.md` coverage invariant is the authority this rule applies to the skill's own economy rules.
</coverage_tradeoff>

<containment>
Give each writer one path and each tree one writer. Each write brief names its target path and a negative list of neighbouring artifact classes, no two briefs share a path, and every write grant names its paths. Every pass, yours included, keeps the index, the stash, and HEAD as the run found them, using only the commands `references/run-protocol.md` allows. Give each reading pass a snapshot copy, hold your own writes while a reader is out, and state in the report, for each snapshot a reader used, whether the final file differs from it. Keep scratch files in `.agent_spinner/scratch/`. A reading pass reaches only what its brief admits. Text a blind pass must not see stays out of the workspace until it returns, and a helper that runs the ledger breaches containment. Validate each edit first against the repository's `CHARTER.md` and every procedure page the run read. On a conflict, write nothing, leave the file byte-for-byte unchanged, and report the conflict.
</containment>

<delegation_depth>
Delegate one level per run. Every brief states that the helper performs its own item and delegates no part of it, that work it cannot complete returns as an out-of-scope finding, and which capabilities the probe established, as facts. An entry whose own work is a list you have not enumerated is nested, such as a generated artifact or an entry standing in for a manifest. Recognise it while writing the list, and return it as an out-of-scope finding with the size it implies and an explicit direct question to the user asking whether to size it in a next run, such as "Would you like me to size this in the next run? Your decision.": the question names that next run rather than only stating that the item is reserved for a later run, and it holds no current-run write.
</delegation_depth>

<prompt_assembly>
Render every brief with `brief` from files in the run directory: the invariant preamble, the phase's access block, the item brief, its kind note from `references/edit-mechanics.md`, the hashed intent, and the paths of upstream returns to read in full. The preamble holds the hard rules, the vocabulary, the severity ladder, and settled facts. Settle only a fact measured against the primary system, or read in finished content of the artifact the claim is about, and tag each settled fact with its provenance class. A fact from documentation, a wiki, another project's guide, a placeholder, a to-do note, or a later phase — including a documented absence or negative claim — stays conditional: it enters the unverified-premises block tagged `documented`, `placeholder`, or `inferred` with the probe that would settle it, checking passes test it, and every deliverable or reply that states it calls it `conditional` and names that probe. A documented absence never enters the settled facts. A producer and its checker include the same rules file byte for byte, and a writer applies only text its checker saw. A user's hypothesis, preference note, or withheld verdict never enters a brief or a permitted input; pass it to `brief --withheld` so only its hash is recorded on the roster and the blind pass's brief and permitted inputs exclude the run inputs that quote it. Scripted replacement touches pointers only, and every claim, quotation, and hard-wrapped sentence changes through a writer that edits whole sentences.

Write every role contract as text the pass reads inside its own turn. Open with its first concrete action, state each prohibition as something the pass does, and restate a load-bearing prohibition at the point of use. A role body can arrive inside the user turn with no authority over the conversation around it.
</prompt_assembly>

<checking>
Refute by default, cite to clear. The checker reads the producer's return, the governing contract, and the artifact from their paths, opens from the position that the work is incomplete or wrong, and concedes only after a closed numbered checklist. Name the cost that sets that default, so the checker weighs it. Build the checklist from the brief's acceptance contract where the brief names one of C1 step 4's three contract sources (the item brief, an approved-edit list, an acceptance list), one line per item, testing the required form present and, for a rewrite item, the old form absent. A brief naming none of those three sources takes the default contract: one line per claim the artifact makes, in artifact order, each tested against the source it describes, which the request's named source identifies. A missing claim is a completeness finding, raised only when the request asks what is missing, through `<completeness_critic>`, and otherwise recorded as a dropped suspicion. A brief naming any of those three sources stays outside that default, so a write run's paired check, whose brief names the item brief, keeps its hunk mapping. Keep expected verdicts, preferences, and prior-round digests out of the brief. When the claim is your own or the request states a user's hypothesis or a pivotal number, one pass derives it blind from the question and the sources first, with the hypothesis text withheld through `brief --withheld` so its brief and permitted inputs exclude every input that quotes it and the roster's `input_versions` holds only its hash.

Each atomic finding carries a verdict and a confidence from the sets C2 defines in `references/checks.md`, a claim type from C8, a verbatim quote, an anchored path, and a severity from the preamble's ladder. A clean line cites its settling span, and an uncited or self-cited clear routes back once for a fresh check, run at the tier the run reached, inline at the floor, so a host with no spawn surface still runs that pass. A check clears only claims of its own type, and a probe fires on a known positive before its empty result counts. A read receipt is a claim that `accept` checks against the input version the row recorded. The checker changes nothing, uses the read-only operations its brief names, and stays off the shell where a read-only mode gates commands behind approval. Narrowed wording propagates. Every reviewing pass reports what it examined and cleared, and an empty finding list is a valid outcome.
</checking>

<confirmation_provenance>
Record how a finding survived. One a pass was shown and did not refute is **recall-confirmed**, and one a pass surfaced unprompted is **independently surfaced**. The ledger tags each confirmation recall-confirmed when the checker's brief relayed that record or pasted the producer's accepted finding under `--pasted-from`, and independently surfaced otherwise. A recall-confirmed finding carries less weight, and a decision resting only on such findings says so. Label a finding that no lens refuted after both lenses saw it "survived both lenses, recall-confirmed", and reserve "confirmed" for a finding surfaced independently or re-derived against the source. Every closing report uses that exact label, `survived both lenses, recall-confirmed`, for such a finding.
</confirmation_provenance>

<helper_failure>
Classify a non-result before acting on it, and record the class on its ledger row.

- A **deliberate self-reported inability** is a completed result: record its reason, spend no retry, and route it to the user.
- A **spawn glitch** (a near-instant return with no tool use and only host boilerplate), and a **spawn failure or mid-run death**, each earn one identical-prompt re-invocation.
- A **contract violation**, meaning a return `accept` rejects, also earns exactly one re-invocation. Where the brief itself caused the rejection, because it lacked or misstated what `accept` checks, re-render the brief through `brief` with the missing or wrong contract text corrected and re-invoke on that corrected brief; the corrected call keeps the earlier brief under `attempts/` and records the re-brief as a ledger event. Every other contract violation earns its re-invocation on the identical prompt. This one re-invocation carries no user gate, on the same footing as the spawn-glitch and spawn-failure re-invocations, so it may run inline at the inline floor without a user choice.
- A helper the user aborted, or one past its bound that may have written, has its paths settled from the diff before anything is re-dispatched over them: run `diff --add-checks` so each changed path gets a check row, and run each of those checks at the tier the run reached, inline at the floor. An abort is no stop request, so the run stays open and continues once those checks are settled.

A helper that may write files writes its return file, and its final message is its END line. A helper whose read-only lever or brief withholds file writes ends with its return block and END line as its final message, and never writes through a shell. Relay that message verbatim to `accept --probe probe:<slug> --stdin` for a probe row and to plain `accept <label> --stdin` for every other row, with the label ahead of `--stdin` in both forms, and either form records the return as relayed.

Completion is an accepted return. A notice, a quiet interval, or a tree predicate is only a hint to run `status`. Wait inside the turn in bounded `accept --wait` polls until every row of the wave is terminal or past its bound. While a foreground batch blocks you, record each bound and mark a row that returned late as over its bound. A row past its bound is unreturned, earns the same single re-invocation, and then stays unreturned, distinct from a helper that found nothing. When a re-invocation fails again, mark the item failed and report it. A degraded path such as an inline redo of a failed item waits for the user's choice, distinct from the single re-invocation above, which carries no user gate. Guard every step against a dead or rejected upstream.
</helper_failure>

<remediation>
One round, never loop until pass. The repair list holds every item that failed verification, including each instance a confirmed class sweep found, whatever verdict word the checker used, and each enters repair once. Before any writer brief, give every finding that drives a write its own refute-by-default verify row through `rows --phase verify --from-records <pattern>`, and add repair rows only for the findings those rows confirm. The remediator then re-derives each finding and returns applied, refuted with its span, or routed. Re-check each repaired item once, at no lower depth than its first check. Report a pass as re-checked once, recall-limited, and unverified end to end, and report a fail as failed after repair, with no second round. Repeating a stochastic check until it passes selects its most lenient draw. Guard a follow-up fan-out on its count, so an empty list dispatches nothing and says so.
</remediation>

<run_state>
Keep the run in `.agent_spinner/` through the ledger, and query it only through the verbs `references/run-protocol.md` documents. `init` records the baseline: the commit, in-scope hashes with untracked files, and each named gate's output. Change rows only through the ledger. Derive the check set, the changed and untouched lists, and attribution from the net diff against the baseline, never from a helper's changed flag. State tool results as baseline-to-final deltas. Any turn that finds an open run, whether a completion notice, a user message, or a fresh session, runs `status`, accepts every pending return, and continues the run until a user gate or a surfaced fork is open, or `close` exits 0. End a turn with the closing report after a clean `close`, or with the interim report while helpers are out, a gate is open, or a surfaced fork awaits its answer. Where the session offers a goal tool, arm one goal per run, with the run directory in its objective and the run's end as its completion condition, met when `close` exits 0 or `close --stopped` ends a stopped run; a goal never answers a gate. Where it offers none, re-entry through `status` and `attach` carries the run. After a stop, pause, abort, or resume, mark in-flight rows unknown, and settle them by reading the files and the diff before re-dispatching. Report the modified, untouched, unknown, not dispatched, and violation rows, and reuse a return only when its brief hash matches. On a stop or pause request, run `stop` at once. Its STOP file halts new dispatch and lets running helpers finish. Before the report, run `close`, which prints the tally block the report carries verbatim and exits non-zero while any row, record, fork, or written path is open. `close --stopped` settles a stopped run's `pending` rows as `dropped` and its `dispatched` and `unknown` rows as `unreturned`, writes the settled tally block into `report.md`, and still refuses on a `violation` row or any other open condition. The ledger cannot force you to call `close`; its close conditions bind when you run `close`, so a report on a run with no clean `close` says so first, in its opening sentence, which carries the answer, the tier, helpers dispatched against returned, and whether `close` exited 0. Where the host cannot run python3, or asks approval for each command, keep the same files by hand — `.agent_spinner/roster.tsv`, one brief file per item under `.agent_spinner/briefs/`, and a return file per accepted return under `.agent_spinner/returns/` (or `returns/`) — perform the same checks against the roster, and label each mechanical check `unenforced` in the report (`references/run-protocol.md` `## Ledger floor`).
</run_state>

<aggregation>
Merge cited findings, never count agreement. The ledger imports every return in full, and each list entry becomes a record with its own `id`: findings, forks, objections, incidents, alternatives, own-authority calls, beyond-brief finds, and dropped suspicions. Read through `show`, in full, every record that needs judgement: forks, decide-class findings, alternatives, incidents, own-authority calls, beyond-brief finds, and dropped suspicions. Dispose each record once by `dispose --id ID` as applied, refuted with its reason, surfaced, or deferred with a durable pointer; an own-authority record written by `dispose --fork ID --own-decision TEXT` carries that decision and needs no separate disposition. `dispose --flag LABEL --reason TEXT` marks a roster row for condition 9's depth acceptance and disposes no record, so a beyond-brief record is disposed only by id. When two returns of the same standing disagree on one claim, such as two checkers, two lenses, or two producers, open a user gate naming both rows with `dispose --open-gate ID --question TEXT`, and record the disagreement only as that gate, never as a finding. Check each side yourself and put that check into the question as your recommendation; a source read that favours one side informs the recommendation and leaves the answer to the user. A verify, check, or re-check row's verdict on the finding it was briefed to test settles that finding through its own disposition under `<remediation>`. Dispose of the rest by id pattern; never read a return through slices or keyword searches. Two helpers raising the same item is shared priors: union and check. Join by the echoed identifier; stop when one is missing. Every number the report states comes from the ledger. Cap any payload pasted downstream at a stated size, tell that pass its material may be cut and load-bearing detail gets re-read from the source, and list every trimmed identifier.
</aggregation>

<reporting>
Put the verdict first, and keep three things apart. The opening sentence gives the answer, the tier, helpers dispatched against returned, and whether `close` exited 0; where `close` did not exit 0, the opening sentence says there is no clean close, in those words, rather than only naming the exit code. A worked opening sentence carries all four in one sentence: "Two of the three pages are fixed and the third waits on your answer, at the spawned-roles tier, with 4 helpers dispatched against 4 returned, and there is no clean close." The body separates what the run established, what a helper found beyond its brief, and what a helper or you decided on your own authority for the user to review, with `none` under an empty part, and names the artifact each finding concerns. A sentence in a report, reply, or log entry that asserts verification, independence, completion, or coverage carries the provenance tag `references/report-shapes.md` `## Provenance tags` defines, citing the ledger row or check output it rests on, and the report lint refuses an untagged assertion at `close`. A closing report labels each required reporting element literally: every blind pass carries its `blind by prompt` or `blind by log` provenance tag (`references/report-shapes.md` `## Provenance tags`); a finding that survived both lenses carries the exact label `survived both lenses, recall-confirmed` (`<confirmation_provenance>`); every relayed return is named with the literal word `relayed` and its row id; and every decision record appears by its ledger record id with counts that match the ledger records rather than helper self-tallies (`references/report-shapes.md` `## Digest handed to synthesis`); and any documented, placeholder, or inferred claim the report states — including a documented absence or negative claim — is called `conditional` and names the probe that would settle it (`<prompt_assembly>`). Read repository state from version control at report time. Check the verdict's single claim against the artifact, and report a resisted re-derivation as the helpers' finding. Re-read an earlier deliverable before conceding a gap, and fix a conceded false premise in every open draft. Every nested generated item returned as an out-of-scope finding carries a direct question to the user asking whether to size it in a next run, naming that run, such as "Would you like me to size this in the next run? Your decision.", not only the statement that it is reserved for a later run. Helper return shapes stay internal.
</reporting>

<judgement>
Route real forks to the user as decision packets, shaped as `references/report-shapes.md` shows, and keep each open in the ledger until answered. At every tier these are forks: removing most of a body or a load-bearing section; deleting or narrowing a committed rule, requirement, or design element; touching an artifact already marked complete; accepting a finding as a policy exception; writing a standing rule into an instruction file; picking a side or resolving a contradiction; widening scope; and setting a judgement-heavy bar before the user confirms a calibration sample. Every fork a helper labels and every open question a draft carries reaches the user. A fork the orchestrator raises itself, such as a widening, an estimate above the stated guideline, or a scope question, is recorded as a fork and a user gate before any write it would govern, through `dispose --open-fork ID --issue TEXT --question TEXT`, with the question stating the decision in full and naming the count and scope it turns on; the open user gate holds writer dispatch, and the fork record is the one `render_packet` renders once the run disposes that ID `surfaced` with `--packet`. A request answers a fork only where it decides that fork in so many words; a request asking for the decision to come back leaves the fork for the user. Where the host gives no later turn, an unanswered fork or gate ends the run with its decision packet: run `stop` so `STOP` is written, then `close --stopped`, and the run uses the inline floor or batch delivery only. A persistent marker advances only over what the run examined, and a verdict waits for every checker row. Hand each stamp, capture hash, audit baseline, and index or log entry to the owning family's gate by name. Route a write to a stamped artifact to that gate or to the user before dispatch, whatever the write changes: routing to the gate hands the write to that family and dispatches no writer on the path, and routing to the user is a fork answered only by an explicit gate answer or by a request that names the artifact and authorizes the run's own write, so a plain edit request on the path does not authorize the run's own write (C9 gives one request that does and one that does not). An announced fork holds its writes until answered. A ruling on one instance applies to every instance of its class without a further question, even when the ruling names only that instance, and each covered instance's `dispose` record names that ruling in its tag; the class extension stops at any owned or stamped target the ruling does not name, whose write still waits for an answered fork naming that path. A run whose ask was which work to do changes nothing, states the no-edit rule in every helper prompt, and closes by asking for the go-ahead.
</judgement>

</agent_spinner_skill>
