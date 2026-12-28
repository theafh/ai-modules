---
description: "Define the round prefix <N> for every relay artifact and replace the unverifiable byte-for-byte save rule with a content-faithful capture check."
scope: plugins/ai_dev/skills/task_auto_check
created: 2026-12-27T10:34:14Z
updated: 2026-12-28T22:35:23Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Define relay round names and verify helper-return capture

## Goal

`task_auto_check`'s `<relay>` defines `<N>` for every `r<N>-*` artifact: the freeze-time drift artifact uses the first round, and post-gate repair artifacts (reviewer, verifier, pre-apply, lint, apply diff, delta) use the round of the gate they answer. The save rule requires a content-faithful capture of each helper return — every section and quote exactly as returned, with no summary, elision, or re-typing drift — and names a post-save verification step so a saved return can be checked against the contract.

## Context

- `plugins/ai_dev/skills/task_auto_check/SKILL.md` `<relay>` lists `r<N>-<helper>-prompt.txt`, `r<N>-<helper>.txt`, `r<N>-pre-apply.txt`, `r<N>-lint.txt`, `r<N>-apply.diff.txt`, and `r<N>-refuted-citations.txt`; it defines the `<helper>` token but never defines `<N>` for those artifacts. Only `<dry_run>` defines `<N>` as "the number of the round whose gate call follows". `<relay>` and `<helper_wait>` say "save the helper return byte for byte" and "write it byte for byte", with only an existence/readability check.
- In session `ses_d644ad676ffertwYGNnwLWMDrq` (no-cms), the runner named round 3's and round 4's repair sets one round ahead (`r4-*`, `r5-*`) and then renamed already-written relay files with `mv`/`sed`. In session `ses_d698efebfffeK0eO123pkBhfEi` (aurora), the runner re-typed helper returns through the `write` tool and self-noted transcription differences; 4 of 77 saved returns differed from the helper output, including dropped words and an inserted newline.
- Archive [the verbatim-relay task](task-family_readiness-loop-verbatim-relay.md) established the relay layout and byte-for-byte rule; this task closes the `<N>` definition and capture gap.

## Approach

- In `plugins/ai_dev/skills/task_auto_check/SKILL.md` `<relay>`, define `<N>` once for every listed artifact: `r<N>-<helper>-prompt.txt` and `r<N>-<helper>.txt` carry the number of the round whose helper call wrote them — the freeze-time drift call uses round 1, the dryrun and gate calls carry their own round's number, and reviewer, verifier, and delta calls carry the round of the gate they answer — `r<N>-refuted-citations.txt` carries the round of the citation-mode verifier return that produced it, and `r<N>-pre-apply.txt`, `r<N>-lint.txt`, and `r<N>-apply.diff.txt` carry the round of the gate they answer. The citation-refutation round and the repeated-link repair round each take their own round number as `<N>` while reusing the ordinary round's `r<M>-dryrun.txt` as `<loop_bounds>` states, so their `r<N>-*` artifacts and any re-gate's own `r<N>-gate.txt` carry the special round's number. Update `<freeze>`, `<dry_run>`, `<gate>`, `<apply_repairs>`, and `<audit_delta>` references to use that definition. Coordinate with [the apply-lint preserve task](../task-family_apply-lint-preserve.md), which adds `r<N>-lint-after.txt` to `<relay>`; the `<N>` definition covers that artifact too, so keep each other's relay-list changes. Coordinate also with [the stale dry-run precondition task](../task-family_stale-dryrun-precondition.md), which adds `r<N>-dryrun-task.txt` and `r<N>-dryrun-2.txt` and updates the three s14 `<gate>` precondition pins while keeping the s14 dry-run-return sentence; the `<N>` definition covers those artifacts too, and `<gate>`'s that round's `r<N>-dryrun.txt` wording stays unchanged. Coordinate also with [the concurrent guard check task](../task-family_auto-check-concurrent-guard-check.md), which edits `<relay>`, `<freeze>`, and `<audit_delta>` in the same skill; keep each other's relay-list, baseline, and audit clauses.
- Rewrite the save rule in `<relay>` and `<helper_wait>` from "byte for byte" to a content-faithful capture: every section and quote exactly as the helper returned it, with no summary, elision, or re-typing drift; require a post-save verification step that re-reads the saved file and confirms every contract section and quoted passage is intact. Pin both the `<N>` definition and the capture rule in `tests/task_auto_check/script_tests/run.sh`.
- Rewrite the existing wording-pinning assertions in `tests/task_auto_check/script_tests/run.sh` in place instead of letting them break: replace the s23 assertion `save on arrival writes the return byte for byte once` with an assertion for the new content-faithful capture wording, and rewrite the s23 relay assertion `relay saves on the return's arrival per helper_wait` in place if the `<relay>` save sentence changes; keep `<gate>`'s that round's `r<N>-dryrun.txt` wording unchanged so the s14 assertion `every gate prompt names the round's dry-run return` still passes.
- Update the wiki page `wiki/concepts/agent-delegated-automation.md` in the same work: rewrite the sentence "The readiness loop hands each helper its inputs by path through run-local relay files and stores each return byte for byte." in its "The verifier refutes by default" passage in place to state the content-faithful capture rule with its post-save verification step, and add the matching `wiki/log.md` entry naming that updated page.
- **Out of scope:** changing the host-specific wait branches in `<helper_wait>`; this task defines naming and capture, not delivery timing.

## Acceptance

- `plugins/ai_dev/skills/task_auto_check/SKILL.md` `<relay>` defines `<N>` for every `r<N>-*` artifact, including the freeze-time drift artifact and the post-gate repair artifacts; a search for `<N>` finds the definition covering all listed files, not only the dry-run.
- The save rule requires a content-faithful capture with an explicit post-save verification step; the unqualified "byte for byte" save promise is gone or replaced by the verified rule.
- `bash tests/task_auto_check/script_tests/run.sh` passes and includes assertions for the `<N>` definition and the capture rule.
- `wiki/concepts/agent-delegated-automation.md` no longer states the byte-for-byte storage rule and records the content-faithful capture with its verification step, with a matching `wiki/log.md` entry.
