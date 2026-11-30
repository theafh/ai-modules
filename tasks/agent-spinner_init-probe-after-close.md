---
description: "Fix three verified agent_spinner ledger defects: init --probe dead after a clean close, close --stopped leaving the run open, and the placeholder guard rejecting legitimate values by substring."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-11-29T22:34:57Z
updated: 2026-11-29T22:34:57Z
status: open
reported-by: Andreas Hoffmann
---

# agent_spinner ledger defects: probe-after-close, stopped-run close, placeholder guard

## Goal

Fix three defects in the `agent_spinner` ledger that block legitimate runs and make the run record
unreliable. They are the concrete evidence that the ledger is an in-session tool rather than a
durable external runtime, and they directly obstruct the durability work the macro-loop tasks
pursue. Each fix is small and pinned to a verified line.

## Context

All three were reproduced against the current skill, and the repo source at
`plugins/ai_dev/skills/agent_spinner/scripts/run_ledger.py` (version 1.1.1) carries the same code.

1. **`init --probe` is dead after a clean close.** `run_ledger.py` tests
   `if os.path.exists(led.roster_path) and led.run:` in `init_probe`, which runs before `cmd_init`'s
   closed-run archival branch. A closed run still has a truthy `led.run` (its `closed` flag), so the
   mandated capability probe can never run again in a working root that has had one run. Reproduced:
   after `close`, `init --probe` refused with "a run is already open".
2. **`close --stopped` leaves the run open.** After `close --stopped` settled every row and wrote a
   tally, `status` still reported the run `open` and `run.json` carried `closed: false`. A stopped
   run therefore blocks the next `init` until its directory is moved to `history/` by hand.
3. **The placeholder guard rejects legitimate values.** `PLACEHOLDER_MARKERS = ("todo", "tbd",
   "fixme", "xxx")` is tested by substring anywhere in a finding's claim, quote, or anchor, so a
   session id containing `TbD`, the word `mastodon` (contains `todo`), or a receipt quoting a source
   comment is refused. This blocked three returns in a prior run and recurred in this one.

The durability rationale is recorded by [the macro-loop core runtime](archive/macro-loop_core-runtime.md) and
the run-protocol reference under the skill's `references/run-protocol.md`.

## Approach

Fix each defect in `plugins/ai_dev/skills/agent_spinner/scripts/run_ledger.py`, keep the deployed
copy in step, and add a regression test for each in the skill's test harness:

- Move the closed-run archival branch ahead of the probe refusal, or make the refusal test
  `led.run and not led.run.get("closed")`, so a probe after a close archives the closed run and opens
  fresh probe rows.
- Make `close --stopped` set `closed: true` in `run.json` once it has settled rows and written its
  tally, so `status` reports the run closed and the next `init` proceeds.
- Match placeholder markers as whole tokens, not substrings: compare against a tokenized value (split
  on non-alphanumerics, case-folded) so `todo` matches a standalone `todo` but not `mastodon`, and so
  a session id or a quoted receipt is not refused.

Add one test per defect to the existing `tests/agent_spinner/` harness, each failing against the
current code and passing after the fix.

## Acceptance

- A test starts from a cleanly closed run and runs `init --probe`; it asserts the probe rows are
  created in a fresh roster (the closed run archived to `history/`) and the command exits zero. The
  test fails against the current `init_probe` guard.
- A test runs `close --stopped` over a settled run and asserts `status` reports it closed and
  `run.json` carries `closed: true`; the test fails against the current `close` path.
- A test feeds a finding whose quote contains `mastodon` and a finding whose anchor is a session id
  containing `TbD`, and asserts both are accepted; a test feeds a finding whose claim is exactly
  `todo` and asserts it is rejected. Both fail against the current substring guard.
- `make lint` and the `tests/agent_spinner/` harness pass, and the deployed skill copy and the repo
  source carry the same fixes.
