---
description: "Keep smart-compacting summary preparation warm-only and make its summary request acceptable to the relay instead of a repeated 413"
scope: harness-plugins/opencode_v2/smart-compacting
created: 2026-12-17T13:53:54Z
updated: 2026-12-18T08:58:20Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Make smart-compacting summary requests warm and accepted

## Goal

Summary preparation stays a warm-session feature: a live warm session above
`triggerSize - prepareMargin` prepares its rolling summary while its context is
warm, and a cold session never starts a fresh summary-generation request. Each
summary-generation request is acceptable to the relay — it is either associated
with the warm session's cursor or stays below the relay's per-turn new-token
bound — so a successful warm turn is not preceded by a `413`. A failed
preparation is not retried unchanged on every following step.

## Context

The installed plugin at `harness-plugins/opencode_v2/smart-compacting/` prepares
a rolling summary in the background on `session.step.ended` once a session's
request estimate reaches `triggerSize - prepareMargin` (default 280,000
tokens). That warm preparation is the plugin's purpose: the archived task
([the smart compaction plugin](smart-compacting_plugin.md)) and
`test/integration.test.ts` expect a warm session to grow past the trigger, have
the summary prepared while warm, and then substitute it on a cold resume without
a failed request.

On the local gateway on 2026-12-17 that warm preparation produced a `413`
immediately before every successful `200`. The `experimental.generate.text`
summary request arrived as a separate request with a body-derived session key
(identical summary bodies produced the same key; a changed body produced a new
key), so the relay held no cursor for it. Its cold-context pre-check therefore
counted the whole summary prompt as new tokens against
`max_new_tokens_per_turn` (350,000) and answered `413` before dispatch. The
summary prompt was large because `formatTranscript` serializes every non-text
message part through `safeJson`, including image payloads, as text; observed
summary prompts estimated 451,642 to 4,081,111 new tokens. The plugin's
`prepareSummary` caught the error and stored no summary, so the next step sent
the identical request again (one `1,437,042`-byte body repeated 17 times from
09:40:49 to 09:49:35).

The relay returned a normal `413` with `code: context_length_exceeded`; the
response delivery was not the defect.

## Approach

- Keep preparation warm-only. Prepare a summary while the session is warm and
  live at or above `triggerSize - prepareMargin`; do not start a fresh
  summary-generation request for a cold session or on a cold resume. On a cold
  resume use a valid held summary or let OpenCode's native overflow recovery
  handle the cold request. Record the `context` hook's cold/warm verdict on the
  cached request (`lastRequestCache`), and have `prepareSummary` skip
  preparation when that recorded request was cold; a request with no recorded
  `lastRequestAt` (a first request after a restart or fork) is cold by the
  existing predicate.
- Make each summary request acceptable to the relay by keeping each generated
  request's new-token estimate below the relay's per-turn bound. The
  `experimental.generate.text` surface carries no session identity
  (`src/index.ts` passes only `prompt` and an optional `model`), so the plugin
  cannot associate a summary request with the warm session's cursor and bounds
  every request instead. Bound the prompt by chunking the transcript or
  building the summary incrementally, and do not charge non-text payloads such
  as images as literal transcript text when a bounded representation is enough.
- Record a failed preparation against the prompt fingerprint and skip repeating
  the same failed request until the transcript or fingerprint changes; clear the
  record on success or change. The existing `test/rolling.test.ts` test "a failed
  preparation logs, stores no summary, sends uncompacted, and retries" pins the
  opposite behavior (a second `generateCalls` entry on the next unchanged
  `session.step.ended`); supersede that test in place so it expects suppression
  on an unchanged prompt and a retry once the transcript changes.
- Update `harness-plugins/opencode_v2/smart-compacting/README.md` to state that
  preparation is warm-only, that a cold resume never initiates a fresh summary
  request, and that every summary request stays acceptable to the relay. Keep
  the existing warm-preparation tests — updating the unit preparation tests
  (`test/rolling.test.ts`, `test/hooks.test.ts`, `test/trigger.test.ts`, `test/options.test.ts`) to
  establish a warm prior request (two `context` calls with a matching
  fingerprint) before `session.step.ended` (`test/integration.test.ts`'s warm
  growth step already does) and rewriting the superseded retry test named above
  to expect suppression on an unchanged prompt plus retry on a changed
  transcript — and add tests for cold-session gating, bounded summary requests
  under the relay rule, and suppression of an unchanged failed request.

**Out of scope:** changing the relay's cursor-less charging rule in
`llm-gateway`; this task makes the plugin's warm summary request acceptable
under the relay contract as it stands. OpenCode core's native compaction service
is unchanged.

## Acceptance

- A warm live session at or above `triggerSize - prepareMargin` still prepares a
  summary on `session.step.ended`, and a later cold resume substitutes that
  prepared summary without a fresh model call, proved by the warm-preparation
  tests (each establishing a prior warm request before `session.step.ended`) and
  the integration test.
- A cold session or cold resume does not start a fresh
  `experimental.generate.text` request, proved by a test that drives a cold
  session at or above `triggerSize - prepareMargin` with no valid held summary
  (including a first request with no recorded prior request) and asserts the
  `experimental.generate.text` call count is zero.
- A summary preparation whose transcript exceeds the relay's per-turn new-token
  bound sends multiple bounded `experimental.generate.text` requests, each with
  a new-token estimate below the bound; a fake provider that applies the relay's
  350,000-new-token rule accepts every summary request and records no `413`.
- A failed summary request is not repeated unchanged on the next
  `session.step.ended`; the next attempt happens only after the transcript or
  fingerprint changes or a successful preparation clears the failure record.
- `README.md` states the warm-only rule and the bounded summary-request
  behavior, and the plugin's `test` and `typecheck` scripts pass under
  `make plugin-test`.
