---
description: "Give git_auto_review a unique run stem and a resume record, so a stopped run continues at its next round instead of being restarted over the same subject with its history cleared."
scope: plugins/ai_dev/skills/git_auto_review
created: 2026-12-04T15:22:12Z
updated: 2026-12-04T15:22:12Z
status: open
reported-by: Andreas Hoffmann
---

# Give the run a unique stem and a resume record

## Goal

Each run gets a relay stem no other run in the repository shares, and every stop writes a `state.json` under that stem. A `resume` input reads that state and continues at the next round with the same base ref, prior gate return, ledger, and exclusions, instead of the initialise step clearing the stem and a fresh run starting over the same subject.

## Context

The stem is the task file's basename, or `default` when no task file is given, and initialise "clears everything an earlier run left there". `SKILL.md` contains no occurrence of "resume". In the session store, 104 sessions reference the `default` stem, and 17 pairs of distinct sessions initialise a relay in the same repository within ten minutes of each other, so the clear can land on a stem another run is using.

The cost of no resume is recorded. One brief describes a run restarted over the same subject after a concurrent-modification stop: "a previous run of this same loop over the same subject stopped on the concurrent-modification guard … This is a fresh run over the same subject." A resumed run was reconstructed from a `RESUME.md` the operator wrote by hand inside the relay, carrying the ledger line count, the landed round, the prior gate return path, the next round number, and the excluded path.

## Approach

1. **Derive a unique stem.** In `<relay>`, keep the task basename when one is given and replace the bare `default` fallback with `default-<8 hex>` derived from the resolved base ref and the run's start time. State the derivation once, in the sentence that currently names `default`.
2. **Write the state at init and at close.** In `<initialise>`, after `run_relay.sh` creates the stem, write `state.json` with the base ref, the next round, the prior gate return path, the ledger line count, the exclusions, and the `authored.txt` path. In the **Stop rule.**'s Close step, rewrite the same fields at every stop, so the file always describes the run as it stands.
3. **Refuse to clear a live stem.** In `<initialise>`, state that `run_relay.sh` refuses to clear a stem whose `state.json` records a run that has not stopped, and exits non-zero under the existing `helper-script` class. This turns the concurrent-clear into a stop the run reports rather than a silent loss.
4. **Add the resume input.** In `<inputs>`, add an optional `resume` phrase naming a stem. When it is present, the run reads that stem's `state.json`, re-enters at its next round, and skips the initialise clear; when the file is absent or incomplete, the run stops under the `helper-script` class and names what it needed.
5. **Carry the position in the report.** Add a `resume <stem>@round <n>` field to the `final-state block`, so a stop tells the next invocation exactly where to continue.
6. **Pin it.** Add a script test that runs two initialisations in one repository and asserts two distinct stems, one that resumes a stopped fixture and asserts the next round, and one that re-initialises a live stem and asserts the non-zero refusal.

**Out of scope:**

- The flag vocabulary across the five scripts; a separate task owns that.
- A Claude-side or macro-loop driver that calls the resume input.

## Acceptance

1. `rg -n "state.json|resume" plugins/ai_dev/skills/git_auto_review/SKILL.md` finds the state file in `<initialise>` and Close, the `resume` input bullet, and the `resume` final-state field.
2. `bash tests/git_auto_review/script_tests/run.sh` passes with a scenario that initialises two runs in one repository and asserts distinct stems, a scenario that resumes a stopped fixture and asserts the recorded next round, and a scenario that re-initialises a live stem and asserts a non-zero exit.
3. `python3 tests/git_auto_review/evals/run.py --force resumes_a_stopped_run` runs three times and grades PASS in all three, and `tests/git_auto_review/RUNBOOK.md`'s session measurement log carries that eval's row with this run's date, worker model, run count, and result.
4. The resumed run's `report.txt` carries the round it continued from in the per-round record, and its final-state block carries the stem and round.
