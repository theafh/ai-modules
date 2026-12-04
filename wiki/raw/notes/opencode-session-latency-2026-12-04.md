---
ingested: 2026-12-04
sha256: 228989fe94d87f040ae372e707631def641ef5edf21fe17ea7ac0af55184063d
---

# OpenCode session latency measurement, 2026-12-04

Local file on the author's workstation; the relevant content is excerpted below.
The measurement is a read-only extraction from an existing OpenCode session
database; no new logging was added and no prompt or tool content was printed.

## What the database already records

OpenCode persists each session in a SQLite database at the harness data root
(`opencode.db`). Three tables carry the measurement:

- `session_v2` — one row per session with cumulative `tokens_input`,
  `tokens_output`, `tokens_reasoning`, `tokens_cache_read`,
  `tokens_cache_write`, `cost`, `time_created`, and `time_updated`.
- `session_message` — one row per message; an assistant row's `data` JSON holds
  `time {created, firstToken, completed}` and
  `tokens {input, output, reasoning, cache {read, write}}`.
- `session_part` — one row per message part, including `type='tool'` with row
  `time_created` and `time_updated`, and the tool name and input in `data`.

`firstToken − created` is time-to-first-token (queue plus prefill); `completed −
firstToken` is generation. `session_part.time_updated − time_created` is tool
execution time.

## Measurement of one workstation, 2026-12-04

Window: the 120 days before the read, sessions with more than 50,000 prompt
tokens, top-level sessions only (subagent children excluded to avoid double
counting). This is a one-time observation, not a stable property.

- Token-weighted cache hit rate over all sessions in the window: **97.6%**
  (mean of per-session rates: 92.6%, which small sessions drag down).
- Total prompt tokens in the sampled window: 242.1M, of which 3.6M new and
  238.5M cached.
- Step time split, 19 sessions / 1,554 steps / 1,689 tool calls: time-to-first-
  token **57.2%**, generation **42.8%**. Tool execution was 22.3% of step plus
  tool time.
- Per-step medians: TTFT 4.80 s, generation 2.30 s. Per-step p90: TTFT 26.78 s,
  generation 14.26 s.
- Correlation of TTFT with prompt tokens: **+0.076** (prompt size explains under
  1% of TTFT variance). Correlation of generation with decode tokens: +0.236.
- Repeated tool calls (identical name and input): 2.0%.

## Reading

TTFT is the dominant share of step time but is essentially uncorrelated with
prompt size, so it is dominated by queue and network latency rather than
prefill. Generation tracks output tokens. A near-97% cache hit means most of the
input is already served from cache, so rewriting or compacting history would
convert cached tokens into new tokens and is likely to increase the dominant
cost. The practical conclusion is that context size is not the bottleneck on
this workload, and that latency work belongs at the queue and at output length,
not at history rewriting.

## Aggregation pitfall

Reporting the mean of per-session cache rates (92.6%) understates the
token-weighted rate (97.6%) because many short sessions carry an uncached first
request. The token-weighted rate is the one that matches a provider dashboard's
cache-hit figure and the one that answers "what share of input was cached."
