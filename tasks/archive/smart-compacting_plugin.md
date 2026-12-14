---
description: "Medium-priority OpenCode V2 plugin that keeps a rolling summary and substitutes a compacted request only when the gateway's cold-context limit would force compaction."
scope: harness-plugins/opencode_v2
created: 2026-11-11T19:24:51Z
updated: 2026-12-14T20:29:43Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Smart compaction plugin for OpenCode V2 (medium priority)

## Goal

**Priority: medium.** The 2026-11-11 measurement that justified `low` no longer holds: cold-resume compaction is now routine, so this is scheduled ahead of the next long-session cycle rather than deferred until one.

Deliver an OpenCode V2 server plugin at `harness-plugins/opencode_v2/smart-compacting/` that keeps a rolling summary of a session's older turns and substitutes a compacted request only when the configured gateway would otherwise reject the request as cold context. The compacted request preserves the system prompt, the pinned instruction entries, and the last `keepSize` tokens of full turns verbatim; the summary replaces only the middle. With `autoCompact: false` (the default) a warm session is left untouched even above the trigger, and the prepared summary is applied only when the session has been idle longer than the gateway's cache lifetime or the request prefix changed. With `autoCompact: true` the plugin applies it at the trigger regardless of warmth. A fallback hands the prepared summary to OpenCode's own overflow recovery and records a rejected request to tighten the next prediction.

### Measured basis (2026-11-26T13:39Z, read-only query of the local OpenCode session store)

The 2026-11-11 baseline was accurate and still reproduces: at a 2026-11-12T00:00Z cut the store holds 7,006 gateway-model sessions, 632 gateway root sessions, exactly 9 completed gateway compactions, and 8 of 82 root sessions with at least 100 assistant messages. What has changed is the volume and the mix:

| Measure | 2026-11-11 | 2026-11-26 |
| --- | --- | --- |
| Completed compactions (gateway models) | 9 | 39 (33 auto, 6 manual), plus 3 failed |
| Gateway sessions | 6,789 | 15,625 |
| Share of gateway sessions | 0.13% | 0.25% |
| Gateway root sessions | 643 | 1,121 |
| Share of gateway root sessions | 1.24% | 2.50% |
| Root sessions with ≥100 assistant messages | 79 | 266 |
| …of which compacted | 8 (10.13%) | 27 (10.15%) |
| Compactions per compacted session | exactly 1 | 1–3; 39 compactions across 36 compacted sessions |

Two facts carry the priority change:

- **The measured metric never measured the target condition.** Classifying the same rows by `context ≥ 350k` and `idle gap ≥ 4h`, 4 of the 9 compactions in the 2026-11-11 baseline were already cold-resume. Today 16 of 39 completed compactions are, including 8 of the last 13; 23 of 42 rows follow a user or system message with no assistant response between, which is the rejection-then-overflow-recovery path.
- **The gateway rejects for cold context roughly daily.** Ten `limit 350,000` rejections appear in the log's 5.83-day window (2026-11-20T17:52Z to 2026-11-26T13:42Z): 5 cold-resume, 3 new-session, 2 at-once-add. 61 sessions have carried at least 350k measured context, 11 at least 500k, the maximum 675,303.

Every compacted session is a root autonomous implement/audit/commit loop of 246–1,163 assistant messages; compaction does not occur in short or interactive sessions. The plugin's population is therefore long sessions, not sessions in general, and in that population the cold-resume trigger is the dominant compaction cause. Absolute volume stays modest — ten self-healing rejections a week — which is why this is medium and not high.

## Context

### The gateway rule the plugin targets

The configured SeibertGPT gateway enforces cold-context limits that are independent of the model's advertised 1M window. Three rejections are confirmed verbatim by the gateway's own response text:

- a new session may not start with more than 350,000 tokens in its first request;
- a session paused more than 4 hours may not resume with more than 350,000 tokens;
- an ongoing session may not add more than 350,000 new tokens at once.

A session that grows gradually may exceed 350,000 tokens in total while its cache stays warm. The plan window (350k, 500k, or 1M) is a separate cap and is not observable from this machine. The gateway also enforces a burst budget; its own `Burst Protection` text states **500,000 new tokens at once and 500,000 per minute**, which supersedes the 400,000/400,000 figure recorded in the earlier admission-control design.

