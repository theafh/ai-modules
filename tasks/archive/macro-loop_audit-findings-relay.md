---
description: "Carry a repeat's audit findings into the next implement dispatch, so the fixer acts on the audit's named gaps instead of re-deriving them from the task text."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-09T22:30:37Z
updated: 2026-12-09T23:59:14Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: true
---

# Carry a repeat's audit findings into the next round's fixer

## Goal

When a repeat's audit step reports gaps, the next round's implement step receives those gaps in its dispatch brief and works them. The audit's findings stop living only in the audit child's transcript, so the loop converges on the audit's verdict instead of depending on the implementer independently re-deriving the same defect.

## Context

- [`prompt.ts`](../../harness-plugins/opencode_v2/macro-loop/src/prompt.ts) builds every child brief in `renderPrompt`. Its inputs carry the step instance, state, run dir, repo, and session id, plus three optional payloads: `answer`, `compacted`, and `priorAttempt`. `priorAttempt` is populated only when a bound overrun killed the prior attempt, so an ordinary round-to-round re-dispatch carries nothing from the round before.
- [`tick.ts`](../../harness-plugins/opencode_v2/macro-loop/src/tick.ts) holds the sole `renderPrompt(` call site and the repeat evaluation. The `until audit_stamped` predicate reads the deciding step's one-line `summary` and nothing else.
- The return contract in `prompt.ts` (`RETURN_CONTRACT`) accepts `status`, `summary`, `artifacts`, `tokens`, `selected`, and `question`. It has no field for a findings list, so an audit's numbered `Gaps:` list has nowhere to go but the child's transcript.
- [`task_audit`](../../plugins/ai_dev/skills/task_audit/SKILL.md) writes only status stamps to the task file; its `Gaps:` list is the response body. [`task_implement`](../../plugins/ai_dev/skills/task_implement/SKILL.md) admits an `implemented` task only when named gaps from a prior audit report are in context or supplied.
- [`stacked-task-loop.macro`](../../harness-plugins/opencode_v2/macro-loop/specs/stacked-task-loop.macro) ships the same bare `implement`/`commit`/`audit` repeat as the repo-local driver, so the shipped preset needs the relay too.
- Failure shape this closes: inside the repeat, implement returns "all acceptance items met, no edit needed" while audit returns the same gap every round, until the round cap stops the run. The audit's one-line summary already named the file and the minimum fix, and it reached nothing.
- The intended contract is stated in [the autonomous implement loop task](task-family_autonomous-implement-loop.md): the re-implement pass runs on the `implemented` task carrying the audit's named gaps. The macro currently substitutes a self-audit procedure for that carry.
- The skill-side counterpart is [the proof-strength task](../task-family_implement-proof-strength-bar.md), which makes the implementer's own judgment match the audit's bar.

## Approach

Add a findings channel to the runtime, then carry the prior round's deciding-step return into the next round's brief.

1. **Extend the return contract.** Add an optional `findings` string to the `macro_return` tool in [`tool.ts`](../../harness-plugins/opencode_v2/macro-loop/src/tool.ts) and to the file contract in `RETURN_CONTRACT`, persist it in the mailbox record, and carry it on `StepRecord` in [`state.ts`](../../harness-plugins/opencode_v2/macro-loop/src/state.ts) beside `summary`. The audit step writes its numbered gaps there. `summary` keeps its one-line predicate role unchanged, because `until audit_stamped` reads only `summary`.
2. **Carry the round's decider forward.** When a step belongs to round N of a repeat and round N-1's deciding step returned, include that return's `findings` and `summary` in the brief as a prior-round block, read from state rather than from a transcript. A first round, and any step outside a repeat, carries no such block.
3. **Point the fixer at it.** Update the implement brief in [the repo-local driver](../../.opencode/macros/macro-backlog-driver.macro) and in the shipped preset to name the carried findings as the work list for an `implemented` task, keeping the existing Acceptance re-read as the fallback when no findings are carried.
4. **Document the channel.** Update [`macro-loop/README.md`](../../harness-plugins/opencode_v2/macro-loop/README.md) where it describes repeat rounds and the return contract.

Constraints: keep the relay automatic, with no new macro-language syntax and no parser change; keep the predicate reading `summary` alone; keep the change inside the package and its shipped preset; raise the package version at commit time under the repo's versioning rules.

**Out of scope:** changing `task_audit`'s output contract or making it write gaps into the task file, which stays that skill's own decision.

## Acceptance

- `macro_return` and the file contract accept an optional `findings` string, and a test drives a return carrying findings and asserts the value round-trips through the mailbox and `StepRecord` (new `harness-plugins/opencode_v2/macro-loop/test/findings-relay.test.ts`).
- The next round's brief carries the prior round's deciding-step findings: a test stages a two-round repeat whose audit returns a distinctive findings string and asserts the round-2 implement prompt contains it.
- A first round and a step outside a repeat carry no prior-round block: the same test file asserts the absence in both shapes.
- The `until audit_stamped` predicate still reads `summary` alone: a test asserts a return whose `summary` does not begin with `audited` fails the predicate even when its `findings` begins with `audited`.
- The repo-local driver and the shipped preset name the carried findings: `rg "carried findings"` matches both `.opencode/macros/macro-backlog-driver.macro` and `harness-plugins/opencode_v2/macro-loop/specs/stacked-task-loop.macro`.
- The README documents the channel where it describes repeat rounds and the return contract: the relay paragraph is present and names `findings`.
- The new tests pass in the package's Bun suite (`bun test` in `harness-plugins/opencode_v2/macro-loop`).
