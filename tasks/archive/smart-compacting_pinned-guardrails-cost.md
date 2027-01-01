---
description: "Reconsider smart-compacting's pinned guardrail entries: 12 of 224 session directories carry them at up to ~28.5k tokens per request, and charter-guardrail failed to load."
scope: harness-plugins/opencode_v2/smart-compacting
created: 2026-12-31T13:23:01Z
updated: 2027-01-01T15:02:40Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Reconsider the pinned guardrail entries

## Goal

Ship the guardrail-pinning policy this plugin keeps: a bounded `pinEntries` default, its measured cost stated in the README, and a test proving the chosen bound. In the 2026-12-17..31 window 12 of 224 session directories carried guardrail files totalling 1,032,252 bytes (a directory carrying all four averages about 99,783 bytes, about 28.5k tokens at 3.5 bytes/token appended to every request there), and the separate `charter-guardrail` plugin logged 6 failed-to-load lines, so this plugin's pinning is the only working guardrail injection.

## Context

- `pinEntries` in `src/options.ts` defaults to the four guardrail documents (`CHARTER.md`, `ARCHITECTURE.md`, `TESTING.md`, `SECURITY.md`); `ensurePinnedEntries` writes them through `session.instructions.entry.put` on the first `context` call and `withPinnedParts` appends them to the system parts of every request.
- The pinning design ("Pin the spec and guardrails ... so they survive every substitution") is in [smart-compacting_plugin.md](smart-compacting_plugin.md); warm-only preparation is in [smart-compacting_warm-summary-request.md](smart-compacting_warm-summary-request.md).
- Measured per-file sizes across the 12 directories: `CHARTER.md` 11 dirs, average 5,987 bytes, max 7,354; `ARCHITECTURE.md` 10 dirs, average 56,324 bytes, max 79,752 (all 10 over 32,768 bytes, 2 over 65,536); `TESTING.md` 11 dirs, average 22,129 bytes, max 76,508 (2 over 32,768, 1 over 65,536); `SECURITY.md` 11 dirs, average 14,521 bytes, max 18,293. Directories carrying all four: 10, average 99,783 bytes. The repository-root files at writing time are `CHARTER.md` 6,218 bytes and `TESTING.md` 20,465 bytes (no `ARCHITECTURE.md` or `SECURITY.md`), sum 26,683 bytes, `ceil(26,683 / 3.5) = 7,624` tokens — a dated illustration, not a check.
- The estimator omits the pinned entries appended after the estimate ([smart-compacting_estimator-calibration.md](smart-compacting_estimator-calibration.md), whose `## Approach` item beginning "Include the pinned instruction entries as a separate term" and `## Acceptance` item beginning "`estimateRequestSize` called with the guardrail entries adds an entry whose key is absent from `system`" own the pinned-entries estimate term), so the pinned size is also uncounted in the trigger.

## Approach

1. Bound the default `pinEntries` by entry size: keep the four-document default and skip any entry whose UTF-8 byte size exceeds 65,536 bytes (64 KiB). The threshold sits above the measured `ARCHITECTURE.md` average (56,324 bytes) and keeps 40 of the 43 measured guardrail files: `CHARTER.md` (11 dirs, average 5,987, max 7,354), `SECURITY.md` (11 dirs, average 14,521, max 18,293), `TESTING.md` (11 dirs, average 22,129, max 76,508; 2 over 32,768, 1 over 65,536), and `ARCHITECTURE.md` (10 dirs, average 56,324, max 79,752; 2 over 65,536). It caps one entry at about 18.7k tokens (65,536 / 3.5) and skips the 3 measured entries over 64 KiB (2 `ARCHITECTURE.md`, 1 `TESTING.md`); an earlier 32,768-byte draft bound would have skipped `ARCHITECTURE.md` in all 10 measured directories.
2. Implement the bound in `ensurePinnedEntries` in `src/index.ts`: for each configured entry that exists, pin it when its byte size is at most 65,536 bytes and skip it otherwise, recording the skip through the plugin's `warn` helper with the entry's key and byte size. The pinned-entries estimate impact stays with `tasks/archive/smart-compacting_estimator-calibration.md`; this task does not change the estimator.
3. Rewrite the existing `pinEntries` bullet in the package `README.md` in place so one canonical statement records the bounded policy and the measured cost of the default set at the repository root, taken at implementation time as the byte size `wc -c` reports for each root guardrail file of the default set that exists, recording the file list and sizes the measurement returned, their sum, and the token estimate `Math.ceil(sum / 3.5)` at 3.5 bytes/token, beside the dated 2026-12-17..31 window baseline (12 of 224 session directories, 1,032,252 bytes).

**Out of scope:** fixing the `charter-guardrail` plugin's load failures; the estimator formula and the pinned-entries estimate term, which `tasks/archive/smart-compacting_estimator-calibration.md` owns.

## Acceptance

- The README `pinEntries` bullet, rewritten in place with no second canonical statement left, states the bounded policy (default four-document set, entries over 65,536 bytes skipped) and the measured cost of the default set at the repository root: the byte size `wc -c` reports at implementation time for each root guardrail file of the default set that exists, with the file list and sizes the measurement returned, their sum, and the token estimate `Math.ceil(sum / 3.5)` at 3.5 bytes/token, the protocol stated so the arithmetic reproduces, beside the dated 2026-12-17..31 window baseline the task Goal quotes (12 of 224 session directories, 1,032,252 bytes), and states the measured per-file basis (40 of 43 measured entries kept; the 3 over 64 KiB skipped).
- A directory with guardrail files pins each entry whose UTF-8 byte size is at most 65,536 bytes and, for each entry over it, records the skip through the plugin's `const warn = (...args: unknown[])` helper in `src/index.ts`, naming the skipped entry's key and size; `bun test` covers both branches with boundary fixtures — a 65,536-byte entry pinned and a 65,537-byte entry skipped — capturing `console.warn` for the skip line.
- `bun test` and `bun run typecheck` pass.
