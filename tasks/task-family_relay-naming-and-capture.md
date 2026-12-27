---
description: "Define the round prefix <N> for every relay artifact and replace the unverifiable byte-for-byte save rule with a content-faithful capture check."
scope: plugins/ai_dev/skills/task_auto_check
created: 2026-12-27T10:34:14Z
updated: 2026-12-27T23:14:17Z
status: open
reported-by: "Andreas Hoffmann"
---

# Define relay round names and verify helper-return capture

## Goal

`task_auto_check`'s `<relay>` defines `<N>` for every `r<N>-*` artifact: the freeze-time drift artifact uses the first round, and post-gate repair artifacts (reviewer, verifier, pre-apply, lint, apply diff, delta) use the round of the gate they answer. The save rule requires a content-faithful capture of each helper return — every section and quote exactly as returned, with no summary, elision, or re-typing drift — and names a post-save verification step so a saved return can be checked against the contract.

## Context

- `plugins/ai_dev/skills/task_auto_check/SKILL.md` `<relay>` lists `r<N>-<helper>-prompt.txt`, `r<N>-<helper>.txt`, `r<N>-pre-apply.txt`, `r<N>-lint.txt`, `r<N>-apply.diff.txt`, and `r<N>-refuted-citations.txt`; it defines the `<helper>` token but never defines `<N>` for those artifacts. Only `<dry_run>` defines `<N>` as "the number of the round whose gate call follows". `<relay>` and `<helper_wait>` say "save the helper return byte for byte" and "write it byte for byte", with only an existence/readability check.
- In session `ses_d644ad676ffertwYGNnwLWMDrq` (no-cms), the runner named round 3's and round 4's repair sets one round ahead (`r4-*`, `r5-*`) and then renamed already-written relay files with `mv`/`sed`. In session `ses_d698efebfffeK0eO123pkBhfEi` (aurora), the runner re-typed helper returns through the `write` tool and self-noted transcription differences; 4 of 77 saved returns differed from the helper output, including dropped words and an inserted newline.
- Archive [the verbatim-relay task](archive/task-family_readiness-loop-verbatim-relay.md) established the relay layout and byte-for-byte rule; this task closes the `<N>` definition and capture gap.

## Approach

- In `plugins/ai_dev/skills/task_auto_check/SKILL.md` `<relay>`, define `<N>` once for every listed artifact: the freeze-time drift call uses the first round, and a post-gate repair artifact carries the round number of the gate it answers. Update `<freeze>`, `<dry_run>`, `<gate>`, `<apply_repairs>`, and `<audit_delta>` references to use that definition. Coordinate with [the apply-lint preserve task](task-family_apply-lint-preserve.md), which adds `r<N>-lint-after.txt` to `<relay>`; the `<N>` definition covers that artifact too, so keep each other's relay-list changes.
- Rewrite the save rule in `<relay>` and `<helper_wait>` from "byte for byte" to a content-faithful capture: every section and quote exactly as the helper returned it, with no summary, elision, or paraphrase; require a post-save verification step that re-reads the saved file and confirms every contract section and quoted passage is intact. Pin both the `<N>` definition and the capture rule in `tests/task_auto_check/script_tests/run.sh`.
- **Out of scope:** changing the host-specific wait branches in `<helper_wait>`; this task defines naming and capture, not delivery timing.

## Acceptance

- `plugins/ai_dev/skills/task_auto_check/SKILL.md` `<relay>` defines `<N>` for every `r<N>-*` artifact, including the freeze-time drift artifact and the post-gate repair artifacts; a search for `<N>` finds the definition covering all listed files, not only the dry-run.
- The save rule requires a content-faithful capture with an explicit post-save verification step; the unqualified "byte for byte" save promise is gone or replaced by the verified rule.
- `bash tests/task_auto_check/script_tests/run.sh` passes and includes assertions for the `<N>` definition and the capture rule.
