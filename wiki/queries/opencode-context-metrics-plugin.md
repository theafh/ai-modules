---
title: Will a context-metrics or self-compaction plugin make OpenCode faster or better?
created: 2026-12-04
updated: 2026-12-04
type: query
tags: [opencode, plugin, experiment]
sources:
  - raw/notes/opencode-session-latency-2026-12-04.md
  - raw/papers/freehand-bitter-lesson-agent-harnesses.md
confidence: medium
---

# Will a context-metrics or self-compaction plugin make OpenCode faster or better?

## Answer

No, on the measured workload. A plugin that injects token, time, and tool-call
metrics into the model's context, or that lets the model rewrite, prune, or
select its own context, targets a cost that is not the bottleneck and risks
making the dominant cost worse.

## Evidence

A 2026-12-04 read of one workstation's OpenCode session database
([measurement](../raw/notes/opencode-session-latency-2026-12-04.md)) found:

- Time-to-first-token was about 57% of step time and generation about 43%, but
  TTFT was essentially uncorrelated with prompt size (r ≈ 0.08). The wait is
  queue and network latency, not prefill. Shrinking context does not shorten it.
- The token-weighted cache hit rate was about 97.6%. Most input is already served
  from cache, so rewriting history converts cached tokens into new tokens and is
  likely to increase the dominant cost.
- Generation tracked output tokens, and tool execution was about 22% of step plus
  tool time. Neither is addressed by context editing.
- Repeated tool calls were about 2%, so there is no polling loop for a
  self-set timeout to fix.

The paper's design rule points the same way
([Freehand](../raw/papers/freehand-bitter-lesson-agent-harnesses.md)): an
add-on is safe only as a boundary or an optional lever, never as guidance, and a
meter without a lever to act on it is the case the paper does not test. In
OpenCode the model has no lever to prune its own history, so the meter would
signal a pressure the model cannot relieve.

## Rejected designs

- **Meter injected into context.** Cost awareness is irrelevant on a flat-rate
  provider, and there is no pruning lever to act on the context-size signal.
- **Self-compaction / rewrite / selection.** Attacks prefill, which is not the
  bottleneck, and destroys a near-97% cache.
- **Self-set command timeout.** No polling pathology was observed to fix.

## What survives

A **budget cap** — a per-session token, cost, or time ceiling that stops the
session cleanly — is a boundary, so it is safe under the paper's rule. It does
not make the agent faster or better; it prevents runaway sessions. On a flat
rate it is a safety net, not an efficiency win.

## Caveats

The measurement is one workstation, one provider, and one workload; the
correlations could differ elsewhere. The cache figure is a moving measurement,
not a stable property. The conclusion is robust in direction (prefill is not the
dominant cost on this workload) but the exact shares are not portable.

## Related

- [Harness presets and model agency](../concepts/harness-presets-and-model-agency.md)
  — the boundary-versus-lever rule this answer applies.
- [SST OpenCode](../entities/sst-opencode.md) — the hook and session surfaces a
  plugin would build on.
- [Measure OpenCode session latency from its database](../procedures/measure-opencode-session-latency.md)
  — how to reproduce the measurement.
