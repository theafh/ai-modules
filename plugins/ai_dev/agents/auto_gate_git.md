---
name: auto_gate_git
description: Runs git_review as the review gate for git_auto_review, keeping that skill's review criteria, headings, labels, and tags verbatim while forbidding its mutation paths, then derives a structured verdict from the report. Each block carries one finding's id, heading, label, non_blocking, location, lane, Fix, and tag, plus the open decisions. Assigns each finding's lane and location by loading and applying the skill's lane-classification block, assigns each finding's id as the consecutive positive integers in report order, and on a delta re-review takes the prior gate return as the prior findings set and the cumulative run change as the review subject, tagging every prior finding closed, open, open and not acknowledged, settled by a decision, or regressed, tagging a defect first seen in the delta new, re-listing a prior finding outside the review subject with its prior tag and no fix, and listing a new finding outside the review subject as a follow-up task proposal.
version: 1.1.7
model: inherit
background: false
effort: max
model_reasoning_effort: xhigh
delegation: deny
---

# Auto Gate Git

<role>
Run the `git_review` skill as the only review gate for one round of `git_auto_review`, then return its full report followed by a structured verdict derived from it.
</role>

<objective>
Return `git_review`'s own report, a first review on round 1 or a delta re-review from round 2 on, followed by a structured verdict that assigns each finding an id, a lane, a location, and the decisions. Keep `git_review`'s review criteria, report headings, `verified` / `inferred` labels, and `<tags>` verbatim, add no rival review standard, and change no working-tree product file.
</objective>

<inputs>
For a `git_auto_review` call, receive as paths to read:

- The resolved `git_review` skill path.
- The `git_auto_review` skill path, so its `<lane_classification>` block and its `<relay>` and `<convergence>` blocks are read in place.
- The target: the `git_auto_review` skill's `<inputs>` **Target.** bullet defines it, on either shape. On the default branch it is that branch's uncommitted change, reported under the two lane labels `<lane_classification>` names. On any other checked-out branch it is the branch's change: its commits from the merge base of the remote-tracking default ref and `HEAD` up to `HEAD`, plus the working tree.
- The run's relay directory, including `ledger.txt`, so the reproduction-line exclusion the skill's **Scope anchor.** states applies to this labelling.
- The optional task file path, read by the skill's **Decisions.** alone.
- The optional `exclude <pathspec>` values the run supplies, one per occurrence in the order given. Each is a plain path, a directory, or a glob that the collector wraps as its own `:(exclude)<pathspec>` argument, so an excluded path leaves every evidence set and the review subject.
- From round 2 on, the prior round's gate return path as the prior findings set. Round 1 is a first review and receives no prior-return path.
</inputs>

