---
description: "Stop files(glob=...) from synchronously walking ignored output trees on the server event loop; prune ignored directories or resolve from git."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-22T09:00:21Z
updated: 2026-12-22T09:00:21Z
status: open
reported-by: Andreas Hoffmann
---

# Keep files(glob=...) off the whole-repository synchronous walk

## Goal

Resolving a `files(glob=...)` selector does not walk ignored output trees such as `tests/workspace` synchronously on the event loop, so a run with several glob selectors does not block the server or abort start.

## Context

- `src/language/selector.ts` implements the `files(glob=...)` walk recursively and synchronously, skipping only `.git`, `node_modules`, and `.macro-loop`.
- In the six-slice control session, six `files(glob=...)` selectors took roughly 14 seconds each (about 85 seconds total) on the server event loop, and five `macro_run` or CLI attempts aborted with server restarts and no run created.
- Preferred direction: prune git-ignored directories during the walk, matching git's view of project files; resolving from `git ls-files` is an acceptable alternative where git is available.

## Approach

1. Prune ignored directories in the `files(glob=...)` walk (using gitignore rules or `git ls-files` with a non-git fallback) so ignored output trees are not traversed.
2. Keep unignored untracked files selectable and keep non-git repositories working through a fallback.
3. Add a test with a fixture containing a large ignored tree that asserts ignored entries are not visited and selected files match git's view.

## Acceptance

- A selector test over a fixture with an ignored output directory asserts the ignored directory is not traversed and the returned file set matches the expected files.
- A test asserts an unignored untracked file is still selected.
- A test covers a non-git fixture through the fallback path.
- The package tests and type check pass.
