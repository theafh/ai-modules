---
description: "Rearrange the Concurrency dialog's activity rows, triple the feed's visible height, reclaim the gap after the provider column, and name each queued request's reason."
scope: "harness-plugins/opencode_v2/request-concurrency-queue and its wiki page"
created: 2026-12-01T09:29:42Z
updated: 2026-12-01T16:47:20Z
status: implemented
implemented-by: Andreas Hoffmann
design-extended: true
reported-by: Andreas Hoffmann
---

# Densify the concurrency activity feed and name each queue reason

## Goal

The Recent activity list in the Concurrency dialog becomes the dialog's main surface instead of a short footnote at the top of a mostly empty window:

- the list is three times taller, so it shows roughly three times as many transitions at the dialog's default size;
- every row packs to the left, with the dead space after the provider column reclaimed for the session name;
- a row reads `time · kind · provider · agent · queue reason · session · counts`;
- a `queued` row states a short, clear reason why that request is waiting, so a stuck queue explains itself without hovering a tooltip.

The provider table, the subagent line, the window-bottom bar, and the Config tab keep their current behaviour.

## Context

The feed already exists end to end. `TransitionRecord` in `src/rpc.ts` carries the timestamp, provider ID, kind, session ID, and the active and queued counts. `src/store.ts` appends one record per transition from the scheduler's `onChange` callback into a bounded `TransitionBuffer`. `src/status.ts` turns records into `TransitionRow` values and resolves the session's display detail, and `src/gui.tsx` renders the rows. `src/panel-style.ts` holds the row grid and the feed's height cap.

The feed's origin and its shipped shape are recorded in [the activity-feed task](archive/plugin_concurrency-activity-feed.md): the bounded ring buffer, the four transition kinds, the newest-first rendering, and the capped, scrolling window. The grid this task rewrites was settled in [the panel-layout task](archive/plugin_concurrency-panel-layout-and-colour-scale.md), which aligned the feed into columns with a kind badge. Both tasks are archived `finished`, so their design stands as shipped and this task revises it rather than reopening either.

Three facts shape the work:

- **The agent name already arrives, joined into the wrong field.** `TransitionRow.sessionMeta` is `agent · project`, built in `transitionRow` from the session detail's `agent` and the directory name. The agent the request asks to place after the provider — `build`, `plan`, `general` — is therefore present but inseparable from the project name, which is why the session cell currently reads `title · agent · project`.
- **The queue reason is new data.** `ProviderStatus.blocked` reports a `BlockedCounts` of `slots`, `context`, `budget`, `breaker`, and `draining` for the provider as a whole, and `blockedLabel` already names those gates in a tooltip. Nothing records which gate held one particular request, so no per-row reason can be derived from the snapshot today. The scheduler's `blocked()` walks its own waiter list to classify each one, and that classification exists only as an aggregate count.
- **The middle gap is a grid track, not padding.** The feed row's grid is `auto 5em minmax(0, 0.6fr) minmax(0, 1.6fr) auto`, so the provider track claims 0.6 of the free fraction while its text is a single short word, and the slack sits between the provider and the session name.

The dialog opens with `size="x-large"` in `StatusDialog`. The host's `UiDialogProps` documents `x-large` as its largest size (up to 980 by 600px, smaller in a small window), so the enumerated size cannot be raised and a wider dialog can only come from the content box.

The live sibling [the background status load task](plugin_rcq-background-status-load.md) edits the same status path — `src/status.ts`, `src/store.ts`, and `src/gui.tsx` — and the same wiki page, and its goal removes background status work. The retained 100 still leaves the 60 rendered rows ample headroom under either background-load model, so the two changes are coherent together and neither is a prerequisite for the other.

## Approach

### Split the agent out of the session cell