The gateway answers with prose, not with a documented code: `cold_request_too_large` appears in no captured response and in no `@opencode` package, and the 413/400 statuses were never observed. OpenCode classifies the rejection as a context overflow — `context_length_exceeded` is one of the codes its classifier accepts (the `context_length_exceeded` case in `@opencode/ai/dist/provider-error.js`) — and its own log line, `provider rejected the request as too long; compacting`, is written at the first message of the step *after* the compaction, so the log classifies a trigger but does not time it. The plugin therefore targets the cold and context-overflow rejections by status and classification, and treats a burst rejection as a wait, not a compaction trigger.

### What the native compaction already provides (OpenCode 2.4.2)

The sessions that compact are run by the 2.4.2 service, not by the 2.2.5 CLI: session rows record client versions 2.3.0, 2.3.2, 2.4.1 and 2.4.2, and the newest compactions land seconds after a 2.4.2 `serve --service` start. 2.4.2's compaction service starts from `{ auto: true, keep: 15000, background: true }` and implements:

- a threshold of `usable - buffer`, where `usable` is `min(input, context)` and the buffer is the larger of 15% of `usable` and 16k tokens;
- a keep boundary that walks backward until adding the next message would exceed `keep`, then snaps to the last user message at or before that index, so full turns are never split, and never yields an empty tail;
- a background preparation that requires `auto` and `background`, starts at `threshold - min(60000, (threshold - lastMeasured) / 2)`, reads the prompt side only (`input + cache.read + cache.write`), and invalidates when the tail since its checkpoint exceeds `min(max(2 * keep, 30000), 25% of the cap)`;
- an overflow recovery that runs before the retry path, calls the compaction service, and retries the request; the `retry` hook is skipped for context-overflow errors because the code guards it with the context-overflow predicate;
- an overflow cap of `min(cap, estimate * 0.85)`, with factors 0.85, 0.7, 0.5, and 0.35 on repeated too-large rejections, and truncation levels that may drop the oldest exchanges when the transcript still does not fit.

2.2.5 differs in two places that matter to the delta: it starts from `precompute: false` and gates its background preparation on `auto && precompute`, 85% of the threshold, and a 64k last response. The constants the plugin reuses — `keep: 15000`, the 15%/16k buffer, and the 0.85/0.7/0.5/0.35 ladder — are identical in both versions. The plugin reuses the keep-boundary algorithm and the threshold arithmetic rather than inventing new ones. Its own contribution is the trigger dimension the native service does not model: cache warmth.

### What this plugin adds over the native solution

| Capability | Native (2.4.2) | Plugin |
| --- | --- | --- |
| Trigger | request size against a window percentage or token buffer | configurable request budget over system + tools + messages, plus cache warmth |
| Warm sessions | compact at the threshold even when the cache is warm | leave a warm session untouched; substitute only on cold resume or a changed prefix |
| Background preparation | on by default, but starts near `threshold - 60k` (~790k on a 1M window), so it never pre-empts a 350k cold rejection | independent of `auto`; starts at `triggerSize - prepareMargin` (280k by default); persisted in plugin storage |
| Applying the summary | synchronously on overflow, after a rejected request | predictively, before dispatch, with no failed request |
| Head | system prompt and instruction files | plus the spec and guardrails pinned through `session.instructions.entry.put` |
| Emergency summary | may truncate the oldest exchanges | uses the summary built while the history was healthy |
| Tail | `keep.tokens` with the full-turn cut | the same algorithm with an explicit `keepSize` |

The native background preparation is the one native feature that has changed since the task was written, and it still does not reach the cold limit: with a 1M window and a ~400k measured request it starts near 790k, roughly 440k above the point at which the gateway refuses a cold resume. Post-compaction context in the observed rows lands at 79k–113k, so a native compaction leaves a resumed request far under the limit; the cost the plugin removes is the rejected request and the discarded middle, not the tail.

### Related artifacts

