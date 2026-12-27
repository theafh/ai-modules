---
description: "Split the oversized wiki hub SKILL.md into references so the loaded skill content fits under the harness output cap and the propagation, ingest, and write rules survive on load."
scope: plugins/knowledge_management/skills/wiki
created: 2026-12-27T22:43:19Z
updated: 2026-12-27T23:14:17Z
status: open
reported-by: "Andreas Hoffmann"
---

# Split the wiki hub so its loaded content is not truncated

## Goal

The wiki hub `plugins/knowledge_management/skills/wiki/SKILL.md` loads in full under the harness Skill-output cap, so every mandatory core-operation rule (`<evidence_change_propagation>`, `<ingest>` with `<capture_raw_source>`, `<non_canonical_raw_artifact_ingestion>` and `<close_propagation>`, and `<write_or_update_pages>`) reaches the session that loads the skill instead of being cut out of the middle of the loaded output.

## Context

- `plugins/knowledge_management/skills/wiki/SKILL.md` is 1,357 lines / 80,723 bytes; repository source and the deployed copies under the OpenCode, Claude, and Codex skill roots agree.
- On load, the harness truncated the middle of the skill output, emitting a marker of this shape:

  ```text
  [lines 483-904 of 1370 cut (29 KB); full output saved to /Users/.../tool-output/...]
  ```

  The cut removed the hub's `<evidence_change_propagation>`, `<ingest>` (including `<capture_raw_source>`, `<non_canonical_raw_artifact_ingestion>`, and `<close_propagation>`), and `<write_or_update_pages>` blocks.
- Two sessions in the 2026-12-27 review window acted on the cut content: one edited a wiki page without reading the saved full output, and one created a raw sidecar and ran only lint with no propagation closure. The loaded skill content is what a session acts on.
- The hub's `<core_operations>` block is about 31.5 KB; moving only the blocks named above leaves the hub near 54 KB, still close to the roughly 51 KB the harness retained when it truncated the 80,723-byte file. The split must move enough content into `references/` to leave real headroom under the cap.
- Sibling docs and tests cite the moved blocks by tag name and parse them from the hub: `wiki_import/SKILL.md`, `wiki_wrapup/SKILL.md`, `agents/auto_shaper_wiki.md`, `tests/wiki/layer1/propagation_wiring_contract.py`, and `tests/wiki/layer1/file_access_contract.py`.
- Live tasks edit blocks this task moves: [wiki_inline-update-propagation-closure.md](wiki_inline-update-propagation-closure.md) adds closing-step text to `<write_or_update_pages>`, and [wiki_propagation-closure-unfiltered-run.md](wiki_propagation-closure-unfiltered-run.md) adds unfiltered-run rules to `<evidence_change_propagation>` and `references/propagation.md`. Coordinate the split with them so their additions survive in the new location rather than landing in a block the hub no longer holds.
- No live or archived task covered skill-load truncation or hub size before this task.

## Approach

1. Move the large core-operation blocks out of `plugins/knowledge_management/skills/wiki/SKILL.md` into files under `plugins/knowledge_management/skills/wiki/references/`, one coherent reference page per moved operation, and replace each block in the hub with a compact pointer naming the reference file and when to read it. Continue moving hub sections into references until `SKILL.md` is at most 40,000 bytes, leaving margin under the roughly 51 KB the harness retained when it truncated the 80,723-byte file. Keep the hub's role, selector, architecture, discovery, and output contract in the hub, and keep each rule stated in one place so the hub and references do not carry divergent copies.
2. Update every citation and contract check that reads a moved block from the hub by tag name to point at the new reference location and still enforce the same rule. Find the full set by searching the plugin and `tests/wiki` for the moved tag names, and cover at least the sibling docs and the Layer 1 contract scripts named in Context.
3. Coordinate with the two linked live tasks editing `<write_or_update_pages>` and `<evidence_change_propagation>`: land after them so their additions sit in the hub before this split moves the blocks, and carry their rule additions and the contract checks that locate those blocks into the moved reference; if this task lands first, move their additions with the block and re-point their Acceptance checks at the new location so no rule or check is lost either way.
4. Add a deterministic Layer 1 contract check under `tests/wiki/layer1/` that asserts the hub byte ceiling and the presence and block content of each moved reference file, with a negative fixture that fails on the pre-fix oversized hub. Follow the standing version-bump rules for the `knowledge_management` plugin and the `wiki` skill in the implementing commit.

## Acceptance

- `wc -c plugins/knowledge_management/skills/wiki/SKILL.md` reports at most 40,000 bytes, and the moved blocks (`<evidence_change_propagation>`, `<ingest>`, `<write_or_update_pages>`, `<close_propagation>`, `<non_canonical_raw_artifact_ingestion>`) no longer appear inline in the hub; each appears with its full body in a file under `plugins/knowledge_management/skills/wiki/references/` and the hub names that file at the pointer site.
- Every `rg` hit for the moved tag names across `plugins/` and `tests/` resolves to the new location, and no rule from a moved block is duplicated between the hub and a reference file.
- A deterministic Layer 1 contract check under `tests/wiki/layer1/` fails on the pre-fix oversized hub and passes on the split tree, asserting the hub byte ceiling and the moved reference files' presence and block content.
- `bash tests/wiki/run_all.sh` passes with the new contract check included.
- The deployed wiki skill copies match the repository body after deployment; report any pending deployment rather than claiming it landed.
