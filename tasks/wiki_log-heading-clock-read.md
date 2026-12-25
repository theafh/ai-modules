---
description: "Instruct wiki log and audit entry writers to read the local wall-clock time with date instead of inventing a heading timestamp."
scope: plugins/knowledge_management
created: 2026-12-25T22:04:46Z
updated: 2026-12-25T22:20:37Z
status: open
reported-by: "Andreas Hoffmann"
---

# Read the clock for wiki log heading timestamps

## Goal

Every wiki log or audit entry heading gets its `YYYY-MM-DD HH:MM` timestamp from the local wall clock (`date '+%Y-%m-%d %H:%M'`) instead of an invented approximation, and the definitions say to run that command where the heading is written.

## Context

- `plugins/knowledge_management/skills/wiki/references/template_log.md` states `The timestamp is local 24-hour wall-clock time, and it is what keeps every new heading unique.` The hub `plugins/knowledge_management/skills/wiki/SKILL.md` **Every new heading carries a timestamp.** paragraph requires `## [YYYY-MM-DD HH:MM] action | subject` in local 24-hour time. `auto_shaper_wiki.md` `<append_audit_log_entry>` prescribes the audit heading shape but never says to read the clock. Only `init_wiki.sh` reads `date` for the seed entry.
- Observed in session `ses_d722f209` (OpenCode, 2026-12-19): it wrote `## [2026-12-19 11:35] audit | ...` at 10:22:29 UTC (11:22:29 CET) with no `date` call. The weekly review's sweep found `ses_d722f953` wrote `## [2026-12-19 12:10]` at 11:14:31 UTC (12:14 CET) with no `date` call, and `ses_d722f2d4` relayed the 11:35 entry.
- Repository source and deployed copies agree on the current wording.

## Approach

1. Add one line to `plugins/knowledge_management/skills/wiki/SKILL.md`'s timestamp paragraph and to `plugins/knowledge_management/agents/auto_shaper_wiki.md` `<append_audit_log_entry>` (and the other log-heading writers if any share the rule): take the time from `date '+%Y-%m-%d %H:%M'` rather than guessing it. Keep the timezone local 24-hour wall-clock wording.
2. Point the front-end `wiki_import` / `wiki_wrapup` log-entry steps at the same rule if they open headings without restating it; keep one canonical statement in the hub.
3. Extend the Layer 1 contract checks under `tests/wiki/layer1/` to pin the clock-read instruction in the hub and the agent, with a negative fixture failing on the prior text. Follow the version-bump rules for `knowledge_management`, `wiki`, and `auto_shaper_wiki` in the implementing commit.

Coordinate with [the audit heading shape task](wiki_audit-heading-shape.md) and [the premise reporting branch task](wiki_auto-shaper-premise-reporting-branch.md): all three edit `<append_audit_log_entry>` in `auto_shaper_wiki.md`, so keep each other's heading and premise-line clauses when applying.

## Acceptance

- `plugins/knowledge_management/skills/wiki/SKILL.md` and `plugins/knowledge_management/agents/auto_shaper_wiki.md` state that the heading timestamp is read from `date '+%Y-%m-%d %H:%M'`; `rg -n "date '\+%Y-%m-%d %H:%M'"` matches both files.
- A deterministic Layer 1 contract check under `tests/wiki/layer1/` asserts the instruction in both files and fails on the prior text. `bash tests/wiki/run_all.sh` and `make lint` pass.
- The deployed skill and agent copies match the repository body after deployment; report any pending deployment rather than claiming it landed.
