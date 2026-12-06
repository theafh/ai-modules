---
description: "Correct the request-concurrency-queue README claims that drift from the code, and bring the package root entry under the typecheck and test gates."
scope: harness-plugins/opencode_v2/request-concurrency-queue
created: 2026-12-04T16:08:41Z
updated: 2026-12-06T20:16:48Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Correct the README claims and gate the package entry

## Goal

The package README states what the code does for the footer bar, the plugin options, the provider-row maximum, and the 429 width rule. The package root `index.ts`, which is the `exports["."]` target, is covered by `tsc --noEmit` and by a test that loads it.

## Context

- `README.md`, the footer-bar sentence "The footer bar keeps one count per provider; the names are dialog-only": the bar renders each provider's ID next to its count in `src/gui.tsx` (`request-concurrency-bar-provider`).
- `README.md`, the Options table and the precedence list: they name only `providers`, `maxConcurrency`, and `log`, but `src/index.ts` reads `tokens`, `scheduler`, `subagents`, `adaptive`, and `reloadGraceMs` from `ctx.options` with precedence over the config file. The file-level `maxConcurrency` is read by `resolveProviderLimits` but the Configuration section never documents it.
- `README.md`, "Each provider gets one row with its in-flight count, configured maximum": the row renders `provider.max`, the effective maximum adaptive control may lower, while the configured value is `ceiling` and is not rendered.
- `README.md`, "Any other `429` is a slot shortage and narrows the width instead": `recordFailure` returns immediately when `store.adaptive` is false, so with the default adaptive-off setting a non-burst 429 does not narrow the width.
- `tsconfig.json`, `include`: lists `src`, `test`, and `vite.config.ts`, not the root `index.ts`. Every test imports `../src/index.js`, and the only assertion about the root entry is an existence check, so a drifted re-export ships unnoticed.
- Prior art: the README was last corrected for the config dialog in [provider ceiling and dialog](rcq_provider-ceiling-and-dialog.md) and [live config reporting](rcq_live-config-reporting.md); neither touched these sentences.

## Approach

- **Footer bar.** "The names are dialog-only" means provider names, not session names: the bar renders each provider's ID (`request-concurrency-bar-provider`) beside its count, so the sentence is false as written. Rewrite it to say the bar shows each provider's ID and count, and the dialog carries the session names; the adjacent session-name sentence in the provider-table passage already reads that way and stays as written.
- **Options.** Extend the Options table and the precedence list's first tier to name every option `src/index.ts` reads from `ctx.options`. The Options table owns each option's name, type, and default, with a one-line meaning in its Meaning column; the Configuration section keeps the per-key detail and JSON example it already carries and gains the file-level `maxConcurrency` meaning. The precedence tier names only the keys.
- **Provider row maximum.** Rewrite the sentence to say the row shows the effective maximum, noting the configured ceiling is what adaptive control grows back to.
- **429 width.** Qualify the sentence: a non-burst 429 narrows the width only when `adaptive` is enabled; otherwise it is a slot shortage with no width change.
- **Package entry.** Add `index.ts` to `tsconfig.json`'s `include`, and add a test that imports the root entry and asserts its default is the defined plugin.

**Out of scope:** Rewriting the README's full Behavior section; only the four drifting statements above change.

## Acceptance

- `README.md` states that the footer bar shows each provider's ID, that the row's maximum is the effective maximum, and that a non-burst 429 narrows the width only with `adaptive` enabled; no sentence carries the old wording.
- `README.md`'s Options table gives every option `src/index.ts` reads from `ctx.options` a row with a non-empty Type cell, a non-empty Default cell, and a one-line Meaning; the precedence list's first tier names those same options without restating their types, defaults, or meanings; and the Configuration section documents the file-level `maxConcurrency`.
- `tsconfig.json`'s `include` lists `index.ts`, and a test imports the root entry and asserts its default is strictly equal to the default exported by `src/index.ts`.
- `bun run typecheck` and `bun test` both pass.
