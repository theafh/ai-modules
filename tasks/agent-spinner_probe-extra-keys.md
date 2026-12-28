---
description: "Accept an agent_spinner probe return that carries extra keys beside its capabilities object, so a correct probe is no longer refused and spawned again."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-12-27T05:42:13Z
updated: 2026-12-28T05:22:03Z
status: open
reported-by: "Andreas Hoffmann"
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
- Two live tasks edit the same two functions. [agent-spinner_probe-required-capabilities.md](agent-spinner_probe-required-capabilities.md) makes `accept_probe()` refuse a return that lacks a required capability and keeps the merge of nested and top-level keys as it is. This task changes that merge, so land the two together or adapt the later one. [agent-spinner_probe-brief-containment.md](agent-spinner_probe-brief-containment.md) adds a paragraph to `probe_brief()`.

## Approach

- When the return carries a `capabilities` object, read capabilities from that object alone and ignore the other top-level keys. Keep the flat form for a return without the object.
- Keep the check for a conflicting value only where both forms name the same capability, or drop it if the first change makes it unreachable. State which in the code comment.
- In `probe_brief()`, say that the block needs `brief` and `capabilities`, and that notes belong in the text before the block.
- When the ordinary `accept` is called for a probe row, refuse with a message that names `accept --probe`, instead of listing the missing keys.

## Acceptance

- `accept --probe` exits 0 for a return with a valid `capabilities` object plus an object-valued key, a number-valued key, and a string-valued key. The probe record holds the named capabilities and none of the extra keys.
- A flat return without a `capabilities` object is still accepted, and a non-string capability value inside the object is still refused.
- `accept` without `--probe` on a probe row exits non-zero and names `accept --probe`.
- The rendered probe brief says which keys the block needs and where notes go.
- `bash tests/agent_spinner/script_tests/ledger_run.sh` exits 0 with a case for each item above.
