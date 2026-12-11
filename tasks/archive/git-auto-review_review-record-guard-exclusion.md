---
description: "Exclude git_review's `.git_review/` review record from git_auto_review's concurrent-modification guard and files-changed accounting, so a loop-written record fires neither."
scope: plugins/ai_dev/skills/git_auto_review
created: 2026-12-11T00:00:00Z
updated: 2026-12-11T10:42:15Z
status: deferred
reported-by: Andreas Hoffmann
---

# Keep the review record out of the auto-review guard

## Goal

`.git_review/` joins `<concurrent_modification_guard>`'s outside-the-guard path sets, the `pre-fix.ignored.manifest` exclusion list, and the `files-changed` accounting, so a review record written while a `git_auto_review` loop runs never fires the guard and never lands in `files-changed`.

## Context

**Deferred on 2026-12-11.** The premise was invalidated: a `git_auto_review` loop invokes `git_review` only at `<stop_rule>` step 1 (Open), and the Snapshot step writes `pre-fix.ignored.manifest` after Open's gate return, so a gate-written `.git_review/` record is already in the guard baseline and cannot fire the guard; `run_round_diff.sh` skips an ignored path present in the manifest. The files-changed arm has no stated derivation, so re-scoping it would invent user intent.

`git_review` now keeps its durable review record in `.git_review/` at the primary worktree's repository root, self-ignoring through a `.gitignore` whose sole line is `*`. A `git_auto_review` loop can invoke `git_review` during a round, so that directory can appear or change between the round's pre-fix snapshot and its post-fix tree. `<concurrent_modification_guard>` currently names three outside-the-guard path sets and neither includes the record, and the `pre-fix.ignored.manifest` entry and `files-changed` field do not exclude it.

## Approach

1. Add `.git_review/` at the repository root to the outside-the-guard path sets in `<concurrent_modification_guard>`.
2. Add `.git_review/` to the exclusion list the `pre-fix.ignored.manifest` entry in `<snapshots>` names.
3. Exclude `.git_review/` paths from the `files-changed` accounting in the final-state block.

## Out of scope

- Changing `git_review`'s record format or its own write path.

## Acceptance

1. With a `.git_review/` record present or changing between a round's pre-fix snapshot and its post-fix tree, `<concurrent_modification_guard>` reports no divergence from that directory's presence alone, and the final-state block's `files-changed` field names no `.git_review/` path.
