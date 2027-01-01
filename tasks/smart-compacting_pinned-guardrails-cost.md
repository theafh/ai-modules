---
description: "Reconsider smart-compacting's pinned guardrail entries: 13 of 206 session directories carry them at up to ~27.8k tokens per request, and charter-guardrail failed to load."
scope: harness-plugins/opencode_v2/smart-compacting
created: 2026-12-31T13:23:01Z
updated: 2027-01-01T08:38:37Z
status: ready
reported-by: Andreas Hoffmann
---

# Reconsider the pinned guardrail entries

## Goal

Ship the guardrail-pinning policy this plugin keeps: a bounded `pinEntries` default, its measured cost stated in the README, and a test proving the chosen bound. In the 2026-12-17..31 window 13 of 206 session directories carried guardrail files totalling 1,111,316 bytes (a directory carrying all four averages about 97 KB, about 27.8k tokens at 3.5 bytes/token appended to every request there), and the separate `charter-guardrail` plugin logged 6 failed-to-load lines, so this plugin's pinning is the only working guardrail injection.

## Context

- `pinEntries` in `src/options.ts` defaults to the four guardrail documents (`CHARTER.md`, `ARCHITECTURE.md`, `TESTING.md`, `SECURITY.md`); `ensurePinnedEntries` writes them through `session.instructions.entry.put` on the first `context` call and `withPinnedParts` appends them to the system parts of every request.
- The pinning design ("Pin the spec and guardrails ... so they survive every substitution") is in [smart-compacting_plugin.md](archive/smart-compacting_plugin.md); warm-only preparation is in [smart-compacting_warm-summary-request.md](archive/smart-compacting_warm-summary-request.md).
- The estimator omits the pinned entries appended after the estimate ([smart-compacting_estimator-calibration.md](smart-compacting_estimator-calibration.md), whose `## Approach` step 2 and `## Acceptance` item 4 own the pinned-entries estimate term), so the pinned size is also uncounted in the trigger.

## Approach

1. Bound the default `pinEntries` by entry size: keep the four-document default and skip any entry whose UTF-8 byte size exceeds 32,768 bytes (32 KiB). The threshold sits above this repository's root guardrail files as measured with `wc -c` at writing time (`CHARTER.md` 6,218 bytes, `TESTING.md` 20,465 bytes — a dated illustration, not a check) and above the ~24 KB per-document average of the measured 97 KB four-document directories, while capping one entry at about 9.4k tokens (32,768 / 3.5).
2. Implement the bound in `ensurePinnedEntries` in `src/index.ts`: for each configured entry that exists, pin it when its byte size is at most 32,768 bytes and skip it otherwise, recording the skip through the plugin's `warn` helper with the entry's key and byte size. The pinned-entries estimate impact stays with `tasks/smart-compacting_estimator-calibration.md`; this task does not change the estimator.
3. Rewrite the existing `pinEntries` bullet in the package `README.md` in place so one canonical statement records the bounded policy and the measured cost of the default set at the repository root, taken at implementation time as the byte size `wc -c` reports for each root guardrail file of the default set that exists, recording the file list and sizes the measurement returned, their sum, and the token estimate `Math.ceil(sum / 3.5)` at 3.5 bytes/token, beside the dated 2026-12-17..31 window baseline (13 of 206 session directories, 1,111,316 bytes).

**Out of scope:** fixing the `charter-guardrail` plugin's load failures; the estimator formula and the pinned-entries estimate term, which `tasks/smart-compacting_estimator-calibration.md` owns.

## Acceptance

- The README `pinEntries` bullet, rewritten in place with no second canonical statement left, states the bounded policy (default four-document set, entries over 32,768 bytes skipped) and the measured cost of the default set at the repository root: the byte size `wc -c` reports at implementation time for each root guardrail file of the default set that exists, with the file list and sizes the measurement returned, their sum, and the token estimate `Math.ceil(sum / 3.5)` at 3.5 bytes/token, the protocol stated so the arithmetic reproduces, beside the dated 2026-12-17..31 window baseline the task Goal quotes (13 of 206 session directories, 1,111,316 bytes).
- A directory with guardrail files pins each entry whose UTF-8 byte size is at most 32,768 bytes and, for each entry over it, records the skip through the plugin's `const warn = (...args: unknown[])` helper in `src/index.ts`, naming the skipped entry's key and size; `bun test` covers both branches, capturing `console.warn` for the skip line.
- `bun test` and `bun run typecheck` pass.
