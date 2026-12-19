---
title: Request concurrency queue
created: 2026-11-05
updated: 2026-12-19
type: concept
tags: [opencode, plugin, deployment]
confidence: high
checked: 2026-12-07
---

# Request concurrency queue

The request concurrency queue is an OpenCode 2 plugin that limits how many
model requests are in flight to a provider at once. It exists because some
providers reject excess concurrent requests instead of queueing them fairly,
and a rejected request can end a session before its retries succeed.

## Definition and explanation

The plugin keeps one admission scheduler per configured provider for the whole
OpenCode server process. Every open location (project) gates its requests
through those same schedulers, so a provider's configured maximum caps
concurrent requests across the process instead of once per location.

Primary model requests (the agent loop) acquire a slot before they are sent and
release it when the response body ends, when the attempt fails and is retried,
or when the session becomes idle, fails, or is deleted. Auxiliary model requests
— title, compaction, and generate — also acquire a slot, so the provider never
sees more than the configured maximum, and a waiting auxiliary request is
admitted ahead of a waiting primary. Auxiliary requests are exempt from the
context-in-flight cap: they take a slot but not context room, because a
compaction resends the whole transcript as one large burst. An auxiliary request
whose response headers never arrive is freed immediately by its retry when its
attempt is the newest recorded one, or by its admission lease when no retry
arrives (`scheduler.auxiliaryLeaseMs`, default 330000 ms; the settings save
rejects a value below the client's 300000 ms header timeout, so the lease never
frees a request the client still considers alive, and a below-floor
`auxiliaryLeaseMs` in the config file or in plugin options also prevents the
plugin from loading). A request
that finds every slot taken waits in the queue. The scheduler considers waiting
auxiliary requests before waiting primary requests, and each tier keeps its
existing fit order, so a smaller request can start ahead of an older one in the
same tier that does not yet fit; the context-in-flight gate holds the primary
lane only. The queue has no timeout by default: a request waits until it is
admitted or the request is aborted, and `scheduler.queueDeadlineMs` optionally
rejects a waiter with a `QueueTimeoutError` that names the queue. The relay's
configured queue deadline, `scheduler.relayQueueDeadlineMs`, defaults to `0`
for no relay queue or an unknown deadline and shares one budget with the local
deadline: when both are positive their sum must be strictly less than the
client's 300000 ms header timeout, so a request queued locally and then at the
relay still receives a named refusal instead of dying at the client. The save
path and the config file and plugin-options load path reject a pair whose sum
reaches the 300000 ms header timeout and require each value to be a
non-negative integer; a fitting pair such as `queueDeadlineMs: 50000` with
`relayQueueDeadlineMs: 240000` is accepted, and a deployed config must use a
fitting pair.

The queue counts in-flight requests, not sessions. A session that is running a
tool or waiting for a subagent is not consuming a provider slot. This matters
because provider limits are request limits, and counting idle sessions would
waste the configured capacity.

## Current state of knowledge

The V2 implementation uses the `http.request` and `http.response` hooks. The
response hook replaces the response body with a wrapped stream so the slot is
released only when the stream ends. A retry releases the entry carried by the
newest recorded attempt for the retrying session and provider, whether that
attempt is primary or auxiliary. When a newer auxiliary attempt shadows a primary
attempt, the retry frees the auxiliary slot and leaves the primary slot held; the
shadowed primary record stays recorded for the retry that later finds it newest,
or for idle. When the newest attempt is primary, the older auxiliary slot stays
held until its response or admission lease. A completed `2xx` auxiliary body —
one read to the end, or one the client cancels after it delivered a chunk —
waits for the upstream reader's cancel promise to settle before releasing its
slot, reconciling usage, or counting as a success; it then prunes its own
record, so the retry that follows it releases the primary record instead. A
rejected cancel is not a completion: it releases the slot as a failure without
reconcile or success recording and keeps its record. A failed auxiliary
response or an auxiliary admission lease frees its
slot while keeping its record, so the next retry consumes that auxiliary record
and leaves a concurrent primary held. When the `http.response` hook receives a
different `Request` object than the one the request hook stored, the auxiliary
entry resolves by session, kind, and provider only when exactly one unreleased
auxiliary entry of that kind for that provider is held: a unique match releases
its own slot and prunes its attempt record on a completed `2xx` body, while an
ambiguous or unmatched lookup releases nothing, leaves the admission lease
armed, and never releases a concurrent primary entry or another provider's
entry. The `retry` hook and the `experimental.idle` hook
provide release fallbacks, and the event stream covers session idle, deletion,
failure, and interruption.

