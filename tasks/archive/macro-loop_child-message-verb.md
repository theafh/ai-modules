---
description: "Add an on-demand child message/nudge control verb applied by the ticking instance, exposed as macro_message tool and macro message CLI, recording a child_message log event."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-28T13:19:07Z
updated: 2026-12-29T16:17:52Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: Andreas Hoffmann
design-extended: false
---

# Add an on-demand child message/nudge verb

## Goal

An on-demand message/nudge verb can reach a named child: the ticking instance applies a control-file `message` verb to the child session named in its target, refuses unknown or foreign sessions, and exposes the verb as the `macro_message` tool and `macro message` CLI subcommand while recording a `child_message` log event.

## Context

- Steering is one-shot tick-owned: one nudge and one bound warning per dispatch (`nudgeText`/`boundWarningText` in `src/tick.ts`); no on-demand message path appears.
- This task was split from [the child introspection task](macro-loop_child-introspection-steering.md). Live sibling tasks [the child activity summary task](macro-loop_child-activity-summary.md) and [the command output tail task](macro-loop_command-output-tail-file.md) edit the same runtime surfaces (`src/tick.ts`, README, and tests); keep each other's edits when landing.
- Archived `macro-loop_nudge-idle-child-before-lost-return.md` established tick-owned nudging; none covers on-demand messaging.

## Approach

1. Add an on-demand child message/nudge as a control-file verb applied by the ticking instance. The service owns the cross-run lookup: `MacroService.message({ repo?, run, session, text })` (CLI `macro message <run> <session> TEXT [--repo DIR]`, tool `macro_message`, RPC `message`) resolves the named run through `resolve(repo, run, now)` like `requeue`, and resolves `session` against that run's `state` — accepting only a step record with `status === "dispatched"` and `record.sessionID === session`, or a pending fold/lane-fold resolver, the same target set `findReturnTarget` in `src/index.ts` accepts. It refuses a session no accepted target resolves as unknown, refuses a session recorded on a step whose status is not `dispatched` (for example `returned`, `verified`, `done`, `failed`, `skipped`, `abandoned`, or `parked`) unless a pending fold/lane-fold resolver accepts it, and refuses a session `findReturnTarget` resolves to a different run as foreign, naming the owning run. On success it writes one control file through `writeControl`, extending `ControlVerb` in `src/control.ts` with `"message"` and the payload with `session` and `text` beside `verb`. `applyControl` in `src/tick.ts` does no cross-run lookup: it re-validates `session` against its own `state` with the same dispatched/pending-resolver target set, refuses any other target, and sends one prompt with `text` through the instance's spawner; a prompt throw is caught the way the nudge path catches `nudge_failed` — log a `child_message_failed` event carrying the step and session and continue the tick (reconcile, hot-swap, settle) — rather than aborting `applyControl`. Expose the verb through the CLI subcommand list, the service/RPC layer, and a `macro_message` agent tool, and wire the same verb into every surface that enumerates control verbs: `RUN_VERBS`, `COMMAND_USAGE`, and the `runVerb` switch in `src/command.ts` (so `/macro message` dispatches instead of answering `macro: unknown verb 'message'`, and `driftGap([...AUTHORING, ...RUN_VERBS], macroTools names)` in `test/tool.test.ts` stays empty), and the `README.md` `/macro` and CLI verb lists, the `README.md` tool-table row placed at the exact position `macroTools` registers `macro_message` (because `test/tool.test.ts` asserts the README rows equal the `macroTools` names in order), and the `child_message` log-event prose (README: a verb with no tool of its own and no carrying tool is a gap, not a design choice). Adding `macro_message` to `macroTools` and `message` to `MacroService` also breaks four existing checks, so update them in the same change: add `macro_message` to the `REPO_SCOPED_RUN_TOOLS` and `RUN_BY_ID_TOOLS` arrays and to the `pairs` table in `test/tool.test.ts` (the `run`/`repo`-carrying set equality and the tool-answer audience guard at the end of that file assert them against `macroTools`); add `macro_message` to the literal `expectedTools` array in `test/ticker.test.ts` (`state.tools.map((tool) => tool.name)` equality); and add a `message` method to the literal `MacroService` objects in `test/tool.test.ts` (`fakeService`) and `test/command.test.ts` (`service`), which fail `bun run typecheck` once `message` joins the interface because `tsconfig.json` includes `test`. Record a `child_message` log event for it. Because the control file is a single slot that one tick consumes, the service refuses to write a `message` control while another control (`pause`, `stop`, `resume`, `requeue`, `budget`) is already pending, naming the pending verb in the refusal, so a `message` request never overwrites a queued control. Coordinate with [the run-control task](../macro-loop_run-control-step-scope.md), which also extends `ControlVerb` in `src/control.ts` with `budget` and adds the step-targeted `stop` payload; keep each other's `ControlVerb`, control-payload, and pending-control edits. When `macro_help`'s CLI-verb and tool catalogue exists (from [the macro management discovery task](macro-loop_macro-management-discovery.md)), add `macro_message` and the `message` CLI verb there and raise `HELP_LINE_BUDGET` with `test/help-reference.test.ts` in the same change.
2. Add tests for the on-demand message resolving a child and refusing an unknown/foreign session.

## Acceptance

- A `message` control verb, reachable as the `macro_message` tool and the `macro message` CLI subcommand, reaches a named child session and records a `child_message` log event; an unknown or foreign session is refused.
- `make test-packages PKG=macro-loop` and `bun run typecheck` in `harness-plugins/opencode_v2/macro-loop` pass.
- A test asserts the on-demand message resolving a child and refusing an unknown or foreign session.
- A test asserts that a message to a session recorded on a non-`dispatched` step (such as `returned`, `failed`, or `parked`) is refused without prompting or logging a `child_message` event.
- A `message` request while a `stop` control is pending is refused, and the pending stop is still applied on the next tick.
