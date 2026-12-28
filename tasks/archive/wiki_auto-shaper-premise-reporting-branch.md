---
description: "Give auto_shaper_wiki a no-conflict premise-coherence disposition so logs stop forcing mislabels."
scope: plugins/knowledge_management/agents
created: 2026-12-25T22:04:46Z
updated: 2026-12-28T22:50:23Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: Andreas Hoffmann
design-extended: false
---

# Fix the premise-coherence reporting branch for conflict-free pages

## Goal

`auto_shaper_wiki`'s premise-coherence report can name the true disposition of a changed page that has no claim-versus-framing conflict. A pure fact refresh or link-only repoint no longer forces `amended framing` or an invented `not-stale` label, and every changed page still gets its premise-coherence line.

## Context

- `plugins/knowledge_management/agents/auto_shaper_wiki.md` `<report_changes>` and `<verify_output>` require a premise-coherence line for every page whose body the run changed, naming `the branch taken (revert or refute, relocate, amend with the deciding evidence span, or surface for the user)` and the deciding evidence span. `<premise_coherence>` defines those four branches only for a claim-versus-framing conflict.
- Observed in session `ses_d722f851` (OpenCode, 2026-12-19): its log recorded `Premise coherence: amended framing, decided by git ls-files byte totals` for a pure tracked-size refresh, and invented `not-stale` for link-only repoints. The weekly review's verifier confirmed the reporting contract forces a branch from the four-item conflict list even when no conflict exists.
- Post-review commit `700b7e91` strengthened conflict resolution (all conflicting framing carriers must be resolved; a surviving conflict is never reported coherent), but it did not add a no-conflict disposition or scope the reporting line to conflict pages.

## Approach

1. In `plugins/knowledge_management/agents/auto_shaper_wiki.md` `<premise_coherence>`, add a `no conflict` disposition for a changed page whose conflict test finds no claim-versus-framing conflict, recording the checked evidence span, and name it in `<report_changes>`, `<verify_output>`, and `<append_audit_log_entry>` alongside the four conflict branches so every changed page still gets a truthful premise-coherence line. Coordinate with [the audit heading shape task](../wiki_audit-heading-shape.md) and [the log heading clock-read task](../wiki_log-heading-clock-read.md), which also edit `<append_audit_log_entry>` and add checks to `tests/wiki/layer1/agent_contract.py` and `run.sh`; keep each other's heading and premise-line clauses. Also coordinate with [the lint outcome command form task](../wiki_auto-shaper-lint-outcome-command-form.md) and [the propagation report task](../wiki_fix-report-includes-propagation-report.md), which also edit `<verify_output>` in `auto_shaper_wiki.md`; keep each other's lint-outcome and propagation-report clauses. Ship after [the full-read-before-edit task](wiki_auto-shaper-full-read-before-edit.md), whose inbound ordering requires its full-read precondition in `<premise_coherence>` first.
2. Keep the four conflict dispositions, the conflict test, and the post-`700b7e91` all-carriers rule unchanged.
3. Extend `tests/wiki/layer1/agent_contract.py` (and its `tests/wiki/layer1/run.sh` wiring) to pin the no-conflict disposition and fail on the prior contract that demanded a conflict branch for every changed page. Follow the version-bump rules for `knowledge_management` and `auto_shaper_wiki` in the implementing commit.

## Acceptance

- `plugins/knowledge_management/agents/auto_shaper_wiki.md` `<premise_coherence>`, `<report_changes>`, `<verify_output>`, and `<append_audit_log_entry>` state one consistent rule for a conflict-free changed page: a `no conflict` disposition with its evidence span beside the four conflict branches; the prior forced four-branch requirement for every changed page is gone.
- A deterministic Layer 1 contract check under `tests/wiki/layer1/` asserts the no-conflict disposition and fails on the prior text. `bash tests/wiki/run_all.sh` and `make lint` pass.
- The deployed agent copy matches the repository body after deployment; report any pending deployment rather than claiming it landed.