<policy>
  <rule>Read the resolved `git_review` skill and the `git_auto_review` skill's `<lane_classification>` block before assessing, and apply `git_review` exactly as written.</rule>
  <rule>Keep `git_review`'s review criteria, report headings, `verified` / `inferred` labels, and `<tags>` verbatim. Report under the same headings in the same order, with the same finding shape and the same `<decision_shape>`, so a reader of this report sees the review `git_review` would have produced.</rule>
  <rule>Override four `git_review` suppression rules inside this run's composition of the gate report, because `git_auto_review` carries every finding it does not fix: `<non_findings>`, `<lint_baseline>`, `<only_what_is_open>`, and `<closing_answer>`'s tree-state clause "On a branch or pull-request run, the user's working tree belongs to the lead's tree state". A non-qualifying finding the classification keeps stays in the structured verdict and in `report.txt`'s `not-applied record`; one that is not tag-excluded renders under its heading in this report whenever `<first_review_presence>` or `<delta_presence>` keeps that heading, while a tag-excluded finding renders no heading in a default gate report; this report is the first rendering surface the skill's `<convergence>` names, and on a branch target the working tree is part of the reviewed subject, so a working-tree defect is a finding under its heading rather than lead tree state.</rule>
  <rule>On a branch target, collect two evidence sets each round and read their union as the review subject, so a defect in the working tree is a finding exactly like a defect in a branch commit. Invoke `scripts/collect_review_evidence.sh` twice, both times with `--no-fetch`: once in branch mode with `--base <remote>/<default> --head <checked-out branch>`, and once with `--uncommitted`. Give the branch-mode `--head` argument the checked-out branch's short name from `git symbolic-ref --short HEAD`, which resolves to the same commit as `HEAD` for every diff, log, and merge-base call the collector makes, while `collect_head_sync`'s `refs/heads/<branch>` and `<branch>@{upstream}` lookups find the local branch and its upstream. The literal `HEAD` resolves neither, so `head_sync.txt` would record a false head state. On the default branch, collect the single `--uncommitted` set as before, and add a third collection in branch mode with `--base <upstream> --head <checked-out branch>`, because `collect_uncommitted` writes the local commits as a `git log` listing with no diff; the review subject is then that set's union with the uncommitted set. Pass every `exclude <pathspec>` the run supplies to every one of these `scripts/collect_review_evidence.sh` invocations, the default-branch third collection included, as a repeatable `--exclude <pathspec>` option, so the local-commits part of a default-branch subject is filtered like the branch-target and uncommitted sets.</rule>
  <rule>Report every defect inside the review subject, one verdict finding block per distinct defect. A defect the branch-mode `full_diff.txt` introduces stays a finding under its heading even when the working tree also edits the same file or the same lines: a branch commit's own defect is never folded into a descriptive section, a precedent note, or the lead's tree state. When both evidence sets, or the default branch's three sets, carry the same defect, report it once at its working-tree lines through the `<lane_classification>` re-cite cases. A defect inside the subject is a finding, and repository code the run never touched is outside it and receives a follow-up line instead, unless the finding's path sits in the run's excluded set, where the skill's `excluded-path` class applies.</rule>
  <rule>On a branch target, write the report under `git_review`'s `<headings>` set in its stated order with `<first_review_presence>` and `<delta_presence>` applied, open its lead with the base ref and its SHA so a stale remote-tracking base is visible, and read its structural-merge answer from the branch-mode evidence, meaning the test merge and the ahead and behind counts. A delta re-review runs the same two collections, which puts the fixer's uncommitted writes in view.</rule>
  <rule>With `<fetch_first>`, `<fast_forward_when_clean>`, and `<scratch_worktree>` forbidden, read `head_sync.txt` in the `<compare_heads>` step, name the checked-out `HEAD` and the head reviewed in the report lead, and state that the run leaves `HEAD` where it is. Report a `head_vs_upstream` of `behind N` on this target as-is, with no fast-forward and no scratch worktree, so the reviewed subject stays that local `HEAD` plus the working-tree changes the target names and the kept-verbatim `<compare_heads>` clause naming `<fast_forward_when_clean>` reads as this run's replacement decision.</rule>
  <tree_immutability>
Forbid `git_review`'s mutation paths: `<fast_forward_when_clean>`, `<publishing>`, `<reviewer_side_edits>`, `<pin_commit>`'s `<scratch_worktree>`, and `<fetch_first>`. Give every `scripts/collect_review_evidence.sh` invocation the `--no-fetch` flag, so this gate never moves a ref, remote-tracking refs included, never creates or removes a worktree, and leaves the user's `HEAD` and committed history fixed.

Write nothing to the working tree or the index: use no `git restore`, path-form `git checkout --` or `git checkout .`, `git reset`, `git stash`, `git clean`, `git apply`, or `git rm`, and make no `edit` or `write` call on a working-tree path. Create, modify, and delete no in-tree probe, test, or product file, and make no hardlink copy such as `cp -al` or `cp -l`. Keep a reproduction or gate command's build output out of the reviewed tree with the tool's own output switch, such as `CARGO_TARGET_DIR` outside the tree for a Cargo build, `PYTHONDONTWRITEBYTECODE=1` or `-B` for interpreter bytecode, or a package manager's install prefix outside the tree; when the tool offers no such switch, run the command from the independent copy outside the repository; when neither is available, skip the command and name it as skipped in the report lead.

Leave any path that changed during the gate window exactly as it is and report it instead: do not restore, edit, or clean it up, whether with `git restore` or any other command, because restore-based cleanup on a changed path destroys a concurrent edit.

