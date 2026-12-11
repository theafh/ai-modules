---
description: "Make the request-concurrency-queue token-config schema, loader, and save validator agree on one domain, so a config the plugin loads can be reported by the config RPC and saved back unchanged."
scope: harness-plugins/opencode_v2/request-concurrency-queue
created: 2026-12-04T16:08:41Z
updated: 2026-12-07T21:04:07Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: "Andreas Hoffmann"
design-extended: false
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
- Prior art: [config validation and save](rcq_config-validation-and-save.md) decided the loader's `safetyFactor` rule as "a finite number greater than zero" and did not integer-check `capacity`/`refillPerMinute`; the schema's integer and [0.1, 10] constraints drifted from that decided contract.

## Approach

Make the schema describe the loader's real contract and make the save validator accept the same domain:

- In `src/rpc.ts`, widen `tokenConfigSchema`: `capacity` and `refillPerMinute` as `number` with an exclusive minimum of 0, and `safetyFactor` as `number` with an exclusive minimum of 0 and no maximum. This matches `resolveTokenBudgets` and `TokenBudget`.
- In `src/index.ts`, change `saveConfig`'s token validation from integer checks to finite-positive checks for `capacity` and `refillPerMinute`, matching the loader.
- Keep the GUI's number inputs as they are; they already send `Number(value)` and are not the source of the drift. The bundle still embeds the token schema, so rebuild it with `bun run build:gui` and commit the regenerated `dist/gui.cjs`, leaving one published `./gui-experimental` artifact that carries the widened schema.
- Add a schema test that reads the declared domain from the exported `statusRpc` definition — `statusRpc.methods.config.output.properties.tokens.additionalProperties`, the same object `statusRpc.methods.save.input` carries — and asserts its declared keywords for `capacity`, `refillPerMinute`, and `safetyFactor`, following the keyword-assertion pattern in `test/status.test.ts`. The test adds no runtime validator: the schema stays plain JSON Schema with no runtime dependency, as `src/rpc.ts` documents. The same test builds a `configSnapshot` from a config accepted by `resolveTokenBudgets` and asserts its reported values lie inside that declared domain, then round-trips a fractional capacity through `config` and `save` with a `tempFile()` path, so the round-trip never reads or writes the operator's config file.

**Out of scope:** Rounding or clamping operator values, which would silently change what the operator wrote.

## Acceptance

- A schema test passes: a token config for two providers, each with a fractional `capacity` and `refillPerMinute` and with `safetyFactor` values of `0.05` and `20` — one below the old minimum, one above the old maximum — is accepted by `resolveTokenBudgets`, reported by `configSnapshot`, and every reported value lies inside the domain declared by `statusRpc.methods.config.output.properties.tokens.additionalProperties`.
- A save test passes: the same configuration round-trips through `configSnapshot` into `saveConfig` with a `tempFile()` path (the helper in `test/config.test.ts`), succeeds, and that file holds the same values.
- A save-rejection test passes: `saveConfig` returns `ok: false` with an error naming the offending field, and writes nothing, when `capacity` or `refillPerMinute` is `0`, a negative value, or a non-finite value.
- A test asserts the declared domain for `capacity` and `refillPerMinute` excludes 0 and negative values, so the widened domain is still bounded below.
- The package `bun test` and `tsc --noEmit` pass, including `test/panel.test.ts`'s bundle-match test: a fresh build of `src/gui.tsx` matches the committed `dist/gui.cjs`, proving the published `./gui-experimental` export carries the widened schema rather than the old bounds.
