---
description: "Ship a macro-loop readiness-only parallel preset that runs task_auto_check over open/checked tasks in bounded lanes, commits each lane so edits fold back, and documents the spawn-capable agent."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-27T12:31:37Z
updated: 2026-12-29T07:05:10Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Ship a readiness-only parallel macro preset

## Goal

`harness-plugins/opencode_v2/macro-loop/specs/` ships `readiness-parallel.macro`, a readiness-only preset that runs `task_auto_check` over live `open` and `checked` tasks in bounded parallel lanes and commits each lane's task-file edit so the lane fold carries it back into the run repository. The preset's header and the macro-loop README document that the `--agent` running a `task_auto_check` step must be a role whose permissions allow `action: subagent` (a primary/writer agent such as `build` or `spin`), because the skill spawns its own helper agents and a built-in `general` or `explore` subagent exposes no spawn tool.

## Context

- Macro-loop already has bounded parallel pools and isolated lanes: `foreach ... parallel N` runs up to `N` children at once, each parallel lane is a worktree, and lane commits are cherry-picked back into the run repository. A lane with uncommitted changes is retained as evidence instead of folded, so a readiness step that edits the task file needs a following `commit` step; `task_auto_check` never commits.
- The shipped presets cover other shapes: `stacked-task-loop.macro` is serial and runs `task_auto_check` only as the opening step of implement/audit/finish/review; `single-task-implement-audit.macro` targets one named task; `git-review-loop.macro` runs review only. No shipped preset runs readiness alone in parallel.
- The need was observed in session `ses_dc952dfa1ffevW3TiCWFfOT1Oq`, which ran nine readiness loops as isolated subagents. The temporary `task_auto_check_runner` agent used there predates macro-loop's parallel pool (commit `74c2509d`, 2026-12-03) and is retired; this preset is the general macro-loop form of that workflow.
- `task_auto_check` spawns `auto_drift_task`, `auto_dryrun_task`, `auto_gate_task`, `auto_reviewer_task`, and `auto_verifier_task`, so the macro child needs the spawn tool. `plugins/ai_dev/skills/harness_portability/references/delegation-surfaces.md` under `## OpenCode` → `### Spawn surface` records that built-in `general` and `explore` subagents exposed no spawn tool while a `mode: subagent` definition granting `action: subagent` with `effect: allow` exposed it; `deployment/deployment.sh` `generate_opencode_agent` already grants `subagent` allow to writer agents unless `delegation: deny` is set.
- `test/specs.test.ts` hard-lists the shipped specs in `SPEC_FILES` and asserts each preset's AST shape; `test/cli.test.ts` `canonical spec dry runs` validates every shipped spec parses and previews without creating `.macro-loop`; the README `## Specs` table lists each shipped preset.

## Approach

1. **Add the preset.** Create `harness-plugins/opencode_v2/macro-loop/specs/readiness-parallel.macro` with a header comment stating its purpose, its `open`/`checked` selection, the lane `commit` requirement, and the spawn-capable `--agent` requirement. Its body is one `foreach tasks(status=open,checked) as task parallel 4` containing `step custom task_auto_check on_error retry(2) skip bound=30m` followed by `step commit on_error stop bound=30m`. The width is the literal `4` because the parser accepts only a positive integer literal; the header says a copy can change that literal to tune the pool. The preset selects no `ready`, `implemented`, or `audited` task, and carries no implement, audit, finish, review, or push step.
2. **Document it.** Add a `## Specs` row to `harness-plugins/opencode_v2/macro-loop/README.md` naming `readiness-parallel.macro`, its shape, the lane-commit reason, and the spawn-capable agent requirement, including that a primary/writer agent is the intended `--agent` and a built-in `general` or `explore` subagent cannot run the step's helper fan-out. Keep the existing preset rows intact.
3. **Test the shape.** Add `readiness-parallel.macro` to `SPEC_FILES` in `harness-plugins/opencode_v2/macro-loop/test/specs.test.ts` and add a spec test asserting one `foreach` with selector `tasks(status=open,checked)`, `parallel === 4`, and step order `custom` (`skill: task_auto_check`, `on_error: retry(2) skip`) then `commit`, with no implement/audit/finish/review step. Add a `test/cli.test.ts` preview case showing a scratch repo's `open` and `checked` tasks appear and its `ready`/`implemented` tasks do not; the existing `canonical spec dry runs` test then covers parse and no-run-directory for the new file.

**Out of scope:**

- Changing the macro-loop grammar or runtime; `parallel N`, lane worktrees, and commit folding already exist.
- Enforcing the spawn-capable agent choice in the runtime or adding a `task_auto_check_runner` agent; this task documents the requirement and keeps the macro-loop preset as the general home.
- Changing `task_auto_check`'s output contract or helper set.

## Acceptance

- `harness-plugins/opencode_v2/macro-loop/specs/readiness-parallel.macro` exists, parses, and declares one `foreach tasks(status=open,checked) as task parallel 4` with `step custom task_auto_check on_error retry(2) skip bound=30m` followed by `step commit on_error stop bound=30m`; it carries no implement, audit, finish, review, or push step.
- `harness-plugins/opencode_v2/macro-loop/specs/readiness-parallel.macro`'s leading comment states its purpose, its `open`/`checked` selection, the lane `commit` requirement, the spawn-capable `--agent` requirement, and that a copy may change the `parallel 4` literal.
- `harness-plugins/opencode_v2/macro-loop/test/specs.test.ts` lists the new spec in `SPEC_FILES` and its new test passes, asserting the selector, `parallel` width `4`, step order, and step policies.
- `harness-plugins/opencode_v2/macro-loop/test/cli.test.ts` passes, including a preview case where a scratch repo with `open`, `checked`, and `ready`/`implemented` tasks lists the first two and omits the last two, and the `canonical spec dry runs` test validates the new spec with no `.macro-loop` directory created.
- `harness-plugins/opencode_v2/macro-loop/README.md` `## Specs` lists `readiness-parallel.macro`, its readiness-only parallel shape, the lane-commit reason, and the spawn-capable `--agent` requirement.
- `make test-packages PKG=macro-loop` passes, and `bun test` plus `bun run typecheck` in `harness-plugins/opencode_v2/macro-loop` pass.
