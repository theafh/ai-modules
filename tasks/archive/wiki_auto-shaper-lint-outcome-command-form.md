---
description: "Constrain auto_shaper_wiki's final lint outcome line to print counts alone or the resolved python3 \"$WIKI_SKILL/scripts/lint.py\" \"$WIKI\" invocation."
scope: plugins/knowledge_management/agents
created: 2026-12-25T22:04:46Z
updated: 2026-12-28T23:48:18Z
status: finished
implemented-by: "Andreas Hoffmann"
design-extended: false
reported-by: "Andreas Hoffmann"
---

# Constrain the lint command printed in auto_shaper_wiki's final report

## Goal

`auto_shaper_wiki`'s final lint outcome line either prints the counts alone or prints the resolved invocation `python3 "$WIKI_SKILL/scripts/lint.py" "$WIKI"`, never a non-runnable shorthand like `python3 lint.py wiki`. A parent session that copies the line can run it from the repository root without hitting ENOENT.

## Context

- `plugins/knowledge_management/agents/auto_shaper_wiki.md` `<verify_output>` asks for `The final lint outcome line` without prescribing the command form, while `<lint_clean>` and the other lint sites prescribe `python3 "$WIKI_SKILL/scripts/lint.py" "$WIKI"`. The hub `wiki/SKILL.md` also names the resolved path and warns against guessing a `scripts/` directory from the project working directory.
- Observed in session `ses_d722f2d4` (OpenCode, 2026-12-19): the agent relayed `` `python3 lint.py wiki` → exit 0: 0 blocking, 0 warn, 89 info `` at 10:22:55; the parent then ran `python3 lint.py wiki` from the repo root at 10:23:23 and got `can't open file ... lint.py: [Errno 2] No such file or directory`, spending three shell calls locating `scripts/lint.py`. The weekly review's sweep found the aurora child repeated the shorthand and its parent hit the same ENOENT class.
- Repository source and deployed copies agree on the current text.

## Approach

1. In `plugins/knowledge_management/agents/auto_shaper_wiki.md` `<verify_output>`, constrain the final lint outcome line: print the counts alone, or print them beside the resolved invocation with the run's actual paths substituted for the `$WIKI_SKILL` and `$WIKI` placeholders (`python3 "<resolved WIKI_SKILL>/scripts/lint.py" "<resolved WIKI>"`, the Goal's quoted string naming that shape); never print a bare shorthand such as `python3 lint.py wiki` or the unsubstituted variable form.
2. If the hub or `wiki_fix` relay contract repeats the outcome-line wording, point it at this constraint rather than adding a second statement.
3. Extend `tests/wiki/layer1/agent_contract.py` (and its `tests/wiki/layer1/run.sh` wiring) to pin the command-form rule, with a negative fixture failing on the prior unconstrained wording.

Coordinate with [the premise reporting branch task](wiki_auto-shaper-premise-reporting-branch.md) and [the propagation report task](../wiki_fix-report-includes-propagation-report.md), which also edit `<verify_output>` in `auto_shaper_wiki.md`, and with [the accepted-info contradiction task](../wiki_auto-shaper-accepted-info-contradiction.md), which edits other blocks of the same file (`<lint_clean>`, `<fix_heading_label>`, `<relint_until_clean>`, `<linter_is_truth_for_structure>`): keep each other's clauses when applying.

## Acceptance

- `plugins/knowledge_management/agents/auto_shaper_wiki.md` `<verify_output>` states the lint outcome line prints counts alone or the resolved `python3 "$WIKI_SKILL/scripts/lint.py" "$WIKI"` invocation and forbids a bare shorthand; `rg -n "counts alone|bare shorthand" plugins/knowledge_management/agents/auto_shaper_wiki.md` matches the rule.
- A deterministic Layer 1 contract check under `tests/wiki/layer1/` asserts the rule and fails on the prior text. `bash tests/wiki/run_all.sh` and `make lint` pass.
- The deployed agent copy matches the repository body after deployment; report any pending deployment rather than claiming it landed.
