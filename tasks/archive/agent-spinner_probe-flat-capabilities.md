---
description: "Make accept --probe record flat top-level capability keys as well as a nested capabilities object, and name the return shape in the probe brief."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-12-15T10:18:25Z
updated: 2026-12-16T00:19:43Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Record a flat capability return in accept --probe

## Goal

A capability probe return records its capabilities whether they sit in a nested `capabilities` object or at the top level of the return JSON object. `probe.json` carries every capability the helper returned, conflicting nested and top-level values are refused with a named error, and the rendered probe brief names the nested `capabilities` shape while keeping the free-form capability key names the eval grader already accepts.

## Context

- `probe_brief` in `plugins/ai_dev/skills/agent_spinner/scripts/run_ledger.py` tells the helper `State each capability as established, assumed_absent, or unverified. Leave the read-only lever out` and `Return a fenced json block ending with END probe:<slug>`, and never names a key that holds the capabilities.
- `accept_probe` reads capabilities only through `caps = dict(data.get("capabilities") or {})`, then normalises string values and adds `read_only`, `read_only_source`, `model`, and `depth` before validating and writing `probe.json`. It never looks at top-level capability keys.
- Staged against the current ledger: `init --probe --cheapest cheap` followed by a return whose JSON block is `{"brief": "<token>", "delegation_surface": "established", "concurrency": "unverified", "depth_control": "assumed_absent"}` is accepted with exit 0, and `probe.json` holds only `depth: unobserved`, `model: unobserved`, `read_only: unverified`, and `read_only_source: none`; all three returned capabilities are silently dropped. The prior weekly review recorded this as still open on 2026-12-05 and it reproduces on version 1.1.20.
- `tests/agent_spinner/evals/grade.sh` documents that `probe_brief` fixes no key name and `accept_probe` stores whatever capability keys the worker returned, so the fix accepts arbitrary capability key names and does not require one spelling for delegation or concurrency.

## Approach

1. In `accept_probe`, read the nested `capabilities` value when present: refuse a non-object `capabilities` value with a named error. Then treat every top-level key of the return object that is not in the standard return envelope (`RETURN_KEYS` and `RECORD_LISTS` in `run_ledger.py`), probe-only metadata (`capabilities`), or ledger-derived keys (`read_only`, `read_only_source`, `model`, `depth`) as a capability key regardless of its value type, refusing a non-string value with a named error rather than dropping it. Normalise every string value from both the nested object and the top level with the existing strip/lower/space-to-underscore normalisation before merge and validation. Merge them into the capability mapping; where a key appears in both the nested object and the top level, accept equal normalised values and refuse different normalised values with an error naming the key and both normalised values.
2. Keep the existing value validation: fixed keys use `PROBE_FIXED_VALUES` and every other capability uses `PROBE_CAPABILITY_VALUES`, and a non-string top-level value for a capability key is refused with a named error rather than dropped. Preserve the existing derivation of `read_only`, `read_only_source`, `model`, and `depth`.
3. In `probe_brief`, add one sentence naming the nested shape without breaking the bare-token last line the script tests parse: put the capabilities in a `capabilities` object inside the JSON block, mapping each capability name to `established`, `assumed_absent`, or `unverified`; a flat top-level capability key is also accepted. State it before the token line so the rendered brief still ends in the token.
4. Update `references/run-protocol.md` `### accept` under `--probe` and `## P1, open the run` probe checks to name the nested `capabilities` object and the flat-key acceptance, keeping the existing `probe.json` and four-capability wording.
5. Extend `scenario_probe` in `tests/agent_spinner/script_tests/ledger_run.sh`: accept a flat return and assert `probe.json` holds the returned capability keys; accept a nested return unchanged; refuse a return whose nested and flat values conflict; accept a return whose nested and flat values for the same key are equal and assert `probe.json` records that key once; refuse a return whose `capabilities` value is a list or string rather than a JSON object, asserting `probe.json` is unchanged; refuse a non-string flat capability value; and assert the rendered probe brief names the `capabilities` object and still ends in the bare token.

**Out of scope:**

- Fixing capability key spellings to one vocabulary; arbitrary capability names remain accepted.
- Carrying probe capabilities through `init`'s reset of `brief_tokens` for a run that bypasses `accept --probe`; the probe brief already names `accept --probe` as the relay mode.

## Acceptance

- A staged `init --probe --cheapest cheap` followed by a flat return carrying `delegation_surface: established`, `concurrency: unverified`, and `depth_control: assumed_absent` is accepted, and `probe.json` for `probe:cheap` holds all three keys with those values beside `read_only`, `read_only_source`, `model`, and `depth`.
- A nested `{"capabilities": {...}}` return is still accepted and recorded as before, and a return carrying the same key in both the nested object and the top level with different values is refused with an error naming that key and both normalised values, leaving `probe.json` unchanged.
- A return carrying the same capability key with equal values in the nested `capabilities` object and at the top level, after the existing strip/lower/space-to-underscore normalisation, is accepted and `probe.json` records that key once.
- A flat capability value in mixed case or with spaces is normalised the same way as a nested value before validation and stored in its normalised form, a flat capability key with a value outside the accepted set or a non-string value is refused with a named error, and a standard return envelope key such as `notes` is never stored as a capability.
- A return whose `capabilities` value is a list or string (not a JSON object) is refused with a named error naming `capabilities`, leaving `probe.json` unchanged.
- The rendered probe brief contains the sentence naming the `capabilities` object and `established`, `assumed_absent`, or `unverified`, and its last line is still the bare brief token.
- `references/run-protocol.md` `### accept` `--probe` entry and `## P1, open the run` probe checks name the nested `capabilities` object and flat-key acceptance, and `bash tests/agent_spinner/script_tests/ledger_run.sh` passes with the new `scenario_probe` checks.
