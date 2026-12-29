---
description: "Allow agent_spinner dispatch to record before a pass and later attach the host helper id without consuming a second attempt."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-12-27T16:00:52Z
updated: 2026-12-29T19:35:14Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Let dispatch precede a pass and still carry the helper id

## Goal

A row can record `dispatch LABEL` before its pass starts and later receive the host helper id through `dispatch LABEL --helper-id ID` without incrementing `attempts` or consuming the single re-invocation, so the dispatch-before-pass rule and notice delivery with `--helper-id` coexist.

## Context

- `cmd_dispatch` in `plugins/ai_dev/skills/agent_spinner/scripts/run_ledger.py` refuses every terminal state except `unreturned`, and rows already at two attempts, then always sets `state` to `dispatched`, increments `attempts`, overwrites `dispatched_at`, and records a new dispatch. A row dispatched before spawn therefore reaches two attempts as soon as the post-spawn helper id is attached, which makes the contractual single re-invocation unavailable.
- `SKILL.md` `<run_state>` requires `dispatch LABEL` before every pass, and `references/run-protocol.md` capability tier table's Notice delivery row directs `dispatch --helper-id`; `dispatch` is the only verb whose parser accepts `--helper-id`.
- In `ses_agent_spinner_daily_review_0400`, sessions spawned helpers before recording dispatch, and notice delivery could only supply the host id after spawn.
- Repository source and the deployed copy at `~/.config/opencode/skills/agent_spinner/` agree.

## Approach

1. In `cmd_dispatch`, treat a `dispatch` call on an already-`dispatched` row with at least one of `--helper-id`, `--model`, `--effort`, or `--route` supplied and differing from the row's recorded value (`helper_id`, `model_req`, `effort_req`, `spawn_route`) as an attach to the same attempt: update the row's fields, keep `attempts` and `dispatched_at` unchanged, and append an attach-style ledger record carrying the updated helper id. Evaluate the attach branch before the attempt cap and before the writer guards (`refuse_writer_on_owned_target`, the wave cap, and `led.open_gates()`) and the repair-once and recheck-once guards, because an attach re-gates nothing and consumes no attempt. Refuse a plain repeat `dispatch` on an already-`dispatched` row (exit non-zero) with a message naming `dispatch LABEL --helper-id ID`, leaving `attempts` and `dispatched_at` unchanged, so an accidental duplicate surfaces instead of silently passing as a second attempt. A call with none of those flags, or with only values equal to the row's recorded values, falls under that plain-repeat rule rather than attaching.
2. Keep the terminal-state refusals unchanged and keep the attempt cap's refusal of a third attempt unchanged, but evaluate the attach branch before the attempt cap, since an attach consumes no attempt: a row re-dispatched for attempt 2 after `unreturned` is `dispatched` at `attempts` 2, so an attach placed after the cap check (`if int(row.get("attempts") or 0) >= 2:` in `run_ledger.py` `cmd_dispatch`) would be refused and a re-invoked helper could not carry its host id. The cap still refuses a third dispatch, so a row that later goes `unreturned` still earns exactly one re-invocation (attempt two).
3. State the two-step order in `SKILL.md` `<run_state>` and `references/run-protocol.md` `### dispatch`: record `dispatch LABEL` before the pass, then attach the host helper id with `dispatch LABEL --helper-id ID` without a new attempt. Rewrite the passages that still direct the single-call form in place to that two-step order: the `references/run-protocol.md` capability tier table Notice delivery row ("Dispatch in the background with `--helper-id`" and its `dispatch --helper-id` Ledger calls cell), `references/degradation-examples.md` `## Under notice delivery` step 4 ("`dispatch --helper-id` sends the helper and records the host's id for it"), and `references/degradation-examples.md` `## Under notice delivery` step 3 ("each dispatch recording the host's identifier for its spawn"). Sweep `plugins/ai_dev/skills/agent_spinner/` for every passage that claims a dispatch records the host helper identifier — whether or not it uses the literal `dispatch --helper-id` phrase — and rewrite each in place to the two-step order.
4. Add a `tests/agent_spinner/script_tests/ledger_run.sh` scenario that briefs a pending non-probe row with `brief LABEL`, dispatches it, attaches `--helper-id` afterwards, and asserts `attempts` stays 1, `helper_id` is recorded, the row stays `dispatched`, and a later `unreturned` row can still be dispatched for attempt 2; the scenario fails against the pre-fix code. Coordinate with [the dispatch brief-exists task](agent-spinner_dispatch-brief-exists.md), which refuses a non-probe row without a rendered brief; run `brief` before every non-probe `dispatch` this task adds and keep each other's brief-presence refusal and dispatched-row attach branch.

## Acceptance

- A `ledger_run.sh` scenario runs `brief LABEL`, `dispatch LABEL`, then `dispatch LABEL --helper-id abc`: all exit 0, the roster shows `attempts` 1 and `helper_id` `abc`, the row remains `dispatched`, and the ledger records the attach; the scenario fails against the pre-fix second-attempt increment.
- A plain repeat `dispatch LABEL` on a `dispatched` row exits non-zero, names `dispatch LABEL --helper-id ID` in its error message, and leaves `attempts` and `dispatched_at` unchanged.
- A dispatched writer row at the wave cap, and a dispatched repair or recheck row that already has its first `dispatch` record, each accept `dispatch LABEL --helper-id abc` with exit 0, keep `attempts` unchanged, and record `helper_id` `abc`; an open user gate and an owned target do not refuse that attach either.
- A second `dispatch LABEL --helper-id abc` carrying the value already recorded leaves `attempts` 1, and `dispatch LABEL --model M`, `dispatch LABEL --effort E`, and `dispatch LABEL --route R` each attach to the same attempt with `attempts` unchanged and the supplied value on the roster.
- After a row is marked `unreturned`, `dispatch LABEL` for its second attempt exits 0, and a third dispatch is still refused.
- A row re-dispatched for attempt 2 after `unreturned` (already `dispatched` at `attempts` 2) accepts `dispatch LABEL --helper-id abc` with exit 0, keeps `attempts` 2, records `helper_id` `abc`, and a subsequent plain `dispatch LABEL` is still refused.
- `SKILL.md` `<run_state>` and `references/run-protocol.md` `### dispatch` both state the dispatch-before-pass and later helper-id attach order without a second attempt; the `references/run-protocol.md` capability tier table Notice delivery row, `references/degradation-examples.md` `## Under notice delivery` step 3 ("each dispatch recording the host's identifier for its spawn"), and `references/degradation-examples.md` `## Under notice delivery` step 4 state that same two-step order, and no passage under `plugins/ai_dev/skills/agent_spinner/` still asserts that a dispatch records the host helper identifier.
- `bash tests/agent_spinner/script_tests/ledger_run.sh`, `bash tests/agent_spinner/run_all.sh`, and `make lint` pass.
