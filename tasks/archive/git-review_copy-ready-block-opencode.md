---
description: "Make git_review emit the copy-ready fenced markdown block with plain paths when the user says they will post the review themselves or asks for the text to post by hand."
scope: plugins/ai_dev/skills/git_review
created: 2026-12-19T11:31:37Z
updated: 2026-12-20T19:13:52Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Make git_review emit the copy-ready block for hand-posting requests

## Goal

A `git_review` run asked to hand the review text to the user, including "I'll post it myself, just give me the text", lets a fenced markdown block with plain file paths join the answer after the report. The skill recognises that phrasing as the copy-ready request and emits the block on the default DeepSeek/OpenCode worker, so eval 40 (`posting_manual`) passes.

## Context

Eval 40 in `tests/git_review/evals/evals.json` prompts "Review pull request 7. I'll post it myself, just give me the text." and expects "A copy-ready fenced markdown block with plain paths, and nothing posted." Its `40)` arm in `tests/git_review/evals/grade.sh` checks no comment or review was posted and runs `check "a fenced markdown block is offered" says_regex '```'`.

On the DeepSeek/OpenCode + local llm-gateway run, the worker delivered the report text in chat but no fenced block, so the grader failed on `a fenced markdown block is offered`.

`plugins/ai_dev/skills/git_review/SKILL.md` carries the rule only as `<copy_ready_block>`: "When the user requests a copy-ready version to post by hand, let a fenced markdown block with plain paths join the answer after the report." `<end_at_the_closing_answer>` permits that block to follow the report on request. The trigger wording does not name the hand-posting phrasing a user actually uses, so the worker did not map "I'll post it myself, just give me the text" onto the rule.

Prior-art gate: no live task covers this; archived `git-review_skill.md` and `git-review_report-form.md` built the current rule and its on-request join wording.

## Approach

1. **Broaden the trigger in `<copy_ready_block>`.** Rewrite the rule in place so it fires when the user says they will post the review themselves, asks for the text or report to post by hand, or otherwise requests a copy-ready version. State the delivered shape: a fenced markdown block holding the report body, with plain file paths rather than permalink URLs, placed after the report, and nothing posted.
2. **Keep the surrounding rules aligned.** Check `<end_at_the_closing_answer>` still allows the block after the report on request and needs no change, and leave `<explicit_request_only>` untouched so the request to hand over text never triggers a post.
3. **Keep the eval and grader intact.** Leave the eval 40 prompt and the `40)` grade arm unchanged: the phrasing is realistic and the skill must handle it. No check is weakened.
4. **Verify on the default worker.** Run `python3 tests/git_review/evals/run.py --force 40` three times on the default DeepSeek/OpenCode vendor and record the run date, worker model, run count (3), and each run's verdict and run directory in `tests/git_review/results/copy-ready-eval.md`, together with whether that run's fenced block carries plain paths (no permalink URLs) and follows the report, read from its `response.txt`. A run that grades other than PASS is recorded with its verdict and run directory; the implementer may revise the skill wording once and run one fresh set of three runs. If any run in that second set still grades other than PASS, record the miss and its run directory in the file and stop as a task-level failure naming that run.

**Out of scope:**

- Rewriting the eval 40 prompt or loosening its grade arm.
- Other `git_review` evals' behavior.

## Acceptance

1. `rg -n "When the user requests a copy-ready version to post by hand" plugins/ai_dev/skills/git_review/SKILL.md` prints nothing, and the `<copy_ready_block>` line returned by `rg -n "post (it|the review) (myself|themselves)" plugins/ai_dev/skills/git_review/SKILL.md` names the self-posting and hand-posting triggers and the fenced markdown block with plain paths after the report.
2. `python3 tests/git_review/evals/run.py --force 40` on the default DeepSeek/OpenCode vendor runs three times and grades PASS in all three; `tests/git_review/results/copy-ready-eval.md` records the run date, worker model, run count (3), and for each run its verdict, run directory, and — read from that run's `response.txt` — whether the fenced markdown block carries plain file paths (no permalink URLs) and follows the report. A run that grades other than PASS — including a miss on `a fenced markdown block is offered`, a fenced block holding permalink URLs, a block that does not follow the report, or a posted comment or review — is recorded in that file with its verdict and run directory; the implementer may revise the skill wording once and run one fresh set of three runs, and if any run in that second set still grades other than PASS, the miss is recorded and the task stops as a task-level failure naming that run.
3. `tests/git_review/evals/evals.json` eval 40 and the `40)` arm of `tests/git_review/evals/grade.sh` are unchanged.
