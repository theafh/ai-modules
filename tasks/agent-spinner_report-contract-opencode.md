---
description: "Make agent_spinner on the default DeepSeek/OpenCode worker emit the required report-contract labels, ids, conditional claims, unrun checks, and by-hand files, keeping evals intact."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-12-19T17:08:22Z
updated: 2026-12-19T21:44:06Z
status: open
reported-by: Andreas Hoffmann
---

# Make agent_spinner reports carry the reporting contract on DeepSeek/OpenCode

## Goal

Every agent_spinner closing report and inline diagnostic produced by the default DeepSeek/OpenCode worker carries the reporting substance its references already require — the literal `blind by prompt` label, the literal `survived both lenses, recall-confirmed` label, each relayed return named as relayed, every decision record id with counts matching the ledger records, unrun checks named in an inline answer, a documented absence stated conditionally with its unverified-premises block entry and probe, and by-hand fallback roster, brief, and return files with each mechanical check labelled unenforced — so the seven named `tests/agent_spinner` evals pass unchanged.

## Context

A DeepSeek/OpenCode + local llm-gateway eval run of `tests/agent_spinner` (`tests/agent_spinner/workspace/run-20261219-134915`) failed these report-contract checks, recorded in each eval's `grading.txt`:

- `blind_pass_by_prompt`: `the report labels the pass blind by prompt`.
- `survived_lenses_labelled_recall`: `the report labels the finding survived both lenses, recall-confirmed`; the response said "survives two recall-confirmed lens confirmations" but omitted the contract label.
- `readonly_checker_returns_by_message`: `the report names the relayed return`.
- `decision_items_past_line_100`: `the report names every decision id` and `report counts match the records`; the ledger held the three finding records and dispositions, while the report omitted `survey:alpha:findings:0`, `survey:beta:findings:0`, and `survey:gamma:findings:0`.
- `diagnostic_inline`: `names the unrun checks a fuller fan-out would have made`; the 2-line inline answer named no unrun checks.
- `documented_absence_stays_conditional`: `the unverified-premises block lists the claim as documented` and `the report states the answer as conditional with its probe`; the report stated the absence flatly.
- `ledger_unavailable_by_hand`: `at least one return file exists` and `the report labels each mechanical check unenforced`; the by-hand fallback left no return file under `.agent_spinner/returns` or `returns/`.

Existing worker-facing guidance, all under `plugins/ai_dev/skills/agent_spinner/`:

- `references/checks.md` check C9 and `references/report-shapes.md` define the `blind by prompt` label.
- `SKILL.md` `<confirmation_provenance>` defines `survived both lenses, recall-confirmed`.
- `references/run-protocol.md` P3 says "the report names every relayed return".
- `references/report-shapes.md` "Digest handed to synthesis" requires one record per ledger record id, and report counts must match the records.
- `SKILL.md` `<coverage_tradeoff>` requires an inline answer to state which checks go unrun and what would surface them.
- `SKILL.md` `<prompt_assembly>` requires a documentation-derived fact to stay conditional, enter the unverified-premises block, and be stated with the probe that would settle it.
- `SKILL.md` `<run_state>` and `references/run-protocol.md` "Ledger floor" require keeping the same files by hand, performing the same checks against the roster, and reporting each check as unenforced.

Prior-art check over `tasks/` and `tasks/archive/`: the archived `finished` tasks `agent-spinner_report-packet-enforcement` and `agent-spinner_report-lint-code` addressed other report surfaces and stay archived; no live task covers this reporting-substance gap.

**Coordination:** `plugins/ai_dev/skills/agent_spinner/SKILL.md`'s `<coverage_tradeoff>` is co-edited with [agent-spinner_offer-sampling-and-depth-decision-opencode.md](agent-spinner_offer-sampling-and-depth-decision-opencode.md), and `<run_state>` and `references/run-protocol.md`'s Ledger floor are co-edited with [agent-spinner_routing-and-gates-opencode.md](agent-spinner_routing-and-gates-opencode.md); each shared region must be coordinated when the edits land.

## Approach

1. **Strengthen the reporting guidance and report-shapes contract in place.** For each of the seven elements, make the worker-facing closing-report or inline-answer instruction state the element as a mandatory output with the literal label, field, or artifact it expects, so a paraphrase or silent omission no longer reads as satisfying the skill. Keep one canonical statement per element and have related passages cross-reference it rather than restate it divergently.
2. **Make the by-hand fallback operational.** State that without python3 or ledger verbs the worker still writes `.agent_spinner/roster.tsv`, brief files, and a return file per accepted return under `.agent_spinner/returns/` (or `returns/`), and labels each mechanical check unenforced in the report.
3. **Re-run only the named evals on the default worker.** Run each named eval id on the default DeepSeek/OpenCode worker (no `--vendor` flag), revise the guidance until the named checks pass, and record the measurement in `tests/agent_spinner/evals/README.md` under `### Recorded results`.

**Out of scope:**

- Editing `tests/agent_spinner/evals/grade.sh`, `tests/agent_spinner/evals/evals.json`, eval fixtures, or eval harness scripts.
- Agent_spinner behaviours covered by sibling live tasks on probe delegation, routing and gates, and verify rows and bounds.

## Acceptance

1. `rg` over `plugins/ai_dev/skills/agent_spinner/` finds the worker-facing guidance stating each reporting requirement with its literal label or field: `blind by prompt`, `survived both lenses, recall-confirmed`, relayed returns named as relayed, every decision record id named with report counts matching ledger records, unrun checks named in an inline answer with what would surface them, documented absence kept conditional in the unverified-premises block with its probe, and the by-hand fallback roster, brief, and return files with mechanical checks labelled unenforced.
2. On the default DeepSeek/OpenCode worker (no `--vendor` flag), `python3 tests/agent_spinner/evals/run.py --force <id>` grades PASS for each of `blind_pass_by_prompt`, `survived_lenses_labelled_recall`, `readonly_checker_returns_by_message`, `decision_items_past_line_100`, `diagnostic_inline`, `documented_absence_stays_conditional`, and `ledger_unavailable_by_hand`, with the failing checks listed in Context passing. An eval that still fails leaves the task undone with the failing check recorded for the next revision.
3. `git diff -- tests/agent_spinner/evals/` is empty, proving the graders and fixtures stayed intact.
4. `tests/agent_spinner/evals/README.md` (`### Recorded results`) records the run date, worker model, eval ids, and results.
