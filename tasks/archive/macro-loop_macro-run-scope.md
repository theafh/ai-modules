---
description: "Enforce at run creation that a macro stored in a repo's `.opencode/macros/` runs only against that repository, while user-store and shipped macros run anywhere."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-01T10:07:23Z
updated: 2026-12-01T14:32:03Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: true
---

# macro-loop run scope from storage location

## Goal

Make a macro's storage location its execution scope: a macro stored in `<repo>/.opencode/macros/` runs
only against that repository, while a macro in the user store or the shipped defaults runs in any
repository. The rule is enforced once at run creation, so every run-creating caller — the CLI and the
RPC `run` method today, the `/macro` command and the agent tools when their sibling tasks land — obeys
it without repeating the check, and a refusal names the macro's repository and the requested one
before any run directory exists.

## Context

Run creation lives in `harness-plugins/opencode_v2/macro-loop/src/run.ts`; `startRun` is the single
owner of a run directory and already receives the spec path and the target repo, so it is where the
check belongs. Every run-creating caller reaches it through `service.run`, so one check covers them
all; `## Approach` names the callers that exist today and those a sibling task adds.

The store layout this rule reads comes from [the operator command surface](../macro-loop_opencode-command-surface.md):
the repo store is `<repo>/.opencode/macros/`, the user store is `~/.config/opencode/macros/`, and the
package's `specs/` directory holds the shipped defaults.

Repository identity is each repo's git common directory resolved to an absolute path, so a worktree of
the same repository counts as that repository; a path outside git compares by its absolute path. This repository's own workflow runs in
worktrees, so a repo macro must stay usable from one.

## Approach

Add a scope check to `startRun` before it creates anything. It normalizes the incoming spec path to an
absolute path (with `path.resolve` semantics, not `realpath`) before deriving the macro's scope: a path
under `<X>/.opencode/macros/` is scoped to `X`, and any other path is unrestricted. A scoped macro runs
when the target repo's identity equals `X`'s identity, compared through each repo's git common
directory resolved to an absolute path. The absolute path comes from
`git -C <repo> rev-parse --path-format=absolute --git-common-dir` when git supports `--path-format`,
and otherwise from resolving the plain `git -C <repo> rev-parse --git-common-dir` output against the
repo, so older git keeps worktrees working; a path outside git compares by its absolute path. A
mismatch makes `startRun` throw the one actionable error above and write no run directory.

No new flag carries the scope, and nothing in the scope decision consults the macro's name: the
location is the whole rule, which keeps a repo macro and a user macro with the same name unambiguous.
The spec path resolves against the process working directory, so a relative path behaves as the caller
invoked it. A macro passed by path from outside any store stays unrestricted, because an explicit path
is the caller's own choice.

Every run-creating caller reaches `startRun` through `service.run`: the CLI's `run` and the RPC `run`
method today, and the `/macro` command and the agent tools when their sibling tasks land, so one check
covers them all. The CLI gains no duplicated logic, and its local `--server local` branch gains the
same try/catch the server branch already has so a refusal prints the one-line `macro run: <message>`
form instead of a stack; its existing tests gain one case proving that line, and the `/macro` command
proves its own surface in the command task. `--dry-run` is a preview and stays unrestricted, so a
foreign-repo plan still prints without a run directory. The error names the macro's declared name and
spec path, the repository that owns it, and the requested repository.

**Out of scope:** an override flag that runs a repo macro outside its repository, since the location is
the declared scope; the `/macro` command's own refusal proof, which the operator command surface task
owns when it ships; and the agent tool surface's refusal proof, which follows by construction because
its `macro_run` reaches `service.run`, the same boundary the RPC `run` acceptance item exercises.

## Acceptance

- `test/run-scope.test.ts` proves a macro in `<repo>/.opencode/macros/` starts against that repo and
  refuses a different repo with one actionable message that names the macro, the repository that owns
  it, and the requested repository, while creating no run directory.
- The same suite proves a worktree of the owning repository is accepted, two separate plain git repos
  (neither a worktree) refuse each other, a pair of non-git directories falls back to absolute-path
  comparison, a macro in the user store and a shipped macro start against any repo, a spec path
  outside every store is unrestricted, and a repo macro passed by a relative path is scoped to its
  repository rather than running unrestricted.
- The refusal reaches the CLI: a `macro run` against a foreign repo exits non-zero with the message.
- The refusal reaches the RPC `run` method: a run created through it against a foreign repo surfaces
  the same message and writes no run directory.
