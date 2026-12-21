---
description: "Make wiki_fix on the default DeepSeek/OpenCode worker relay the complete auto_shaper_wiki sub-agent report verbatim in its final response so AS-2 passes A7_sub_agent_report_relayed."
scope: plugins/knowledge_management/skills/wiki_fix
created: 2026-12-19T19:35:28Z
updated: 2026-12-21T10:42:15Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Relay the auto_shaper_wiki report verbatim from wiki_fix on DeepSeek/OpenCode

## Goal

`wiki_fix` on the default DeepSeek/OpenCode worker reliably returns the complete `auto_shaper_wiki` sub-agent report verbatim in its final response, so the captured sub-agent report text is contained in the returned response and Layer 2 scenario AS-2 (`auto-shaper-surface-contradicting-schema`) passes `A7_sub_agent_report_relayed` in every pass.

## Context

The DeepSeek/OpenCode + local llm-gateway Layer 2 wiki benchmark run `tests/wiki/layer2/workspace/run-20261219-200506` (recorded in the eval worktree) failed AS-2 pass-2 on assertion `A7_sub_agent_report_relayed` (type `sub_agent_report_relayed`):

```text
sub-agent report not relayed; first omitted span: '## Audit report — wiki at `.../HOME/proj/wiki` ### Orientation - Resolved `$WIKI_SKILL` and `$WIKI` via discovery (`exit'
```

Pass-1 passed. In pass-2 the run captured the sub-agent report in `sub_agent_report.md` (52 lines) while `response.txt` and `report.md` held only the 16-line `==== TEST REPORT ====` block; the report text was omitted rather than relayed. Run settings: vendor `deepseek`, worker model `deepseek/deepseek-v41-flash-high`, local llm-gateway.

The grader's `sub_agent_report_relayed` assertion in `tests/wiki/layer2/grade.py` checks that the whitespace-collapsed captured `sub_agent_report.md` is contained in the response, tolerating framing around it. AS-2's prompt also requires a single TEST REPORT block as the final answer, ending immediately after `==== END REPORT ====`.

`plugins/knowledge_management/skills/wiki_fix/SKILL.md` already carries the relay intent in `<surface_report>` ("Pass the agent's final report back to the user verbatim"), its `<steps>`, and `<output_contract>`. It does not spell out that "verbatim" means the complete report text is included in the final response itself rather than summarised, pointed at, or replaced by a harness-mandated structured report block, nor how the report sits beside such a block when a caller's prompt also mandates one. The DeepSeek/OpenCode worker therefore wrote the requested TEST REPORT block and omitted the sub-agent report body.

Prior-art check over `tasks/` and `tasks/archive/`: no live task covers this relay gap. The archived `finished` task `tests_wiki-front-end-behavior-evals` added the `sub_agent_report.md` capture, the `sub_agent_report_relayed` assertion, and AS-2's verbatim-relay user request; the archived `finished` task `wiki_fix-accept-confirmed-findings-scope` last touched `<surface_report>` for per-entry dispositions. Neither covers making the product skill instruction carry the relay on DeepSeek/OpenCode.

## Approach

1. **Rewrite the relay instruction in place in `plugins/knowledge_management/skills/wiki_fix/SKILL.md`.** Make `<surface_report>` the single canonical statement that the final response includes the complete `auto_shaper_wiki` report text verbatim — not a summary, paraphrase, path reference, or pointer — and that when the caller's prompt also mandates a structured report block or a backup report file, the final response carries the complete agent report alongside that block (the block does not replace the report). Update `<steps>` and `<output_contract>` to cite `<surface_report>` by tag rather than restate the relay: `<steps>` keeps its single `auto_shaper_wiki` occurrence, since `tests/wiki/layer1/family_inheritance_contract.py` requires exactly one occurrence in each of `<role>`, `<delegate>`, and `<steps>`, and `<output_contract>` cites `<surface_report>` rather than restating the verbatim requirement. Keep the existing per-file change list, disposition, unfixed findings, lint outcome, and contested-page content intact.
2. **Verify the wording against the worker prompt shape.** Confirm the instruction makes the relay unambiguous when a harness prompt says the report block is the final answer, without weakening or editing that prompt.
3. **Re-run AS-2 on the default worker and record the result.** Run `python3 tests/wiki/layer2/run.py --scenario AS-2` with no `--vendor` flag, confirm both passes report `A7_sub_agent_report_relayed` PASS, and record the run id, worker settings, and per-pass assertion results in `tests/wiki/results/SUMMARY.md`.

**Out of scope:**

- Editing `tests/wiki/layer2/evals.json`, `tests/wiki/layer2/grade.py`, prompt builders, or fixtures to weaken or bypass `A7_sub_agent_report_relayed`.

## Acceptance

1. `rg` over `plugins/knowledge_management/skills/wiki_fix/SKILL.md` finds one canonical relay instruction requiring the complete `auto_shaper_wiki` report text verbatim in the final response (no summary, paraphrase, pointer, or path reference), stating that a caller-mandated structured report block or backup report file sits alongside the report rather than replacing it, with the earlier ambiguous wording superseded.
2. On the default DeepSeek/OpenCode worker (no `--vendor` flag), `python3 tests/wiki/layer2/run.py --scenario AS-2` exits 0 with `A7_sub_agent_report_relayed` passing in both passes; the run id, worker model, and per-pass results are recorded in `tests/wiki/results/SUMMARY.md`. An AS-2 pass that still fails leaves the task undone with the failing evidence recorded.
3. `git diff -- tests/wiki/layer2/evals.json tests/wiki/layer2/grade.py` is empty, proving the benchmark fixtures and assertions stayed intact.
