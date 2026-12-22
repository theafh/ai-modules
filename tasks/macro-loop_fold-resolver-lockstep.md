---
description: "Give the fold-conflict resolver version-lockstep guidance and verify manifest version coherence when a resolved fold completes."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-22T09:00:21Z
status: open
reported-by: Andreas Hoffmann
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

1. Extend `foldResolverPrompt` with the repo's lockstep version rule: when resolving version lines, raise the plugin and marketplace versions together and keep every lockstep surface at one version.
2. Add a verification step in `completeResolvedFold` (or its caller) that detects version drift across the plugin manifests and marketplace registrations and fails the resolved fold with a clear reason when they disagree.
3. Add tests in `test/lane.test.ts` for the resolver prompt text and a resolved fold with mismatched manifest versions.

## Acceptance

- A test asserts the resolver prompt carries the lockstep version guidance.
- A test with a resolved fold whose plugin and marketplace versions disagree fails the fold with a reason naming the drift.
- A test with consistent manifests completes the fold.
- The package tests and type check pass.
