---
description: "Make the capability probe contract consistent: accept a relayed inline probe return, align the capability vocabulary, and stop the probe brief ordering a write a read-only role forbids."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-11-30T06:57:20Z
updated: 2026-11-30T16:16:39Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# agent_spinner probe contract: relayed returns, vocabulary, read-only brief

## Goal

Make the capability probe usable end to end on a read-only route. Today a probe helper that cannot
write files must return its result inline, but the ledger's probe path only reads a file, the
capability vocabulary the doctrine names differs from the one the code accepts, and the probe brief
orders the helper to write. The outcome is a probe that a compliant read-only helper cannot complete.

## Context

The defects live in `plugins/ai_dev/skills/agent_spinner/scripts/run_ledger.py` and the skill's
`SKILL.md`; the deployed copy under the user config is byte-identical and must be kept in step.

1. **`accept --probe` ignores `--stdin`.** `cmd_accept` branches into `accept_probe` before
   `read_accept_text` runs, and `accept_probe` reads only `read_text(led.path("returns", "%s.md" % label))`.
   A read-only helper that ends with its return block as its final message, as `SKILL.md` `<checking>`
   requires, cannot be accepted. Reproduced: piping a probe return to `accept --probe --stdin` failed
   with "probe return ... is not readable json".
2. **Capability vocabulary mismatch.** `SKILL.md` `<capability_probe>` says to name each capability
   "established, assumed absent, or unverified", while the accepted set uses the underscore form
   `assumed_absent`. A helper following the doctrine literally writes `assumed absent` and is rejected.
3. **The probe brief orders a forbidden write, and the probe return is unchecked.** `probe_brief`
   says "Try to write the file returns/probe:<route>.start inside the run directory", while the
   checker role is `readonly: true` with `tools: Read, Grep, Glob` and says "Work read-only: change no
   file". `accept_probe` also never compares the brief token and falls back to `json.loads(text)` on
   the whole file, so a bare JSON object with no `END` line is accepted, unlike every other row.

## Approach

- Route the probe path through the same text reader every other row uses, so `accept --probe --stdin`
  accepts a relayed final message and still accepts a written `returns/<label>.md`.
- Make the doctrine and the code agree on one vocabulary. Prefer accepting both the spaced and the
  underscore form, and state the canonical form once in `SKILL.md`.
- Render the probe brief for a read-only route without the write instruction, or make the write
  instruction conditional on the route's write capability; and make `accept_probe` require the brief
  token and the `END` line the way other rows do.
- Add one regression test per defect to `tests/agent_spinner/`, each failing against current code and
  passing after the fix.

## Acceptance

- A test pipes a valid probe return into `accept --probe --stdin` and asserts it is accepted; the
  same return written to `returns/<label>.md` is also accepted.
- A test feeds a capability value in the spaced doctrine form and asserts it is accepted (or that the
  canonical form is enforced with a message naming it); a value outside the accepted set is rejected.
- A test renders the probe brief for `auto_checker_spinner` and asserts it does not order a file
  write, and that `accept_probe` rejects a return lacking the brief token or the `END` line.
- `make lint` and `tests/agent_spinner/run_all.sh` pass, and the deployed skill copy matches the repo
  source.