The plugin is configured with a provider map, so each provider has its own
queue and maximum: `{ "myprovider": 2, "openrouter": 4 }`. The provider-list
form with a shared `maxConcurrency` remains available. The request queue is
inactive when no provider is configured; a configured `subagents` gate still
runs. The provider ID is the stable match key; the
endpoint string is not required, because the ID identifies the configured
provider entry even when its base URL changes.

The scheduler admits on more than the concurrency count. A provider with a token
budget configured also gates each request on its new-context allowance, and a
`429` carrying `Retry-After` pauses that provider for the stated time. A circuit
breaker opens after three consecutive attempts that produce no response
(`scheduler.breaker.threshold`, default 3), rejecting queued requests at once in
`fail` mode or holding them until the cooldown ends in `wait` mode, then allows
one probe. A probe's `2xx` closes the circuit, and a `2xx` body counts as a
success whether it is read to the end or cancelled by the client after it
delivered a chunk, because the runtime cancels a completed provider stream
instead of reading it to `done`; release and success wait for the upstream
cancel promise to settle, a rejected cancel is not a success and releases the
slot as a failure, and a body cancelled before any chunk is not a success. With
`adaptive` enabled, the effective maximum halves on a capacity
signal and recovers one step per four clean completions, up to the configured
ceiling. With `subagents` configured, the
plugin also wraps the built-in `subagent` tool and caps how many live
child-session permits exist at once, optionally lowering that permit ceiling
from the host's load average. One permit is held per live child session: a
second launch returning an already-bound child reuses that permit, and a
terminal event frees the whole key. The panel distinguishes `live` child
sessions holding a permit, `active` live children calling the model, and
`permits` live permits, the unit the ceiling bounds, and exposes
`liveSessionIDs` for auditing the count against the session tree. A five-second
reconciler reads each recorded parent's location-scoped child listing and drops
a key the runtime reports stopped, archived, or missing, so the eviction
guarantee the archived lifecycle task deferred no longer holds: a key the
runtime reports idle is dropped at the next reconciliation round. A save or
reload that drops the `subagents` section cancels every queued launch instead
of leaving it waiting. Its early-idle bookkeeping is capped at 256 entries.

The queue's time-driven and load-time edges each read one setting one way. A
circuit that opens in `wait` mode arms the cooldown timer through the same
`schedule` call the `fail` path uses, so a queued request wakes at the cooldown
remainder instead of the two-second recheck. `agingMs: 0` disables the aging window in both gates: the
context cap stays strict, and the reserve lifts only when the bucket refills. A
straggler stall recorded inside the cooldown leaves the reported
consecutive-stall count unchanged, and a scheduler built with a `contextCeiling`
below its `contextCapacity` starts at the ceiling, the same clamp a reconfigure
applies. A `contextCeiling` above zero must be at least `contextCapacity`: the
load path rejects the pair the save path already refused, while
`contextCeiling: 0` keeps the fixed-cap sentinel. The `429` body is read from a
clone under a 250 ms bound, so a body that never emits is classified as capacity
pressure instead of holding the response hook and its slot, and a body another
consumer already holds takes the same path because its clone cannot be read
either. A config file that fails to parse or whose root is not a JSON object
leaves the plugin loaded on its defaults and reports the failure, while a file
whose values fail validation still rejects setup with the validator's message,
and `subagents.max: 0` loads as no gate, matching the save path that deletes the
section and the snapshot that reports 0. Verified on 2026-12-07 against the
package's scheduler, config, budget, store, and plugin tests.

