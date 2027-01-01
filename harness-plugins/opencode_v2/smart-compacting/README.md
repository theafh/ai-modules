# smart-compacting

An OpenCode 2 server plugin that keeps a rolling summary of a session's older
turns and substitutes a compacted request on a cold or new-token trigger before
the gateway would reject it. The compacted request
preserves the system prompt, the pinned instruction entries, and the last
`keepSize` tokens of full turns verbatim; the summary replaces only the middle.

## Options

The defaults are:

```jsonc
{
  "triggerSize": 280000,
  "keepSize": 60000,
  "summarySize": 60000,
  "autoCompact": false,
  "newTokenTriggerSize": 350000,
  "prepareMargin": 40000,
  "coldAfterHours": 4,
  "requestKeyTtlHours": 168,
  "minTailTurns": 2,
  "pinEntries": {
    "guardrail.charter": "CHARTER.md",
    "guardrail.architecture": "ARCHITECTURE.md",
    "guardrail.testing": "TESTING.md",
    "guardrail.security": "SECURITY.md"
  }
}
```

- `triggerSize` is a whole-request token budget over system instructions, tool
  schemas, and messages, with headroom under the gateway's 350,000-token cold
  limit for estimator drift. The default is `280000`, derived from the measured
  gateway gate gap: the largest gap between the raw-body gate (`raw body bytes /
  3.6`) and the last measured assistant `usageTotal` is 67,477 tokens, so
  `350,000 - 67,477 = 282,523`, rounded down to `280000`.
- `keepSize` is the largest full-turn suffix kept verbatim. The tail snaps to a
  user message so a tool call is never split from its result; `minTailTurns` is
  the fewest full turns the tail may hold, and a last turn alone above
  `keepSize` is kept whole with a warning, recorded as the keep-boundary warning
  flag `oversizedLastTurn`. When the would-be substituted request still
  estimates above the gateway's 350,000-token cold limit
  (`GATEWAY_COLD_TOKEN_LIMIT`), the substitution is withheld and the request is
  sent uncompacted; the withheld outcome is named by its `withheld substitution`
  log line and by `lastDecision`.
- `summarySize` is the largest held summary, in estimated tokens at 3.5 bytes
  per token (`estimateText`), defaulting to `60000` to match `keepSize`. The cap
  is checked on the completed summary before it is stored and on a summary read
  back from storage. An over-cap held summary is regenerated in bounded prompts
  from the original messages from the start up to the current keep boundary,
  recording that index as the new `coveredEnd`, rather than dropped or reused;
  if regeneration fails or the regenerated text still exceeds the cap,
  the existing summary stays in place and no over-cap text is stored. An
  over-cap held summary is neither substituted into a request nor returned by
  the `compaction` hook: the substitution is withheld and the request is sent
  uncompacted, and the `compaction` hook sets no result so native compaction
  generates a fresh summary.
- `prepareMargin` starts rolling-summary preparation at
  `triggerSize - prepareMargin` (`240,000` by default), so the summary is ready
  before the trigger. It stays at `40000` because the measured per-turn trailing
  growth is at most 6,382 tokens.
- `coldAfterHours` mirrors the gateway's cache lifetime.
- `requestKeyTtlHours` is the idle window, in hours, after which a session's
  request key is deleted by the setup-time sweep. The default is `168` (7 days),
  matching the repository's seven-day stale-record retention and sitting far
  above `coldAfterHours`. A request key is aged from the later of its
  `lastRequestAt` and `lastRejectionAt`; a key carrying neither timestamp is
  treated as stale. The sweep removes only request keys: a session's summary key
  stays in place so a cold resume still finds a held summary, and
  `session.deleted` remains the path that removes both.
- `autoCompact: true` applies the summary at the trigger regardless of warmth;
  `false` (the default) applies it at the trigger when the request is cold or
  has added at least `newTokenTriggerSize` new tokens since the last request.
- `newTokenTriggerSize` is the number of new tokens a warm request may add at
  once before substitution, defaulting to `350000`. It models the gateway's
  per-turn new-token bound (`max_new_tokens_per_turn = 350_000`), which limits
  an ongoing session to 350,000 new tokens in one request; the new-token delta
  is the trailing-message estimate after the last assistant measurement.
