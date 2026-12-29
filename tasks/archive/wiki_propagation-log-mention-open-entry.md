---
description: "Make propagation.py's log.md mention edge prefer the work unit's open entry over the oldest settled log line and test the choice."
scope: plugins/knowledge_management/skills/wiki
created: 2026-12-25T22:04:46Z
updated: 2026-12-29T04:52:27Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Point propagation.py's log.md mention edge at the open work-unit entry

## Goal

`propagation.py` reports the `log.md` dependent's evidence span at the work unit's own open entry (the `##` heading and bullet the run folds or repairs) instead of the oldest settled entry that happens to name the seed. The evidence span the script prints matches the protocol in `references/propagation.md`.

## Context

- `plugins/knowledge_management/skills/wiki/references/propagation.md` **Dependency edges** says: `The log.md dependent is the work unit's own open entry, which the run folds or repairs under <appending_to_log>. A settled entry is read in full and disposed as not-stale with the span that shows it, never rewritten for content.` The same reference says `propagation.py` prints each dependent's depth, path, edge, and evidence span.
- `plugins/knowledge_management/skills/wiki/scripts/propagation.py` `mentions()` returns the first `index.md` / `log.md` line in file order containing the seed path or slug. `seed_edge()` routes `NAVIGATION_FILES` (`index.md`, `log.md`) through `mentions()`, so an append-only `log.md` yields the oldest settled entry instead of the open work-unit entry.
- Observed in session `claude_67a441fc` (Claude, 2026-12-15): its `propagation.py` output printed `1 log.md mention - concepts/token-accounting.md — the estimator, ...`, pointing at the 2026-11-30 settled entry while the session's open entry was `## [2026-12-15 17:29]`. The weekly review's verifier confirmed the script behaviour and the reference contract.
- Repository source and deployed copies agree on the script.

## Approach

1. Change `mentions()` (and its caller if needed) so for `log.md` it prefers the work unit's open entry: identify the open entry as the newest `## [` heading absent from the last commit — the script has no work-unit identity, so this is a documented approximation of `<appending_to_log>`'s subject-match test; when the wiki is outside git, or no commit contains any of `log.md`, treat every `## [` entry as open — search open entries newest-first and return the first matching line in the newest open entry that names the seed (the newest open entry wins when several name it); if no open entry names the seed, fall back to the existing first matching line (the settled entry) so a settled mention is still reported as `not-stale` evidence. The script resolves git-backed status with the `_git_repo_root(wiki)` rule `lint.py` already applies — the nearest ancestor directory holding `.git`, or `None` when the wiki sits inside no repository — and treats the wiki as outside git when that returns `None`. For `index.md`, keep the existing single-line mention behaviour.
2. Update the script's docstring/help and `references/propagation.md` where needed so they state the open-entry preference and fallback, keeping one canonical statement of the log-dependent contract.
3. Add deterministic scenarios to `tests/wiki/layer1/run.sh` (beside the existing `propagation.py` scenarios) covering a `log.md` with an old settled mention and a newer open work-unit entry naming the seed. Stage that fixture in a throwaway repository the way `stage_fresh_wiki_in_repo` does (`git init` in `<home>/repo` with the wiki at `<home>/repo/wiki`, commit the `log.md` holding the settled entry using a throwaway `user.name`/`user.email`, then append the open entry), not in the `stage_propagation_wiki` scratch tree, which sits untracked inside the ai-modules repository where no commit contains the settled entry: assert the printed evidence points at the open entry, keep the existing single-entry fixtures green, and add a fail-branch `scenario` in `tests/wiki/layer1/run.sh` beside it: state the evidence check as a shell predicate (e.g. `log_evidence_is_open_entry <output-line> <open-entry-line>`) that the positive scenario calls and expects to pass, and a sibling scenario that feeds that predicate the old first-match evidence line (`- concepts/owner.md`, the oldest settled entry's line, as in the `p1` fixture) and asserts it returns non-zero — the shell analogue of the `agent_contract.py` negative self-tests. Follow the version-bump rules for `knowledge_management` and `wiki` in the implementing commit.

## Acceptance

- `propagation.py` output for a `log.md` carrying an older settled mention and a newer open entry naming the seed reports the open work-unit entry's line as the log dependent's evidence; a fixture with only a settled mention still reports the settled line as `not-stale` evidence.
- `references/propagation.md` and the script agree on the output shape, and `tests/wiki/layer1/run.sh` carries the passing and fail-branch scenarios; `bash tests/wiki/run_all.sh` and `make lint` pass.
- The deployed wiki skill copy matches the repository body after deployment; report any pending deployment rather than claiming it landed.