Request size is counted in UTF-8 bytes, and an image payload is charged a flat
1200 tokens instead of its base64 byte length. A body at or below 256000 bytes
is scanned in its raw bytes for a `;base64,` marker or a 2048-character base64
run, counting the `\n`, `\r`, and `\/` escapes a wrapped blob carries and not
resolving `\uXXXX` escapes, so a text-only body is sized without a decode or a
`JSON.parse`; a larger body, a matching one, or one whose declared
`content-length` is above the threshold is decoded and parsed once. The
per-session cursor is reset when a compaction is admitted, so the first primary
request after a compaction is charged its whole prompt, and a primary that
queued across a compaction skips its cursor write through a per-session reset
generation; title and generate requests leave the cursor alone. Verified on
2026-11-23 against the package's `measureBody` and token-accounting tests.

The shared queue lives in a versioned `globalThis` registry rather than in one
`setup` closure. The first plugin instance in the server process creates each
provider's limiter; later instances reuse the same limiter objects and the same
provider set, so one provider maximum covers every location. A later instance
whose provider set or configured maximum differs keeps the existing registry
unchanged and logs the mismatch: the first instance's configuration stays
authoritative for the process. Each instance subscribes its `changed` emitter
to the registry, so a transition under one location publishes through every
instance's event stream. The per-session entry bookkeeping — the entries
grouped by session, the recorded attempts, the body cursor, the reset
generation, and one monotonic attempt counter — lives on the shared store, and
each instance tags every entry it creates with its own identity token while the
store tracks the tokens of the instances still live. Disposing an instance
drops its token, releases every entry whose token is no longer live (its own and
those an earlier-disposed instance left behind), and leaves a still-live
location's entries, attempt records, and slots untouched; it cancels a session's
queued waiters and drops its records only when no live instance's entry survives
in that session. A waiter in a session that holds no entry stays in the store
through the grace period, and an entry the resumed waiter creates after the
dispose is reachable by the adopting instance, so the reload releases its slot
instead of leaking it. A failed adoption no longer leaves two limiter sets: an
incompatible store with no holder is torn down and replaced by a fresh
registered store, and one another instance still holds is re-registered and its
drain flags cleared. A genuine reload — inside the grace period or in the window
where the last instance has started draining but not yet released — also applies
the config file's token budgets and scheduler settings, so the next save does not
write the store's stale values back over the file. The last instance leaves the
store adoptable for `reloadGraceMs` (default 5000) before clearing it, so a
redeploy hands the queue, its waiters, and the live child sessions to the new
instance. A separate server process still keeps its own queue. Verified on
2026-12-06 against the package's `store.test.ts` and `plugin.test.ts` reload and
dispose cases.

Verified on 2026-11-06 against OpenCode 2.2.5: the server instantiates the
plugin once per open location inside one server process. The sidecar log
records one `loading plugin` line per open location, and every `changed` event
carries the emitting instance's location. `ctx.rpc.register` is also per
location: the HTTP route `POST /api/rpc/:rpcID/:method` selects the instance
from the `location[directory]` query parameter, and a call without that
parameter reaches the default location. Measured while a model request streamed
in one project, a status call with that project's location reported
`active: 1` to `2`, while the no-location call and calls for other locations
reported `0`. That is why state kept inside `setup` was per location, and why
the queue now lives in the process-wide registry. Source: OpenCode 2.2.5
sidecar log and a live status probe on 2026-11-06.

For the deployed directory install, the plugin reads
`~/.config/opencode/request-concurrency-queue.json`; the path can be overridden
with `OPENCODE_REQUEST_CONCURRENCY_CONFIG`. Plugin options win over the config
file, which wins over environment variables, which win over defaults. The
environment variables remain a fallback, not the primary local configuration.