In `src/status.ts`, replace `TransitionRow.sessionMeta` with two fields: `agent` (the session detail's `agent`) and `project` (the directory name from `directoryName(detail?.directory)`). Render the session cell as `title · project`, since the agent now has its own column. Keep the row's `sessionID`, which is what the row is matched by, and keep the title fallback to the short session ID when no detail resolved.

Update the existing `sessionMeta` readers in the same pass so the Acceptance's `bun test` and `bun run typecheck` stay green: the session cell's tooltip in `src/gui.tsx` (the `transition.sessionMeta` reads inside the `request-concurrency-feed-session` cell) rebuilds from `sessionID` and the new `project`; the `test/status.test.ts` assertions that set `sessionMeta` to `general · no-cms` and expect it to be empty move to `agent` and `project`; and the `test/panel.test.ts` assertion that the rendered markup contains `general · no-cms` moves to the agent and project now rendered in their separate cells.

### Record the gate that parked each request

In `src/scheduler.ts`, extract the per-waiter gate classification that `blocked()` performs into one private helper returning the gate that holds a given waiter, and have `blocked()` count through that same helper so the two cannot drift. Export the gate as a `QueueGate` union of `"slots"`, `"context"`, `"budget"`, `"breaker"`, and `"draining"`.

Carry it on the transition: `SchedulerTransition` gains an optional `gate`, and the `queued` transition emitted at the park site sets it. `src/store.ts` copies it into the appended record as `reason` only when a gate is present, so a gate-less record keeps its six keys. `TransitionRecord` in `src/rpc.ts` gains `reason?: QueueGate`, and `transitionSchema` declares the property as an optional enum — the schema sets `additionalProperties: false`, so an undeclared field would fail snapshot validation. The value stays out of `required`. Update the `TransitionRecord` doc comment in the same file, which currently says a record holds identifiers and counts only, to name the recorded gate.

A reason is recorded at the moment the request joins the queue and describes that moment. A later gate change does not rewrite the row, so the feed reads as a history of why each request waited rather than a live re-derivation.

Only a waiter a gate actually holds becomes a `queued` row. In `src/scheduler.ts` `enqueue`, the park site emits `queued` for every waiter that misses the immediate-admission path, so a request that arrives behind an existing waiter but could be admitted at once is reported as queued with no holding gate. Guard that emission with the same per-waiter classifier and set `gate` only when one holds the waiter: a waiter that can be admitted is admitted without a `queued` transition, extending the existing rule that a request fitting a free slot is not reported as a queue transition. Every emitted `queued` transition therefore carries a gate, so every `queued` row states why it waited.

Three existing assertions pin the record's exact shape and must move with it: the `test/plugin.test.ts` assertions that compare `Object.keys(transition).sort()` against the six-key list, and the `test/store.test.ts` assertion that compares the whole transition array with `toEqual`. Update each so a record that carries no gate still matches exactly the six keys, while a `queued` record that carries one adds `reason`; the store array's `queued` entry then matches with `reason: "slots"`.

In `src/status.ts`, map each gate to one short label, and leave the reason empty for every other transition kind:

| gate | label |
| --- | --- |
| `slots` | `slots full` |
| `context` | `context cap` |
| `budget` | `token budget` |
| `breaker` | `breaker open` |
| `draining` | `draining` |

### Pack the row to the left

In `src/panel-style.ts`, replace the feed row's track list with seven tracks in the target order: time, kind, provider, agent, reason, session, counts. Keep the provider, agent, and reason tracks bounded by their content rather than by a fraction, and give the session track the only `fr`, so the session name absorbs whatever slack is left and truncates in it:

```text
grid-template-columns: auto 5em minmax(0, max-content) minmax(0, max-content) minmax(0, max-content) minmax(0, 1fr) auto;
```

Keep the provider's existing ellipsis rules so a long provider ID still clips, and keep the counts right-aligned at the end of the row.

### Triple the feed's height

Raise the feed's `max-height` from `12em` to `36em`, exactly three times the current cap, and keep its own `overflow-y: auto` so the list scrolls inside the dialog instead of growing the dialog. Then raise the two limits that decide how much history exists to show: `PANEL_TRANSITION_LIMIT` in `src/status.ts` from 20 to 60, and `TRANSITION_LIMIT` in `src/store.ts` from 50 to 100. The rendered window cannot outgrow the retained buffer, and 100 retained leaves the 60 rendered rows ample headroom. Doubling the buffer rather than tripling it keeps a background cost in check: the window-bottom bar fetches a snapshot every 5 seconds and on every transition whether or not the dialog is open, and `createSessionDescriber` walks every session ID in the feed on each fetch, so the retained count is paid continuously rather than only while the dialog is open.

`test/store.test.ts`'s `TransitionBuffer` cap test loops to `TRANSITION_LIMIT` but asserts a literal `50` and appends `transition(50)`; update it, including its title, to derive its expected length and overflow index from `TRANSITION_LIMIT`, so the raised constant keeps `bun test` (Acceptance item 1) green.

### Fit the seven columns by construction

The row grid packs the columns to the left without a measurement step and without a width override. The three bounded tracks (provider, agent, reason) are `max-content`, so each sizes to its label, while the session track, the only `fr`, absorbs the remaining width and truncates its name through the session cell's existing ellipsis rule. A long provider ID keeps its existing ellipsis rule. The dialog keeps `size="x-large"`, the host's largest enumerated size, and no content-box width is set, because `UiDialogProps` exposes no width prop and no repository code shows a child width widening the dialog.

### Rebuild the shipped bundle and update the docs

`test/panel.test.ts` asserts that the committed `dist/gui.cjs` matches a fresh build of `src/gui.tsx`, so run `bun run build:gui` and include the rebuilt bundle in the change. Rewrite every shipped `README.md` passage that states the feed's recorded fields or its rendered shape, replacing each false statement in place rather than appending a correction beside it. The panel section's feed sentence currently names the timestamp, kind, provider, session, and counts in the old order and ends `it renders the newest 20 and scrolls`: rewrite it to state the new order, the five reason labels, the taller window, and the rendered window size. The snapshot section's `The snapshot also carries the most recent 50 transitions` sentence: rewrite the count to 100 and add the recorded reason to the fields it enumerates. The passage stating that the feed records identifiers and counts only gains the queue gate that held each waiting request beside the identifiers and counts, keeping its privacy clause. The row description's ``each row's session cell shows the session's title and `agent · project` `` sentence: rewrite it so the session cell shows `title · project` and the agent has its own column.

Then bring the wiki page that records the shipped feed in line with the code in the same pass, rewriting each passage in place rather than appending a correction beside it: `wiki/concepts/request-concurrency-queue.md` — the transition-buffer sentence adds the recorded `reason` to the fields a transition carries; the sentence stating that the feed records identifiers and counts only now names the queue gate that held each waiting request beside the identifiers and counts, keeping its privacy clause; the feed sentence and the separate session-cell sentence carry the row order and session cell from the `## Goal` and the gate-to-label table above; the page names the retained and rendered windows by `TRANSITION_LIMIT` and `PANEL_TRANSITION_LIMIT` rather than frozen counts, following the page's own rule against drift-prone inventory numbers; and its `updated` date moves to the ship date. Record that page edit as an entry in `wiki/log.md` naming the page and dated the page's `updated` date.

**Out of scope:**

- Live per-request reason tracking that re-derives a still-waiting request's current gate on every status refresh; the recorded entry reason is the deliverable.
- Sorting, filtering, or searching the feed.

## Acceptance

- `bun test` and `bun run typecheck` pass inside `harness-plugins/opencode_v2/request-concurrency-queue`, and `make plugin-test` passes at the repository root.
- A `test/panel.test.ts` assertion proves the rendered feed row's cells appear in the order time, kind, provider, agent, reason, session, counts, checked by each cell's position in the rendered markup rather than by its presence anywhere in the row. The same file proves the session cell renders the title followed by the project, and that the agent text appears in the agent cell and not in the session cell.
- A `test/panel.test.ts` assertion walks the five-row gate-to-label table and proves each gate renders its label in the reason cell: transitions carrying `reason: "slots"`, `"context"`, `"budget"`, `"breaker"`, and `"draining"` render `slots full`, `context cap`, `token budget`, `breaker open`, and `draining` respectively, and a transition of each other kind renders an empty reason cell.
- A `test/status.test.ts` assertion proves `transitionRow` fills `agent` from the session detail's agent, fills `project` from the directory name, and leaves both empty for a transition whose session detail could not be resolved.
- A `test/scheduler.test.ts` assertion proves the `queued` transition carries the gate that held it: a request parked against a full slot ceiling records `slots`, and one parked on an exhausted token budget records `budget`. The same file proves `blocked()` still reports its counts through the shared classifier.
- A `test/scheduler.test.ts` assertion proves every emitted `queued` transition carries a `gate`, and that a request arriving behind an existing waiter that can be admitted at once produces no `queued` transition.
- A `test/store.test.ts` assertion proves `snapshotOf(store).transitions` carries `reason: "slots"` on the `queued` record its parked request produced, and the status output schema test in `test/plugin.test.ts` proves `output.properties.transitions.items.properties.reason` declares the `slots`, `context`, `budget`, `breaker`, and `draining` enum and is absent from `items.required`.
- `test/plugin.test.ts` and `test/store.test.ts` pin the transition record's shape to the six existing keys plus an optional `reason`: a transition that carries no gate matches exactly those six keys, and the `queued` record in `test/store.test.ts` matches those six keys plus `reason: "slots"`.
- A `test/store.test.ts` assertion proves the raised retention directly: `TRANSITION_LIMIT` is `100` and the buffer retains `100` entries after `100` appends. A `test/panel.test.ts` assertion proves `PANEL_TRANSITION_LIMIT` is `60`, and the existing render-count assertion feeds `PANEL_TRANSITION_LIMIT + 5` transitions and renders `60` rows. The buffer's retained count is at least the rendered count, so the taller window always fills.
- A stylesheet assertion proves `PANEL_STYLE` caps the feed at `36em` and no longer carries the `12em` cap, that the feed row's grid declares exactly one `fr` track on the session column and `max-content` on the provider, agent, and reason tracks, and that the session cell keeps its ellipsis truncation rules.
- `bun run build:gui` writes a `dist/gui.cjs` byte-identical to the committed one, and the bundle-match test in `test/panel.test.ts` passes.
- The package `README.md` states the shipped feed in each passage that describes it, and each rewritten passage supersedes its stale counterpart: the panel section gives the new row order, the five reason labels, and the three-times-taller window, and no longer reads `it renders the newest 20 and scrolls` nor carries the old five-field enumeration `timestamp, kind, provider, session, and counts`; the snapshot section names the retained transition count as 100, lists the recorded reason among a transition's fields, and no longer reads `the most recent 50 transitions`; the row description gives the session cell as `title · project` with the agent in its own column, and the file no longer carries the old `agent · project` session-cell wording; the feed's field passage names the queue gate beside the identifiers and counts and keeps its privacy clause, and no longer reads `records identifiers and counts only`; and the feed sentence gives the rendered window size. The check asserts each old phrase is absent from the file with line wrapping collapsed to single spaces, so an appended correction beside the old statement fails it.
- The wiki page that records the shipped feed matches the code and the README, checked in `test/panel.test.ts` beside the existing README assertion: `wiki/concepts/request-concurrency-queue.md` states the seven-cell row order, the session cell as `title · project` with the agent in its own column, the retained and rendered windows by naming `TRANSITION_LIMIT` and `PANEL_TRANSITION_LIMIT` rather than frozen counts, and the recorded `reason` field with its five labels, and no longer carries the session-cell wording `agent · project`, the feed field list `their timestamp, kind, provider, session, and counts`, nor the clause `records identifiers and counts only`; and `wiki/log.md` carries an entry naming that page and dated the page's `updated` date. The check collapses line wrapping to single spaces before matching and selects that page-and-date entry rather than the log's newest entry, so a skipped log entry fails it while a later wiki edit, including another task's, leaves it passing.
