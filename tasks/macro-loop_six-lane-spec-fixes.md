---
description: "Make six-lane-slice-ship's lanes survive anchor archival, add a token budget, serialize shared-manifest lanes, order finish after review, and align its headers and prompts."
scope: .opencode/macros
created: 2026-12-22T09:00:21Z
updated: 2026-12-22T10:32:27Z
status: open
reported-by: Andreas Hoffmann
---

# Fix the six-lane-slice-ship macro

## Goal

`six-lane-slice-ship.macro` opens its lanes independently of a single live anchor task, carries a finite token budget, avoids concurrent shared-manifest lane conflicts, archives a task only after its review is clean, and its headers, lane labels, and prompts describe and enforce one unattended contract.

## Context

- Each lane's outer `foreach` is anchored to one live task name; when that anchor task is archived, the selector yields zero items and every later `do` task in that lane is silently skipped. The operator repointed anchors three times, and with only `tasks/ghost-writer_skill.md` live now the four lane anchors open zero lanes and the macro completes without running anything.
- The budget line omits `tokens=`, leaving the token budget null beside a 60-day wallclock and 2000 iterations; two stopped runs spent 246,680,734 and 183,489,410 tokens.
- Four lanes run in parallel with no file-disjointness or serialization guard; slices edit the same plugin and marketplace manifests, and both stopped runs ended in lane-fold conflicts.
- Each task runs `finish` and `commit` before the `review`/`commit` repeat whose `on_unmet abandon` after 8 rounds leaves the work item only after the task is already archived as finished.
- The header says every prompt forbids asking the operator a question, while `finish`, `commit`, and `custom task_auto_check` steps carry no args or unattended clause and the runtime return contract invites a question field in every prompt.
- The header's "Do not edit this macro spec file from a lane" rule appears only in `implement` prompts; `select`, `audit`, `review`, `finish`, `commit`, and `custom task_auto_check` lack it.
- The header tells the operator to retire finished tasks and lanes without saying a live run refuses a frozen-work edit and retries it every tick (`hot_swap_rejected` noise observed in `run-20261220152555-824f0d`).
- The title says "Four-lane" against the macro name `six-lane-slice-ship`, and the macro-loop lane is labelled "Lane 6" while its foreach variable is `lane_4`.
- The `audit` step's `on_error retry(2) skip` retries a substantive gap verdict as a fresh audit: in `run-20261220231127-d29af4`, `s99` attempt 1 returned failed with four findings, attempt 2 re-ran the audit and returned a different findings list, spending 1.49M and 2.76M tokens.
- Preferred directions: stable lane anchor, add a token cap, partition shared-manifest tasks, and move `finish` after the review-clean repeat.

## Approach

1. Replace each lane's single-task anchor with a stable anchor (a persistent marker or scope selector) while the `do` tasks keep selecting their own tasks, and make a zero-item lane visible or refused rather than silently completing.
2. Add `tokens=<cap>` to the `budget` line sized from the measured run spend, with the cap stated in the header.
3. Partition tasks that edit the shared plugin and marketplace manifests into one lane or serialize their commits, and state the rule in the header.
4. Move `finish` after the `review_clean` repeat so an unreviewed task is never archived as finished; keep the review repeat's `on_unmet` policy and the task commit order coherent.
5. Reword the unattended header to state the unattended expectation and that a returned question parks the run under runtime question handling, or add the unattended clause to every step; add the spec-edit guard to `select`, `audit`, `review`, `finish`, `commit`, and `custom task_auto_check`.
6. Fix the title and lane labels to match the macro name and variables, and add a header note that a live run refuses frozen-work edits and retries them.
7. Make a gap verdict a normal round decision instead of an audit retry: have the audit step return `status: ok` with its `findings` list when gaps remain (reserving `failed` for a blocked audit), so the repeat advances to the next implement round; keep the repeat predicate reading `summary` alone.
8. Add or update a spec/dry-run test in `test/specs.test.ts` or a repo test for the new structure.

## Acceptance

- A dry-run test with an anchor task absent still opens each lane and selects that lane's `do` tasks, or the macro fails with a clear zero-item lane message.
- The `budget` line carries a finite `tokens=` cap and the header names it.
- A dry-run or spec test shows no two lanes carry tasks editing the same shared plugin or marketplace manifest concurrently.
- The macro order places the review-clean repeat before `finish`, and a spec test asserts the order.
- `rg` over the macro shows the spec-edit guard on every step that can edit files, including `select`, `audit`, `review`, `finish`, `commit`, and `custom task_auto_check`.
- The header, title, and lane labels agree on the macro name and lane numbering, and the header names the live-run frozen-edit refusal.
- The header no longer claims every prompt forbids a question without qualification, or every step carries the unattended clause.
- A state-machine or spec test with an `ok` gap-audit return carrying findings asserts the repeat advances to the next implement round instead of re-dispatching the audit as a fresh child, and a failed audit return keeps the step's `on_error` policy.
- The package tests and type check pass.