- `pinEntries` maps an instruction entry key to a file path resolved against the
  project directory. The default set is the four guardrail documents shown
  above. Each file that exists and is at most 65,536 UTF-8 bytes (64 KiB) is
  pinned through `session.instructions.entry.put` on the first `context` call
  for the session and appears in the outgoing request's system parts; an entry
  over 65,536 bytes is skipped, with a `[smart-compacting]` warning naming its
  key and byte size. Measured cost of the default set at the repository root at
  implementation time (2027-01-01): `wc -c` reports `CHARTER.md` 6,218 bytes and
  `TESTING.md` 20,465 bytes, with `ARCHITECTURE.md` and `SECURITY.md` absent; the
  sum is 26,683 bytes, estimated `Math.ceil(26683 / 3.5) = 7,624` tokens at 3.5
  bytes/token. The dated 2026-12-17..31 window baseline is 12 of 224 session
  directories carrying guardrail files totalling 1,032,252 bytes (about 28.5k
  tokens per request when a directory carried all four). The bound rests on the
  measured per-file basis: 40 of 43 measured entries are kept, and the 3 over
  64 KiB (2 `ARCHITECTURE.md`, 1 `TESTING.md`) are skipped. Add a `spec` key
  naming the task file the session works on.

**Where options are read.** A source install reads `ctx.options`; a deployed
copy receives no `ctx.options` and reads the dedicated JSON file at
`~/.config/opencode/smart-compacting.json`, or the path in
`OPENCODE_SMART_COMPACTING_CONFIG` when set. The config file overrides the
defaults when `ctx.options` is absent; `ctx.options` overrides the file when
present. `pinEntries` merges over the default guardrail set. The `log` option
(off by default; `{"log": true}` enables per-event logging) gates the
`[smart-compacting]` informational lines, each prefixed with an ISO-8601
timestamp and appended to `~/.local/share/opencode/log/smart-compacting.log`,
or the path in `OPENCODE_SMART_COMPACTING_LOG` when set.

## Cold-trigger rule

The plugin tracks the last request time per session in storage. A request is
cold when the idle time exceeds `coldAfterHours`, or when the model, the initial
instructions, the first message, or the tools schema changed since the last
request. A session
with no recorded last request time — the first request after a restart or a
fork — is treated as cold.

With `autoCompact: false`, a request at or above `triggerSize` is substituted
when it is cold or has added at least `newTokenTriggerSize` new tokens since the
last request; a warm request below that new-token bound is left untouched even
above the trigger. With `autoCompact: true`, any request at or above `triggerSize` is
substituted while a fresh, within-`summarySize` held summary covers the kept
tail. A rejection recorded by the `http.response` hook — a 413, a 4xx
naming the 350,000-token limit, or a context-overflow classification — sets a
force flag that substitutes the next request while a valid, within-`summarySize`
held summary exists, and is cleared only when it substitutes a request.

The `http.response` hook reads a clone of the response body so the caller's
body remains readable, bounded by a short timeout and byte cap so a stalled 4xx
body cannot hang the hook. On `session.deleted`, the plugin removes that
session's persisted summary and request storage alongside its in-memory caches.
The `compaction` hook returns the held summary through
`event.result` while it is valid and within `summarySize`, so OpenCode's own
overflow recovery, a manual `/compact`, and the native threshold compaction all
receive the prepared summary and skip their model call; an over-cap or stale
held summary is not returned, and the hook sets no result and leaves native
compaction to generate a fresh summary.

## Summary preparation and bounded summary requests

