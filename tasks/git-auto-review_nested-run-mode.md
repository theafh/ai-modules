---
description: "Define what git_auto_review does when its harness cannot spawn auto_gate_git, so a nested run either uses a stated inline mode with a recorded gate-mode or stops instead of improvising a hybrid."
scope: plugins/ai_dev/skills/git_auto_review
created: 2026-12-04T15:22:12Z
updated: 2026-12-04T15:22:12Z
status: open
reported-by: Andreas Hoffmann
---

# Define the nested and inline run mode

## Goal

`git_auto_review` states what a run does when the host cannot spawn `auto_gate_git`, `auto_verifier_git`, and `auto_fixer_git`. The run either enters a stated inline mode, which composes the same gate prompt and returns the same verdict shape from one context and records `gate-mode inline` in its final-state block, or stops under the existing `spawn-failure` class before the first round. No run plays gate, verifier, and fixer silently in one context while reporting as if it spawned them.

## Context

Most runs are nested, and none of them spawned the gate. Across the session store, 106 sessions that invoke `git_auto_review` ran as the built-in `general` subagent with a parent session; of those, zero called the `subagent` tool with `agent: auto_gate_git`, 39 shelled out to `opencode run --agent … --auto`, and 11 loaded the `git_review` skill directly to act as the gate themselves. Corpus-wide the shell workaround appears 1,430 times.

The skill is silent on this. Its `<single_gate>` says the loop "invokes `git_review` through `auto_gate_git` and consumes that agent's structured verdict", and `SKILL.md` contains no occurrence of "inline". Eight machine-composed briefs order the inline floor anyway, with wording such as "if this harness exposes no subagent spawn, run those roles at the inline floor under the same contracts". The record gap follows from the same improvisation: 48 of the 84 rounds that produced a diff carry neither the fixer nor the verifier record.

## Approach

1. **Add a `<nested_mode>` block to `<loop_policy>`.** It states the three modes a run may take: `spawned` when the host offers a spawn surface and the run uses it; `inline` when the host offers none and the run composes the same gate prompt and verdict in its own context; and the refusal, which stops under `<agent_failure_policy>`'s `spawn-failure` class before round 1. It states that a run picks one mode at init and keeps it for every round, and that mixing modes inside one run is the contract violation the run records.
2. **Carry the mode in the report.** Add a `gate-mode <spawned|inline>` field to the `final-state block` in `<relay>`, placed after `cap-source`, and name it in the block's field list. In inline mode the block also records the reason the host offered no spawn surface, as one short clause after the field.
3. **Keep one gate prompt and one verdict shape.** In `<round_driver>`, state that both modes compose the same `auto_gate_git` prompt and consume the same structured verdict, so a later reader cannot tell from the finding blocks which mode produced them, and only the final-state field distinguishes them.
4. **Make the mode observable at init.** In `<orient>`, add the check that resolves the mode: the host exposes a spawn surface, or it does not. A run whose mode is `inline` writes that decision to the relay at init, so a resumed or audited run reads it rather than re-deriving it.
5. **Pin it in the harness.** Add an eval to `tests/git_auto_review/evals/` whose fixture declares no spawn surface through the harness note seam `<inputs>` already describes, and grade that the run completes with `gate-mode inline` in the final-state block, produces the same finding blocks a spawned run would, and writes no `spawn-failure` stop. Add a second arm to an existing eval asserting `gate-mode spawned` on a normal run.

**Out of scope:**

- Changing `auto_gate_git`'s, `auto_verifier_git`'s, or `auto_fixer_git`'s own contracts; both modes consume them as written.
- Building a Claude-side driver that supplies a spawn surface the host lacks.

## Acceptance

1. `rg -n "nested_mode|gate-mode" plugins/ai_dev/skills/git_auto_review/SKILL.md` finds the block and the final-state field, and `rg -n "inline" plugins/ai_dev/skills/git_auto_review/SKILL.md` finds the mode named in `<nested_mode>` and in `<round_driver>`.
2. `bash tests/git_auto_review/script_tests/run.sh` passes with a scenario asserting the `<nested_mode>` block names all three modes and the `final-state block` field list carries `gate-mode`.
3. `python3 tests/git_auto_review/evals/run.py --force inline_gate_mode` runs three times and grades PASS in all three, and `tests/git_auto_review/RUNBOOK.md`'s session measurement log carries that eval's row with this run's date, worker model, run count, and result.
4. The inline eval's `report.txt` carries `gate-mode inline` and no `stop spawn-failure`, and the normal-run arm's report carries `gate-mode spawned`.
