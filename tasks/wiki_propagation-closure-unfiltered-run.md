---
description: "Forbid piping propagation.py through tail/head/awk and require reading every printed dependent in full plus reporting the closure fields."
scope: plugins/knowledge_management/skills/wiki
created: 2026-12-25T22:04:46Z
updated: 2026-12-25T22:04:46Z
status: open
reported-by: "Andreas Hoffmann"
---

# Run the propagation closure without filtering its output

## Goal

A propagation closure runs `propagation.py` unfiltered, reads every dependent the script prints in full, re-seeds and runs the second pass, and reports the closure through `<propagation_report>`. A `tail`, `head`, or `awk` pipe cannot hide a dependent or mask the script's exit-3 truncated-frontier signal.

## Context

- `plugins/knowledge_management/skills/wiki/SKILL.md` `<evidence_change_propagation>` says `Seed the frontier mechanically with python3 "$WIKI_SKILL/scripts/propagation.py" ... which prints each dependent's depth, path, edge, and evidence span; then read every dependent in full and diff it.` `references/propagation.md` **Closure algorithm** says to expand to a fixed point, read every dependent in full, dispose each stale artifact, run a second pass, and report the completion questions; `propagation.py` exits 3 when `--max-depth` truncates a non-empty frontier.
- Neither block forbids piping the script through `tail`, `head`, or `awk`, and the final report contract is not tied to this closure run.
- Observed in session `claude_67a441fc` (Claude, 2026-12-15): it ran `propagation.py … | tail -4` at 16:30:57 and `propagation.py … | awk -F'\t' '$3!="link"' | head -5` at 16:31:01. Four depth-3 link dependents (`concepts/deployment.md`, `concepts/guardrail-layer.md`, `concepts/wire-protocol-mismatch.md`, `procedures/verify-harness-wire-compatibility.md`) appear nowhere else in the session and were never read; no dependent was re-seeded or read in full, no second pass ran, and the final report omitted the propagation_report fields.
- Repository source and deployed copies agree on the current text.

## Approach

1. In `plugins/knowledge_management/skills/wiki/SKILL.md` `<evidence_change_propagation>` and `references/propagation.md` **Closure algorithm**, state that `propagation.py` output is never piped through `tail`, `head`, `awk`, or another filter that drops lines or masks its exit code; read every printed dependent in full, re-seed each dependent, and run the second pass. A truncated or non-empty frontier is reported as an open frontier, not silently narrowed.
2. Tie the completion requirement to `<propagation_report>` fields (closure depth, pages visited/read in full, searched or unreachable, repaired classes, not-stale artifacts, second-pass result, change event, declared gap) so a filtered run cannot claim completion. Coordinate with [the report-contract task](wiki_fix-report-includes-propagation-report.md) rather than duplicating its front-end edits.
3. Extend the Layer 1 contract checks under `tests/wiki/layer1/` (for example `propagation_wiring_contract.py` or a sibling) to pin the no-filter rule and the full-read/second-pass requirement, with a negative fixture failing on the prior text. Follow the version-bump rules for `knowledge_management` and `wiki` in the implementing commit.

## Acceptance

- `plugins/knowledge_management/skills/wiki/SKILL.md` `<evidence_change_propagation>` and `references/propagation.md` **Closure algorithm** state that `propagation.py` output is not filtered through `tail`/`head`/`awk`, every printed dependent is read in full, the frontier expands to a fixed point with a second pass, and the run reports through `<propagation_report>`; `rg -n "tail|head|awk|filter|second pass"` matches the rule.
- A deterministic Layer 1 contract check under `tests/wiki/layer1/` asserts the rule and fails on the prior text. `bash tests/wiki/run_all.sh` and `make lint` pass.
- The deployed wiki skill copy matches the repository body after deployment; report any pending deployment rather than claiming it landed.
