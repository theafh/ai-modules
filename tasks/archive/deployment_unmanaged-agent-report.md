---
description: "Report unmanaged files in deployed agent directories during deploy, update, and uninstall, so files added directly to a target directory are surfaced without deleting them."
scope: deployment
created: 2026-12-27T11:05:38Z
updated: 2026-12-29T09:52:47Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Report unmanaged files in deployed agent directories

## Goal

`deployment/deployment.sh` reports every file in a target's managed agent directory that is not recorded in the deploy log, naming the path and leaving it in place. A deploy, `--update`, `--uninstall`, or `--dry-run` run surfaces a stray agent file that was added directly to `~/.config/opencode/agents/` or another target's agent directory, so an unmanaged agent cannot sit loaded and unnoticed while every canonical copy is logged.

## Context

- `deployment/deployment.sh` generates or copies each agent into `<target>/agents/` and records the path with `append_deployed_artifact_log`; `uninstall_logged_artifacts` removes only logged paths and `--update` replays logged groups. No path scans a managed agent directory for files the log does not own.
- Observed 2026-12-02: two temporary agent files (`task_auto_check_runner.md` and `probe_subagent_grant.md`) were written directly into `~/.config/opencode/agents/`, never logged, and stayed loaded by OpenCode until removed by hand on 2026-12-27; `~/.ai_asset_deploy/deployed.log` held no entry for either. Both were temporary helpers for a batch `task_auto_check` run, not repo source artefacts.
- `deployment/README.md` **Deploy Log, Update, and Uninstall** describes the log as the manifest and says uninstall removes logged entries; it does not describe how an unlogged file in a managed directory is surfaced.
- The agent deploy branch writes to each target's `agents/` directory, and the script already resolves those target roots per target and scope. The regression harness is `tests/deployment/script_tests/run.sh` with its scratch `HOME_DIR`, scratch project directory, and scratch deploy log; `update_run.sh` covers the `--update` path.

## Approach

1. **Resolve the managed agent directories.** Derive each selected target's agent directory from the same target paths the script uses for the agent deploy branch, for both global and `--project-dir` scopes. Cover the targets selected by the run's target filter and scope; the directories are the OpenCode, Claude, Cursor, Codex, Antigravity, and VS Code Copilot `agents/` directories the script writes to. A scopeless run carries no `PROJECT_DIR`, so it scans the agent directory of every scope its log selection touches: the global directories plus every project scope named by a logged entry, derived with `logged_path_scope`.
2. **Report unlogged files.** After a deploy, an `--update` replay, or an `--uninstall` removal, scan each selected target's agent directory for regular files not recorded in the deploy log. Print a warning per unlogged path naming the target, the path, and that the script left it untouched; do not delete or rewrite it. Include the report in `--dry-run` output without changing files. A file logged for another target or scope is not unlogged for this scan.
3. **Test and document.** Add scenarios in `tests/deployment/script_tests/run.sh` and `tests/deployment/script_tests/update_run.sh` that stage an unlogged file in a scratch `HOME_DIR/.config/opencode/agents/` beside a logged deployed agent, assert the warning names the unlogged path on deploy, update, uninstall, and dry-run, assert that on deploy, update, and dry-run the unlogged file and the logged agent both stay unchanged, and that on uninstall the logged agent is removed while the unlogged file stays in place, and assert a clean deploy reports none. Update `deployment/README.md` **Deploy Log, Update, and Uninstall** to describe the unlogged-file warning and that the script leaves such files in place.

**Out of scope:**

- Deleting or moving unmanaged files automatically; the report is diagnostic and leaves them for the user to adopt or remove.
- A new `--prune-unmanaged` maintenance mode; no such flag is requested here.

## Acceptance

- A scratch global deploy into a staged `HOME_DIR` where `~/.config/opencode/agents/` holds one logged canonical agent and one unlogged `.md` file prints a warning naming the unlogged path and leaves the file byte-for-byte in place; a clean deploy prints no unlogged-file warning.
- `--uninstall --global` reports the same unlogged file and leaves it in place while removing the logged agent.
- `--dry-run` reports the unlogged file and changes nothing in the scratch home or deploy log.
- `--update` reports the unlogged file and leaves it in place.
- A scratch global deploy where `~/.claude/agents/` holds one logged deployed Claude agent and one unlogged `.md` file prints a warning naming the unlogged path and leaves the file byte-for-byte in place while the logged agent remains.
- A scratch deploy run with `--project-dir <scratch-project>` where `<scratch-project>/.claude/agents/` holds one logged deployed Claude agent and one unlogged `.md` file prints a warning naming the unlogged path and leaves the unlogged file byte-for-byte in place while the logged agent remains.
- A run filtered to another target does not report the OpenCode directory, and a logged file for another target or scope is not reported as unlogged.
- A scopeless `--uninstall` whose deploy log holds a logged entry for a project scope reports an unlogged file in that project's `.opencode/agents/` directory and leaves it in place while removing the logged project agent.
- `bash tests/deployment/script_tests/run.sh`, `bash tests/deployment/script_tests/update_run.sh`, and `bash tests/deployment/run_all.sh` pass.
- `deployment/README.md` **Deploy Log, Update, and Uninstall** describes the unlogged-file warning and its non-destructive behavior.
