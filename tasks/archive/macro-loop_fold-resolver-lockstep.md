---
description: "Give the fold-conflict resolver version-lockstep guidance and verify manifest version coherence when a resolved fold completes."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-23T23:00:47Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Guide the fold resolver on version lockstep

## Goal

A fold-conflict resolver has explicit version-lockstep guidance, and a resolved fold verifies that shared plugin and marketplace manifests agree, so repeated version-line conflicts do not resolve into drifting versions.

## Context

- `src/tick.ts` `foldResolverPrompt` tells the resolver to resolve conflicts and continue the cherry-pick but gives no lockstep version guidance.
- `src/lanes.ts` `completeResolvedFold` checks applied commits, unmerged paths, a pending cherry-pick, and HEAD advance, with no manifest version coherence check.
- Parallel lanes edit the same plugin and marketplace manifests; `run-20261220231127-d29af4` lane `s1/t1` conflicted on those version lines.
- Preferred direction: add lockstep version guidance and a verification check to the resolver brief and completion check.

## Approach

1. Extend `foldResolverPrompt` with the repo's lockstep version rule (standing **Plugin meta stays lockstep.**): when resolving version lines, raise one plugin's versions together across `plugins/<plugin>/.codex-plugin/plugin.json`, `plugins/<plugin>/.claude-plugin/plugin.json`, and that plugin's entry in `.agents/plugins/marketplace.json` and `.claude-plugin/marketplace.json`, keeping each plugin's four surfaces at one version while different plugins keep their own versions.
2. Add a verification step in `completeResolvedFold` that discovers the lockstep manifests present in the target worktree — `plugins/<plugin>/.codex-plugin/plugin.json`, `plugins/<plugin>/.claude-plugin/plugin.json`, `.agents/plugins/marketplace.json`, and `.claude-plugin/marketplace.json` — and compares, per plugin, that plugin's version across those four surfaces (standing **Plugin meta stays lockstep.**), failing the resolved fold with a clear reason naming the plugin and the disagreeing surfaces when they disagree. A plugin present on one lockstep surface but missing from another counts as drift, and the reason names the missing surface. When the target worktree carries none of those manifests, the check passes and the fold completes unchanged.
3. Add tests in `test/lane.test.ts` for the resolver prompt text, a resolved fold with mismatched manifest versions, a resolved fold whose manifests are consistent across at least two plugins at different versions, a resolved fold in a repo carrying no plugin or marketplace manifests, and a resolved fold where a plugin appears on one lockstep surface but is missing from another.

## Acceptance

- A test asserts the resolver prompt carries the lockstep version guidance.
- A test with a resolved fold whose plugin and marketplace versions disagree fails the fold with a reason naming the drift.
- A test with consistent manifests for at least two plugins at different versions completes the fold.
- A test with a resolved fold in a repo carrying no plugin or marketplace manifests completes the fold.
- A test where a plugin appears on one lockstep surface but is missing from another fails the fold with a reason naming the missing surface.
- The package tests and type check pass.
