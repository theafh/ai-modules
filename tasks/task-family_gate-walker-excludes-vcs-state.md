---
description: "Exclude `.git/` and `.task_auto_check/` from the gate's mandated `rg --hidden` walker, so a readiness run stops aborting on an isolation violation its own search rule creates."
scope: plugins/ai_dev/agents
created: 2026-12-10T11:56:53Z
updated: 2026-12-10T16:17:58Z
status: checked
reported-by: Andreas Hoffmann
---

# Keep the gate's hidden-file walker out of the VCS and relay state

## Goal

`auto_gate_task`'s mandated search mechanism stays out of the project's own state stores, so a readiness run reports `isolation: confirmed` on a task that is clean instead of aborting on an out-of-bounds read the mechanism itself produced. The walker rule names `--glob '!**/.git/**'` and `--glob '!.task_auto_check/**'` in its mandatory glob set, and the isolation rule names `.git/` among the stores it keeps out beside the relay directory.

## Context

- **The rule.** `plugins/ai_dev/agents/auto_gate_task.md` carries two rules that contradict each other. Its search rule (`<rule>Pick the repository search mechanism before the first search and keep it for the whole run`) makes `rg --hidden` the only walker, adding only `--glob '!**/workspace/**' --glob '!**/.eval_cache/**' --glob '!**/scratch/**' --glob '!**/results/**'` for harness run-output trees. Its isolation rule (`<rule>Judge the task file as it stands`) forbids reading "session and harness state stores" and requires the gate to report each out-of-bounds read it performed.
- **Why the walker reaches them.** `--hidden` makes ripgrep descend dot-directories, and `.git/` is a dot-directory holding the version-control database. Measured in this repository on 2026-12-10:

  ```text
  $ rg --hidden --files . | grep -c '^\./\.git/'
  893
  $ rg --hidden -l "tasks: sharpen" . | grep '\.git/'
  ./.git/logs/refs/heads/main
  ./.git/logs/HEAD
  ```

  So the mandated walker sees the whole `.git/` tree, and any search whose terms appear in a commit message, a reflog entry, or a stashed blob returns that file.
- **The failure it causes.** Two readiness runs on 2026-12-10 stopped on `<agent_failure_policy>` after both the gate call and its identical-prompt isolation replacement reported `out-of-bounds read: .git/lost-found/other/… — via rg --hidden` (task `macro-loop_tool-surface-completion`) and `out-of-bounds read: .git/COMMIT_EDITMSG` / `.git/logs/refs/heads/main` (task `deployment_opencode-readonly-agent-tool-containment`). Both tasks were clean: the discarded verdicts carried `blocking_count: 0`. The abort is intermittent because a search whose terms never match a `.git/` file crosses the directory and returns nothing from it, which the isolation rule already exempts.
- **The shape the fix keeps.** The mechanism stays `rg --hidden` with an explicit glob set, so the rule's other guarantees — one ignore-aware walker chosen before the first search, no `find`/`grep -r`/`ls -R` fallback, the `search mechanisms:` self-audit — stay exactly as they are.
- **Precedent.** The archived [gate isolation pin](archive/tests_task-auto-check-gate-isolation-pin.md) fixed the same class of defect one layer up: it repointed a script-test needle at the search rule the gate actually carries, rather than at a retired recipe.

## Approach

Rewrite the two rules in place in `plugins/ai_dev/agents/auto_gate_task.md` so the mechanism and the exclusion it must honour state the same set.

1. **Extend the walker's glob set.** In the search-mechanism rule, add `--glob '!**/.git/**'` and `--glob '!.task_auto_check/**'` to the globs the rule mandates, in the same mandatory phrasing the four harness globs already use rather than as optional advice, and state once there that the set is what keeps the walker out of the version-control database and the readiness loop's own relay tree.
2. **Name the stores in the isolation rule.** In the isolation rule's list of out-of-bounds classes, name the version-control database and the relay directory beside the session and harness state stores it already names, so the class the gate reports is the class the walker excludes.
3. **Pin both statements in the script tests.** Add assertions to `tests/task_auto_check/script_tests/run.sh` beside the existing gate assertions — the settled isolation placeholder and the `so the value reads exactly \`confirmed\` or those entries and nothing else` needle — that fail when either glob or either store name is removed, in the shape the file's existing `assert_contains` gate pins use.
4. **Prove the mechanism, not only the prose.** Add a script test that stages a directory holding one ordinary source file and one file under `.git/lost-found/`, runs the mandated glob set against it, and asserts the source file is found and the `.git/` file is not, so the exclusion is proven by the walker's behaviour rather than by its wording alone.

Apply the standing repo rule that a shipped agent edit bumps the agent and its carrying plugin — `auto_gate_task`'s `version` and `plugins/ai_dev`'s `version` in both plugin manifests and both marketplace registrations, in the same commit, after `make lint` passes.

**Out of scope:** aligning `auto_dryrun_task`'s search rule with the gate's, because that agent admits any store inside the project and so crosses `.git/` without reporting a violation — a deliberately different contract this task leaves standing; and any change to the four harness run-output globs, which already cover the trees they name.

## Acceptance

- The gate's search-mechanism rule names `--glob '!**/.git/**'` and `--glob '!.task_auto_check/**'`, proven by an `assert_contains` in `tests/task_auto_check/script_tests/run.sh` that fails when either glob is removed.
- The gate's isolation rule names the version-control database and the relay directory among the stores it keeps out, proven by a second assertion in the same file that fails when either name is removed.
- The mandated glob set is proven effective on a staged fixture: a script test creates a directory holding an ordinary source file and a file under `.git/lost-found/`, runs `rg --hidden` with the rule's glob set over it, and asserts the source file is matched and the `.git/` file is not.
- `bash tests/task_auto_check/script_tests/run.sh` passes with the new assertions in place.
