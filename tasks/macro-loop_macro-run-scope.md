---
description: "Enforce at run creation that a macro stored in a repo's `.opencode/macros/` runs only against that repository, while user-store and shipped macros run anywhere."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-01T10:07:23Z
updated: 2026-12-01T10:07:23Z
status: open
reported-by: Andreas Hoffmann
---

# macro-loop run scope from storage location

## Goal

Make a macro's storage location its execution scope: a macro stored in `<repo>/.opencode/macros/` runs
only against that repository, while a macro in the user store or the shipped defaults runs in any
repository. The rule is enforced once at run creation, so the CLI, the `/macro` command, and the tools
all obey it without repeating the check, and a refusal names the macro's repository and the requested
one before any run directory exists.

## Context

Run creation lives in `harness-plugins/opencode_v2/macro-loop/src/run.ts`; `startRun` is the single
owner of a run directory and already receives the spec path and the target repo, so it is where the
check belongs. Every entry point reaches it: the CLI's `run`, the RPC `run` method, and the `/macro`
command all call the same service, so one check covers them.

The store layout this rule reads comes from [the operator command surface](macro-loop_opencode-command-surface.md):
the repo store is `<repo>/.opencode/macros/`, the user store is `~/.config/opencode/macros/`, and the
package's `specs/` directory holds the shipped defaults.

Repository identity is the git common directory, so a worktree of the same repository counts as that
repository; a path outside git compares by its absolute path. This repository's own workflow runs in
worktrees, so a repo macro must stay usable from one.

## Approach

Add a scope check to `startRun` before it creates anything. It derives the macro's scope from the
resolved spec path: a path under `<X>/.opencode/macros/` is scoped to `X`, and any other path is
unrestricted. A scoped macro runs when the target repo's identity equals `X`'s identity, compared
through the git common directory with an absolute-path fallback; otherwise `startRun` throws one
actionable error naming the macro, the repository that owns it, and the requested repository, and no
run directory is written.

No new flag carries the scope, and nothing consults the macro's name: the location is the whole rule,
which keeps a repo macro and a user macro with the same name unambiguous. A macro passed by path from
outside any store stays unrestricted, because an explicit path is the caller's own choice.

The command and the CLI gain no duplicated logic; their existing tests gain one case each proving the
refusal surfaces as their normal actionable line.

**Out of scope:** an override flag that runs a repo macro outside its repository, since the location is
the declared scope.

## Acceptance

- `test/run-scope.test.ts` proves a macro in `<repo>/.opencode/macros/` starts against that repo and
  refuses a different repo with one actionable message while creating no run directory.
- The same suite proves a worktree of the owning repository is accepted, a macro in the user store and
  a shipped macro start against any repo, and a spec path outside every store is unrestricted.
- The refusal reaches both surfaces: a CLI `macro run` against a foreign repo exits non-zero with the
  message, and a `/macro run` against a foreign repo answers with the same line.
