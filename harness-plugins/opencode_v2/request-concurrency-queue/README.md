# request-concurrency-queue

An OpenCode 2 plugin that admits concurrent model requests per provider through
one process-wide scheduler shared by every open location.

It is built for providers that reject excess concurrent requests instead of
queueing them. The plugin keeps OpenCode from exceeding a provider's
concurrency allowance instead of relying on retries after a provider rejects a
request.

## Behavior

- One scheduler per configured provider is shared by the whole OpenCode server
  process. The configured maximum caps concurrent requests across every open
  location (project), not once per location.
- Primary model requests (the agent loop) to a configured provider acquire a
  slot before they are sent. Auxiliary model requests (title, compaction, and
  generate) also acquire a slot, so the provider never sees more than the
  configured maximum, and a waiting auxiliary request is admitted ahead of a
  waiting primary. An auxiliary request is exempt from the context-in-flight
  cap, because a compaction sends the transcript as a fresh prompt and is the
  largest burst a provider meters; it is charged to the provider's new-token
  budget.
- The slot is released when its response body finishes, when its attempt fails
  and is retried, when an auxiliary request's admission lease expires, when the
  session goes idle, or when the session is deleted or interrupted. When the
  client cancels a response body, the slot stays held until the upstream
  reader's `cancel` promise settles, for primary and auxiliary responses alike;
  a rejected cancel releases the slot as a failure without reconciling usage or
  recording a success. An
  auxiliary response whose `Request` object differs from the one stored by the
  request hook still resolves its own unreleased auxiliary entry by session,
  kind, and provider when exactly one matches, releasing that entry and pruning
  its attempt record on a completed `2xx` body; it never releases a concurrent
  primary entry, another provider's entry, or an ambiguous auxiliary entry, and
  an unmatched lookup leaves the admission lease armed as the fallback.
- A retry releases the entry carried by the newest attempt recorded for that
  session and provider, whether that attempt is primary or auxiliary. When a
  newer auxiliary attempt shadows a primary attempt, the retry frees the
  auxiliary slot and leaves the primary slot held; the shadowed primary record
  stays recorded for the retry that later finds it newest, or for idle. When the
  newest attempt is primary, the older auxiliary slot stays held until its
  response or admission lease. A completed `2xx` auxiliary body prunes its own
  record, so the retry that follows it releases the primary record instead. A
  failed auxiliary response or an auxiliary admission lease frees its slot while
  keeping its record, so the next retry consumes that auxiliary record and
  leaves a concurrent primary held.
- When no slot is free, the request waits in a queue. The scheduler considers
  waiting auxiliary requests before waiting primary requests, and each tier
  keeps its own fit order, so a smaller request can start ahead of an older one
  in the same tier that does not yet fit. The context-in-flight gate holds the
  primary lane only.
- The queue itself has no timeout. A request waits until it is admitted or the
  request is aborted. `scheduler.queueDeadlineMs` is an optional aid, off by
  default: when the client's own header timeout counts time spent waiting in
  the queue, a long wait is killed by the client anyway, and setting a shorter
  deadline only replaces that opaque error with a `QueueTimeoutError` that
  names the queue. It never prevents a failure the client would not have
  caused, and it can reject a request that a deep-but-healthy queue would have
  served. `scheduler.relayQueueDeadlineMs` is the relay's configured queue
  deadline, defaulting to `0` for no relay queue or an unknown deadline. The
  local deadline and the relay deadline share one budget: when both are
  positive their sum must be strictly less than the client's 300000 ms header
  timeout, so a request queued locally and then at the relay still receives a
  named refusal instead of dying at the client. A fitting pair such as
  `queueDeadlineMs: 50000` with `relayQueueDeadlineMs: 240000` is accepted, and
  a deployed config must use a fitting pair.
- A provider that stops serving is detected by a circuit breaker. Three
  consecutive stalled attempts open the circuit for `scheduler.breaker.cooldownMs`
  (default 60000): a transport stall or a header timeout that produced no
  response, and any `5xx` response, whether or not its body is read. In `fail`
  mode (the default) every queued request is rejected at once and new requests
  fail fast with a `CircuitOpenError`, so a dead provider cannot keep growing
  the queue. In `wait` mode requests stay queued and are admitted when the
  cooldown ends. After the cooldown one slot-holding request becomes the probe
  and every other request waits behind it: a success at or after the cooldown
  closes the circuit, and a stall from the probe reopens it. A `2xx` body counts
  as a success whether it is read to the end or cancelled by the client after it
  delivered data, because the runtime cancels a completed provider stream
  instead of reading it to the end; the success is recorded only after the
  upstream cancel settles, a rejected cancel is not a success, and a body
  cancelled before any chunk is not a success. A half-open circuit with no probe in flight admits an auxiliary
  request; an open circuit rejects or queues one like any other request, and an
  auxiliary `5xx` reopens the circuit. A `429` never counts as a stall, because
  the provider answered.
