---
description: "Make the request-concurrency-queue token-config schema, loader, and save validator agree on one domain, so a config the plugin loads can be reported by the config RPC and saved back unchanged."
scope: harness-plugins/opencode_v2/request-concurrency-queue
created: 2026-12-04T16:08:41Z
updated: 2026-12-04T16:08:41Z
status: open
reported-by: Andreas Hoffmann
---

# Align the token-config schema with what the loader and save accept

## Goal

The token-config schema, the config-file loader, and the save validator accept the same domain. A configuration the plugin loads is reported by the `config` RPC without violating its own declared schema, and an unchanged save of that configuration succeeds.

## Context

- `src/rpc.ts`, `tokenConfigSchema`: declares `capacity` and `refillPerMinute` as `integer` with minimum 1, and `safetyFactor` as a number in [0.1, 10]. The same `configSnapshotSchema` is both the `config` output and the `save` input.
- `src/index.ts`, `resolveTokenBudgets`: validates only that `safetyFactor` is a finite number greater than zero; it never checks `capacity` or `refillPerMinute`.
- `src/budget.ts`, the `TokenBudget` constructor and `reconfigure`: accept any finite positive `capacity` and `refillPerMinute`.
- `src/index.ts`, `configSnapshot`: copies `budget.capacity`, `budget.refillPerMinute`, and `budget.safetyFactor` from the live bucket into the `tokens` map.
- `src/index.ts`, `saveConfig`: rejects a non-integer `capacity` or `refillPerMinute` and a non-positive `safetyFactor`, so an unchanged save of a fractional loaded budget fails even without RPC-layer validation.
- Prior art: [config validation and save](archive/rcq_config-validation-and-save.md) decided the loader's `safetyFactor` rule as "a finite number greater than zero" and did not integer-check `capacity`/`refillPerMinute`; the schema's integer and [0.1, 10] constraints drifted from that decided contract.

## Approach

Make the schema describe the loader's real contract and make the save validator accept the same domain:

- In `src/rpc.ts`, widen `tokenConfigSchema`: `capacity` and `refillPerMinute` as `number` with an exclusive minimum of 0, and `safetyFactor` as `number` with an exclusive minimum of 0 and no maximum. This matches `resolveTokenBudgets` and `TokenBudget`.
- In `src/index.ts`, change `saveConfig`'s token validation from integer checks to finite-positive checks for `capacity` and `refillPerMinute`, matching the loader.
- Keep the GUI's number inputs as they are; they already send `Number(value)` and are not the source of the drift.
- Add a schema test that asserts the declared domain matches the loader: a config accepted by `resolveTokenBudgets` produces a `config` payload that validates against `tokenConfigSchema`, and a fractional capacity round-trips through `config` then `save`.

**Out of scope:** Rounding or clamping operator values, which would silently change what the operator wrote.

## Acceptance

- A schema test passes: a token config with a fractional `capacity` and `refillPerMinute` and a `safetyFactor` outside [0.1, 10] is accepted by `resolveTokenBudgets`, reported by `configSnapshot`, and validates against `tokenConfigSchema`.
- A save test passes: the same configuration round-trips through `configSnapshot` into `saveConfig` and succeeds, and the file holds the same values.
- A test proves the schema's `capacity` and `refillPerMinute` reject zero and negative values, so the widened domain is still bounded below.
- The package `bun test` and `tsc --noEmit` pass.
