---
description: "Allow agent_spinner dispatch to record before a pass and later attach the host helper id without consuming a second attempt."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-12-27T16:00:52Z
updated: 2026-12-27T16:00:52Z
status: open
reported-by: "Andreas Hoffmann"
---

# Let dispatch precede a pass and still carry the helper id

## Goal

A row can record `dispatch LABEL` before its pass starts and later receive the host helper id through `dispatch LABEL --helper-id ID` without incrementing `attempts` or consuming the single re-invocation, so the dispatch-before-pass rule and notice delivery with `--helper-id` coexist.

## Context

- `cmd_dispatch` in `plugins/ai_dev/skills/agent_spinner/scripts/run_ledger.py` refuses only terminal states and rows already at two attempts, then always sets `state` to `dispatched`, increments `attempts`, overwrites `dispatched_at`, and records a new dispatch. A row dispatched before spawn therefore reaches two attempts as soon as the post-spawn helper id is attached, which makes the contractual single re-invocation unavailable.
- `SKILL.md` `<run_state>` requires `dispatch LABEL` before every pass, and `references/run-protocol.md` capability tier table's Notice delivery row directs `dispatch --helper-id`; `dispatch` is the only verb whose parser accepts `--helper-id`.
- In `ses_agent_spinner_daily_review_0400`, sessions spawned helpers before recording dispatch, and notice delivery could only supply the host id after spawn.
- Repository source and the deployed copy at `~/.config/opencode/skills/agent_spinner/` agree.

## Approach

1. In `cmd_dispatch`, treat a `dispatch` call on an already-`dispatched` row with new metadata (`--helper-id`, `--model`, `--effort`, or `--route`) as an attach to the same attempt: update the row's fields, keep `attempts` and `dispatched_at` unchanged, and append an attach-style ledger record carrying the updated helper id. Keep a plain repeat `dispatch` on a `dispatched` row refused or idempotent rather than burning an attempt.
2. Keep the attempt cap and the terminal-state refusals unchanged, so a row that later goes `unreturned` still earns exactly one re-invocation (attempt two).
3. State the two-step order in `SKILL.md` `<run_state>` and `references/run-protocol.md` `### dispatch`: record `dispatch LABEL` before the pass, then attach the host helper id with `dispatch LABEL --helper-id ID` without a new attempt.
4. Add a `tests/agent_spinner/script_tests/ledger_run.sh` scenario that dispatches a pending row, attaches `--helper-id` afterwards, and asserts `attempts` stays 1, `helper_id` is recorded, the row stays `dispatched`, and a later `unreturned` row can still be dispatched for attempt 2; the scenario fails against the pre-fix code.

## Acceptance

- A `ledger_run.sh` scenario runs `dispatch LABEL` then `dispatch LABEL --helper-id abc`: both exit 0, the roster shows `attempts` 1 and `helper_id` `abc`, the row remains `dispatched`, and the ledger records the attach; the scenario fails against the pre-fix second-attempt increment.
- After a row is marked `unreturned`, `dispatch LABEL` for its second attempt exits 0, and a third dispatch is still refused.
- `SKILL.md` `<run_state>` and `references/run-protocol.md` `### dispatch` both state the dispatch-before-pass and later helper-id attach order without a second attempt.
- `bash tests/agent_spinner/script_tests/ledger_run.sh`, `bash tests/agent_spinner/run_all.sh`, and `make lint` pass.
