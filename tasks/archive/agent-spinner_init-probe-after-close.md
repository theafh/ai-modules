---
description: "Fix two verified agent_spinner ledger defects: init --probe dead after a clean close and the placeholder guard rejecting legitimate values by substring."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-11-29T22:34:57Z
updated: 2026-11-30T14:48:23Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# agent_spinner ledger defects: probe-after-close and the placeholder guard

## Goal

Fix two defects in the `agent_spinner` ledger that block legitimate runs and make the run record
unreliable. They are the concrete evidence that the ledger is an in-session tool rather than a
durable external runtime, and they directly obstruct the durability work the macro-loop tasks
pursue. Each fix is small and pinned to a verified line.

## Context

Both were reproduced against the current skill, and the repo source at
`plugins/ai_dev/skills/agent_spinner/scripts/run_ledger.py` carries the same code.

1. **`init --probe` is dead after a clean close.** `run_ledger.py` tests
   `if os.path.exists(led.roster_path) and led.run:` in `init_probe`, which runs before `cmd_init`'s
   closed-run archival branch. A closed run still has a truthy `led.run` (its `closed` flag), so the
   mandated capability probe can never run again in a working root that has had one run. Reproduced:
   after `close`, `init --probe` refused with "a run is already open".
2. **The placeholder guard rejects legitimate values.** `PLACEHOLDER_MARKERS = ("todo", "tbd",
   "fixme", "xxx")` is tested by substring anywhere in a finding's claim, quote, or anchor, so a
   session id containing `TbD`, the word `mastodon` (contains `todo`), or a receipt quoting a source
   comment is refused. This blocked three returns in a prior run and recurred in this one.

A third defect once tracked here, `close --stopped` leaving the run open, shipped in commit
`d0ebe5f1` ("Let close --stopped settle and close a stopped run"): `cmd_close` now sets `closed: true`
after it settles the rows. A fresh reproduction confirms `close --stopped` exits zero and `status`
reports the run closed, so this task carries no work for it.

The durability rationale is recorded by [the macro-loop core runtime](../macro-loop_core-runtime.md) and
the run-protocol reference under the skill's `references/run-protocol.md`.

## Approach

Fix each defect in `plugins/ai_dev/skills/agent_spinner/scripts/run_ledger.py` and add a regression
test for each in the skill's test harness:

- Archive a closed run before the probe refusal: factor `cmd_init`'s closed-run archival branch into a
  helper that both `cmd_init` and `init_probe` call, so a probe after a close moves the closed run to
  `history/` and opens fresh probe rows.
- Match placeholder markers as whole tokens, not substrings: compare against a tokenized value (split
  on non-alphanumerics, case-folded) so `todo` matches a standalone `todo` but not `mastodon`, and so
  a session id or a quoted receipt is not refused.

Add one test per defect to the existing `tests/agent_spinner/` harness, each failing against the
current code and passing after the fix.

**Out of scope:** reconciling the deployed skill copy, since `make deploy` and `make update` are
user-gated standing repo operations.

## Acceptance

- A test starts from a cleanly closed run and runs `init --probe`; it asserts the probe rows are
  created in a fresh roster (the closed run archived to `history/`) and the command exits zero. The
  test fails against the current `init_probe` guard.
- A test feeds a finding whose quote contains `mastodon` and a finding whose anchor is a session id
  containing `TbD`, and asserts both are accepted; a test feeds a finding whose claim is exactly
  `todo` and asserts it is rejected. Both fail against the current substring guard.
- `tests/agent_spinner/run_all.sh` passes.
