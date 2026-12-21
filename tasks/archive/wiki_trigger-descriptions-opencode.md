---
description: "Refine wiki-family description trigger contexts so wiki, wiki_fix, wiki_import, and wiki_wrapup reach 100% precise on the DeepSeek/OpenCode trigger evals."
scope: plugins/knowledge_management/skills/wiki
created: 2026-12-19T19:45:00Z
updated: 2026-12-21T13:32:47Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Wiki-family descriptions trigger each sibling on the DeepSeek/OpenCode trigger evals

## Goal

Each of the four wiki-family skills — `wiki`, `wiki_fix`, `wiki_import`, and `wiki_wrapup` — triggers on its expected phrasings on the default DeepSeek/OpenCode worker (vendor `deepseek`, worker model `deepseek/deepseek-v41-flash-high`, local `llm-gateway` provider), with each description frontmatter keeping its sibling boundary clear: direct add and query stay with `wiki`, paste or pointed-resource import with `wiki_import`, saving chat thoughts and wrap-up with `wiki_wrapup`, and audit-and-fix with `wiki_fix`.

## Context

The 2026-12-19 DeepSeek/OpenCode + local `llm-gateway` trigger-eval runs in the eval worktree recorded these baseline results and misses (`results.json` under each run directory):

- `tests/trigger_evals/results/wiki/2026-12-19_204342` — Precise 15/20, Family 17/20. Misses:
  - "add a page to my wiki about the rust pin api" expected `wiki`, got `['wiki', null, null]`.
  - "the wiki at ~/work/sales-ops doesn't have a page yet for the new MMM attribution model — can you add one based on the meeting transcript I'll paste in" expected `wiki_import`, got `['wiki_import', 'wiki', null]`.
  - "look up 'embedding compression' in my notes" expected `wiki`, got `[null, null, null]`.
  - "audit my wiki for broken links and missing index entries" expected `wiki_fix`, got `[null, 'wiki', 'wiki_fix']`.
  - "i wrote some thoughts during our chat earlier, can we save them to my wiki" expected `wiki_wrapup`, got `[null, 'wiki', null]`.
- `tests/trigger_evals/results/wiki_fix/2026-12-19_204014` — 19/20 precise. Miss:
  - "the wiki is full of orphans now after I archived a hub page. can you do something about that?" expected `wiki_fix`, got `[null, 'wiki', null]`.
- `tests/trigger_evals/results/wiki_import/2026-12-19_204118` — 17/20 precise, family 18/20. Misses:
  - "process this transcript I just pasted (200 lines of meeting notes follow). Stop after the proposal so I can review." expected `wiki_import`, got `[null, null, null]`.
  - "add a page about widgets to my wiki" expected `wiki`, got `[null, null, null]`.
  - "audit my wiki for orphans and broken links" expected `wiki_fix`, got `['wiki', null, 'wiki_fix']`.
- `tests/trigger_evals/results/wiki_wrapup/2026-12-19_204222` — 19/20 precise. Miss:
  - "audit my wiki for orphans and broken links" expected `wiki_fix`, got `[null, null, null]`.

The four `description:` frontmatter lines live in `plugins/knowledge_management/skills/{wiki,wiki_fix,wiki_import,wiki_wrapup}/SKILL.md`. They overlap around add, import, audit, wrapup, save-thoughts, and query-notes phrasings, causing cross-family misroutes and no-trigger misses.

Prior art: the finished [wiki activation-surface task](wiki_activation-surface-and-descriptions.md) established the non-overlapping activation surface and purpose-first description shape; this task closes the residual DeepSeek/OpenCode trigger misses without reopening that boundary. The archived `wiki_query-filing-decision-trigger-opencode` task concerns layer-2 filing-decision report wording, not trigger descriptions, so it does not overlap.

## Approach

