---
description: "Strengthen the wiki query filing-decision wording so every skip names the three-page or cross-page trigger, passing L2-6 A14 on DeepSeek/OpenCode."
scope: plugins/knowledge_management/skills/wiki
created: 2026-12-19T19:35:27Z
updated: 2026-12-20T18:39:53Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Query skip decision names the filing rule's own trigger

## Goal

A wiki query answered directly from one or two pages reports its skip decision in terms the filing rule itself uses — the page count against the three-page threshold, or the absent cross-page reasoning/synthesis — rather than bare single-page phrasing. On the default DeepSeek/OpenCode worker the wiki layer-2 benchmark scenario `L2-6` (`answer-only-query-writes-no-log-entry`) passes `A14_filing_decision_skip_names_the_filing_trigger` in every pass.

## Context

The `<query>` workflow in `plugins/knowledge_management/skills/wiki/SKILL.md` already carries the deterministic filing rule from the finished task [wiki_query-page-filing-decision](wiki_query-page-filing-decision.md). Its step **File the answer back on the three-page-or-novel-reasoning trigger** sets the trigger, and step **Report the filing decision in one line** asks a skipped query to "give the reason in the trigger's own terms, naming the page count or the absent cross-page reasoning."

That wording leaves the skip report's surface form open enough that the default worker sometimes describes the answer only as a single-page lookup without naming the trigger at all. In the wiki layer-2 benchmark workspace run `run-20261219-200506` (scenario `L2-6`, `pass-1`), assertion `A14_filing_decision_skip_names_the_filing_trigger` failed on the reported `filing_decision` string:

"Not filed: the answer is a direct lookup that restates a single existing page (`concepts/widgets.md`), so it stays in chat and changes no wiki files."

The assertion's regex requires a skip verdict plus either a three/3-page reference or cross-page reasoning/synthesis, deliberately excluding the superseded "trivial single-page lookup" and "novel reasoning" vocabulary. `pass-2` of the same run passed with "does not meet the three-page-or-novel-reasoning trigger", so the gap is wording stability, not a wrong skip decision. The scenario prompt and assertions in the eval worktree's `tests/wiki/layer2/evals.json` are correct as they stand and stay unchanged.

## Approach

Rewrite the skip-report instruction in `<query>` step **Report the filing decision in one line** in place so the reason must state the trigger's own condition — for example, that the answer drew on fewer than three pages and carries no cross-page reasoning — and add a one-line worked skip example that uses that phrasing, alongside the existing filed-branch wording. Keep the change inside step **Report the filing decision in one line**; leave every other `<query>` step untouched, including step **File the answer back on the three-page-or-novel-reasoning trigger** and its **State a concrete reason whenever you skip a trigger-worthy answer.** bullet, whose pointer to "the one-line decision report below" already carries its reader into the rewritten instruction. Preserve the single canonical filing rule, and keep the benchmark scenario's fixture and `A14` assertion intact.

**Out of scope:** changing the `L2-6` scenario, its prompt, its fixture, or any assertion in `tests/wiki/layer2/evals.json`; editing any other wiki workflow step or skill.

## Acceptance

1. The `<query>` step **Report the filing decision in one line** carries a skip reason that names the three-page count or absent cross-page reasoning/synthesis and includes a worked skip example using that phrasing, with the superseded "trivial single-page lookup" wording absent from the shipped skill.
2. On the default DeepSeek/OpenCode worker, wiki layer-2 scenario `L2-6` passes `A14_filing_decision_skip_names_the_filing_trigger` in every pass of a recorded run (at least five passes), with the run's `grading.json` and per-pass `report.md` `filing_decision` lines showing the trigger wording in each pass; if any pass fails `A14`, record the failing `filing_decision` string and the revised wording rather than adjusting the assertion.
3. The `L2-6` scenario entry in `tests/wiki/layer2/evals.json` is unchanged from its pre-task state, and its other assertions still pass in the recorded run.
