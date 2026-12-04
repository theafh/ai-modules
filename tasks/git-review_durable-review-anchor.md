---
description: "Give git_review a durable on-disk review anchor and a decisions record, so a fresh session produces a delta instead of a first review and does not re-raise a settled decision."
scope: plugins/ai_dev/skills/git_review
created: 2026-12-04T15:22:12Z
updated: 2026-12-04T15:22:12Z
status: open
reported-by: Andreas Hoffmann
---

# Anchor a re-review on disk and remember settled decisions

## Goal

A `git_review` run finds its prior review on disk, so a fresh session produces a tagged delta re-review without a human handing it the previous report. A settled decision is recorded beside that anchor, and reopening it requires a stated reason. The report lead names the anchor it used.

## Context

`git_review`'s `<re_review>` trigger fires on "an anchor commit in this conversation or a prior post by the user on the pull request". That is the only in-skill recognition path, and `<draft_the_report_to_a_file>` writes `report.md` into the evidence scratch directory, which no later run looks for. A standalone run therefore needs a human to supply the prior findings set, as prose or as an attached file.

The re-raise is recorded. In one session the user settled a charter-topic finding with "The charter 'hack' was my direction to the agent … it is okay as it is. Repeat the review output without that topic." The next fresh review session, 21 minutes later, took up the same charter edit again, reading what the guardrail hook enforces and how the edit reached the branch.

## Approach

1. **Add a durable anchor.** In `<re_review>`'s `<trigger>`, accept three anchors in order: an anchor commit in the conversation; a prior post by the user on the pull request; or a review record on disk, meaning the newest `report.md` under a stable review directory, a committed review file, or the relay's last `gate-r<round>.txt` whose reviewed commit is an ancestor of the head. State the order so a run prefers the conversation and falls back to the disk record.
2. **Write the record where a later run finds it.** In `<draft_the_report_to_a_file>`, keep the scratch copy and additionally write the finished report to a stable path under the repository, so the anchor exists after the scratch directory is gone. Name that path in one sentence.
3. **Record settled decisions.** Add a short decisions file beside the report record, one line per settled decision: the subject, the decision, the commit or comment that settled it, and the review run that recorded it. In `<re_review>`'s `<dispositions>`, state that a prior finding matching a recorded decision is tagged `settled by a decision` and reopens only with a stated reason naming what changed.
4. **Name the anchor in the report.** In `<lead>`, add one clause naming the anchor the run used and the reviewed commit it pinned.
5. **Pin it.** Add an eval to `tests/git_review/evals/` whose fixture carries a prior `report.md` and a decisions file and no conversation anchor; grade that the run produces tagged delta entries rather than first-review entries, that the lead names the disk anchor, and that a finding matching a recorded decision is tagged `settled by a decision`. Add an arm with no anchor at all and grade that the run produces a first review.

**Out of scope:**

- Changing the delta tag vocabulary or the report headings.
- A cross-repository decisions store; the record lives beside the review record in the repository under review.

## Acceptance

1. `rg -n "review record|decisions file|settled by a decision" plugins/ai_dev/skills/git_review/SKILL.md` finds the disk anchor in `<re_review>`, the stable path in `<draft_the_report_to_a_file>`, and the reopen rule in `<dispositions>`.
2. `bash tests/git_review/script_tests/run.sh` passes with a scenario asserting the three-anchor order, the stable report path, and the decisions-file line shape.
3. `python3 tests/git_review/evals/run.py --force anchors_on_a_prior_report` runs three times and grades PASS in all three, and `tests/git_review/RUNBOOK.md`'s session measurement log carries that eval's row with this run's date, worker model, run count, and result.
4. The anchored arm's report carries tagged prior findings and a lead clause naming the disk anchor; the no-anchor arm's report carries first-review headings and no anchor clause.
