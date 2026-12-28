---
description: "Make checkout_branch.sh report where HEAD really is after a failed switch, so a failing post-checkout hook is never reported as overwritten local changes."
scope: plugins/ai_dev/skills/git_checkout
created: 2026-12-26T20:45:45Z
updated: 2026-12-26T20:45:45Z
status: open
reported-by: "Andreas Hoffmann"
---

# Report the real outcome when a git_checkout switch exits non-zero

## Goal

`checkout_branch.sh` reports the state the repository is in after a failed switch, and names local changes as the cause only when git refused for that reason. A user whose `post-checkout` hook fails learns which branch is checked out, whether a branch was created, and what the hook printed.

## Context

- `report_switch_blocked()` in `plugins/ai_dev/skills/git_checkout/scripts/checkout_branch.sh` runs for every non-zero exit of `git switch` or `git checkout`. Both callers, `switch_existing_branch()` and `create_tracking_branch()`, pass it the branch recorded before the switch. It always prints "git refused the switch because local changes would be overwritten", "Branch still checked out: <previous>", and "Created nothing and switched nowhere", and it never reads `HEAD` again.
- Git runs the `post-checkout` hook after it has moved `HEAD`, and a failing hook makes the command exit non-zero. The switch has therefore already happened when the helper says it did not. A hook that calls a tool missing from `PATH`, such as `git-lfs`, produces this state.
- Reproduced on 2026-12-26 on a clean scratch clone with a `post-checkout` hook that prints `lfs missing` and exits 1:
  - With a local branch `guarded`, the helper printed "Branch still checked out: main." and exited 5, while `git branch --show-current` printed `guarded`.
  - With `remote-only` present only on `origin`, the helper printed "Created nothing and switched nowhere." and exited 5, while the clone was on a new local branch `remote-only` tracking `origin/remote-only`.
  - With a hook that restores `main` and exits 1, the branch claim was true, but the helper still blamed local changes although the tree was clean.
- `git_review` hands checkouts to this helper. In its behavioral eval `8` the worker had to correct the helper's false cause in its own report.
- `SKILL.md` describes exit code 5 as a refusal over local changes in `<miss_and_block>` and `<dirty_worktree>`, and the script's usage text says the same.

## Approach

- After a non-zero switch, read the current branch again and compare it with the previous branch and the requested one.
- When `HEAD` is on the requested branch, report the switch as done, with the same branch and upstream lines a successful run prints, followed by a warning that a command run by the switch exited non-zero and its output. Exit 0, because the usage text defines 0 as "the repository is on the requested branch".
- When `HEAD` is elsewhere and git's output lists blocking paths or says local changes would be overwritten, keep today's report and exit code 5.
- When `HEAD` is elsewhere for any other reason, say that the switch did not hold, print git's output as the cause, and name the branch that is checked out. Say whether the run left a new local branch behind. Use a new exit code, 6, so that code 5 keeps meaning local changes.
- Decide the local-changes case with git's messages in the C locale, so a translated git still matches.
- Add code 6 to the script's usage text and to the outcome codes and `<miss_and_block>` rule in `SKILL.md`, including that a code 6 run does not open `references/manual_fallback.md`.
- Add script scenarios to `tests/git_checkout/script_tests/run.sh` for each case in Acceptance.

## Acceptance

- With a `post-checkout` hook that exits 1 without moving `HEAD`, the helper exits 0 on an existing local branch, names that branch as checked out, and prints the hook's output. Its output contains neither "local changes would be overwritten" nor "switched nowhere".
- With the same hook and a branch that exists only on a remote, the helper exits 0 and reports the created branch and its upstream.
- With a hook that restores the previous branch and exits 1, the helper exits 6, names the branch that `git branch --show-current` prints, prints the hook's output, and does not mention local changes.
- With a local edit the switch would overwrite, the helper still exits 5 and lists the blocking paths.
- The script's usage text and `SKILL.md` both define exit code 6.
- `bash tests/git_checkout/run_all.sh` exits 0 with a scenario for each case above.
