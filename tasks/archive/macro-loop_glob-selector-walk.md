---
description: "Stop files(glob=...) from synchronously walking ignored output trees on the server event loop; prune ignored directories or resolve from git."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-24T01:30:50Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Keep files(glob=...) off the whole-repository synchronous walk

## Goal

Resolving a `files(glob=...)` selector does not walk ignored output trees such as `tests/workspace` synchronously on the event loop, so a run with several glob selectors does not block the server or abort start.

## Context

- `src/language/selector.ts` implements the `files(glob=...)` walk recursively and synchronously, skipping only `.git`, `node_modules`, and `.macro-loop`.
- In the six-slice control session, six `files(glob=...)` selectors took roughly 14 seconds each (about 85 seconds total) on the server event loop, and five `macro_run` or CLI attempts aborted with server restarts and no run created.
- Preferred direction: prune git-ignored directories during the walk, matching git's view of project files; resolving from `git ls-files` is an acceptable alternative where git is available.

## Approach

1. Resolve `files(glob=...)` from git when the root is a git repository: run `git ls-files -z --cached --others --exclude-standard`, drop any path that no longer exists on disk, and filter the result by the glob. Git applies its full ignore semantics (nested `.gitignore` files, negation, directory-only patterns), so ignored trees such as `tests/workspace` are never traversed and ignored files in non-ignored directories are excluded with them.
2. When the root is not a git repository, keep the existing `walk` with its `.git`, `node_modules`, and `.macro-loop` name pruning: no `.gitignore` rules apply there, and every file outside those three directory names is selectable. Unignored untracked files stay selectable in the git path through `--others --exclude-standard`.
3. Add a test with a fixture containing a large ignored tree (ignored by a nested `.gitignore`) and an ignored file in a non-ignored directory that asserts the ignored directory is never read — no `readdirSync` call receives a path under it, observed by intercepting `node:fs` `readdirSync` — and that the returned file set matches git's view.

## Acceptance

- A selector test over a git fixture whose ignore rule lives in a nested `.gitignore` below the fixture root, with an ignored output directory and an ignored file in a non-ignored directory, asserts the ignored directory is never read — no `readdirSync` call receives a path under it — and asserts the returned file set equals the paths `git ls-files --cached --others --exclude-standard` reports in that fixture that still exist on disk, which exclude the ignored directory and the ignored file.
- A test asserts an unignored untracked file is still selected.
- A test over a non-git fixture containing `src/a.ts`, `docs/b.md`, and `node_modules/x.js` resolves `files(glob=**)` through the fallback and asserts the returned path set is exactly `docs/b.md` and `src/a.ts`.
- The package tests and type check pass.