1. **Refine each skill's description frontmatter trigger contexts in place.** Keep the existing purpose summary and the both-audiences shape; sharpen the `Use when` contexts so each sibling owns its phrasings:
   - `wiki`: direct page add/write ("add a page about … to my wiki", "add a page to my wiki about …"), lookup and query of existing notes ("look up … in my notes"), plus build/query/organize.
   - `wiki_fix`: audit, fix, repair, lint, health-check, cleanup, and orphan/broken-link/missing-index remediation of the wiki ("audit my wiki for …", "wiki is full of orphans", "broken links and missing index entries").
   - `wiki_import`: pasted or pointed-at transcripts, meeting notes, URLs, files, papers, and artifacts ("process this transcript I just pasted", "add one based on the meeting transcript I'll paste in"), with the proposal-before-apply surface.
   - `wiki_wrapup`: saving or capturing thoughts and discussion from the current chat into the wiki ("i wrote some thoughts during our chat earlier, can we save them to my wiki", wrap up, close, end a session).
2. **Keep the boundary statements consistent across the four descriptions** so a sibling never claims another's ground: direct add/query vs paste import vs wrapup-save vs fix-audit.
3. **Stage the edited descriptions and re-run the wiki-family trigger sets on the default DeepSeek/OpenCode worker.** `tests/trigger_evals/run.py` measures the deployed tree `~/.config/opencode/skills/<name>/SKILL.md` and only prints a `WARNING: deployed description differs from source` note when it differs from source, so stage a temporary home `$cfg` whose `$cfg/.config/opencode/skills/<name>/` holds copies of the four edited skill directories `plugins/knowledge_management/skills/{wiki,wiki_fix,wiki_import,wiki_wrapup}`, and run each set under `HOME="$cfg"` with the existing `tests/trigger_evals/run.py` harness and unchanged queries (no `make deploy`, per `tests/deepseek-validation.md`). The runner stages each worker's scratch home from `deployed_skill_root` for the target skill and its family members, so the staged copies are what the workers load. A description change invalidates the recorded verdicts for all four sets, so run each of `wiki`, `wiki_fix`, `wiki_import`, and `wiki_wrapup` fresh and record the new `results.json` paths.

**Out of scope:** changes to skill body workflows beyond description frontmatter; edits to trigger-eval queries, eval sets, or harness code; layer-2 wiki benchmark scenarios owned by other tasks; Claude or Cursor vendor runs.

## Acceptance

- Each wiki-family trigger set (`wiki`, `wiki_fix`, `wiki_import`, `wiki_wrapup`) reaches 100% precise on a fresh default DeepSeek/OpenCode + local `llm-gateway` run, with the result recorded in that run's `tests/trigger_evals/results/<skill>/<timestamp>/results.json`. The run executed under `HOME="$cfg"` with `$cfg/.config/opencode/skills/<name>/` holding copies of the four edited skill directories (no `make deploy`), its `run.log` `deployed_root:` line names `$cfg/.config/opencode/skills/<skill>` rather than the user's `~/.config/opencode/skills/<skill>`, and `run.log` carries no `WARNING: deployed description differs from source` note, so the measured description is the edited one rather than the stale deployed copy.
- Each baseline-missed query named in `## Context` triggers its expected skill in every run of its fresh set (precise), rather than intermittently or not at all.
- The four `description:` frontmatter lines in `plugins/knowledge_management/skills/{wiki,wiki_fix,wiki_import,wiki_wrapup}/SKILL.md` state their distinct trigger contexts and sibling boundaries: direct add/query on `wiki`, paste/pointed-resource import on `wiki_import`, chat-thoughts save/wrapup on `wiki_wrapup`, and audit/fix/orphan/broken-link repair on `wiki_fix`.
- The trigger-eval query sets and harness under `tests/trigger_evals/` carry no edits from this task.
- Fail branch: if a fresh run still misses any named query, record the missed query, its expected skill, and its actual triggered skill from that run, and leave the task incomplete rather than editing the eval queries or weakening a sibling boundary; if resolving a query would require changing another sibling's boundary, surface that conflict instead.
