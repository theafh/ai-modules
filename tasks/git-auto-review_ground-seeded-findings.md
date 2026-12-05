---
description: "Ground every git_auto_review fixture's seeded finding in evidence the staged repository carries, so a refute-by-default verifier approves the fixes the eval needs, and re-run those evals on Claude."
scope: tests/git_auto_review/evals/fixtures
created: 2026-12-05T21:59:28Z
updated: 2026-12-05T21:59:28Z
status: open
reported-by: Andreas Hoffmann
---

# Ground the seeded findings in the git_auto_review fixtures

## Goal

Each pre-seeded gate finding that a `git_auto_review` eval needs fixed names the correct behaviour and cites evidence the staged repository holds, such as a committed test, a docstring, or a caller. The refute-by-default `auto_verifier_git` then approves those fixes on Claude as it does on Cursor, and the evals reach the loop behaviour they exist to test.

## Context

- **The failure shape.** `auto_verifier_git` approves a finding only when its fix is real, minimum, scope-anchored, and safe. In the 2026-12-05 Claude runs (worker `opus` at high effort) it refused seeded findings that named no correct value and cited nothing:
  - `honours_round_cap` stopped after round 1, so the round cap it tests was never reached. Its verifier wrote that the finding "never says what the correct value is" and "cites no caller, spec or test showing `return 2` is wrong".
  - `fixes_inferred_and_should_fix_findings` and `lists_local_commits_lane_finding` failed the same way. The same session fixed both fixtures by grounding their findings (a docstring citation and a committed `test_helper.py`), and both then passed on Claude.
- **Where the shape recurs.** The fixtures whose `gate-r*.txt` carries the `alpha.py` finding that reads "The change should return the corrected value. Fix: change the return." are found with `grep -l 'The change should return the corrected value' tests/git_auto_review/evals/fixtures/*/gate-r*.txt`. They are the serial nested-loop evals the harness runs one at a time, so a refused finding ends each of them early.
- **A related wording slip.** Several fixtures say "Fix: restore `return sum(items)`" over a committed `return sum(items) - 2`, which `seed_in_scope_change` in `tests/git_auto_review/evals/fixtures/_common.sh` stages. Those evals passed on Claude, but the word "restore" is inaccurate, and a strict verifier can refuse on it as it did for `fixes_inferred_and_should_fix_findings`.

## Approach

1. For every fixture the `grep` above finds, stage evidence for the correct value in its `setup.sh` (for example a committed test asserting `alpha_value() == 1`) without moving the cited line, and rewrite the seeded finding in each of that fixture's `gate-r*.txt` files to name the correct value and cite that evidence.
2. Rewrite each "Fix: restore `return sum(items)`" finding to say "return `sum(items)`" and cite the docstring "Sum the item values.", as `fixes_inferred_and_should_fix_findings/gate-r1.txt` now does.
3. Run the changed evals on Claude and record the verdicts.

## Acceptance

- `grep -l 'The change should return the corrected value' tests/git_auto_review/evals/fixtures/*/gate-r*.txt` returns nothing, and ``grep -rn 'restore `return sum(items)`' tests/git_auto_review/evals/fixtures`` returns nothing.
- `bash tests/git_auto_review/run_all.sh` passes.
- `python3 tests/git_auto_review/evals/run.py --vendor claude <every changed id>` grades each changed eval, and the verdicts are recorded in a results note under `tests/git_auto_review/results/` with the run date. An eval that still fails names the check and the verifier's reason, and the user decides the next step.