The [request-concurrency-queue source](../../harness-plugins/opencode_v2/request-concurrency-queue/src/index.ts) is the layout, storage, and test precedent this package follows. The [retry slot release](rcq_retry-slot-release.md) task documents the `http.request` and `retry` hook fields and the `@opencode/plugin` 2.2.5 types the fallback was first written against. The [plugin hook documentation](https://opencode.ai/docs/build/plugins/server) defines the hook contract this design relies on, including that a hook's changes affect only the outgoing model call. The repo's [Harness plugin packages](../../TESTING.md) gate is `make plugin-test`. The [macro-loop core runtime](macro-loop_core-runtime.md) starts a fresh child session per step, so a macro run reaches a clean context at each step instead of growing one session toward a cold resume; this plugin still covers an in-session loop that does compact, and the runtime's fresh-session policy is the complement to this plugin's compaction repair.

## Approach

### Package and configuration

Create a Bun package under `harness-plugins/opencode_v2/smart-compacting/` with a root entry file `index.ts` that default-exports `./src/index.js`, `src/` for the hook wiring and the domain modules, `test/`, `README.md`, and `tsconfig.json`, following the sibling plugin's layout. `test/` carries its own copy of the sibling's `makeContext` helper and push-driven event stream from `request-concurrency-queue/test/plugin.test.ts`, extended with the domains the plugin calls and the sibling's fake omits. Copy it rather than import it: that helper is declared `function makeContext(...)` with no `export` and used only inside the sibling's own test file, and `request-concurrency-queue/package.json` exports only `"."` and `"./gui-experimental"`, so no import path reaches it; the sibling's test file stays untouched. The `package.json` carries `name` equal to the directory name, `version: 1.0.0`, `"type": "module"`, `"exports": { ".": "./index.ts" }`, a `files` array, `scripts.test: "bun test"`, `scripts.typecheck: "tsc --noEmit"`, and `dependencies["@opencode/plugin"]: "2.4.2"`; `tsconfig.json` sets `strict`, `noEmit`, `moduleResolution: "Bundler"`, `types: ["bun"]`, and includes `src`, `test`, and `index.ts`.

Register it the way every sibling package is registered: add `smart-compacting` to the workspace `harness-plugins/opencode_v2/package.json`'s `workspaces`, `scripts.test`, and `scripts.typecheck`, which is what `make plugin-test` runs; add its row, linking the package's own `README.md`, to the `## Plugins` table in `harness-plugins/opencode_v2/README.md`; and refresh `harness-plugins/opencode_v2/bun.lock` with a plain `bun install` in that directory, because `make plugin-test` installs with `--frozen-lockfile` and fails on a workspace the lockfile does not yet carry.

Read options from `ctx.options` with these defaults, and read them from a dedicated config file for a deployed copy, which receives no `ctx.options`; the README states that precedence:

```jsonc
{
  "triggerSize": 320000,
  "keepSize": 60000,
  "autoCompact": false,
  "prepareMargin": 40000,
  "coldAfterHours": 4,
  "minTailTurns": 2,
  "pinEntries": {
    "guardrail:charter": "CHARTER.md",
    "guardrail:architecture": "ARCHITECTURE.md",
    "guardrail:testing": "TESTING.md",
    "guardrail:security": "SECURITY.md"
  }
}
```

`triggerSize` is a request budget, not a message budget: it is compared against the estimate of the whole request, including system instructions and tool schemas. The 320k default leaves headroom under the gateway's 350k cold limit for estimator drift, which the data shows is real: the gateway counted 28k–86k more tokens than the last measured response in the observed rejections, and one session measured at 338k was refused. `keepSize` is the largest full-turn suffix kept verbatim. `prepareMargin` starts the rolling summary early enough to have it ready before the trigger. `coldAfterHours` mirrors the gateway's cache lifetime. `minTailTurns` is the fewest full turns the kept tail may hold, so a `keepSize` that would cut the tail down to a single short exchange is widened to that many turns instead.

### Estimator

Compute the request size the way the native service does: take the measured token count from the last assistant message (`input + cache.read + cache.write + output + reasoning`), add a character-based estimate of every message after it, and add the estimated size of `event.system` and `event.tools`. Read the measured value through `ctx.session.context`, because the `context` hook carries no usage field. Align the two lists from the end: count the messages after the last assistant message in the `ctx.session.context` list and estimate that many trailing `event.messages`, because both lists end at the same message while their IDs do not join — `SessionMessage.Info.id` is required, and `@opencode/ai` `Message.id` is `Schema.optional<Schema.String>`. Estimate at 3.5 UTF-8 bytes per token, as `Math.ceil(Buffer.byteLength(text, "utf8") / 3.5)`, carried in the package's own estimator module beside `BYTES_PER_TOKEN = 3.5` rather than imported: `request-concurrency-queue` exports only `.` and `./gui-experimental`, so the constant is copied with the sibling's formula in `src/budget.ts` (`BYTES_PER_TOKEN = 3.5`, `estimateTokens`), and both plugins then size the same request the same way. Over-estimate rather than under-estimate; 3.5 sits below the usual 4 bytes and `triggerSize` carries the remaining safety margin.

### Keep boundary

Walk backward from the last message, accumulating the estimated tokens of each full turn, and stop before adding the next turn would exceed `keepSize`. Snap the cut backward to the last user message at or before that index, so the kept suffix starts a full turn and no tool call is split from its result. The result is the largest full-turn suffix whose size is at most `keepSize`. Two cases are the only ones that may exceed it: widen the cut to `minTailTurns` turns when snapping back would otherwise leave fewer, and keep a last turn that alone exceeds `keepSize` whole while recording a warning, because the alternative is an invalid request. This is the native keep boundary's shape: it snaps to the last user message at or before the index and never yields an empty tail.

### Rolling summary

Maintain one held summary per session in `ctx.storage`, keyed by the session ID, and record the covered range, the model reference, a hash of the initial instructions, the first message ID, and the tail length at preparation time.

- Start preparation when the estimate reaches `triggerSize - prepareMargin`, driven by a `session.step.ended` subscription through `ctx.event.subscribe({ types: ["session.step.ended"] })`: each completed step end is the point at which the turn's response has been delivered, so summarization never sits on the critical path. The subscription fires after every completed step whether or not the session goes idle, so a long autonomous loop that never idles still prepares a summary. Do not use `ctx.session.hook("experimental.idle", ...)` for preparation: it does not run after interruption, failure, or control-only work, so it would leave the plugin's own long-loop population without a summary. Create that subscription with its own `AbortController` — `const controller = new AbortController()`, then `ctx.event.subscribe({ types: ["session.step.ended"], signal: controller.signal })` — drain it in a detached task instead of awaiting it in `setup`, and abort it in the cleanup `setup` returns (`return async () => { controller.abort(); await drain.catch(() => {}) }`), the lifecycle the sibling `request-concurrency-queue` follows. Without the abort a reloaded instance runs a second loop over the same sessions and double-prepares and double-writes summaries in `ctx.storage`.
- Summarize everything before the keep boundary, using `ctx.experimental.generate.text`, which generates with a selected model "without creating a session, invoking tools, or adding to session history", so the summary request cannot pollute the transcript or trigger the session's own hooks. Prefer the session's model; let a `compaction` agent's configured model override it when one is present. `ctx.agent.get` takes `{ agentID }` and resolves to `{ location, data }`, so read it as `const agent = await ctx.agent.get({ agentID: "compaction" }).catch(() => undefined)` and take `agent?.data.model`, passing it as the summarizer's model. When the agent is absent or carries no `model`, fall back to the session's model. Put the summarization instruction after the transcript, so the prompt stays a true prefix of the conversation and the warm prompt cache serves it; an instruction at the front changes the prefix and turns a cached read into a full-price request.
- When new messages push the boundary forward, summarize only the delta and extend the held summary. Re-summarize from scratch when the model, the initial instructions, or the first message changed, because the prefix is no longer the one the summary covers.
- Extend the summary from the stored original messages, never from the previous summary text: one level of compression applied to originals, so the held summary cannot become a summary of a summary.
- Invalidate the held summary when the tail since its covered range exceeds `keepSize`, so the summary never leaves an uncovered gap.
- When the trigger holds and no valid summary covers the kept tail, send the request uncompacted and leave `event.messages` untouched: the invalidation rule above and a failed preparation both leave the summary absent, and substituting a summary with an uncovered gap would drop messages that cannot be recovered. A `ctx.experimental.generate.text` call that rejects is caught and logged, stores no partial summary, and is retried at the next `session.step.ended` rather than on the critical path. This is the asymmetry the cold trigger already accepts: one uncompacted request costs at most one rejection that the native overflow recovery absorbs, while a gap-bearing substitution loses history.
- Persist the held summary so a restart does not lose it; the native background preparation is memory-only.

### Applying the summary

In the `context` hook, when the substitution condition stated once in `### Cold trigger and fallback` fires, replace `event.messages` with the kept tail. This is a per-request view, not a rewrite of history: OpenCode's documented hook contract is that "changes affect only the outgoing model call, not persisted history or configuration", so the session keeps every original message and the substitution can be applied to one request and not the next. Append the summary to `event.system` as a `SystemPart` of type `text` rather than splicing a message into the transcript: the system part avoids role-alternation and tool-pairing constraints, and the native system prompt is already outside the summarized region. Pin the spec and guardrails with `ctx.session.instructions.entry.put`, which takes `{ sessionID, key, value }`, so they survive every substitution. The pinned set comes from the `pinEntries` option, a map from entry key to a file path resolved against `ctx.location.directory`: its default pins each guardrail document that exists there — `CHARTER.md`, `ARCHITECTURE.md`, `TESTING.md`, and `SECURITY.md` — under the keys `guardrail:charter`, `guardrail:architecture`, `guardrail:testing`, and `guardrail:security`, and a user adds a `spec` key naming the task file the session works on. Write each entry on the first `context` call for the session, the first point where a `sessionID` is available.

Register the substitution on `context` only. `context`, `compaction`, `generate`, and `title` are separate hooks for separate request kinds, and `context` alone covers the agent loop including tool-driven continuations; a plugin that also rewrote `compaction` or `title` requests would compact a compaction.

### Cold trigger and fallback

Track the last request time per session in storage. Treat the request as cold when the idle time exceeds `coldAfterHours`, or when the model, the initial instructions, or the first message changed since the last request. Treat a session with no recorded last request time — the first request after a restart or a fork — as cold, the conservative reading under the same asymmetry: one unnecessary substitution costs a cache miss, while a missed cold request costs a rejection. With `autoCompact: false`, substitute only when the request is both cold and over `triggerSize`; leave a warm request alone even above the trigger. With `autoCompact: true`, substitute whenever the request exceeds `triggerSize`. A set force flag overrides both conditions for exactly one request: the session's next request is substituted when a valid held summary exists, whatever its size and whether or not it is cold, and the flag is cleared after that request is dispatched.

Coldness is inferred, not observed: the plugin cannot see the gateway's cache, so it reads idle time and prefix identity. The two error modes are asymmetric and both are acceptable — an early substitution costs one unnecessary cache miss on an otherwise warm request, and a late one costs one rejected request that the native overflow recovery absorbs. The second is why the fallback below exists.

Because the native overflow path bypasses the `retry` hook, the plugin cannot wait for the rejection. It predicts instead. Register `http.response` to record a rejection by its status — a 413, or a 4xx whose body names the 350,000 limit — or by OpenCode's context-overflow classification, reading any body from `event.response.clone()` and leaving `event.response` untouched so the original stays readable for the caller, and set a force flag for the next request. The hook contract makes a response body a one-shot stream, so an uncloned read would empty the response that OpenCode's overflow recovery and the sibling `request-concurrency-queue` `http.response` hook — which also reads and re-wraps the body on the same runtime — then receive. Do not match on `cold_request_too_large`: no captured response carries it. Register the `compaction` hook to return the held summary through `event.result` for every compaction request while a valid held summary exists, because `SessionCompaction` carries no reason, trigger, or request kind to tell an overflow-recovery compaction from a manual `/compact` or the native threshold compaction. A held summary is valid under the same freshness predicate the rolling summary already enforces: it has not been invalidated by a tail beyond `keepSize`, and its recorded model, initial instructions, and first message still match the request. When no valid summary exists the hook sets no `result`, so the native compaction generates its own fresh summary and a manual `/compact` over a diverged history is never served a stale one. The hook returns a result and never rewrites `event.messages`. That gives the first missed prediction a better summary than the native emergency path, and every later request the predictive path.

### Keep the native mechanisms out of the way

The plugin changes nothing outside its own package; the native compaction settings below are an operator precondition the package `README.md` documents, and neither value lives in this repository. The operator leaves OpenCode's `compaction.auto` at `true` and keeps its threshold unreachable: the model's declared 1M window with the default buffer yields roughly 850k, and the native background preparation then starts near 790k, so neither fires before a 350k cold rejection. The native overflow recovery remains as the safety net for a missed prediction. The operator never sets `auto: false`: it also disables the overflow recovery and the native background preparation, so a missed prediction becomes a hard error. The operator sets `compaction.keep.tokens` to 60000 so the native fallback and a manual `/compact` retain the same tail the plugin uses.

**Out of scope:**

- Changing the gateway, its plan, or its limits.
- Replacing OpenCode's built-in compaction, or editing OpenCode or the `@opencode/plugin` API.
- Slicing inside a message or splitting a tool call from its result.
- A TUI surface, a status indicator, or a per-session dashboard.
- Automatic plan upgrades or provider negotiation.

## Acceptance

- `harness-plugins/opencode_v2/smart-compacting/` exists with a root `index.ts` default-exporting `./src/index.js`, `src/`, `test/`, `README.md`, `tsconfig.json`, and a `package.json` that carries `exports`, `files`, `scripts.test`, `scripts.typecheck`, and `@opencode/plugin: 2.4.2`; `harness-plugins/opencode_v2/package.json` lists `smart-compacting` in `workspaces`, `scripts.test`, and `scripts.typecheck`; `harness-plugins/opencode_v2/bun.lock` is refreshed so `bun install --frozen-lockfile` succeeds; the workspace `harness-plugins/opencode_v2/README.md` `## Plugins` table carries its row linking the package README; and `make plugin-test` runs its `test` and `typecheck` scripts.
- A keep-boundary test over a fixture set of user, assistant, and tool messages passes: on a fixture where the naive cut would split a turn, the kept suffix begins at a user message, no tool-call/result pair is split, and its estimated size is at most `keepSize`; on a fixture where the `keepSize` cut would leave fewer than `minTailTurns` turns, the suffix widens to `minTailTurns` turns; on a fixture whose last turn alone exceeds `keepSize`, that turn is kept whole and a warning is recorded. The test fails against a naive tail slice.
- An options test passes: the defaults apply with no configuration, `ctx.options` overrides them for a source install, the config file overrides the defaults when `ctx.options` is absent, and the `pinEntries` default names the four guardrail document paths.
- An estimator test passes: the estimate equals the sum of the system, tools, and message estimates, and the measured value is taken from the last assistant message's usage; a message of known UTF-8 byte count estimates at `Math.ceil(bytes / 3.5)` tokens, so a 4.0-bytes-per-token implementation fails; and a fixture whose `ctx.session.context` list carries messages after its last assistant message estimates exactly that many trailing `event.messages` rather than a tail located by ID.
- A rolling-summary test passes: the held summary is reused when the model, instructions, first message, and tail are unchanged; it is extended by only the delta when the boundary moves; it is regenerated when the model, instructions, or first message changes; it is invalidated when the tail exceeds `keepSize`; with a fake clock preparation is not attempted while the estimate stays below `triggerSize - prepareMargin` and starts on the first estimate at or above it; and a `session.step.ended` event for a session that never goes idle starts preparation once the estimate reaches that threshold; and the summarizer's model is the `compaction` agent's `data.model` when that agent and its model exist, and the session's model when the agent is absent; and when the cleanup `setup` returned has been awaited, the subscription's signal is aborted and a `session.step.ended` event pushed afterwards starts no preparation, so a disposed instance and its reloaded replacement never both prepare for the same step.
- A trigger test with a fake clock passes: a session idle 3 hours and over `triggerSize` is not substituted with `autoCompact: false`; the same session idle 5 hours is substituted; `autoCompact: true` substitutes at `triggerSize` while warm; a warm session over `triggerSize` is left untouched with the default; and, with `autoCompact: false`, a warm session over `triggerSize` whose model, initial instructions, or first message changed since the last request is substituted, while the same warm session with an unchanged prefix is not.
- An invalidated-summary test passes: with the held summary invalidated because the tail exceeded `keepSize` and the trigger holding, the `context` hook leaves `event.messages` unchanged, and the next `session.step.ended` starts a fresh preparation.
- A failed-preparation test passes: when `ctx.experimental.generate.text` rejects, the error is logged, no summary is stored, the request is sent uncompacted, and the next `session.step.ended` retries preparation.
- An unrecorded-session test passes: a session with no recorded last request time is treated as cold, so with `autoCompact: false` it substitutes when it is over `triggerSize` and a valid summary exists, and sends uncompacted when none does.
- An apply test passes: the substituted request contains the system prompt, the summary as a `SystemPart` text part, and the kept tail; no tool pair is split; the summary text is the held summary, not a fresh model call; the hook mutates only the event it receives and writes nothing back to the session's stored messages, and each configured `pinEntries` entry is written through `instructions.entry.put` once on the first `context` call for the session with a second call writing nothing new, and the pinned entries appear in the substituted request's system parts with their `key` and text.
- A hook-scope test passes: the plugin registers `context`, `compaction`, and `http.response`, and a compaction or title request is never rewritten.
- A no-compounding test passes: extending the held summary summarizes only messages after the covered range, and the previous summary text is never passed to the summarizer.
- A fallback test passes: a simulated 413 sets the force flag and the next request, dispatched while warm and under `triggerSize`, substitutes anyway, so the flag overrides both the trigger and the coldness condition; the request after that one, still warm and under `triggerSize`, is not substituted, so the flag's effect lasts exactly one request; and the `compaction` hook returns the held summary through `event.result` and skips the model call; a simulated 200 does not set the flag; the `http.response` hook classifies the 413 and the 350,000-limit 4xx from `event.response.clone()`, and the response body the caller receives is unchanged, so a second `http.response` consumer still reads the full body.
- A compaction-hook test passes: a compaction request with a valid held summary returns that summary through `event.result` and skips the model call, whether the compaction is an overflow recovery, a manual `/compact`, or the native threshold compaction; a compaction request whose held summary is invalidated (its tail exceeds `keepSize`) or whose recorded model, instructions, or first message no longer match returns no `result`, leaving the native compaction to generate a fresh summary; and the hook never rewrites `event.messages`.
- An integration test passes inside `bun test`, with no OpenCode service and no dependency beyond the package's own: the harness is a copy of the sibling's fake `ctx` in the package's own `test/` — `request-concurrency-queue/test/plugin.test.ts`'s `makeContext` plus its push-driven event stream, copied rather than imported — extended with the six domains the plugin calls and the sibling's fake omits: an in-memory `storage`, `session.context` returning the session's current message list, `experimental.generate.text` returning a canned summary, `agent.get` resolving to `undefined` so the session's model is the summarizer, `session.instructions.entry.put` recording each written entry, and a top-level `location.directory`; driving a scripted request loop that pushes `session.step.ended` after each step so the plugin's own preparation completes before the idle gap, and that builds the outgoing request through the plugin's `context` hook, `fetch`es it to a `Bun.serve` OpenAI-compatible provider bound to an ephemeral port and closed when the test ends, then feeds the returned `Response` into the plugin's `http.response` hook. The provider applies the gateway's 350k cold rule and records every rejection it issues: it rejects a request carrying more than 350,000 new tokens when the session has been idle more than 4 hours; the session grows past 350,000 tokens while warm without a substitution, idles, resumes, and the first resumed request is accepted; the provider records no rejected request. The held summary the resumed request carries is the one the plugin's preparation produced from the pushed `session.step.ended` events, not a value pre-seeded into `storage`, so the item fails if preparation never runs.
- `make plugin-test` passes at the repository root, and `bun test` plus `bun run typecheck` pass inside the package.
- `README.md` states the option defaults and where they are read from, the cold-trigger rule, the native-versus-plugin delta for 2.4.2 including its background preparation starting near `threshold - 60k`, the conditions under which the plugin is worth enabling, the measured basis from `## Goal` with its date, and the operator preconditions `compaction.auto: true` and `compaction.keep.tokens: 60000` with a statement that the plugin changes nothing outside its own package.
- The working tree changes only under `harness-plugins/opencode_v2/smart-compacting/`, `harness-plugins/opencode_v2/package.json`, `harness-plugins/opencode_v2/README.md`, and `harness-plugins/opencode_v2/bun.lock`; the gateway and the OpenCode installation are untouched.
