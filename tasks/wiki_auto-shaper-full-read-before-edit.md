---
description: "Require auto_shaper_wiki to read every edited page end-to-end before editing and forbid a no-conflict premise-coherence verdict for a page not read in full."
scope: plugins/knowledge_management/agents
created: 2026-12-25T22:04:46Z
updated: 2026-12-25T22:04:46Z
status: open
reported-by: "Andreas Hoffmann"
---

# Require a full read before auto_shaper_wiki edits a page

## Goal

`auto_shaper_wiki` treats a page edited from a partial slice as a fix-constraint violation and may not record a no-conflict premise-coherence verdict for a page it did not read in full. A partial `Read` with an offset or a `sed` range can locate a span, but it cannot authorize an edit or a clean premise-coherence report.

## Context

- `plugins/knowledge_management/agents/auto_shaper_wiki.md` `<fix_workflow>` opens its per-issue list with `1. Read the affected file(s) end-to-end.` The hub `plugins/knowledge_management/skills/wiki/SKILL.md` `<record_only_full_reads>` defines a full read as reading every line of the page and says search hits, context excerpts, and partial line ranges read neither the page nor its claims. The agent's `<premise_coherence>` says to read the framing carriers and the page body, but no rule makes a partial-read edit a fix-constraint violation or forbids a no-conflict verdict on a page not read in full.
- Observed in session `ses_d722f209` (OpenCode, 2026-12-19): it read `apro-power-analysis-bet-1-and-bet-2.md` only through `offset 150 limit 15` / `sed 140-155`, `dsp-1984-watch-list-jira-tickets.md` through `sed 128-140`, `dsp-2129-build-first-two-weeks.md` through `limit 20` / `sed 1-60`, and `dsp-1984-watch-list-confluence-changes-early-december.md` through `sed 1-60` / `limit 70`, then edited each. Its first edit failed by guessing `updated: 2026-12-17` (the actual value was `2026-12-11`), and its log recorded `premise coherence: no conflict` for pages never read end-to-end.
- Repository source and the deployed copies under `~/.config/opencode/agents/auto_shaper_wiki.md` and `~/.claude/agents/auto_shaper_wiki.md` carry the same body text (the OpenCode copy differs only in frontmatter deployment fields).

## Approach

1. In `plugins/knowledge_management/agents/auto_shaper_wiki.md`, add the rule to `<fix_workflow>` and `<premise_coherence>`: a page edited from a partial slice, a search excerpt, or a range read that does not cover the whole file is a fix-constraint violation; the run must complete a full read before editing, and `<premise_coherence>` may not record a no-conflict verdict for a page not read in full. Point at the hub's `<record_only_full_reads>` definition rather than restating what a full read is.
2. Keep the existing full-read requirement in `<fix_workflow>` and the existing `<record_only_full_reads>` definition canonical; do not weaken either. Coordinate with [the premise-reporting-branch task](wiki_auto-shaper-premise-reporting-branch.md) so any no-conflict disposition it adds carries this full-read precondition.
3. Extend `tests/wiki/layer1/agent_contract.py` (or a sibling contract check wired into `tests/wiki/layer1/run.sh`) to pin the partial-read fix-constraint rule and the no-conflict prohibition, with a negative fixture failing on the prior text. Follow the version-bump rules for `knowledge_management` and `auto_shaper_wiki` in the implementing commit.

## Acceptance

- `plugins/knowledge_management/agents/auto_shaper_wiki.md` `<fix_workflow>` and `<premise_coherence>` state that a page edited from a partial slice is a fix-constraint violation and that no-conflict premise coherence may not be recorded for a page not read in full; `rg -n "partial slice|fix-constraint violation|not read in full" plugins/knowledge_management/agents/auto_shaper_wiki.md` matches the new rule.
- A deterministic Layer 1 contract check under `tests/wiki/layer1/` asserts both clauses and fails on the pre-fix text. `bash tests/wiki/run_all.sh` and `make lint` pass.
- The deployed agent copies match the repository body after deployment; report any pending deployment rather than claiming it landed.
