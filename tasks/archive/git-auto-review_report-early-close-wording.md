---
description: "Correct the git_auto_review report wording that says a round-1 early close skips Close, matching the Stop rule and per-round record."
scope: "plugins/ai_dev/skills/git_auto_review, wiki/concepts/git-auto-review-run-identity-and-resume.md"
created: 2026-12-27T20:15:41Z
updated: 2026-12-29T05:41:53Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: Andreas Hoffmann
design-extended: false
---

# Fix the early-close wording in the git_auto_review report rule

## Goal

The `<report>` paragraph in `git_auto_review`'s skill describes a round-1 early close as skipping Snapshot and the `authored.txt` rewrite at Close rather than skipping Close, so a literal reader keeps the Close-step per-round record line while the resumability point that both baseline inputs stay absent still holds.

## Context

- `plugins/ai_dev/skills/git_auto_review/SKILL.md` `<report>` paragraph says "because a round-1 early close counts as a completed gate cycle under the **Stop rule.**'s step 12 while it skips Snapshot and Close, so it leaves both inputs absent".
- That contradicts `<relay>`'s per-round record rule, which writes one line per round that reaches its Close step, "an early-close round included."
- It also contradicts the **Stop rule.** Close step, which counts "every completed gate cycle counts toward the cap, steps 2, 3, 5, 6, and 7 included", and the **Stop rule.** Snapshot step, which says "An early-close round invokes neither `scripts/run_snapshot.sh` nor a rewrite of those artefacts."
- Recorded incident: in OpenCode session `ses_d585f469dffe` (2026-12-24), a round-1 decision-pending early close wrote `report.txt` with a per-round record line and `state.json` with `prior_gate_return` set to `gate-r1.txt`; no observed cost.
- No live task covers this wording; the phrase came from the archived `tasks/archive/git-auto-review_resume-and-run-id.md`.

## Approach

- Rewrite the clause in `plugins/ai_dev/skills/git_auto_review/SKILL.md` `<report>` in place from "skips Snapshot and Close" to wording such as "skips Snapshot and writes no `authored.txt` at Close", keeping the resumability point that both baseline inputs stay absent and `prior_gate_return` stays `none` where no round reached Close.
- Rewrite the same clause in `wiki/concepts/git-auto-review-run-identity-and-resume.md` `## The resume record` in place from "while it skips Snapshot and Close" to the corrected wording, keeping the resumability statement that the baseline pair and `authored.txt` stay absent and the stem is not resumable.
- Extend `tests/git_auto_review/script_tests/run.sh` with a contract assertion that the superseded phrase "skips Snapshot and Close" no longer appears in the `<report>` paragraph, that the paragraph states an early-close round skips Snapshot and the `authored.txt` rewrite at Close (matching the chosen replacement wording, so deleting the clause fails the assertion), and that the paragraph keeps the resumability statement, while the per-round record rule still includes early-close rounds.
- Follow the standing repo rules' version-bump discipline for the `ai_dev` plugin in the implementing commit.

**Out of scope:**

- Changing resumability behaviour, the Close step, or the per-round record format; this is a wording correction only.

## Acceptance

- `rg -n "skips Snapshot and Close" plugins/ai_dev/skills/git_auto_review/SKILL.md wiki/concepts/git-auto-review-run-identity-and-resume.md` exits 1, and the `<report>` paragraph states that an early-close round skips Snapshot and the `authored.txt` rewrite at Close while keeping the both-inputs-absent resumability point.
- The `## The resume record` paragraph of `wiki/concepts/git-auto-review-run-identity-and-resume.md` states that an early-close round skips Snapshot and the `authored.txt` rewrite at Close while leaving the baseline pair and `authored.txt` absent and the stem not resumable.
- The **Stop rule.** Close step and `<relay>` per-round record rule still count an early-close round at Close and include its record line.
- `tests/git_auto_review/script_tests/run.sh` asserts the superseded phrase is gone, that the `<report>` paragraph states an early-close round skips Snapshot and the `authored.txt` rewrite at Close, and that the resumability point remains, and `bash tests/git_auto_review/script_tests/run.sh` exits 0 with those assertions passing.