- The in-flight context cap shrinks only when the breaker opens, then grows back
  in quarters of the remaining gap on clean completions. A single transient
  failure therefore costs no width. `contextCeiling: 0` keeps the cap fixed.
- A waiting request whose session ends — idle, deleted, failed, or interrupted —
  is removed from the queue and rejected, so it is never dispatched for a
  session nobody is listening to. A request already holding a slot is released
  as before.
- When a provider has a token budget configured, a request must also fit that
  provider's new-context allowance. It waits for the bucket to refill. A `429`
  whose body carries `burst_protection` pauses the bucket for the `Retry-After`
  it states, or one second when the header is absent. Any other `429` is a slot
  shortage: it narrows the width only when `adaptive` is enabled, and otherwise
  leaves the width unchanged; it never pauses the bucket, and it never waits a
  minute.
- With a `relay` block in the config file (gateway mode), a request whose URL is
  under the relay base URL is relay-bound: it carries `x-relay-session`,
  `x-relay-kind`, and, when the hook reports a non-empty agent, `x-relay-agent`,
  copied from the hook's `sessionID`, `kind`, and `agent`. When `compression` is
  `gzip`, the capability probe advertises gzip, and the body exceeds `minBytes`,
  the body is gzip-compressed and sent with `content-encoding: gzip` and no
  stale `content-length`. A request outside the relay base URL is forwarded
  untouched. A failed probe, an unadvertised encoding, or an immutable request
  falls back to a raw send.
- After a response completes, the plugin reconciles the token bucket to the
  actual new tokens the provider reports (`prompt_tokens` minus
  `prompt_tokens_details.cached_tokens`), and it returns the request's charge
  when the provider answers `429`.
- The reserve keeps part of the token budget for a large request only while a
  request above `smallShare` of capacity is actually waiting. With no such
  demand a small request uses the whole bucket, so a lone session never pays a
  reserve wait that protects nobody.
- With `adaptive` enabled, the effective maximum halves only on a capacity
  signal: a concurrency `429`, a transport failure such as a header timeout, or
  a `5xx`. A `429` carrying `burst_protection` pauses the token bucket instead,
  and an invalid-request, context-size, or plan/quota error never narrows the
  width. Four clean completions restore one step, up to the configured maximum,
  which remains the hard ceiling.
- With `subagents` configured, the plugin wraps the built-in `subagent` tool and
  guards how many live child-session permits exist at once. One permit is held
  per live child session: a second launch returning an already-bound child
  reuses that permit instead of taking a second slot. Because that tool returns
  at launch, each permit is bound to the child's session ID and released when
  the child goes idle, on a terminal session event, or by the reconciler that
  reads the runtime session tree; launches beyond the guard wait in FIFO order.
  The panel reports three distinct quantities: `live` child sessions holding a
  permit, `active` live children calling the model right now (the rest are
  running a tool), and `permits` live permits, the unit the ceiling bounds. This
  is a host and cost guard, not a model-request limit: a child running a tool
  holds a permit but no provider slot, so a ceiling near the provider's
  concurrency throttles the fan-out below what the provider allows and adds a
  second queue. Set `max` well above the provider maximum, or leave the section
  out. With `hostAware`, the effective permit ceiling also drops from the
  machine's one-minute load average and a critical-memory floor, so a loaded
  host queues fan-out instead of accepting it. While `hostAware` is set, a
  queued launch is re-checked against host capacity at least every two seconds,
  so a launch whose slot frees on the host starts without another permit being
  released. The reconciler runs every five seconds while a key is bound or a
  launch is pending, reading each recorded parent's location-scoped child
  listing and dropping a key the runtime reports stopped or missing; a child
  that stops running stops counting even when its terminal event is missed.
