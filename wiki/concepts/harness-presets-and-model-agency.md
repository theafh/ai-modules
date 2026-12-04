---
title: Harness presets and model agency
created: 2026-12-04
updated: 2026-12-04
type: concept
tags: [experiment, system-prompt]
sources: [raw/papers/freehand-bitter-lesson-agent-harnesses.md]
confidence: medium
---

# Harness presets and model agency

An agent harness can decide part of the work before the model sees the task: how
to approach it, which tools to act through and how long to wait, and what to keep
in context. This page records the argument, and the evidence, that on frontier
models those decisions are better returned to the model — and the design rule
that follows for anything added to a harness.

## The three fixed decisions

The Freehand paper frames every turn of an agent loop as resolving three
questions ([Freehand](../raw/papers/freehand-bitter-lesson-agent-harnesses.md)):

- **Strategy (A1):** what to do next. Mainstream harnesses answer it with
  prescriptive system prompts and recurring runtime reminders.
- **Execution (A2):** how to act and how long to wait. They answer it with a
  fixed tool suite and fixed command timeouts.
- **Memory (A3):** what to carry into the next turn. They answer it with
  threshold-triggered auto-compaction.

Each is a decision fixed before the task, so it can prevent an error the model
would have made and also override a better decision the task's own evidence
would have produced.

## Crutch that becomes a cage

The paper's central claim is that the balance flips with model capability: a
preset pays while the errors it prevents outweigh the correct adjustments it
blocks, and on frontier models the second term dominates. It reports the
reversal directly — first-party harnesses beat Freehand on three lower-tier
models by 5.1–6.7 points, and lose to it on three frontier models by 2.5–7.6
points. Controlled ablations point the same way: restoring Codex's prompt and
toolset inside an otherwise free loop dropped accuracy by 2.5–3.8 points at
54–68% higher cost.

## Shell, memory, and a meter

Freehand's answer is to give the model a general execution primitive and the
levers for the decisions, then add no rules. A single `bash` tool whose timeout
the model sets; the conversation as an editable transcript the model can prune
or reorganize; and a one-line per-turn footer reporting context size, tokens,
cost, and elapsed time. The meter is deliberately non-prescriptive: it tells the
model where it stands and never what to do about it.

The memory lever is the weakest-supported part of the result. The only ablation
that touches it removes the transcript paragraph and the status footer together
and replaces both with 90% auto-compaction; accuracy is statistically unchanged
and cost rises 7–19%. The meter's standalone effect is therefore unmeasured.

## The design rule for harness add-ons

The paper's boundary statement is the useful filter for anything added to a
harness: permissions, sandboxing, and total budgets are boundaries that limit
what the agent may do; they are not decisions about how it should solve the
task. A boundary can be added safely because it cannot become a cage. An
**optional lever** — a capability the model may choose to use, such as a
self-set timeout or an editable transcript — is likewise safe. Anything that
tells the model when or how to act is a preset, and is the thing the paper
indicts.

This is the rule that decides plugin questions: an add-on should be a boundary
or a lever, never guidance.

## Open questions

- **Model-tier dependence.** The crutch-to-cage result is explicitly about
  frontier models. A preset that hurts a frontier model can still help a weaker
  one, so the rule is a default for frontier deployments, not a universal law.
- **This repository's own prescriptive prose.** The repository's skills are
  deliberately prescriptive. The paper's claim is about harness-level presets
  (system prompt, tool suite, compaction), not about task-scoped skill prose, so
  it does not directly indict a skill body — but the distinction is worth keeping
  explicit rather than assuming it.
- **The meter in isolation.** No reported arm tests a meter without the memory
  lever, so a harness that adds only the meter is extrapolating.

## Related concepts

- [Agent-delegated automation](agent-delegated-automation.md) — the repository's
  own orchestration pattern, which is prescriptive by design and therefore the
  nearest internal test of the crutch-to-cage claim.
- [Instruction-defect classes](instruction-defect-classes.md) — when an
  instruction fails at runtime rather than helping, the mechanism-side view of
  the same cost.
- [SST OpenCode](../entities/sst-opencode.md) — the harness this repository ships
  plugins for, and the place the preset question becomes concrete.
- [Request concurrency queue](request-concurrency-queue.md) — an example of a
  boundary-shaped add-on: it gates admission without deciding how to work.
