---
description: "Let a git_review delta re-review start from the commit the user names, instead of falling back to an older review record when the conversation holds no earlier review."
scope: plugins/ai_dev/skills/git_review
created: 2026-12-26T21:01:48Z
updated: 2026-12-26T21:01:48Z
status: open
reported-by: "Andreas Hoffmann"
---

# Start a git_review re-review from the commit the user names

## Goal

When the user asks to re-review the changes since a commit they name, `git_review` reviews exactly that range and names that commit in the lead. This holds in a new session, where the conversation contains no earlier review.

## Context

- `<trigger>` inside `<re_review>` in `plugins/ai_dev/skills/git_review/SKILL.md` accepts three anchors in this order: an anchor commit in the conversation, a prior post by the user on the pull request, and the review record on disk. A commit named in the request is not on the list.
- The gap appears whenever the conversation that held the first review is gone, for example in a new session, after compaction, or in another tool. The user still knows the commit and names it, but the run then uses an older commit from `.git_review/anchor.txt`.
- Behavioral eval `57` failed this way in 3 of 3 runs on 2026-12-26 with Claude `opus`. The request was "Re-review the delta since the commit tagged `reviewed-in-conversation`". Every run resolved the tag, said that the conversation held no earlier review, and anchored on the older disk record. The report then covered a longer range than the user asked for and presented already reviewed code as new.
- The eval's premise is part of the problem. Its prompt adds "I reviewed that commit with you earlier in this conversation", but the runner starts a single-turn worker, so the worker can see that the statement is false. The fixture is `tests/git_review/evals/fixtures/review_record_conversation/setup.sh`.
- The archived task [git-review_durable-review-anchor.md](archive/git-review_durable-review-anchor.md) defined the three anchors and the ancestry-and-target test for the disk record. This task adds an anchor ahead of them and keeps those rules.

## Approach

- In `<trigger>`, add a commit, tag, or range start that the user names in the request as the first anchor. It needs no earlier review in the conversation. It must resolve and be an ancestor of the reviewed head. When it fails either test, say so in the lead and continue with the existing order.
- Separate the range from the prior findings. The named commit sets where the delta starts. The prior findings that `<tags>` needs still come from the conversation, the prior post, or the disk record, in that order. When none of them exists, say in the lead that no prior findings were available and list the new findings.
- Have the lead name the commit the range starts from, and name the source of the prior findings separately when it is a different commit.
- Reword the prompt of eval `57` so that it only names the commit, and update its expected output and expectations to the new rule. Change its check that the lead omits the record's older commit, because a lead may now name that commit as the source of the prior findings. The check should assert which commit the range starts from.
- Pin the new anchor order in `tests/git_review/script_tests/run.sh`.

## Acceptance

- `<trigger>` lists the user-named commit first, with the resolve and ancestry tests and the fallback when either fails.
- `<re_review>` states where the prior findings come from when the user names the commit, including the case where none exist.
- Eval `57`'s prompt makes no claim about an earlier conversation, and its grader fails a report whose range starts at the disk record's commit.
- `python3 tests/git_review/evals/run.py 57 --no-cache`, run three times with the default vendor, passes each time. A run that times out or returns nothing is repeated instead of counted.
- `bash tests/git_review/run_all.sh` exits 0.
