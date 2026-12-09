---
title: Macro-loop carried findings
created: 2026-12-09
updated: 2026-12-09
type: concept
tags: [opencode, plugin]
confidence: high
---

# Macro-loop carried findings

A repeat's rounds run in separate child sessions, so a round's audit verdict has to travel to the next round's fixer through the runtime. Carried findings are that channel: the audit writes its gap list into the return's `findings` field, and the next round's brief renders the prior round's deciding return verbatim. Without it, an implement/audit repeat converges only when the implementer independently re-derives the same defect the audit found, which is not guaranteed when the disagreement is about proof strength.

## The missing channel

Every step runs in a fresh session and its brief is complete on its own ([`prompt.ts`](../../harness-plugins/opencode_v2/macro-loop/src/prompt.ts)). Before the channel, `renderPrompt` carried three optional payloads: an operator answer, a compacted-brief marker, and a bound-killed prior attempt. A round-to-round re-dispatch carried none of them. The audit's numbered `Gaps:` list lived only in the audit child's transcript, the mailbox kept one line, and the repeat predicate read that line (`until audit_stamped`). The next implement step was told to treat every unmet acceptance item as a named audit gap but was never told which items the audit found unmet.

## The mechanism

- **A findings field on the return.** `macro_return` and the file contract accept an optional `findings` string; the tick stores it on the step record beside `summary`, and a fresh dispatch clears it.
- **The deciding step of the prior round.** The relay reads the step the repeat predicate reads: the audit for `audit_stamped` or `findings_zero`, the review for `review_clean` or `no_bugs`, and the round's last step for a `status_is(...)` token. Round bounds are absolute indices into the expanded instance list, so the prior round's end is the current round's start minus one.
- **A prior-round block in the brief.** The next round's brief states the prior round's deciding verb and summary and renders the `findings` text under `Carried findings from that return`. The spec's implement brief works those findings as the audit's own verdict and falls back to re-reading `## Acceptance` only when none were carried.

The predicate still reads `summary` alone, so a `findings` value beginning with `audited` never satisfies the repeat; the two fields keep separate jobs.

## Why a separate field

The one-line `summary` is the predicate's input. Folding a multi-line gap list into it would either truncate the list or put predicate keywords inside a field the predicate must not read as a pass. A separate `findings` string keeps the verdict line and the work list apart. The alternative — having the audit write its gaps into the task file — was rejected because `task_audit` is read-only over the task and stamps only status.

## Related concepts

- [Macro-loop hot swap](macro-loop-hot-swap.md): a reload re-decides repeat rounds; carried findings follow the deciding return of whatever round ran.
- [Macro-loop step bounds and retry budget](macro-loop-bounds-and-retry-budget.md): the `until` predicate's summary token and the retry that reads it.
- [Macro-loop run ownership and restart](macro-loop-run-ownership.md): what a stopped or resumed run keeps, which is why the relay reads state rather than a transcript.
