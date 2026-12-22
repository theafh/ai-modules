---
description: "Pass a contract exclusion to git_auto_review and remove the redundant trailing commit in the gateway-slot-release-grace-redesign-ship user macro."
scope: "opencode user macros"
created: 2026-12-22T09:00:21Z
updated: 2026-12-22T10:31:34Z
status: open
reported-by: Andreas Hoffmann
---

# Fix the gateway-slot-release-grace-redesign-ship macro

## Goal

The `gateway-slot-release-grace-redesign-ship` user macro excludes task files from review through the contract `git_auto_review` reads, and no longer dispatches a redundant trailing commit after its review repeat.

## Context

- The macro lives at `~/.config/opencode/macros/gateway-slot-release-grace-redesign-ship.macro`.
- Its review step passes the phrase `"ignore changes to task files"`, but `git_auto_review` reads its scope exclusions only from a literal `exclude <pathspec>` input and the runtime delivers macro arguments as free-text `Arguments:`. Task-file changes therefore stay in the review subject, so the macro header's stated intent is not implemented by contract.
- The macro ends with a `step commit` after the review repeat whose body already ends with `step commit`; in `run-20261220224439-6e8721` the extra child returned `nothing to commit` after 30 seconds and 149,808 tokens.

## Approach

1. Change the review step argument to a contract exclusion such as `exclude tasks`, matching the `git_auto_review` input syntax.
2. Delete the trailing `step commit` after the review repeat.
3. Validate the macro with `macro_validate`, and inspect the edited macro source (or `macro_show` output) to confirm the review step argument carries the `exclude` exclusion and no trailing `step commit` remains.

## Acceptance

- The macro's review step argument starts with `exclude` and names the task path pattern `git_auto_review` excludes.
- `rg "step commit" ~/.config/opencode/macros/gateway-slot-release-grace-redesign-ship.macro` shows no commit step after the review repeat's `until review_clean`.
- `macro_validate` accepts the macro, and the edited macro source (or `macro_show` output) shows the review step with the contract `exclude` argument and no trailing commit step.
