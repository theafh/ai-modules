---
description: "Make accept --probe require a delegation result, concurrency, and depth_control so probe.json cannot record a partial capability set."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-12-27T12:48:36Z
updated: 2026-12-29T05:20:08Z
status: implemented
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Require the four probe capabilities in accept --probe

## Goal

`accept --probe` refuses a probe return that omits any required capability, so every accepted entry in `probe.json` records the four capabilities the skill requires — the delegation surface, the read-only lever, the depth or effort control, and concurrency — instead of accepting an empty or partial capability map.

## Context

- `accept_probe` in `plugins/ai_dev/skills/agent_spinner/scripts/run_ledger.py` merges the nested `capabilities` object and top-level capability keys, normalises and validates values, and fills `read_only`, `read_only_source`, `model`, and `depth` from route metadata and the observed flags, but it never checks that a capability key is present. Reproduced 2026-12-27 on the current tree: `init --probe --cheapest subagent` followed by a probe return whose `capabilities` object is `{}` exits 0, and `probe.json` for `probe:subagent` holds only `depth`, `model`, `read_only`, and `read_only_source` — no delegation result, no `depth_control`, and no `concurrency`.
- `references/run-protocol.md` `## P1, open the run` `**Checks.**` states `The probe rows and probe.json show all four capabilities, each established, assumed absent, or unverified`; `SKILL.md` `<capability_probe>` requires probing the delegation surface, the read-only lever, the depth or effort control, and concurrency. `probe_brief` names the canonical keys `delegation_surface`, `depth_control`, and `concurrency`, leaves the read-only lever to route metadata, and says the ledger records the observed model and effort from its own flags.
- In `ses_agent_spinner_daily_review_0400`, the 2026-12-20 review recorded a reviewer finding that `accept_probe` accepts any capability keys and never requires the four capabilities, and dropped it as overlap with [the archived probe-delegation task](archive/agent-spinner_probe-delegation-opencode.md). That task changed only `probe_brief` vocabulary and explicitly left `accept_probe` return acceptance out of scope. [The archived probe-flat-capabilities task](archive/agent-spinner_probe-flat-capabilities.md) likewise kept arbitrary capability names accepted. No live task covers the requirement.
- Existing probe-return sites in `tests/agent_spinner/script_tests/ledger_run.sh` send returns carrying only `delegation_surface` (and sometimes `concurrency`); they encode the old acceptance contract and must be updated with the new one. `tests/agent_spinner/evals/fixtures/` stages no probe return, and the `probe.json` snapshots in `tests/agent_spinner/script_tests/grade_cases.sh` are written directly, bypassing `accept_probe`, so they stay unchanged. Live eval workers' probe returns still pass through `accept_probe` at run time.

## Approach

1. In `accept_probe`, after reading and normalising capability keys under the merge contract settled by [agent-spinner_probe-extra-keys.md](archive/agent-spinner_probe-extra-keys.md) and after the ledger-derived `read_only`, `read_only_source`, `model`, and `depth` values are added, require the four capabilities. Treat the delegation surface as satisfied by a capability key whose name contains `delegat` or `spawn` (matching the `probe_entry_delegation_is` grader helper), and require `depth_control` and `concurrency` by name; `read_only` is always present from route metadata. Die with a named error listing every missing capability before writing `probe.json` or changing the row state, so a refused return leaves `probe.json` and the roster unchanged.
2. Keep the existing value validation and read-only/model/depth derivation unchanged, and use the merge contract settled by the probe extra-keys task, which lands with this task: when a `capabilities` object is present, read capabilities from that object alone and ignore other top-level keys; keep the flat form only for a return without the object; and drop the nested/top-level conflict refusal. A return that carries all required capabilities with accepted values is accepted as before.
3. Update `probe_brief` only if needed to keep its wording consistent with the refusal; keep the canonical key names and the bare-token last line. Update `references/run-protocol.md` `## P1, open the run` `**Checks.**` and `### accept` `--probe` entry (and `SKILL.md` `<capability_probe>` if it states acceptance) to state that a probe return missing any required capability is refused; coordinate with [the probe brief containment task](archive/agent-spinner_probe-brief-containment.md), which also edits the P1 `**Checks.**` probe-brief sentence, so each rewrites only its own sentence and keeps the other's addition. Update the stale `probe_entry_delegation_is` comment in `tests/agent_spinner/evals/grade.sh` that says `probe_brief` fixes no key name, since the brief now names the canonical keys.
4. Update `tests/agent_spinner/script_tests/ledger_run.sh` so existing probe scenarios send the full required capability set, and add negative cases for an empty `capabilities` object, a missing delegation key, a missing `concurrency`, and a missing `depth_control`, each asserting a non-zero exit naming the missing capability and an unchanged `probe.json`; add a positive case with the three helper keys and a derived read-only lever. No behavioural eval is re-run for this change: Acceptance names only the deterministic suites and no eval fixture stages a probe return, so recorded verdicts stand.

**Out of scope:**

- Changing the accepted capability value vocabulary or the flat/nested return shapes beyond requiring the capabilities to be present and adopting the merge contract the probe extra-keys task settles.
- Fixing the unrelated probe-brief or probe-row findings already carried by live `agent-spinner_*` tasks.

## Acceptance

- A probe return with `capabilities: {}` is refused with a non-zero exit naming the missing delegation capability, `concurrency`, and `depth_control`, and `probe.json` is unchanged.
- A return carrying `delegation_surface` alone is refused naming `concurrency` and `depth_control`; a return carrying all three helper keys (`delegation_surface`, `depth_control`, `concurrency`) is accepted and `probe.json` records them beside the derived `read_only`, `read_only_source`, `model`, and `depth`.
- A delegation key whose name contains `delegat` or `spawn` satisfies the delegation requirement, while a missing delegation key still fails even when `concurrency` and `depth_control` are present.
- `bash tests/agent_spinner/script_tests/ledger_run.sh` passes with the new refusal cases and the updated existing probe scenarios, and `bash tests/agent_spinner/run_all.sh` passes.
- `references/run-protocol.md` P1 Checks and `### accept` `--probe` each state that a probe return missing any required capability is refused; P1 Checks still states "a flat top-level capability key is also accepted" and `### accept` `--probe` still states capabilities come "from a nested `capabilities` object or flat top-level capability keys".