The Concurrency dialog reports the running store rather than the file, so an
install configured through plugin options shows the token budget, context cap,
and host-aware switch it is actually using, and an unchanged save writes those
values back instead of clearing them. A saved maximum becomes the provider's
configured ceiling, which the status snapshot, the config snapshot, the reload
fingerprint, and adaptive recovery all read; a save that raises the ceiling
keeps an adaptive-lowered width where it is, a lowering clamps the width under
the new ceiling, and turning `adaptive` off restores the ceiling. A
provider-set change is deferred in the store and reported with
`restartRequired: true`, and the dialog then disables Save until it is reopened.
When the plugin options carry a provider set, those options win at every load,
so the dialog edits each maximum only and hides its add and remove controls; a
maximum edited there applies to the running server and is discarded at the next
start, so a lasting maximum belongs in the options. Verified on 2026-11-23
against the package's `configSnapshot`, `saveConfig`, and `applyConfig` tests.

The `log` flag is debug logging only. It prints initialization, acquire, and
release events with the provider ID and that provider's active and queued
counts. Structured state comes from the separate status RPC below.

The desktop sidecar sends the plugin's stdout to `/dev/null`, so `log` output
never reaches `opencode.log` or the status bar. The bar and its dialog feed are
the desktop observability surface: the dialog lists recent transitions, while
`log` remains for terminal runs. The feed records identifiers, counts, and the
queue gate that held each waiting request, never prompts, message content, API
keys, or tool arguments.

The plugin serves a status snapshot over the shared
`request-concurrency-queue` RPC definition, beside `config` and `save` methods
that back the Concurrency dialog, and a `summary` method that serves the bar's
compact view without the feed. Every location's handler reads the
process-wide registry, so the snapshot is the same whichever location serves
it. The snapshot reports one record per configured provider with `active`,
`queued`, `max`, `sessions` (distinct sessions holding a slot right now),
`activeSessionIDs` (those sessions), utilization (`min(1, active / max)`, so an
over-subscribed provider reads at most 1), and demand
(`(active + queued) / max`). Providers with no configured limit do not appear.
It also carries `sessionDetails`, one record per session the dialog renders — the
sessions in the newest `PANEL_TRANSITION_LIMIT` transitions — with its ID and the
display metadata resolved from the runtime (title, agent, project directory,
parent ID), cached briefly so a title generated after the first turn still
appears; a session the runtime cannot read is listed by its ID alone.
Overlapping refreshes share the one in-flight lookup while it runs, and a lookup
is bounded to 2 s (`DEFAULT_SESSION_LOOKUP_TIMEOUT_MS`), below the 5 s refetch
interval: a lookup that exceeds the bound is abandoned, it renders the bare ID
for that round, its result is discarded, and the next round starts a fresh `get`.
It also carries a bounded buffer of recent transitions, oldest first, each with a
timestamp, provider ID, kind (`acquired`, `queued`, `released`, `dequeued`),
session ID, active count, queued count, and — on a `queued` record — `reason`,
the recorded queue gate. The buffer retains `TRANSITION_LIMIT` records. A release
handoff records `released` for the releasing session then `acquired` for the
waiter. The server emits a `changed` event on every count-changing transition: a
free slot acquired, a request joining the wait queue, a queued request aborted, a
release that frees a slot, and a release that hands the slot to the next waiter.