`session.step.ended` prepares a summary for a warm recorded request at or above
`triggerSize - prepareMargin`. On a cold request at or above `triggerSize` (the
substitution condition in the `context` hook), when no valid summary covers the
kept tail — no held summary, a stale `coveredEnd`, a prefix mismatch, or a held
summary over `summarySize` — the `context` hook runs one bounded summary refresh
before the request is sent.
Substitution requires `prefixMatches`, `summaryCoversTail`, and a summary within
`summarySize`, so a prefix-mismatched or over-cap held summary is not substituted
when the refresh call rejects
— on that request or on a following warm request — and the request goes
uncompacted. A failed cold-path
refresh records `failedSummaryKey` for its prompt fingerprint exactly as a warm
preparation does, and the `context` hook carries that key forward in its
request-state write so the unchanged retry is suppressed. When no valid summary
covers the kept tail after the cold-path refresh attempt, the request is sent
uncompacted and left to OpenCode's native overflow recovery. A request with no
recorded last request time — the first request after a restart or a fork — is
cold.

Every summary-generation request stays acceptable to the relay's
350,000-new-token per-turn rule, which counts the whole prompt of a
cursor-less `experimental.generate.text` request as new tokens. The plugin
splits a transcript that would exceed its summary request limit into multiple
bounded prompts, each below that limit, and combines their summaries
incrementally. Non-text payloads such as images render as short placeholders
instead of literal bytes in the transcript. A failed preparation is recorded
against its prompt fingerprint and the same request is skipped until the
transcript or fingerprint changes or a later preparation succeeds.

## Native-versus-plugin delta for OpenCode 2.4.2

| Capability | Native (2.4.2) | Plugin |
| --- | --- | --- |
| Trigger | request size against a window percentage or token buffer | configurable request budget plus cache warmth |
| Warm sessions | compact at the threshold even when warm | substitute only on cold resume, changed prefix, or a new-token delta at or above `newTokenTriggerSize` |
| Background preparation | on by default, starts near `threshold - 60k` (~790k on a 1M window) | independent of `auto`; starts at `triggerSize - prepareMargin` (240k by default); persisted in plugin storage |
| Applying the summary | synchronously on overflow, after a rejected request | predictively, before dispatch, on the cold or new-token trigger, with no failed request |
| Head | system prompt and instruction files | plus the spec and guardrails pinned through `session.instructions.entry.put` |
| Emergency summary | may truncate the oldest exchanges | uses the summary built while the history was healthy |
| Tail | `keep.tokens` with the full-turn cut | the same algorithm with an explicit `keepSize` |

Native 2.4.2 background preparation starts near `threshold - 60k` and so never
pre-empts a 350k cold rejection; the plugin's preparation starts at
`triggerSize - prepareMargin` (240k by default) and runs from a
`session.step.ended` subscription, so a long loop that never goes idle still
prepares a summary.

## When it is worth enabling

The plugin's population is long autonomous sessions, not sessions in general.
The measured basis, read from the local OpenCode session store on
2026-11-26T13:39Z: 15,625 gateway sessions, 1,121 gateway root sessions, 39
completed gateway compactions (33 auto, 6 manual) plus 3 failed; 27 of 266 root
sessions with at least 100 assistant messages had compacted, at 10.15%. Of the
39 completed compactions, 16 were cold-resume (8 of the last 13). Ten
`limit 350,000` rejections appeared in the 5.83-day window from
2026-11-20T17:52Z to 2026-11-26T13:42Z: 5 cold-resume, 3 new-session, 2
at-once-add. 61 sessions carried at least 350k measured context, 11 at least
500k, the maximum 675,303. Absolute volume is modest — ten self-healing
rejections a week — so enable it where long sessions compact after a cold
resume, not for short or interactive sessions.

## Operator preconditions

The plugin changes nothing outside its own package apart from appending its
`[smart-compacting]` log lines to `~/.local/share/opencode/log/smart-compacting.log`.
The operator keeps
OpenCode's `compaction.auto` at `true` and leaves its threshold unreachable, so
native background preparation and threshold compaction do not fire before a
350k cold rejection; native overflow recovery stays as the safety net for a
missed prediction. The operator sets `compaction.keep.tokens` to `60000` so the
native fallback and a manual `/compact` retain the same tail the plugin uses.
Never set `compaction.auto: false`: it also disables overflow recovery and
native background preparation, turning a missed prediction into a hard error.

## Development

```bash
cd harness-plugins/opencode_v2/smart-compacting
bun test
bun run typecheck
```
