---
description: "Give the five git_auto_review relay scripts one flag vocabulary and make every round that produces a diff carry its fixer and verifier records, so a resumed or audited run reads a complete relay."
scope: plugins/ai_dev/skills/git_auto_review
created: 2026-12-04T15:22:12Z
updated: 2026-12-04T15:22:12Z
status: open
reported-by: Andreas Hoffmann
---

# Give the relay scripts one flag vocabulary and make the round record complete

## Goal

The five bundled scripts accept one flag vocabulary, so an orchestrator that learned `--stem`/`--root` from four of them can call `run_ledger.sh` the same way. `run_snapshot.sh` creates that round's `fixer-r<round>.txt` and `verifier-r<round>.txt` as empty files at Snapshot time, so a round that produces a diff always leaves both records, and their absence becomes a contract violation rather than a silent gap.

## Context

The scripts disagree on their arguments. `scripts/run_ledger.sh` parses `--ledger` and `--cwd`; `scripts/run_snapshot.sh`, `scripts/run_restore.sh`, `scripts/run_round_diff.sh`, and `scripts/run_relay.sh` parse `--stem` and `--root`. `plugins/ai_dev/skills/git_auto_review/SKILL.md` names only `--cwd`, at the sentence that runs the ledger after every fix round, and names no flag for the other four.

The transcripts show the cost: `ledger not found: ledger.txt` appears 161 times and `unknown argument: --stem` 33 times across the session store, against 333 `unknown argument` failures overall. The emitting line is `run_ledger.sh`'s `[[ -f "$LEDGER" ]] || die "ledger not found: $LEDGER"`, reached when a caller passes a stem instead of a ledger path.

The record gap is measured on disk across the repositories that carry a `.git_auto_review` folder, excluding test sandboxes: 84 rounds produced a `round-r<round>.diff.txt`, and of those only 19 carry both `fixer-r<round>.txt` and `verifier-r<round>.txt`; 48 carry neither, 16 carry only the verifier record, and 1 only the fixer record. `fixer-r<round>.txt` is written only when a round reaches the Fix step, so an early-close round's absence is correct; a round with a diff is the case that must always have both, because a fixer ran and a triage preceded it.

## Approach

1. **Normalise the arguments.** In `scripts/run_ledger.sh`, accept `--stem NAME` and `--root DIR` with the same meaning the other four scripts give them, keep `--ledger PATH` and `--cwd DIR` as aliases, and resolve the ledger path as `<root>/<stem>/ledger.txt` when `--stem` is given and no explicit `--ledger` is. In the other four, accept `--ledger` and `--cwd` as aliases of `--stem` and `--root` so a caller that learned either vocabulary works. Make every script print the resolved relay directory on success, and keep each script's `unknown argument` exit for anything else.
2. **State the vocabulary once.** In `SKILL.md`'s `<relay>` section, name the flags in one sentence beside the file list: the four scripts that take a round or a stem take `--stem` and `--root`, and `run_ledger.sh` takes the same two plus an optional `--ledger`. Point the existing `--cwd` sentence at that statement rather than repeating a second copy of the flags.
3. **Create the round's record files at Snapshot.** In `scripts/run_snapshot.sh`, after writing the three pre-fix artefacts, create `fixer-r<round>.txt` and `verifier-r<round>.txt` when absent, each holding one header line naming the round and the script that created it. In `SKILL.md`'s `<relay>` section, state that the orchestrator appends each agent return to the file the snapshot created, so a round that reaches Snapshot ends with both files present whatever the round's later outcome.
4. **Pin both behaviours in the deterministic harness.** Add a scenario to `tests/git_auto_review/script_tests/run.sh` that invokes each of the five scripts with `--stem` and `--root` and asserts exit 0 and the printed relay path, and one that runs a Snapshot step and asserts both record files exist and carry the round in their header. Keep the existing flag spellings covered by an alias assertion, so a future edit cannot drop the old vocabulary silently.

**Out of scope:**

- The resume record and the run-id derivation from `run_relay.sh`; a separate task owns that surface.
- The byproduct rule and the round diff's ignored-path handling.

## Acceptance

1. `bash tests/git_auto_review/script_tests/run.sh` passes, including a scenario that calls all five scripts with `--stem` and `--root`, a scenario that calls them with the old `--ledger`/`--cwd` spellings, and a scenario that runs a Snapshot step and asserts `fixer-r1.txt` and `verifier-r1.txt` both exist with the round in the header.
2. `rg -n -- "--stem|--root|--ledger|--cwd" plugins/ai_dev/skills/git_auto_review/scripts` shows every script accepting both vocabularies, and `rg -n "cwd" plugins/ai_dev/skills/git_auto_review/SKILL.md` shows one flags statement that names `--cwd` as an alias rather than a second copy of the flag list.
3. `rg -n "ledger not found" plugins/ai_dev/skills/git_auto_review/scripts/run_ledger.sh` still finds the guard, and the script's `--help` output names `--stem` and `--root` first.