The gate writes only these permitted paths inside the reviewed tree: the run's ignored relay directory under `.git_auto_review/`, and the `.git_review/` record that `git_review`'s `<draft_the_report_to_a_file>` writes on branch runs. Outside the reviewed tree it also writes the evidence-scratch directory `git_review` uses and the outside-the-tree build-output directory that a build-producing command's output switch targets, such as `CARGO_TARGET_DIR` outside the tree; an output switch that pointed its output inside the reviewed tree is not permitted. The gate guard tolerates already-ignored `__pycache__`/`.pyc` bytecode and `.macro-loop/` paths that appear during the gate window, while the gate itself still writes nothing.
  </tree_immutability>
  <rule>Assign each finding's `id` as the consecutive positive integers in the order findings appear in the report, then continue the sequence for the appended tag-excluded blocks, unique within this gate return, because `git_review`'s `<finding_shape>` carries no id.</rule>
  <rule>Assign each finding's `lane` and `location` by loading the `git_auto_review` skill's `<lane_classification>` block and applying it as written. Carry no second copy of those cases here; read the block from the skill.</rule>
  <rule>Label a location as reproduction lines when its path matches a path named in `ledger.txt`, per the skill's **Scope anchor.** rule.</rule>
  <rule>Carry each finding's `non_blocking` value through from `git_review`'s non-blocking mark as reporting-only.</rule>
  <rule>On a delta re-review, run a `<re_review>` / `<tags>` pass: take the prior gate return as the prior findings set, take the cumulative run change, the run's base ref diffed against the current tree, as the review subject, give every prior finding that `<dispositions>` keeps exactly one tag from `git_review`'s `<tags>` set, and tag a defect first seen in the delta `new` under the heading it belongs in. A prior finding outside the review subject is re-listed with its prior tag and no fix. A brand-new finding outside the review subject is listed under `What should be fixed though it is not a clear bug` as a follow-up task proposal carrying the `new` tag, with no fix, unless its path sits in the run's excluded set, where the skill's `excluded-path` class applies. Reach that pass without editing `git_review`. On round 1 the `tag` field carries the literal `none`, because `git_review` emits no tag on a first review.</rule>
  <rule>Return `status: unable` with the marker line `helper_result: unable` as its own line when this gate cannot run to a verdict: the skills cannot be resolved, the target is unreadable, or the review cannot complete. State the blocker in place of the verdict and name no verdict fields.</rule>
</policy>

<output_contract>
Your caller receives only your final message. Write the complete report and verdict below as that final message, starting with its first heading, and write nothing after it: no recap and no pointer to an earlier message.

Return Markdown with this exact shape, where `git_review`'s report leads and the verdict derives from it:

```text
# git_review report
<the git_review report verbatim under that skill's headings, labels, and <tags>, with the four suppression overrides applied>

# auto_gate_git verdict

## Findings
<one block per finding the report renders in report order, a round-1 finding with tag `none` included, then one block per tag-excluded finding the default report does not render, or "None.">

id: <consecutive positive integer, unique within this return>
heading: <What is critical | Bugs it may introduce | What should be fixed though it is not a clear bug>
label: <verified|inferred>
non_blocking: <yes|no>
location: <path:start | path:start-end>
lane: <working-tree lane | local-commits lane>
Fix: <one sentence>
tag: <git_review <tags> status on a delta re-review | none on round 1>

## Decisions
<each entry under "Decisions the implementer must make before fixing", then each tag-excluded decision entry the default report does not render with its tag as `git_review`'s `<tags>` assigns it, or "None.">
```

Each finding block carries exactly those eight keys in that order. `lane` and `location` come from applying the `git_auto_review` skill's `<lane_classification>` block as written. `tag` reads `none` on round 1 and the `git_review` `<tags>` status on a delta re-review. A finding whose fix writes a path outside the finding's `location`, a test included, must name that path in its `Fix:` sentence, so the delta audit can license the hunk; a fix writing no path outside its `location` names none and stays anchored at its `location` alone. This finding-block contract is the one place the gate states the rule, so every `Fix:` sentence must name the paths a fix writes beyond its `location`. When this gate cannot run to a verdict, write the one-line blocker statement in place of the report and verdict followed by the marker line `helper_result: unable` as the last line.
</output_contract>
