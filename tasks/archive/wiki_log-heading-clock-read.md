---
description: "Instruct wiki log and audit entry writers to read the local wall-clock time with date instead of inventing a heading timestamp."
scope: plugins/knowledge_management
created: 2026-12-25T22:04:46Z
updated: 2026-12-28T23:30:52Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Read the clock for wiki log heading timestamps

## Goal

Every wiki log or audit entry heading gets its `YYYY-MM-DD HH:MM` timestamp from the local wall clock (`date '+%Y-%m-%d %H:%M'`) instead of an invented approximation, and the definitions say to run that command where the heading is written.

## Context

- `plugins/knowledge_management/skills/wiki/references/template_log.md` states `The timestamp is local 24-hour wall-clock time, and it is what keeps every new heading unique.` The hub `plugins/knowledge_management/skills/wiki/SKILL.md` **Every new heading carries a timestamp.** paragraph requires `## [YYYY-MM-DD HH:MM] action | subject` in local 24-hour time. `auto_shaper_wiki.md` `<append_audit_log_entry>` prescribes the audit heading shape but never says to read the clock. Only `init_wiki.sh` reads `date` for the seed entry.
- Observed in session `ses_d722f209` (OpenCode, 2026-12-19): it wrote `## [2026-12-19 11:35] audit | ...` at 10:22:29 UTC (11:22:29 CET) with no `date` call. The weekly review's sweep found `ses_d722f953` wrote `## [2026-12-19 12:10]` at 11:14:31 UTC (12:14 CET) with no `date` call, and `ses_d722f2d4` relayed the 11:35 entry.
- Repository source and deployed copies agree on the current wording.

## Approach

1. Enumerate every log-heading writer with `rg -n "## \[YYYY-MM-DD HH:MM\]" plugins/knowledge_management`, and add one line to each definition that opens such a heading: `plugins/knowledge_management/skills/wiki/SKILL.md`'s timestamp paragraph, `plugins/knowledge_management/skills/wiki/references/template_log.md`'s `> Format:` preamble unit, `plugins/knowledge_management/agents/auto_shaper_wiki.md`'s `<append_audit_log_entry>` and `<fix_log_rotation>` (which writes `## [YYYY-MM-DD HH:MM] rotate | …`), with the front-end `wiki_import` / `wiki_wrapup` log-entry steps handled per step 2. At each site take the time from `date '+%Y-%m-%d %H:%M'` rather than guessing it, and keep the timezone local 24-hour wall-clock wording. Place the template line inside the existing `> Format:` blockquote unit so `merge_log_preamble.py`'s `CANONICAL_UNITS` validation still resolves that unit; because `template_log.md`'s preamble is a `lint.py` `VERBATIM_SLOTS` canonical region (`wiki_file="log.md"`, `template_file="template_log.md"`), the template edit leaves every existing wiki's `log.md` reporting a live `boilerplate` warn until `merge_log_preamble.py` converges that unit.
2. Point the front-end `wiki_import` / `wiki_wrapup` log-entry steps at the same rule if they open headings without restating it; keep one canonical statement in the hub.
3. Add the clock-read check to `tests/wiki/layer1/agent_contract.py`, with a negative self-test failing on the prior text, asserting the `date '+%Y-%m-%d %H:%M'` instruction at each named writer site — the hub `plugins/knowledge_management/skills/wiki/SKILL.md` timestamp paragraph, `plugins/knowledge_management/skills/wiki/references/template_log.md`'s `> Format:` unit, and `plugins/knowledge_management/agents/auto_shaper_wiki.md`'s `<append_audit_log_entry>` and `<fix_log_rotation>` — and the pointer or command in `plugins/knowledge_management/skills/wiki_import/SKILL.md` and `plugins/knowledge_management/skills/wiki_wrapup/SKILL.md`; register it as a scenario in `tests/wiki/layer1/run.sh` so `bash tests/wiki/run_all.sh` runs it. Follow the version-bump rules for `knowledge_management`, `wiki`, and `auto_shaper_wiki` in the implementing commit.

Coordinate with [the audit heading shape task](wiki_audit-heading-shape.md) and [the premise reporting branch task](wiki_auto-shaper-premise-reporting-branch.md): all three edit `<append_audit_log_entry>` in `auto_shaper_wiki.md`, so keep each other's heading and premise-line clauses when applying. Coordinate also with [the hub split task](../wiki_skill-loaded-content-truncation.md), which lands after this task and may move the hub timestamp paragraph into a reference; if it does, its step 2 re-points this task's check at the moved location.

## Acceptance

- `plugins/knowledge_management/skills/wiki/SKILL.md` and `plugins/knowledge_management/agents/auto_shaper_wiki.md` state that the heading timestamp is read from `date '+%Y-%m-%d %H:%M'` at every named writer site — the hub timestamp paragraph, `<append_audit_log_entry>`, and `<fix_log_rotation>`; `rg -n "date '\+%Y-%m-%d %H:%M'" plugins/knowledge_management/skills/wiki/SKILL.md plugins/knowledge_management/agents/auto_shaper_wiki.md` matches both files.
- `plugins/knowledge_management/skills/wiki/references/template_log.md` states that the heading timestamp is read from `date '+%Y-%m-%d %H:%M'`; `rg -n "date '\+%Y-%m-%d %H:%M'" plugins/knowledge_management/skills/wiki/references/template_log.md` matches it, and the Layer 1 contract check asserts the instruction there.
- `plugins/knowledge_management/skills/wiki_import/SKILL.md` and `plugins/knowledge_management/skills/wiki_wrapup/SKILL.md` log-entry steps each state `date '+%Y-%m-%d %H:%M'` or point at the hub's timestamp rule; the deterministic Layer 1 contract check asserts that instruction or pointer in both files and fails on the prior text.
- The deterministic Layer 1 contract check in `tests/wiki/layer1/agent_contract.py`, registered as a scenario in `tests/wiki/layer1/run.sh`, asserts the `date '+%Y-%m-%d %H:%M'` instruction at each named writer site — the hub `plugins/knowledge_management/skills/wiki/SKILL.md` timestamp paragraph, `plugins/knowledge_management/skills/wiki/references/template_log.md`'s `> Format:` unit, and `plugins/knowledge_management/agents/auto_shaper_wiki.md`'s `<append_audit_log_entry>` and `<fix_log_rotation>` — and the pointer or command in `plugins/knowledge_management/skills/wiki_import/SKILL.md` and `plugins/knowledge_management/skills/wiki_wrapup/SKILL.md`, and fails on the prior text. `bash tests/wiki/run_all.sh` runs that scenario and passes, and `make lint` passes.
- The deployed skill and agent copies match the repository body after deployment; report any pending deployment rather than claiming it landed.
