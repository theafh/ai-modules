---
description: "Budget the plugin's local queue deadline together with the relay's queue deadline so both waits fit inside the client's 300 s header timeout."
scope: harness-plugins/opencode_v2/request-concurrency-queue
created: 2026-12-18T17:23:39Z
updated: 2026-12-19T10:53:44Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Budget the local queue deadline against the relay queue deadline

## Goal

The plugin's local `scheduler.queueDeadlineMs` and the relay's configured
`queue_deadline_ms` are validated and documented as one budget that fits inside
the client's 300000 ms header timeout, so a request queued locally and then at
the relay does not die at the client while still waiting.

## Context

The deployed plugin config sets `scheduler.queueDeadlineMs` to 240000 ms
(`config.example.json` carries the same example), and the local gateway config
sets `queue_deadline_ms` to 240000 ms. The client header timeout is 300000 ms
(the value `src/scheduler.ts` and the auxiliary lease validation already name),
so the two waits can consume 480000 ms and the client kills the request before
either deadline reports a named refusal. `src/scheduler.ts`'s
`queueDeadlineMs` doc says the value is kept below the client's header timeout,
but it does not account for the relay's second queue; `README.md`'s queue
section repeats that single-leg guidance. The gateway architecture states that
a local queue deadline plus the relay's must fit inside the client header
timeout.

## Approach

- Add an optional `scheduler.relayQueueDeadlineMs` config/options field
  (default `0` meaning no relay queue or unknown) alongside `queueDeadlineMs`,
  expose it in the status/config snapshot and save path, including the
  `gui/init.js` dialog (`seedEditors`, `currentConfigSnapshot`, and a
  `relayQueueDeadlineMs` field row beside the queue-deadline row, whose help
  text states the two-leg budget), and validate that
  when both values are positive their sum is strictly less than the client
  header timeout of 300000 ms; reject the bad pair at load and save with an
  error naming both fields. Keep `queueDeadlineMs: 0` as the no-local-deadline
  sentinel and keep the existing non-negative integer validation. Give
  `relayQueueDeadlineMs` the same non-negative integer validation as
  `queueDeadlineMs` at both load (`resolveScheduler`) and save (`saveConfig`'s
  scheduler field loop), so a negative or fractional value is rejected before
  the sum check runs.
- Update `config.example.json` to a pair that leaves room inside 300000 ms
  (for example `queueDeadlineMs: 50000` and `relayQueueDeadlineMs: 240000`),
  and update `README.md` and the scheduler doc comment to state the two-leg
  budget and that a deployed config must use a fitting pair. Note that the
  deployed `~/.config/opencode/request-concurrency-queue.json` must be updated
  separately when this lands; do not edit user config from the repo.
- Add tests for the accepted pair, the rejected sum at and above the timeout,
  the zero/disabled combinations, config round-trip through save/status, and
  the example file's values.

**Out of scope:** Reading the relay's configuration file directly from the
plugin; changing the client header timeout; changing the relay's
`queue_deadline_ms` validation or default; changing the scheduler's queue
ordering.

## Acceptance

- Loading or saving a config with positive `queueDeadlineMs` and
  `relayQueueDeadlineMs` whose sum is `>= 300000` fails with an error naming
  both fields; a negative or fractional `relayQueueDeadlineMs` is rejected at
  load and save; a fitting pair and the zero combinations load and round-trip
  through the status/config surface, and a dialog save through `gui/init.js`
  round-trips `relayQueueDeadlineMs`.
- `config.example.json`, `README.md` and the scheduler doc comment state the
  two-leg budget and carry a fitting example, and the prior single-leg passages
  — `README.md` "Set it below the client's header timeout (240000 against a
  300000 ms default) to turn a queue death into a named error." and
  `src/scheduler.ts` "Kept below the client's own header timeout, so a request
  is never killed silently while it is still queued." — are replaced so one
  canonical two-leg statement remains; `bun test` and `bun run typecheck` pass
  for the package.
