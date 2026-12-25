---
description: "Define in the canonical raw/ frontmatter contract that ingested is the date the sidecar was captured, matching the linter's ingest-date wording."
scope: plugins/knowledge_management/skills/wiki
created: 2026-12-25T22:04:46Z
updated: 2026-12-25T22:20:37Z
status: deferred
reported-by: "Andreas Hoffmann"
---

# Define what date the raw/ `ingested` field records

## Goal

The canonical `### raw/ Frontmatter` contract states that `ingested` is the date the raw sidecar was captured (the ingest date), so a writer does not stamp the source's observation date or filename date and lint can rely on one meaning.

## Context

- `plugins/knowledge_management/skills/wiki/references/template_schema.md` `### raw/ Frontmatter` shows `ingested: YYYY-MM-DD` in the yaml example and explains `source_url:` and `source_path:` in prose, but never defines which date `ingested` records. The linter's `lint.py` message says `stamp it with the ingest date` and `references/lint_checks.md` says the ingest stamps the date; the hub `wiki/SKILL.md` defers to `template_schema.md` as canonical for the field meanings.
- Observed in session `ses_d7719f50` (OpenCode, 2026-12-18): it created `wiki/raw/notes/seibert-media-limit-2026-12-17.md` at 2026-12-18 12:07:22 UTC with `ingested: 2026-12-17`, the observation date matching the filename, and lint passed because `check_raw_frontmatter` validates presence and format only.
- Repository source and deployed copies agree on the current template. The repository's own `wiki/SCHEMA.md` carries the same bare `ingested: YYYY-MM-DD` line and the linter's verbatim SCHEMA boilerplate comparison may compare the template section against it.

## Approach

1. In `plugins/knowledge_management/skills/wiki/references/template_schema.md` `### raw/ Frontmatter`, add one sentence defining `ingested:` as the date the sidecar was captured/ingested into the wiki (not the source's observation or publication date), matching the linter's `stamp it with the ingest date` wording and `lint_checks.md`. If the repository's own `wiki/SCHEMA.md` mirrors the canonical section, carry the same line into it in the same change so the wiki does not drift from the template, and verify the `boilerplate`/SCHEMA comparison still passes.
2. If the hub `wiki/SKILL.md` `<capture_raw_source>` or the raw-sidecar frontmatter prose needs a pointer, cite the template rather than restating the definition; keep one canonical statement.
3. Add a deterministic Layer 1 contract check under `tests/wiki/layer1/` (or extend an existing schema-template contract check) pinning the `ingested` definition, with a negative fixture failing on the prior template that names the field with no meaning. Follow the version-bump rules for `knowledge_management` and `wiki` in the implementing commit.

## Acceptance

- `plugins/knowledge_management/skills/wiki/references/template_schema.md` `### raw/ Frontmatter` defines `ingested` as the date the sidecar was captured/ingested; `rg -n "ingested" plugins/knowledge_management/skills/wiki/references/template_schema.md` matches the definition beside the example.
- A deterministic Layer 1 contract check under `tests/wiki/layer1/` asserts the definition and fails on the prior text. `bash tests/wiki/run_all.sh` and `make lint` pass.
- The deployed wiki skill copy matches the repository body after deployment; report any pending deployment rather than claiming it landed.
