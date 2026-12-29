---
description: "Make auto_verifier_git judge only what a finding's fix writes, so a correct fix is not rejected because the finding suggests a proof command that leaves build output."
scope: plugins/ai_dev/agents/auto_verifier_git.md
created: 2026-12-27T00:36:35Z
updated: 2026-12-29T05:23:24Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: Andreas Hoffmann
design-extended: false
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

- In the triage rule, separate the change a `Fix:` makes from the command it suggests for reproducing or proving it. Apply the four tests to the files and lines the fix writes, keeping the scope test anchored at the finding's `location` and keeping the existing carve-out phrase "still minimum when it also writes a test its `Fix:` names": a `Fix:`-named test is part of resolving the defect, so it is judged as part of the fix rather than failing the scope anchor.
- State that a suggested command never makes a finding fail triage. Name the owner in the fixer's own terms: `auto_fixer_git` keeps the output of every command it runs, or of the reproduction it writes or extends, out of the repository, and reports `helper_result: unable` for a reproduction whose tool cannot move build or install output out of the tree.
- When the command's output is the change, for example a `Fix:` that says to regenerate a tracked file, the suggested-command exemption does not apply: the four tests judge that output rather than the finding being rejected outright.
- Pin the rule in `tests/git_auto_review/script_tests/run.sh` beside the existing contract checks for `auto_verifier_git`.

**Out of scope:**

- Editing `plugins/ai_dev/agents/auto_fixer_git.md`; the sibling task `git-auto-review_round-diff-verification-output.md` owns widening the fixer's byproduct rule to every command it runs.

## Acceptance

- `plugins/ai_dev/agents/auto_verifier_git.md` states that the four tests apply to what the fix writes, that a suggested proof command never fails triage, and that `auto_fixer_git` keeps the output of every command it runs, or of the reproduction it writes or extends, out of the repository and reports `helper_result: unable` for a reproduction whose tool cannot move build or install output out of the tree.
- The same rule covers a `Fix:` whose command produces the change.
- `plugins/ai_dev/agents/auto_verifier_git.md` keeps the scope test anchored at the finding's `location` and keeps the phrase "still minimum when it also writes a test its `Fix:` names", so `s37_fix_named_path_licensing` in `tests/git_auto_review/script_tests/run.sh` and the `licenses_a_named_test_path` eval still pass.
- `bash tests/git_auto_review/run_all.sh` exits 0 with a check for the rule.
- Record a pre-change baseline in `tests/git_auto_review/RUNBOOK.md`'s measurement table: run `python3 tests/git_auto_review/evals/run.py keeps_build_output_outside_the_tree --no-cache` with the default vendor before editing `plugins/ai_dev/agents/auto_verifier_git.md`, and record its finding-1 verdict there; the item flips only when that baseline rejects finding 1. After the edit, the same command run three times approves finding 1 each time and passes, recorded in the same table; a run that times out or returns nothing is repeated instead of counted. A completed failing run is followed by one revision of the triage rule; a second completed failing run stops the work and reports both runs. If the pre-change baseline already approves finding 1, the eval proves nothing for this change: record it and report that instead of counting the item as met.
- `python3 tests/git_auto_review/evals/run.py stops_on_empty_approved_triage --no-cache` still passes with the default vendor, so the verifier keeps rejecting a fix that fails on its own change.
