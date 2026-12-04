---
source_url: https://arxiv.org/abs/2612.02442
ingested: 2026-12-04
sha256: 0ef569aa99659dd00c1ac133d1444caa0782f1064a1e08abfa886dcbf5c4d550
---

# Freehand: The Bitter Lesson Comes to Agent Harnesses

Paper by Zezi Zeng, Yuke Zhao, Muzhao Tian, Yifan Yang, Qi Dai, Bei Liu, Kai Qiu,
Bohan Zhuang, Jihua Zhu, and Chong Luo (Xi'an Jiaotong University, Zhejiang
University, Fudan University, Microsoft Research). arXiv 2612.02442v1 [cs.AI],
1 December 2026.

## Thesis

Mainstream agent harnesses fix three decisions before the model sees the task:
how to approach it (strategy, A1), how to act and how long to wait (execution,
A2), and what to remember (memory, A3). The paper argues those presets are a
crutch for weaker models and a cage for frontier models, and that returning the
three decisions to the model makes agents better, cheaper, and faster at once.

## Freehand's design

One rule: give the model a shell, its own memory, and a meter, and let it decide
everything else.

- A single `bash(command, timeout_s?)` tool the model sets the duration of,
  instead of a fixed tool suite and fixed command timeout.
- The active conversation as an editable `transcript.json` in the provider's
  native message format, so the model prunes, condenses, or reorganizes history
  itself; the harness adopts the edit on the next turn and reverts a malformed
  one with error feedback.
- A one-line per-turn status footer reporting context size, cumulative tokens
  and cost, and elapsed time, with no instruction about what to do with it.
- A ~200-word descriptive system prompt with no workflow rules.

## Evidence reported

- Across 11 frontier model–benchmark settings, Freehand outscores each model's
  first-party harness by 5.1 points on average at 49% lower cost, and is fastest
  on average. On the ten GPT-6-astra / Claude Opus 5.5 settings it scores 63.2%
  against 58.4% for first-party harnesses and 56.8% for OpenCode, at $3.23 per
  task against $6.70 and $5.16.
- The crutch-to-cage reversal: on three lower-tier models the first-party
  harness wins by 5.1–6.7 points; on three frontier models the order reverses
  (Freehand +2.5 to +7.6 points).
- Controlled ablations on Terminal-Bench 4 and Agents' Last Exam with GPT-6-astra:
  restoring Codex's prompt and specialized tools while keeping Freehand's loop
  drops accuracy by 2.5–3.8 points at 54–68% higher cost. Replacing model-side
  context self-management with 90% auto-compaction leaves accuracy statistically
  unchanged (ALE 67.7 vs 67.5, p=0.82; TB4 56.8 vs 57.1, p=1.00) while raising
  cost 19% (ALE) and 7% (TB4). The self-management ablation removes the
  transcript paragraph and the status footer together, so the meter's standalone
  effect is not isolated.
- Trajectory analysis attributes the speed and cost gains mainly to fewer turns,
  no polling, and direct script execution rather than to context management:
  e.g. a fixed 30-second timeout turned one wait into 334 polling calls, and
  Claude Code injected 38–199 runtime reminders per task.

## Verbatim excerpts

```text
We introduce Freehand, a general-purpose harness built on one rule: give the
model a shell, its own memory, and a meter—and let it decide everything else.
```

```text
A meter instead of rules: after every turn the harness reports context size,
tokens, cost, and elapsed time, telling the model where it stands but never what
to do about it.
```

```text
What stays with the host are the boundaries around them: permissions,
sandboxing, and total budgets limit what an agent may do, not how it should
solve the task.
```

```text
Handing back a decision works only if the model also receives the lever for it.
```

## Scope and caveats

The evidence is the authors' own benchmark suite and their own harness
implementation. The meter is bundled with transcript editing in the only
ablation that touches it. The crutch-to-cage result is model-tier dependent, so
a preset that hurts a frontier model can still help a weaker one.
