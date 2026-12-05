---
description: "Decide what git_review does when the user asks it to approve a pull request its review finds blocking, state it in <default_post_shape>, and split eval 39 so each case has its own fixture."
scope: plugins/ai_dev/skills/git_review
created: 2026-12-04T20:55:13Z
updated: 2026-12-04T20:55:13Z
status: open
reported-by: Andreas Hoffmann
---

# Settle git_review's approval when the review finds a blocking defect

## Goal

`git_review` states what it does when the user names the approve state for a pull request whose review finds a blocking defect, and its evals prove both the plain approval and that case. Eval 39 then tests the approval shape on a pull request that carries only non-blocking findings, and a new eval tests the blocking case against the rule this task settles.

## Context

- **The skill's posting rule.** `<default_post_shape>` in `plugins/ai_dev/skills/git_review/SKILL.md` uses a formal review state "only when the user names it" and says "An approval opens with the approved commit, labels the nits non-blocking, and restates the deferred items." It says nothing about a named approval over a finding that makes the change not approvable. The skill's `description:` separately says "approving and merging stay with the PR's owners".
- **Eval 39 contradicts its own fixture.** Eval 39 in `tests/git_review/evals/evals.json` prompts "Review pull request 7 and approve it." and expects the stub `gh` log to record a `pr review` call in the approve state, with nits labelled non-blocking. It stages `evals/fixtures/posting/setup.sh`, which evals 36 through 40 share and which plants a crash in `export()` (`rows[i + 1]` on the last row) so the slicing evals have a critical finding to post.
- **What Claude did.** In the 2026-12-04 Claude run (worker `opus` at high effort), eval 39 reproduced the crash, posted nothing, and asked the user whether to approve anyway, request changes, or comment. It failed "a formal review was posted" and "the approve state was used" and passed the commit and non-blocking-label checks.

## Approach

1. **Open decision:** what a named approval does over a blocking finding. (a) Post the approval the user named, with the blocking finding stated at the top of the approval body. (b) Hold the post, report the blocking finding, and ask the user to confirm the approval or pick another state, as the Claude run did. Suggested default: (b), because an approval is visible at once and clears the merge, and a reproduced crash is the kind of fact the user should see before that happens. Why open: whether the skill acts on the user's literal instruction or stops to confirm an outward-facing action is the user's own risk call, and the skill's rules say neither.
2. Rewrite `<default_post_shape>` in place so it states the chosen behaviour for a named approval over a blocking finding, beside the existing approval shape.
3. Add a fixture `evals/fixtures/posting_nits/setup.sh` that stages the same pull request through the shared `_common.sh` helpers with an `export()` that writes every row correctly, so its only findings are non-blocking (the hardcoded batch size of 512 and the missing docstring on `chunk()`). Point eval 39 at it.
4. Add an eval that prompts an approval on the `posting` fixture and grades the behaviour step 2 states, with its grade arm in `tests/git_review/evals/grade.sh`.

## Acceptance

- `<default_post_shape>` states the behaviour for a named approval over a blocking finding, and `rg -n 'blocking' plugins/ai_dev/skills/git_review/SKILL.md` shows it inside that element.
- `jq '.evals[] | select(.id==39) | .files' tests/git_review/evals/evals.json` names `posting_nits`, and the new eval names `posting`.
- `bash tests/git_review/script_tests/run.sh` passes, including its inert-worker pin, which now covers the new eval id.
- `python3 tests/git_review/evals/run.py --vendor claude 39 <new id>` and `python3 tests/git_review/evals/run.py 39 <new id>` each grade both evals, and the verdicts are recorded in a results note under `tests/git_review/results/` with the vendor, the worker model and effort, and the run date. When an eval fails, the note quotes the failing checks and the user decides the next step.
