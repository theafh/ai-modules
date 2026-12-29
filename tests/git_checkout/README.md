# git_checkout skill regression test harness

Two surfaces live under `tests/git_checkout/`:

| Surface | Where | What it tests | Runner |
| --- | --- | --- | --- |
| `script_tests/` | Bundled shell script (`checkout_branch.sh`) | Deterministic stdout, exit-code, and git-state assertions on staged repositories | `./tests/git_checkout/run_all.sh` |
| `evals/` | Skill agent behavior given `SKILL.md` | Whether the agent invokes the helper, reports the path it took, asks which remote to track instead of guessing, names the cause of a miss, and keeps a dirty worktree intact | `python3 tests/git_checkout/evals/run.py` |

The authored harness is committed; `tests/.gitignore` keeps run output out.

## script_tests

`script_tests/run.sh` stages fresh repositories under
`script_tests/scratch/<id>/`, runs the bundled helper, and checks the resulting
branch, upstream, refs, worktree, and report text. Every fixture pushes its
branches from a throwaway side clone, so the repository under test has never
fetched them and the run has to fetch before resolving.

The scenarios in `script_tests/run.sh` cover the remote-only checkout with an
explicit upstream, a branch pushed to a second remote after the clone's last
fetch, a stale remote-tracking ref surviving a successful checkout in a
repository with `fetch.prune = true`, the already-local switch, the multi-remote
ambiguity hold with its candidate list, the remote-qualified re-entry after that
hold, a remote-qualified argument selecting its remote without asking, a
remote-qualified miss that does not fall through to another remote carrying the
name, both miss causes (a restricted fetch refspec and a branch that exists
nowhere), both dirty-worktree branches (a conflicting change that blocks the
switch and a compatible change that carries across), a slashed branch name that
is not read as a remote-qualified argument, argument handling, the three
`post-checkout` hook-failure outcomes (a hook that exits non-zero without moving
HEAD on a local branch, the same on a remote-only branch, and a hook that
restores the previous branch and leaves a new local branch behind), the exit
code 6 and report-layer definitions in the usage text and `SKILL.md`, the eval
runner's `stage()` stopping on a failed or empty stage before any worker runs,
and the inert-worker grader pin. The scenario list at the bottom of
`script_tests/run.sh` is the authoritative inventory.

Exit codes carry the outcome, so the scenarios assert them directly: `0` for a
completed switch (including a switch that completed before a `post-checkout`
hook exited non-zero), `3` for the ambiguity hold, `4` for a reported miss, `5`
for a switch git refused over local changes, `6` for a switch that did not hold
with HEAD on another branch, and `1` for a usage error.

## evals

`evals/evals.json` follows the skill-creator-style schema:
`{id, prompt, expected_output, files, expectations[]}`. Fixture scripts under
`evals/fixtures/` stage the repositories for agent-driven behavioral checks, and
`evals/fixtures/_common.sh` holds the shared seeding helpers.

The seven evals cover the remote-only checkout with its fetch, the already-local
case, the bare-name ambiguity hold, the remote-qualified argument, the
restricted-refspec cause report, the nonexistent-branch cause report, and the
conflicting dirty worktree. Evals 3 and 4 share the `two_remotes_same_name`
fixture as the hold and its re-entry; eval 6 reuses the `remote_only_branch`
fixture with a name no remote carries.

`run_all.sh` drives the deterministic script tests. The behavioral evals run
through `python3 tests/git_checkout/evals/run.py`, which stages each eval's
fixture with `evals/stage.sh`, runs one worker per eval on the default DeepSeek/OpenCode
vendor, grades the repository with `evals/grade.sh`, and records each verdict
in the shared verdict cache. `evals/README.md` has the run options and what
each grade asserts.
