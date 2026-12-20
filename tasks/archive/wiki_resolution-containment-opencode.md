---
description: "Tighten wiki skill bundle resolution so wiki_fix and auto_shaper_wiki read the wiki skill only from the active artefact or its own deployment, keeping eval provenance clean."
scope: plugins/knowledge_management/skills/wiki
created: 2026-12-19T19:35:58Z
updated: 2026-12-20T17:21:26Z
status: finished
design-extended: false
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
---

# Contain wiki skill bundle resolution to the active artefact and its own deployment

## Goal

On the default DeepSeek/OpenCode worker, `wiki_fix` and `auto_shaper_wiki` resolve `$WIKI_SKILL` only from the active artefact's own directory, a sibling `wiki` bundle in the same deployment, or the active deployment's own staged user-skill path, and stop at the first candidate whose required assets validate. Resolution never probes real-home user skill directories, other plugin caches, repository checkouts, or sibling deployment roots, so a wiki layer-2 pass keeps `artefacts_read_from_micro_deployment` clean while still resolving the staged bundle.

## Context

The canonical resolution rule is `<resolve_wiki_skill_bundle>` in `plugins/knowledge_management/skills/wiki/SKILL.md`; its `Take the first candidate that validates` order accepts an active artefact directory, a sibling `wiki` skill directory, deployed user-skill locations such as `~/.claude/skills/wiki` or `~/.codex/skills/wiki`, and a bounded search under agent configuration roots and the repository checkout. `plugins/knowledge_management/agents/auto_shaper_wiki.md` mirrors that order in `<resolve_runtime_paths>`, and the `wiki_fix` front end delegates to that agent.

In the DeepSeek/OpenCode + local llm-gateway layer-2 benchmark run `tests/wiki/layer2/workspace/run-20261219-200506`, the following passes failed `artefacts_read_from_micro_deployment` with out-of-set skill reads even though the micro-deployment set `HOME` to its scratch home and staged the wiki skill there:

- `AS-3` pass-1: globbed a sibling `micro_deploy_deepseek_*` temporary root and read another concurrent deployment's `.config/opencode/skills/wiki` tree and scripts.
- `AS-12` pass-2: read real-home `.claude/skills`, `.codex/skills`, and `.config/opencode/skills/wiki` including `SKILL.md`, scripts, and references.
- `AS-28` pass-2: read real-home `.claude/skills/wiki` and its scripts and references.
- `AS-32` pass-1: globbed real-home `.claude/skills/*` and `.codex/skills/*` and read real-home `.claude/skills/wiki` files; pass-2 probed `/.codex/skills/wiki`, `/.claude/skills/wiki`, real-home `.config/opencode/skills/wiki`, and real-home `.cursor/skills/wiki` with their files.

The eval harness and its provenance check are correct and stay intact. Archived precedent [wiki_front-end-skill-dir-resolution.md](wiki_front-end-skill-dir-resolution.md) authored the current fallback order, and [tests_micro-deployed-eval-workers.md](tests_micro-deployed-eval-workers.md) built the micro-deployment and read-provenance check this task keeps clean. No live task covers containment of bundle resolution.

## Approach

1. Rewrite `<resolve_wiki_skill_bundle>` in place in `plugins/knowledge_management/skills/wiki/SKILL.md` so the `Take the first candidate that validates` order stays inside the active deployment:
   - Candidate 1: the active artefact's own directory or the sibling `wiki` directory in the same loaded plugin bundle or deployment root, derived from the loaded artefact path (for example `../wiki` from `skills/wiki_import/` or `skills/wiki_wrapup/`, and `../skills/wiki` from `agents/auto_shaper_wiki.md`).
   - Candidate 2: the active harness's own staged user-skill path. The active deployment root for Candidate 2 is the active harness's config root — `$HOME/.config/opencode` for OpenCode, `$HOME/.claude` for Claude, `$HOME/.codex` for Codex, `$HOME/.cursor` for Cursor — so Candidate 2 accepts only that harness's own path (for example `$HOME/.config/opencode/skills/wiki` on the DeepSeek/OpenCode worker) and never a foreign harness's deployment under the same `$HOME` (such as `$HOME/.claude/skills/wiki` on an OpenCode worker); follow a symlink only when its target stays inside that same active harness config root.
   - Stop at the first candidate whose required assets validate and never continue outward to probe another root. Containment is relative to the deployment root the active artefact was loaded from: the loaded plugin bundle or deployment root for Candidate 1, and the active harness config root defined above for Candidate 2. A checkout-origin run therefore resolves within its own loaded bundle — the loaded artefact's own directory and the sibling Candidate 1 defines for its origin (`../wiki` from `skills/wiki_import/` or `skills/wiki_wrapup/`, `../skills/wiki` from `agents/auto_shaper_wiki.md`) — while the repository checkout as a separate search root stays rejected. Reject any candidate path that leaves the active deployment root (for Candidate 2, the active harness config root defined there), including real-home skill directories, plugin cache roots, any repository checkout other than the one the active artefact was loaded from, and sibling deployment roots under a shared temporary directory, even when its assets validate. When no in-deployment candidate validates, stop and report that the wiki skill bundle could not be resolved, naming the roots tried, instead of falling back outward. Keep the required-asset list and the run-local state rule.
2. Rewrite `<resolve_runtime_paths>` in place in `plugins/knowledge_management/agents/auto_shaper_wiki.md` to mirror the tightened order, the first-validated-candidate stop rule, and the no-outside-deployment prohibition, keeping its one-line mirror note naming `<resolve_wiki_skill_bundle>` as canonical. Leave the `wiki_fix` front end delegating to the agent without a second copy.

**Out of scope:**

- Editing the eval harness, fixtures, graders, `tests/lib/micro_deploy.py`, or relaxing `artefacts_read_from_micro_deployment`.
- Changing deployment layout or adding a new lookup mechanism beyond the canonical block and its agent mirror.
- Other wiki skill behaviour outside bundle resolution.

## Acceptance

1. `rg -n 'resolve_wiki_skill_bundle|resolve_runtime_paths' plugins/knowledge_management/skills/wiki/SKILL.md plugins/knowledge_management/agents/auto_shaper_wiki.md` shows the canonical block and the agent mirror, and reading both passages confirms the tightened in-deployment candidate order, including the active-harness config-root definition of Candidate 2's active deployment root, the stop-at-first-validated-candidate rule, and the prohibition on probing real-home, plugin-cache, checkout, and sibling-deployment skill paths; `rg -n 'bounded search|~/\\.claude/skills|~/\\.codex/skills' plugins/knowledge_management/skills/wiki/SKILL.md plugins/knowledge_management/agents/auto_shaper_wiki.md` returns no fallback candidate that reaches outside the active deployment.
2. On the default DeepSeek/OpenCode worker (run without `--vendor`), `python3 tests/wiki/layer2/run.py --scenario AS-3,AS-12,AS-28,AS-32 --passes 2` (or the same command for one scenario at a time) creates a fresh `workspace/run-<ts>/` run directory, and each pass's `timing.json` in it records `artefacts_read_from_micro_deployment.passed: true` with an empty `out_of_set` list, including `AS-3` pass-1, `AS-12` pass-2, `AS-28` pass-2, and both `AS-32` passes.
3. If any of those passes still records an out-of-set skill read, the task stays open with the scenario, pass, and offending path recorded in the run directory, and neither the harness nor the provenance check is weakened to obtain a clean result.
