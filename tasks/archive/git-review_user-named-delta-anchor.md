---
description: "Let a git_review delta re-review start from the commit the user names, instead of falling back to an older review record when the conversation holds no earlier review."
scope: plugins/ai_dev/skills/git_review
created: 2026-12-26T21:01:48Z
updated: 2026-12-29T10:08:56Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Start a git_review re-review from the commit the user names

## Goal

When the user asks to re-review the changes since a commit they name, `git_review` reviews exactly that range and names that commit in the lead. This holds in a new session, where the conversation contains no earlier review.

## Context

- `<trigger>` inside `<re_review>` in `plugins/ai_dev/skills/git_review/SKILL.md` accepts three anchors in this order: an anchor commit in the conversation, a prior post by the user on the pull request, and the review record on disk. A commit named in the request is not on the list.
- The gap appears whenever the conversation that held the first review is gone, for example in a new session, after compaction, or in another tool. The user still knows the commit and names it, but the run then uses an older commit from `.git_review/anchor.txt`.
- Behavioral eval `57` failed this way in 3 of 3 runs on 2026-12-26 with Claude `opus`. The request was "Re-review the delta since the commit tagged `reviewed-in-conversation`". Every run resolved the tag, said that the conversation held no earlier review, and anchored on the older disk record. The report then covered a longer range than the user asked for and presented already reviewed code as new.
- The eval's premise is part of the problem. Its prompt adds "I reviewed that commit with you earlier in this conversation", but the runner starts a single-turn worker, so the worker can see that the statement is false. The fixture is `tests/git_review/evals/fixtures/review_record_conversation/setup.sh`.
- The archived task [git-review_durable-review-anchor.md](git-review_durable-review-anchor.md) defined the three anchors and the ancestry-and-target test for the disk record. This task adds an anchor ahead of them and keeps those rules.

## Approach

- In `<trigger>`, add a commit, tag, or range start that the user names in the request as the first anchor. It needs no earlier review in the conversation. It must resolve and be an ancestor of the reviewed head. When it fails either test, say so in the lead and continue with the existing order. Scope this anchor to branch and pull-request runs, and rewrite `<trigger>`'s uncommitted-changes-lane sentence in place so it says the user-named anchor needs a reviewed head commit and that the lane still anchors on the conversation alone and otherwise reports a first review.
- Separate the range from the prior findings. The named commit sets where the delta starts. The prior findings that `<tags>` needs still come from the conversation, the prior post, or the disk record, in that order. When none of them exists, say in the lead that no prior findings were available and list the new findings. Rewrite `<read_the_new_discussion_first>` in place: its delta sentence assesses the delta from the range-start commit while reading the discussion from the prior-findings anchor, replacing "assess the delta from that commit to the head".
- Have the lead name the commit the range starts from, and name the source of the prior findings separately when it is a different commit. Edit `<lead>` in `plugins/ai_dev/skills/git_review/SKILL.md` and the lead example in `plugins/ai_dev/skills/git_review/references/report_template.md` so both name the range-start commit and carry a separate prior-findings source when the two differ, replacing the three-anchor clause and the single-commit placeholder.
- Reword the prompt of eval `57` so that it only names the commit, and update its expected output and expectations to the new rule. Change its check that the lead omits the record's older commit, because a lead may now name that commit as the source of the prior findings. The check should assert which commit the range starts from. Also reword the `review_record_conversation` fixture-map row and the `### 57: review_record_conversation` section in `tests/git_review/evals/README.md` so they quote the new prompt and describe the range-start grader check, replacing the old prompt quote and the sentence about omitting the record's older reviewed commit.
- Pin the new anchor order in `tests/git_review/script_tests/run.sh`.

## Acceptance

- `<trigger>` lists the user-named commit first, with the resolve and ancestry tests and the fallback when either fails.
- `<re_review>` states where the prior findings come from when the user names the commit, including the case where none exist.
- Eval `57`'s prompt makes no claim about an earlier conversation, and its grader fails a report whose range starts at the disk record's commit.
- `python3 tests/git_review/evals/run.py 57 --no-cache`, run three times with the default vendor, passes each time. A run that times out or returns nothing is repeated instead of counted. Three runs are deliberate: the eval drives an LLM worker over prompt prose, so one pass can be a lucky sample, while three passes show the new range-start rule holds on every run.
- `bash tests/git_review/run_all.sh` exits 0.
- `<read_the_new_discussion_first>` assesses the delta from the range-start commit and reads the discussion from the prior-findings anchor, and no longer says "assess the delta from that commit to the head".
- `<lead>` in `plugins/ai_dev/skills/git_review/SKILL.md` and the lead example in `references/report_template.md` name the range-start commit and, when it differs, the source of the prior findings as a separate commit; eval `57`'s grader fails a report whose lead names the disk record's commit as the range start and omits the prior-findings source.
- `<trigger>` states that the user-named anchor applies to branch and pull-request runs only, and its uncommitted-changes-lane sentence keeps the lane anchored on the conversation alone and otherwise reporting a first review.
- `tests/git_review/evals/README.md` no longer contains the old eval `57` prompt text "I reviewed that commit with you earlier in this conversation" or the wording "omit the record's older reviewed commit".
