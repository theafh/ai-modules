---
description: "Refuse any agent_spinner snapshot path resolving outside the working root so copies cannot escape the run directory."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-12-27T16:00:52Z
updated: 2026-12-29T05:37:17Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Refuse out-of-root agent_spinner snapshot paths

## Goal

`snapshot` refuses every path that resolves outside the working root with a named error, so recorded copies stay under `.agent_spinner/snapshots/inputs/<label>/` and never escape the run directory.

## Context

- `cmd_snapshot` in `plugins/ai_dev/skills/agent_spinner/scripts/run_ledger.py` computes `rel = norm_path(led.root, rel)` and then `dest = led.path("snapshots", "inputs", args.label, rel)`. For an absolute path outside the root, `norm_path` returns a `../..` relative chain, and `Ledger.path` joins it without checking, so the copy lands outside the run directory.
- `cmd_brief --target` already refuses `os.path.isabs(target) or target == ".." or target.startswith("../")` with `brief target %s resolves outside the project; refusing row %s`, while `cmd_snapshot` has no equivalent refusal.
- `references/run-protocol.md` `### snapshot` promises each copy lands at `snapshots/inputs/<label>/<path>`.
- [The brief input materialization task](agent-spinner_brief-materialize-and-render-inputs.md) also edits `cmd_snapshot` to refuse reserved paths, and [the snapshot-after-return task](../agent-spinner_snapshot-after-return.md) edits `cmd_snapshot` to record timestamps; coordinate all three edits so each refusal, copy, and timestamp behavior lands without dropping the others' test cases.

## Approach

1. In `cmd_snapshot`, after `rel = norm_path(led.root, rel)`, refuse when `os.path.isabs(rel)`, `rel == ".."`, or `rel.startswith("../")`, dying with a named error that the snapshot path resolves outside the project and before creating directories or copying anything.
2. Keep the `--base` path and in-root absolute paths working: an absolute path inside the root normalizes to a root-relative path and is accepted as before.
3. Document the refusal in `references/run-protocol.md` `### snapshot`.
4. Add `ledger_run.sh` scenarios for an absolute path outside the root, a `../` path escaping the root, and an in-root absolute path; the first two assert a non-zero exit with a message naming the outside path and that no file appears outside the run directory, and the scenario fails against the pre-fix copy behavior.

## Acceptance

- A `ledger_run.sh` scenario runs `snapshot <label> /etc/hosts` (or a staged file outside the root) and asserts a non-zero exit whose message names the outside-root refusal, with no copy written outside the run directory, and that the refused run leaves no `snapshots/inputs/<label>` directory and no copy under it; the scenario fails against the pre-fix code.
- A second case passes a `../` path and gets the same refusal; a third passes an absolute path inside the root and asserts the copy lands at `snapshots/inputs/<label>/<relative-path>` and `run.json` records the normalized path.
- `references/run-protocol.md` `### snapshot` states that a path resolving outside the project is refused.
- `bash tests/agent_spinner/script_tests/ledger_run.sh` passes; the standing repo rules govern the generic test and lint gates.
