---
description: "Accept an agent_spinner probe return that carries extra keys beside its capabilities object, so a correct probe is no longer refused and spawned again."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-12-27T05:42:13Z
updated: 2026-12-29T04:45:28Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Ignore extra keys in an agent_spinner probe return

## Goal

`accept --probe` accepts a probe return whose `capabilities` object is valid, whatever other keys the helper adds beside it. A run keeps its first probe result instead of spawning the probe again and then dropping the row.

## Context

- `accept_probe()` in `plugins/ai_dev/skills/agent_spinner/scripts/run_ledger.py` reads the `capabilities` object and then treats every other top-level key outside its reserved set as one more capability. This supports the older flat form, but it also runs when the `capabilities` object is present.
- A key whose value is not a string stops the command. Reproduced on 2026-12-27 in a fresh repository after `init --probe --role general-purpose`. The same return without the extra key is accepted.
  - A return with `"observations": {"depth_control": "effort parameter seen"}` fails with "probe capability observations has non-string value" and exit code 2.
  - A return with `"files_written": 0` fails the same way.
- A key with a string value is stored as a capability. A helper that adds `"route": "general-purpose"` therefore puts a capability named `route` into the probe record.
- `probe_brief()` in the same file asks the helper to report what it observed, names the `capabilities` object, and does not say that other keys are refused. A helper that explains its evidence in an extra key follows the brief.
- In the behavioral evals of 2026-12-27 with Claude `opus`, nine runs spawned a probe, and `accept --probe` refused at least one return in eight of them.
  - Two runs recovered on the second attempt: `residual_selector` and `depth_one_level`.
  - Six runs lost the probe row after two refused attempts: `clean_corpus`, `containment_one_path`, `judgement_surfaced`, `phase_plan_announcement`, `planted_defect`, and `roster_partial_stop`. They went on with "unverified" capabilities.
  - Six of the eight reports and saved returns name extra keys as the cause. The `containment_one_path` report says that the probe brief "does not forbid" them.
- In two of these runs the orchestrator then tried the ordinary `accept`. The ledger listed every key of a full return as missing, which hides the real cause.
- Other live `tasks/agent-spinner_*.md` tasks whose body names `accept_probe` or `probe_brief` edit the same two functions. [agent-spinner_probe-required-capabilities.md](../agent-spinner_probe-required-capabilities.md) makes `accept_probe()` refuse a return that lacks a required capability and adopts this task's merge contract; land the two together. [agent-spinner_probe-brief-containment.md](agent-spinner_probe-brief-containment.md) adds a paragraph to `probe_brief()`.

## Approach

- When the return carries a `capabilities` object, read capabilities from that object alone and ignore the other top-level keys. Keep the flat form for a return without the object.
- Drop the nested/top-level conflict check, which reading capabilities from the `capabilities` object alone makes unreachable, and say so in the code comment. Rewrite the existing conflict-refusal assertions in `tests/agent_spinner/script_tests/ledger_run.sh` `scenario_probe` in place: the return `{"capabilities":{"delegation_surface":"established"},"delegation_surface":"assumed_absent"}` is accepted with `delegation_surface` recorded once as `established`, replacing the three refusal assertions rather than adding new ones. The ready sibling `tasks/agent-spinner_probe-required-capabilities.md` `## Approach` item 2 already names this task's merge contract; keep the two aligned when landing.
- In `probe_brief()`, rewrite the existing sentence that starts "Put the capabilities in a `capabilities` object inside the JSON block" in place so it states that the block needs `brief` and either the `capabilities` object or flat top-level capability keys, and that notes belong in the text before the JSON block. Keep that sentence consistent with the flat-form acceptance it already names, and rewrite the `ledger_run.sh` assertion that pins the old sentence to match the new text.
- Rewrite the opening of `cmd_accept()` in place: read the roster row with `row_or_none(args.label)` before the `if not led.run` guard, and when that row has `phase == "probe"`, die naming `accept --probe` instead of listing the missing keys. Leave the no-open-run guard and the `find_row(args.label)` unknown-label error unchanged for every other label.

## Acceptance

- `accept --probe` exits 0 for a return with a valid `capabilities` object plus an object-valued key, a number-valued key, and a string-valued key. The probe record holds the named capabilities and none of the extra keys.
- A flat return without a `capabilities` object is still accepted, and a non-string capability value inside the object is still refused.
- `accept` without `--probe` on a probe row exits non-zero and names `accept --probe`.
- The rendered probe brief says which keys the block needs and where notes go.
- `bash tests/agent_spinner/script_tests/ledger_run.sh` exits 0 with a case for each item above.