- A plugin reload keeps the shared store: the disposing instance stops admission
  and releases every entry it created, plus any entry an already-disposed
  instance left behind, while leaving the entries a still-live location created
  untouched. It cancels the queued waiters of a session whose entries it
  released only when no live instance's entry survives in that session, because
  those waiters' promises live in the unloading instance's hook frame. Waiters
  of sessions that hold no entry stay in the store through the grace period
  (`reloadGraceMs`, default 5000), so an adopting instance serves them once
  admission resumes; an entry a resumed waiter creates after the dispose is
  recorded in the shared store, so the adopting instance releases its slot. The
  last release after the grace cancels whatever still waits. Live child sessions
  keep their permits across the reload, so a new instance never admits a full
  fan-out on top of children it has forgotten.
- The queue counts in-flight requests, not sessions. A session that is running
  a tool or waiting for a subagent does not hold a slot.
- The queue spans one server process. A separate OpenCode server process, or
  another application using the same provider key, keeps its own queue.
- The first plugin instance in the process fixes the provider set and maximums
  for the process. A later instance configured differently keeps the existing
  queue and logs the mismatch (with `log` enabled), so one location cannot
  change another location's cap.

## Configuring from the window

Open the Concurrency dialog from the status bar to edit the settings in place:
provider maximums, the token budget, the context cap and lanes, the circuit
breaker, the subagent ceiling and its host-aware switch, and `adaptive`. The
Providers section lists one maximum per provider with a **Remove** control, and
its add row takes a provider ID and a maximum; adding a provider writes only its
maximum, because a token budget stays optional per provider. Each field is
checked on the server before anything is written; a rejected value returns an
error list and leaves the file untouched. **Save** writes the config file
atomically and applies the change to the running store, so in-flight requests
and queued waiters survive it. Every in-place edit is applied and the new file is
written; adding or removing a provider changes the set of schedulers those
requests are already using, so that one edit is deferred in the store and
reported with `restartRequired: true`. Save then stays disabled until the dialog
is reopened, which reads the file's saved set back. When the plugin options
carry a provider set, the options win at every load, so the dialog edits each
maximum only and hides the **Remove** control and the add row; a maximum edited
there applies to the running server and is discarded at the next start, so a
lasting maximum belongs in the plugin options. Both dialog tabs stay mounted, so
switching to the Queue tab and back keeps unsaved edits, and a settings load
that fails offers a **Retry** control that clears the previous error and re-runs
the read.

## Configuration

OpenCode's config file is `opencode.json(c)`. The plugin reads its own JSON
config file rather than a section of `opencode.json(c)`. There are three
installation paths, and they expose options differently.

### Package install

