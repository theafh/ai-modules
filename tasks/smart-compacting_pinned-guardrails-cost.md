---
description: "Reconsider smart-compacting's pinned guardrail entries: 13 of 206 session directories carry them at up to ~27.8k tokens per request, and charter-guardrail failed to load."
scope: harness-plugins/opencode_v2/smart-compacting
created: 2026-12-31T13:23:01Z
updated: 2026-12-31T13:23:01Z
status: open
reported-by: Andreas Hoffmann
---

# Reconsider the pinned guardrail entries

## Goal

Ship the guardrail-pinning policy this plugin keeps: a bounded `pinEntries` default, its measured cost stated in the README, and a test proving the chosen bound. In the 2026-12-17..31 window 13 of 206 session directories carried guardrail files totalling 1,111,316 bytes (a directory carrying all four averages about 97 KB, about 27.8k tokens at 3.5 bytes/token appended to every request there), and the separate `charter-guardrail` plugin logged 6 failed-to-load lines, so this plugin's pinning is the only working guardrail injection.

## Context

- `pinEntries` in `src/options.ts` defaults to the four guardrail documents (`CHARTER.md`, `ARCHITECTURE.md`, `TESTING.md`, `SECURITY.md`); `ensurePinnedEntries` writes them through `session.instructions.entry.put` on the first `context` call and `withPinnedParts` appends them to the system parts of every request.
- The pinning design ("Pin the spec and guardrails ... so they survive every substitution") is in [smart-compacting_plugin.md](archive/smart-compacting_plugin.md); warm-only preparation is in [smart-compacting_warm-summary-request.md](archive/smart-compacting_warm-summary-request.md).
- The estimator omits the pinned entries appended after the estimate (separate estimator task), so the pinned size is also uncounted in the trigger.

## Approach

1. Put the decision to the user: keep the default pinning, bound it (for example skip entries above a size, or pin only the files a session names), or drop the default and leave pinning opt-in.
2. Implement the chosen bound, including the estimate impact when the estimator task lands.
3. Record the cost measurement and the choice in the README `pinEntries` text.

**Out of scope:** fixing the `charter-guardrail` plugin's load failures; the estimator formula.

## Acceptance

- The README `pinEntries` text states the chosen policy and the measured cost of the default set.
- A directory with guardrail files either pins them within the chosen bound or records why it skips them; `bun test` covers the chosen bound.
- `bun test` and `bun run typecheck` pass.
