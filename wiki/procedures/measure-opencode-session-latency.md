---
title: Measure OpenCode session latency from its database
created: 2026-12-04
updated: 2026-12-04
type: procedure
tags: [opencode, experiment]
sources: [raw/notes/opencode-session-latency-2026-12-04.md]
confidence: medium
---

# Measure OpenCode session latency from its database

OpenCode already records per-step tokens and timing, so a latency question can
be answered from the existing session database without adding a logging plugin.

## When this applies

You are deciding whether to change context handling, tool use, or queue
settings, and you need to know where wall-clock time actually goes before
building anything.

## The rule

1. Open the harness database read-only: `sqlite3 -readonly
   ~/.local/share/opencode/opencode.db`. Never write to it.
2. Read session totals from `session_v2`: `tokens_input`, `tokens_output`,
   `tokens_reasoning`, `tokens_cache_read`, `tokens_cache_write`, `cost`,
   `time_created`, `time_updated`.
3. Read per-step timing and tokens from each assistant row's `data` JSON in
   `session_message`: `time {created, firstToken, completed}` and
   `tokens {input, output, reasoning, cache {read, write}}`.
4. Read tool calls from `session_part` where `type='tool'`, using row
   `time_created` and `time_updated` for execution time and `data` for the tool
   name and input.
5. Compute `ttft = firstToken − created` (queue plus prefill) and
   `gen = completed − firstToken` (generation). Compute tool time as
   `time_updated − time_created`.
6. Report the token-weighted cache hit rate
   `cache_read / (cache_read + input)` over all sessions, not the mean of
   per-session rates.
7. Attribute the shares and stop: if TTFT dominates and is uncorrelated with
   prompt size, the cost is queue and network, not context; if generation
   dominates, the cost is output length; if tool time dominates, the cost is
   execution.

## Pitfalls

- **Token-weighted versus per-session.** The mean of per-session cache rates is
  pulled down by short sessions whose first request is uncached. The
  token-weighted rate is the one that matches a provider dashboard and answers
  "what share of input was cached."
- **TTFT is not prefill.** It bundles queue wait, network, prefill, and the first
  token. A near-zero correlation with prompt size says prefill is not dominant,
  but it does not separate queue from network.
- **Cache breakage.** A high cache-hit rate means rewriting history converts
  cached tokens into new tokens. Do not treat context reduction as free.
- **Child sessions.** Subagent sessions are separate `session_v2` rows. Exclude
  them from a per-session timing sample to avoid double counting, or count their
  work through the parent's `subagent` tool time.
- **Moving numbers.** These are one-time measurements. Record the date and do
  not harden them into a permanent property.

## See Also

- [Will a context-metrics or self-compaction plugin make OpenCode faster or better?](../queries/opencode-context-metrics-plugin.md)
- [Harness presets and model agency](../concepts/harness-presets-and-model-agency.md)
- [SST OpenCode](../entities/sst-opencode.md)