Install the plugin as a published package and pass its options through the
`plugins` array:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "opencode-request-concurrency-queue",
      "options": {
        "providers": {
          "myprovider": 2,
          "openrouter": 4
        }
      }
    }
  ]
}
```

The `options` object is passed to the plugin as `ctx.options`. Restart OpenCode
after changing it.

### Deployed directory (recommended)

The repository deployer copies the plugin package into the global discovery
directory, where OpenCode loads it as a plugin directory:

```bash
./deployment/deployment.sh --global --target opencode --type plugin
```

The deployed copy lands at `~/.config/opencode/plugins/request-concurrency-queue`
and is recorded in the deploy log, so `--update` refreshes it and `--uninstall`
removes it. A deployed copy receives no `ctx.options`, so configure it through
the dedicated config file described below.

### Local file entry (manual alternative)

A `.ts` entry file in a plugin discovery directory is loaded directly and
bypasses the directory resolver. It also receives no `ctx.options`, so it reads
the same dedicated config file.

1. Create the global plugin directory:

   ```bash
   mkdir -p ~/.config/opencode/plugins
   ```

2. Add `request-concurrency-queue.ts` that re-exports the plugin:

   ```ts
   export { default } from "/absolute/path/to/ai-modules/harness-plugins/opencode_v2/request-concurrency-queue/src/index.ts"
   ```

3. Create the plugin config file:

   `~/.config/opencode/request-concurrency-queue.json`:

   ```json
   {
     "providers": {
       "openrouter": 8
     },
     "tokens": {
       "openrouter": {
         "capacity": 500000,
         "refillPerMinute": 500000,
         "safetyFactor": 1.1
       }
     },
     "adaptive": false,
     "scheduler": {
       "contextCapacity": 0,
       "contextCeiling": 0,
       "queueDeadlineMs": 50000,
       "relayQueueDeadlineMs": 240000,
       "auxiliaryLeaseMs": 330000,
       "breaker": { "threshold": 3, "cooldownMs": 60000, "mode": "wait" }
     },
     "subagents": {
       "max": 64,
       "hostAware": false
     }
   }
   ```

   `maxConcurrency` is the shared maximum for the list form of `providers` and
   defaults to `1`; the provider map gives each provider its own maximum
   instead. `tokens` is optional and per provider. `capacity` and `refillPerMinute` are
   the provider's documented new-context budget; `safetyFactor` multiplies the
   request-size estimate, and the estimate itself already errs high (3.5 bytes
   per token). All three accept any finite number greater than zero — a fractional
   capacity or refill rate is kept as written, and `safetyFactor` has no upper
   bound — so a value the plugin loads reports and saves back unchanged. `adaptive`
   is optional and defaults to off.
   `scheduler` is optional. `contextCapacity` caps the total context tokens in
   flight, which is what a wide fan-out exhausts even when the request count is
   within the provider's concurrency allowance; `0` disables the cap.
   `contextCeiling` is the largest value the context cap may grow back to after
   the breaker opens; `0` keeps the cap fixed. A `contextCeiling` above zero must
   be at least `contextCapacity`, and the pair is rejected on both the load path
   and a save, so a ceiling that would silently cap a larger capacity never
   reaches the scheduler.
   `queueDeadlineMs` bounds how long a request may wait in the local queue, and
   `relayQueueDeadlineMs` is the relay's configured queue deadline (`0` means no
   relay queue or an unknown deadline). When both are positive their sum must be
   strictly less than the client's `300000` ms header timeout; the pair is
   rejected at load and save otherwise, so a request queued locally and then at
   the relay still receives a named refusal instead of dying at the client. The
   shipped example uses `50000` and `240000`, and a deployed config must use a
   fitting pair. `breaker` decides how a provider that stops answering is
   handled.
   `auxiliaryLeaseMs` is how long a title, compaction, or generate request may
   hold its slot with no response before the plugin frees it; the default
   `330000` sits above the client's `300000` header timeout, so the shipped
   value never frees a request the client still considers alive. The value must
   be at least `300000`; a shorter value is rejected, so no operator setting can
   free a request the client still considers alive. A below-floor
   `auxiliaryLeaseMs` in the config file or in plugin options prevents the plugin
   from loading.
   `reserveShare` keeps part of the token budget available for requests above
   `smallShare` of capacity, and only while such a request is actually waiting;
   `agingMs` lets an old waiter ignore that reserve and the context cap. A
   request that cannot be admitted waits before it takes a slot, so a large
   burst cannot starve small requests behind it. A waiting request is
   checked again as soon as the bucket refills, the reserve lifts, the aging
   window opens, or the cooldown ends, and at least every two seconds, so it
   never depends on another request finishing before it can start. `agingMs: 0`
   disables the window: no waiter ever ages out, so only a refill lifts the
   reserve and the context cap stays strict.
   `subagents` is optional. `max` is a guard on live child-session permits, for
   host load and cost, not a model-request limit; a child waiting for a tool
   still holds a permit, so set it well above the provider's concurrency or
   leave the section out. `max: 0` turns the gate off, the same as leaving the
   section out. `hostAware` defaults to `false`; set it to `true` to let the
   machine's load average lower the permit ceiling (never below one) and queue
   the rest.

   Add one entry per provider. Set the path with
   `OPENCODE_REQUEST_CONCURRENCY_CONFIG` if the file lives elsewhere. The
   repository's `config.example.json` is a starting point.

4. Restart OpenCode.

Environment variables remain an optional fallback for environments where a
config file is inconvenient:

```bash
export OPENCODE_REQUEST_CONCURRENCY_PROVIDERS='openrouter=4'
export OPENCODE_REQUEST_CONCURRENCY_LOG=1
```

### Precedence

Plugin options win over the config file, which wins over environment variables,
which win over defaults:

1. `options.providers` / `options.maxConcurrency` / `options.tokens` / `options.scheduler` / `options.subagents` / `options.adaptive` / `options.reloadGraceMs` / `options.log`
2. `~/.config/opencode/request-concurrency-queue.json`
3. `OPENCODE_REQUEST_CONCURRENCY_PROVIDERS` / `OPENCODE_REQUEST_CONCURRENCY_MAX` / `OPENCODE_REQUEST_CONCURRENCY_LOG`
4. Defaults

## Options

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `providers` | string array or provider map | none | Providers to gate. Each provider gets its own queue and maximum. An empty list or object disables the plugin. |
| `maxConcurrency` | positive integer | `1` | Shared maximum for the provider-list form. |
| `tokens` | map of provider ID to `{ capacity, refillPerMinute, safetyFactor? }` | none | Per-provider new-context token budget; a provider without an entry has no budget gate. |
| `scheduler` | object: `contextCapacity`, `contextCeiling`, `reserveShare`, `smallShare`, `agingMs`, `queueDeadlineMs`, `relayQueueDeadlineMs`, `auxiliaryLeaseMs`, `breaker` | none | Admission tuning for the context cap, the budget reserve, the two-leg queue deadline budget, and the circuit breaker; each field keeps its own default. |
| `subagents` | object: `max`, `hostAware?` | none | Fan-out gate on live child-session permits, with `hostAware` defaulting to `false`; `max: 0` disables the gate. |
| `adaptive` | boolean | `false` | Whether a capacity signal narrows a provider's effective maximum and clean completions restore it. |
| `reloadGraceMs` | non-negative integer (milliseconds) | `5000` | How long a disposing store stays adoptable by a reload so its waiters are served. |
| `log` | boolean | `false` | Debug logging of initialization, acquire, and release events with per-provider queue depth. It does not expose structured state. |

The provider map is the canonical form:

```json
{
  "providers": {
    "myprovider": 2,
    "openrouter": 4
  }
}
```

Each value is that provider's maximum concurrent requests. The list form
`["myprovider", "openrouter"]` applies the shared `maxConcurrency` to every
listed provider. An empty list or object disables the plugin.

Set each maximum to the provider plan's concurrency. A value of 1 is safe but
serializes that provider's requests.

## Provider matching

The plugin matches `event.model.providerID`, the provider ID from
`opencode.json`. That is the stable key: it identifies the configured provider
entry even when the base URL changes, and it keeps separate limits for two
provider entries that happen to share an endpoint.

The endpoint string is not needed for the normal case. Endpoint matching would
only matter if several provider entries were indistinguishable by ID, which
the OpenCode configuration does not require. The current version does not match
on the URL for admission; gateway mode's relay-bound test is the one place the
request URL is consulted, and it decides only whether the identity and
compression work applies.

## Gateway mode

A `relay` block in `request-concurrency-queue.json` enables gateway mode for the
relay's client leg. Its presence is the enable condition; the block is read from
the file, survives a Concurrency dialog save, and is not editable in the dialog.

```json
{
  "relay": {
    "baseURL": "https://api.theafh.net/gateway/v1",
    "capabilities": "https://api.theafh.net/gateway/v1/relay/capabilities",
    "compression": "gzip",
    "delta": "off",
    "minBytes": 1024,
    "maxBodyBytes": 16777216
  }
}
```

| Field | Meaning |
| --- | --- |
| `baseURL` | Requests whose URL is under this base URL are relay-bound and receive the gateway work. |
| `capabilities` | The relay's `GET /v1/relay/capabilities` URL. The probe runs lazily on the first relay-bound request with that request's own `authorization` (or `x-api-key`) credential. A successful answer is cached for the server process; a failed probe is retried on the next relay-bound request. |
| `compression` | `off` (or omitted) sends raw; `gzip` compresses when the probe advertises gzip and the body exceeds `minBytes`. |
| `delta` | `off` (default) or `on`; stored through the config, but read by nothing here yet, so every request stays on the full-body path. |
| `minBytes` | Body size floor for gzip; a body must exceed it. Defaults to 1024 when omitted. |
| `maxBodyBytes` | Stored decompressed-size cap; not enforced by the plugin. The relay's own `413` is the enforcement. |

Gateway mode changes no request outside the relay base URL. An empty `relay: {}`
block is accepted as gateway mode enabled and compresses nothing. Keep the relay
provider in the `providers` map so the local scheduler still gates and queues
relay-bound traffic; the relay remains the global admission authority.

## State and observability

The `log` flag is only debug logging. It prints one line when the plugin
initializes and one line per acquire and release, including the provider ID and
that provider's active and queued counts. It is off by default.

The desktop sidecar sends the plugin's stdout to `/dev/null`, so `log` output
never reaches `opencode.log` or the status bar. The bar and its dialog feed are
the desktop observability surface: the dialog lists recent concurrency
transitions, and `log` remains for terminal runs. The feed records identifiers,
counts, and the queue gate that held each waiting request; it never carries
prompts, message content, API keys, or tool arguments. The activity feed also
names each transition's session, by the session record's own display metadata
(title, agent, project directory) and nothing from the conversation.

The plugin serves a read-only status snapshot over the shared
`request-concurrency-queue` RPC definition. Every location's handler reads the
same process-wide queue, so the snapshot is the same whichever location serves
it. A second `summary` method serves the bar's compact view: the provider rows
and the subagent line, without the transition feed or session details. The
snapshot reports one record per configured provider with `providerID`,
`active`, `queued`, `max`, `sessions` (distinct sessions holding a slot right
now), `activeSessionIDs` (those sessions), utilization (`min(1, active / max)`,
so an over-subscribed provider reads at most 1), and
demand (`(active + queued) / max`). Providers with no configured limit do not
appear.
Each provider also carries `blocked`, the number of waiting requests held by each
gate (`slots`, `context`, `budget`, `breaker`, `draining`), so a queue that does
not drain says which dimension is short. Auxiliary requests hold a slot and are
counted in `active` while they stream.
The snapshot also carries the most recent 100 transitions, oldest first, each
with a timestamp, provider ID, kind (`acquired`, `queued`, `released`,
`dequeued`), session ID, the active and queued counts immediately after that
transition, and — on a `queued` record — `reason`, the gate that held the
request (`slots`, `context`, `budget`, `breaker`, or `draining`). A release
handoff records `released` for the releasing session with the count it produced,
then `acquired` for the waiter.
The snapshot also carries `sessionDetails`, one record per session the dialog
renders — the sessions in the newest `PANEL_TRANSITION_LIMIT` transitions — with
its ID and the display metadata resolved from the runtime (`title`, `agent`,
`directory`, `parentID`), cached briefly so a title generated after the first
turn still appears. A session the runtime cannot read is still listed by
its ID, so a failed lookup never hides a request. Overlapping refreshes share
the one in-flight lookup while it runs, and every lookup is bounded to 2 s
(`DEFAULT_SESSION_LOOKUP_TIMEOUT_MS`), below the 5 s refetch interval: a lookup
that exceeds the bound is abandoned, it renders the bare ID for that round, its
result is discarded, and the next round starts a fresh `get`.
The server emits a `changed` event on every count-changing transition: a free
slot acquired, a request joining the wait queue, a queued request aborted, a
release that frees a slot, and a release that hands the slot to the next
waiter. Every instance forwards the shared queue's transitions, so the bar's
dialog sees them whichever location emitted them. When the fan-out gate is
configured, the snapshot also carries its `live`, `active`, `permits`,
`liveSessionIDs`, `queued`, `max`, and `capacity`. `live` counts child sessions
holding a permit, which includes a child running a tool; `active` counts the
live children that are calling the model right now, so it is the number that
agrees with the provider's `active`; `permits` counts live permits, the unit the
ceiling bounds; and `liveSessionIDs` names the child sessions behind `live`.

The desktop GUI part ships as a Psychoscript `./gui-experimental` manifest
(`gui/plugin.toml`) whose window half is plain JavaScript in `gui/init.js`, and
adds a full-width status bar in the window's bottom slot. The manifest declares
the `server-write` capability because the window half calls the plugin's RPC
methods through `Server.RpcAsync`. The bar is the only
persistent desktop surface. It is visible in every window, including Home, and
shows each provider as its in-flight slot count `active/max`, plus a separate
`+queued` badge only when something waits, so a fully loaded provider reads `8/8`
and one with two waiters reads `8/8 +2`. The slot count and the Util cell's
colour follow the raw `active / max` ratio, and the badge's colour follows
demand (`(active + queued) / max`), so an over-subscribed provider renders hot
while its Util cell shows the bounded utilization, capped at 100%;
hovering either reports how many distinct sessions hold those slots, how many
requests wait and on which gate, and the remaining new-context tokens. The
queue spans the whole server process, so the count includes requests from every
open location and from headless `opencode run` sessions attached to the same
server, which the window you are looking at may not show. A configured fan-out
gate adds one `subagents` item with its live, active, and permit counts, plus a
waiting count when a launch is actually held, so its queue is never invisible
and the gap between live children and model requests is explained in place. Clicking the
bar opens a larger **Concurrency** dialog with the
provider table, the fan-out line, and the activity feed. The bar hides itself
when no provider is configured and until the first status fetch settles. It
reads the built-in server, because the queue is process-wide and every location
returns the same snapshot.

The bar's subscription reads the compact `summary` — the provider rows and the
subagent line, without the feed or session details — and the dialog opens its own
full `status` subscription while it is open. A `changed` event refetches at most
once per coalescing window, so a burst of transitions costs one call, and a slow
interval recovers a missed event.
Each provider gets one row with its in-flight count, effective maximum, and
queue depth as absolute numbers, and its utilization and demand as percentages.
The maximum the row shows is the effective one, which adaptive control may lower;
the configured ceiling is what it grows back to.
The provider table keeps one row per provider, so its height never changes with
the number of sessions in flight; the session name lives in the activity feed
instead, where each row's session cell shows the session's title and project
directory, falling back to a short ID when the runtime cannot be read, and the
agent has its own column.
The footer bar shows each provider's ID beside its count; the session names are
dialog-only.
A row whose queue is held back carries the gates in the queued cell's tooltip,
so `active 6, queued 2` reads as the context cap, the token budget, or the slot
ceiling rather than as one undifferentiated number.
A header labels the columns, and the counts are right-aligned in tabular figures
so a row reads as one line. The numbers are coloured on an eight-anchor load scale:
dark green at 0%, light green at 100%, light yellow at 150%, orange at 200%,
light red at 250%, dark red at 300%, dark pink at 350%, and magenta from 400% on,
interpolated between those anchors and held at magenta above 400%. The token
count maps its remaining share onto that scale as
`(1 - available / capacity) * 300`, so a full bucket is dark green and an empty
one dark red. The active count and the Util cell's colour follow the raw
`active / max` load, while the queued count and demand use
`(active + queued) / max`; the Util cell's text shows the bounded utilization,
capped at 100%. The active cell's tooltip names how many distinct
sessions hold the slots, so a count that spans several locations explains
itself. Below the provider rows, a compact monospace feed
lists the recent transitions newest first as time, kind, provider, agent, queue
reason, session, and counts; it renders the newest 60 in a window three times
taller than before and scrolls. A `queued` row names why it waited: `slots full`,
`context cap`, `token budget`, `breaker open`, or `draining`. When a status fetch
fails, the bar shows `Status unavailable` and the dialog shows no provider rows,
until a later fetch succeeds.

## Development

```bash
bun install
bun test
bun run typecheck
```

## Limitations

- A provider's `burst_protection` is handled only when that provider has a
  `tokens` entry, because the budget numbers are provider-specific. A
  request-size rejection such as `cold_request_too_large` is not handled: the
  provider answers it, and the plugin neither predicts nor retries it.
- A request's size is an estimate, not the provider's count. Text is charged at
  3.5 bytes per token times the configured safety factor; an embedded image is
  charged a flat 1200 tokens because its base64 bytes would otherwise overstate
  it by orders of magnitude. Size is counted in UTF-8 bytes: a body's raw byte
  count minus the bytes of each image payload it carries. A body at or below
  256000 bytes is scanned in its raw bytes and needs no decode when it carries
  no base64 shape; the scan recognises a `;base64,` marker and a run of 2048
  characters a base64 payload is made of, counting each `\n`, `\r`, and `\/`
  escape as the character it decodes to, but not resolving `\uXXXX` escapes. A
  body above 256000 bytes, or one that matches, is decoded and parsed once. A
  body whose declared `content-length` is at or below 256000 bytes is sized by
  that header alone and is not scanned.
- An auxiliary request is charged its whole prompt to the token budget, which
  over-estimates the cached prefix a compaction shares with the conversation.
  That is the safe side: the provider rejects a burst, not a pause. A
  compaction also resets the session's body cursor once it is admitted, so the
  first primary request after it is charged its whole prompt rather than a
  delta against the transcript the compaction replaced. A title or generate
  request leaves the cursor alone.
- The queue is in memory. A server restart clears it.
- A primary request that never completes holds its slot until the user aborts
  the session or the session fails. This is intentional: the plugin has no
  timeout for a primary request. A `title` or `generate` request that fails
  before producing response headers is released immediately by its retry, or by
  its admission lease (`scheduler.auxiliaryLeaseMs`) when no retry arrives; the
  lease is always at least the client's header timeout, so the plugin never
  frees a request the client still considers alive. One whose headers have
  arrived but whose body never ends holds its slot like a primary request.

## License

MIT. See the repository [LICENSE](../../../LICENSE).
