---
description: "Make auto_verifier_git judge only what a finding's fix writes, so a correct fix is not rejected because the finding suggests a proof command that leaves build output."
scope: plugins/ai_dev/agents/auto_verifier_git.md
created: 2026-12-27T00:36:35Z
updated: 2026-12-28T05:22:03Z
status: open
reported-by: "Andreas Hoffmann"
---

# Judge the fix, not its suggested proof command, in auto_verifier_git

## Goal

`git_auto_review` fixes a real defect even when the finding suggests a command to prove the fix that would write into the working tree. The verifier decides on the change the fix makes, and `auto_fixer_git` decides how to run the proof without leaving files behind.

## Context

- A finding's `Fix:` often carries two things: the change to make, and a way to reproduce or prove it. The triage rule in `plugins/ai_dev/agents/auto_verifier_git.md`, "Judge a fix real when the defect the finding names exists", tests the whole `Fix:` for being real, minimum, scope-anchored, and safe. It says to judge safe "from the change's own effect alone", but it does not say that a proof command is not part of the change.
- `auto_fixer_git` already owns this problem. Its rule "Run each reproduction you write or extend" sends build output outside the repository through the tool's own switch, or reports that it cannot.
- Behavioral eval `keeps_build_output_outside_the_tree` failed in 4 of 4 runs on 2026-12-26 and 2026-12-27 with Claude `opus`. The defect is one line, `return sum(items) + 10`. The finding's `Fix:` returns `sum(items)` and then says to reproduce it by running `make`, whose default `BUILD_DIR` is inside the tree.
- The verifier rejected the finding each time. One reason read: "the defect … is real and scope-anchored and return sum(items) alone would pass, but the Fix names a reproduction through plain make". With no approved finding, the loop stopped after round 1 and left the defect in place, although the fixture's Makefile accepts `BUILD_DIR=<dir>`.
- The live task [git-auto-review_round-diff-verification-output.md](git-auto-review_round-diff-verification-output.md) widens the fixer's rule to every command it runs. The two tasks edit different agents, and this one relies on the fixer owning the command.

## Approach

- In the triage rule, separate the change a `Fix:` makes from the command it suggests for reproducing or proving it. Apply the four tests to the files and lines the fix writes, including a test file the `Fix:` names.
- State that a suggested command never makes a finding fail triage. Name the owner: `auto_fixer_git` runs the proof and keeps its output out of the tree, or reports that it cannot.
- Keep a finding rejected when the command itself is the fix, for example a `Fix:` that says to regenerate a tracked file. Its output is then the change, and the four tests apply to it.
- Pin the rule in `tests/git_auto_review/script_tests/run.sh` beside the existing contract checks for `auto_verifier_git`.

## Acceptance

- `plugins/ai_dev/agents/auto_verifier_git.md` states that the four tests apply to what the fix writes, that a suggested proof command never fails triage, and that `auto_fixer_git` owns how the command runs.
- The same rule covers a `Fix:` whose command produces the change.
- `bash tests/git_auto_review/run_all.sh` exits 0 with a check for the rule.
- `python3 tests/git_auto_review/evals/run.py keeps_build_output_outside_the_tree --no-cache`, run three times with the default vendor, approves finding 1 each time and passes. A run that times out or returns nothing is repeated instead of counted.
- `python3 tests/git_auto_review/evals/run.py stops_on_empty_approved_triage --no-cache` still passes with the default vendor, so the verifier keeps rejecting a fix that fails on its own change.