A desktop GUI part ships as a Psychoscript `./gui-experimental` manifest
(`gui/plugin.toml`) whose window half is plain JavaScript (`gui/init.js`). The
window-bottom status bar is its only persistent surface: a full-width bar in the
window's bottom slot that shows the same per-provider state in every window,
including Home, and opens a larger Concurrency dialog on click. It reads the
built-in server because the queue is process-wide, and hides until the first
fetch settles or when no provider is configured. Each provider appears on the
bar as its in-flight slot count `active/max`, plus a separate `+queued` badge
only when something waits, where `max` is the effective maximum that adaptive
control may lower; the slot count and the Util cell's colour follow the raw
`active / max` ratio and the badge's colour follows
`(active + queued) / max`, so an over-subscribed provider renders hot while its
Util cell shows the bounded utilization, capped at 100%. The bar's tooltip names
how many distinct sessions
hold those slots, what waits and on which gate, and the remaining new-context
tokens. Because the queue is process-wide, the count includes every open
location and any headless `opencode run` session attached to the same server.
The configured ceiling is a separate field in the config tab. The form's field
editors live in the window half's state, so switching to the Queue tab and back
keeps its unsaved edits; a config that fails to load offers a **Retry** control
that re-runs the read. The
bar reads the
compact `summary` — the provider rows and the subagent line, without the feed or
session details — while the dialog opens its own full `status` subscription for
its lifetime. A `changed` event refetches at most once per coalescing window, so
a burst of transitions costs one call, and a slow interval recovers a missed
event. Each provider
row shows its in-flight count, effective maximum, and queue depth as absolute
numbers, and its utilization and demand as percentages. The provider table keeps
one row per provider, so its height never changes with the number of sessions in
flight; the session name lives in the activity feed, where each row's session
cell shows the session's title and project directory, with the agent in its own
column, falling back to a short ID when the runtime cannot be read. The footer
bar keeps one count per provider and carries no session names. The numbers are
coloured
on a load scale: dark green at 0%, light green at 100%, light
yellow at 150%, orange at 200%, light red at 250%, dark red at 300%, dark pink
at 350%, and magenta from 400% on, interpolated between those anchors and held
at magenta above 400%. The token count maps its remaining share onto that scale
as `(1 - available / capacity) * 300`, so a full bucket is dark green and an
empty one dark red. The active count and the Util cell's colour follow the raw
`active / max` load, while the queued count and demand follow
`(active + queued) / max`; the Util cell's text shows the bounded utilization,
capped at 100%. The active cell's tooltip names how
many distinct sessions hold the slots. Below the provider
rows, a compact monospace feed lists the recent transitions newest first as
time, kind, provider, agent, queue reason, session, and counts; it renders the
newest `PANEL_TRANSITION_LIMIT` in a window three times taller than before and
scrolls. A `queued` row names the gate that held it: `slots full`,
`context cap`, `token budget`, `breaker open`, or `draining`. When a status fetch
fails, the bar shows `Status unavailable` and
the dialog shows no provider rows, until a later fetch succeeds.

A provider's `burst_protection` is handled when that provider has a `tokens`
entry, because the budget numbers are provider-specific. A request-size
rejection such as `cold_request_too_large` is not handled: the provider answers
it, and the plugin neither predicts nor retries it.

## Open questions and debates

The queue spans one server process. Separate OpenCode server processes, or other
applications using the same provider key, are not coordinated. A cross-process
limiter would need a shared store, which the current design deliberately avoids.

The V2 plugin loader's directory resolution under Bun has a failure mode that
can make a local package directory unreliable. Deploying the package as a
directory and documenting the `.ts` file entry as a manual alternative covers
both paths. See [OpenCode plugin loading](opencode-plugin-loading.md) and
[Install a local OpenCode plugin](../procedures/install-a-local-opencode-plugin.md).

A desktop status bar ships through OpenCode Desktop's Psychoscript GUI contract:
`gui/plugin.toml` names the manifest and `gui/init.js` is the window half. The
window half contributes a `window.bottom` slot and a Concurrency dialog through
`ctx.AddSlot` and `ctx.AddDialog`, and reads the server's per-provider state
through `Server.RpcAsync` against the shared status RPC definition rather than a
GUI-side IPC contract. It subscribes to the RPC `changed` event as the server
event `rpc.request-concurrency-queue.changed`, coalescing refetches and keeping
a slow poll as recovery.

## Related concepts

- [OpenCode plugin loading](opencode-plugin-loading.md)
- [The deployment model](deployment-model.md)
- [Install a local OpenCode plugin](../procedures/install-a-local-opencode-plugin.md)

## Derived from

- The `request-concurrency-queue` plugin package under `harness-plugins/opencode_v2/`.
- OpenCode 2.6.0 Psychoscript GUI authoring types from `@opencode/plugin/gui-experimental/*`.
- OpenCode 2.2.5 plugin API types from `@opencode/plugin`.
