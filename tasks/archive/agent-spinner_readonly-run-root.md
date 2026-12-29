---
description: "Let agent_spinner run a read-only ask from a working root outside the repository via an explicit --root option and documented temp-root workflow."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-12-27T16:00:52Z
updated: 2026-12-29T21:27:11Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Support a read-only run root outside the repository

## Goal

A read-only ask that forbids writing inside the repository runs through the ledger instead of a hand-written ledger: the ledger accepts an explicit working root outside the repository (a non-repository temporary directory) so `.agent_spinner/` lands there, and the skill documents that workflow and the hashed-walk narrowing it records.

## Context

- `Ledger.__init__` in `plugins/ai_dev/skills/agent_spinner/scripts/run_ledger.py` sets the working root from `repo_root(os.getcwd())`; every CLI handler constructs `Ledger()` with no root argument and the parser defines no `--root` option.
- `cmd_init` already supports a non-repository working root: when `not led.is_repo` it calls `store_hashed_walk(led)` and appends a narrowing record saying the working root is not a repository.
- `SKILL.md` `<role>` and `references/run-protocol.md` `## Run directory` state only that run files live under `.agent_spinner/` in the working root, with no guidance for a read-only ask.
- In `ses_agent_spinner_daily_review_0400`, a session whose user forbade repository changes created a temp directory and hand-wrote `ledger.md` rather than running the ledger.
- The archived `agent-spinner_run-ledger` task rejected a `--run-dir` option because one working root holds one open run; this task keeps one open run per working root and selects the working root itself rather than separating the run directory from it.

## Approach

1. Add a `--root DIR` option to every verb's subparser in `run_ledger.py` (registered on each subparser or a shared parent parser, so it parses after the verb as in `init --root <tempdir>` and `gate --root DIR ... -- cmd`, keeping `gate` the first token for `main()`'s `raw[0] == "gate"` split) that sets the working root explicitly, defaulting to the current directory as today. Coordinate with [the rows add units task](agent-spinner_rows-add-units.md), which adds `--add`/`--unit-path` to the `rows` parser and handler; both edit `build_parser()` and `cmd_rows`, so keep each other's options. Resolve `repo_root(os.path.realpath(DIR))` so a git directory still resolves to its toplevel and a non-repository temporary directory falls back to itself; keep the run at `<root>/.agent_spinner/` and keep the one-open-run-per-working-root invariant.
2. Update `SKILL.md` `<role>` and `<start_here>` and `references/run-protocol.md` `## Run directory` and `### init` to state that a read-only ask uses a non-repository temporary working root, either with `--root DIR` or by changing to that directory before `init`, that `init` records the hashed-walk narrowing when the root is not a repository, that the orchestrator copies each repository file the ask reads into the temp root before `init` and passes its root-relative path to `brief --target`, `snapshot`, and `--acceptance` (path resolution stays anchored at `led.root`, which holds the only copies the ledger reads and the only files it writes, and the hashed-walk baseline therefore covers the copied corpus), and that the orchestrator writes no ledger files by hand.
3. Add `ledger_run.sh` scenarios: running `init` with `--root <tempdir>` from a repository working directory creates `<tempdir>/.agent_spinner/run.json` with `is_repo` false, `hashed_walk` true, and a narrowing record, leaves the repository tree untouched, and a subsequent `status --root <tempdir>` finds the run; the scenario fails against the pre-fix parser. Keep the default no-`--root` behavior covered by existing scenarios.

## Acceptance

- A `ledger_run.sh` scenario runs `init --root <tempdir>` from a repository directory and asserts the run files exist under `<tempdir>/.agent_spinner/`, `run.json` records `is_repo: false` and `hashed_walk: true`, the ledger carries a narrowing record, and no file is created in the repository; the scenario fails against the pre-fix code.
- A `ledger_run.sh` scenario copies a fixture repository file into `<tempdir>`, opens the run and a reader row with `init --root <tempdir> --unit reader:<item>` (the row label `<label>` is `reader:<item>`), briefs that row with `brief <label> --root <tempdir> --target <copied relative path>` and snapshots it with `snapshot <label> --root <tempdir> <copied relative path>`, then accepts a return supplied on stdin with `accept <label> --root <tempdir> --stdin` whose examined receipt matches the copy, asserting the receipt check passes and the repository file stays unchanged.
- A follow-up `status --root <tempdir>` finds the open run, and existing scenarios without `--root` still pass unchanged.
- A `ledger_run.sh` scenario proves `--root` reaches every verb: it asserts every subparser in `build_parser()` accepts `--root` and every handler resolves the working root from it, so a verb whose handler still constructs `Ledger()` without the resolved root fails the scenario, and it drives `gate --root <tempdir> <name> -- <cmd>` from a repository working directory and asserts the command runs with `<tempdir>` as its working directory, the gate result lands under `<tempdir>/.agent_spinner/`, and no file is created in the repository.
- `SKILL.md` and `references/run-protocol.md` document the read-only temp-root workflow and the hashed-walk narrowing.
- `bash tests/agent_spinner/script_tests/ledger_run.sh`, `bash tests/agent_spinner/run_all.sh`, and `make lint` pass.
