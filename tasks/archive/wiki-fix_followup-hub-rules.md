---
description: "Give wiki_fix a follow-up rule: a later wiki edit or lint after the delegated report loads the wiki hub rules and uses the bundled scripts/lint.py path."
scope: plugins/knowledge_management/skills/wiki_fix
created: 2026-12-25T22:04:46Z
updated: 2026-12-29T05:50:50Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Tell wiki_fix to load the hub rules for a follow-up wiki edit or lint

## Goal

After `wiki_fix`'s delegated audit report returns, a follow-up wiki edit or lint in the same session loads the wiki hub's rules and uses the resolved `$WIKI_SKILL/scripts/lint.py` path, instead of editing with the hub unloaded or calling a non-existent `$WIKI_SKILL/lint.py`.

## Context

- `plugins/knowledge_management/skills/wiki_fix/SKILL.md` `<steps>` ends with invoking `auto_shaper_wiki` and relaying its report; its policy and output contract give no rule for a follow-up wiki edit or lint after the delegated report. Its `<authority>` names the hub `wiki` skill as source of truth but does not say to load it for follow-up work. The hub `wiki/SKILL.md` **Run the linter and iterate.** names `python3 "$WIKI_SKILL/scripts/lint.py"`; the bundle's required asset is `scripts/lint.py`.
- Observed in session `ses_d722f953` (OpenCode, 2026-12-19): at 11:14:01 it edited a wiki page with the hub unloaded, then at 11:14:31 ran `python3 ~/.config/opencode/skills/wiki/lint.py`, got `can't open file .../skills/wiki/lint.py: [Errno 2] No such file or directory`, and spent calls locating `scripts/lint.py`. The weekly review's sweep found `ses_d722f2d4` at 10:23:23 ran `python3 lint.py wiki` from the repo root with the same ENOENT and spent three shell calls locating it.
- Repository source and deployed copies agree on the current `wiki_fix` text. `tests/wiki/layer1/family_inheritance_contract.py` requires exactly one `auto_shaper_wiki` occurrence in `<steps>`, so a new follow-up step must not add a second occurrence.

## Approach

1. In `plugins/knowledge_management/skills/wiki_fix/SKILL.md`, append a third `<step>` to `<steps>` after the relay step: a follow-up wiki edit or lint after the delegated report loads the `wiki` hub's rules and uses the resolved `$WIKI_SKILL/scripts/lint.py` path (the hub's `<resolve_wiki_skill_bundle>` / **Run the linter and iterate.** blocks own the resolution and path). Point at the hub rather than duplicating its rules, and keep the new `<step>` free of the `auto_shaper_wiki` token so `<steps>` keeps its single occurrence that `tests/wiki/layer1/family_inheritance_contract.py` requires.
2. Keep the delegated audit itself unchanged and keep the relay requirement from the current `<surface_report>` / `<final>`.
3. Extend the wiki Layer 1 contract checks under `tests/wiki/layer1/` (for example a wiki_fix front-end contract check wired into `run.sh`) to pin the follow-up rule and the `scripts/lint.py` path, with a negative fixture failing on the prior text. Follow the version-bump rules for `knowledge_management` and `wiki_fix` in the implementing commit.

## Acceptance

- `plugins/knowledge_management/skills/wiki_fix/SKILL.md` states that a follow-up wiki edit or lint loads the hub's rules and uses `$WIKI_SKILL/scripts/lint.py`; `rg -n "follow-up|scripts/lint.py" plugins/knowledge_management/skills/wiki_fix/SKILL.md` matches the new rule.
- A deterministic Layer 1 contract check under `tests/wiki/layer1/` asserts the rule and fails on the prior text. `bash tests/wiki/run_all.sh` and `make lint` pass.
- The deployed `wiki_fix` copy matches the repository body after deployment; report any pending deployment rather than claiming it landed.
