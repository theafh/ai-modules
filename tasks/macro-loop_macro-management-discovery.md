---
description: "Add macro-loop discovery and lifecycle tooling: describe/search, hot-swap preflight validation, guarded delete/rename, CLI authoring verbs, and help catalogue."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-27T22:03:33Z
updated: 2026-12-27T22:03:33Z
status: open
reported-by: "Andreas Hoffmann"
---

# Add macro-loop discovery and lifecycle management

## Goal

An agent or operator can discover and manage macros: `macro_describe` reports AST params with defaults, steps/verbs, leading-comment description, origin, and shadowing; macro search finds by name/description/verb; `validate` preflights a hot-swap against live runs; guarded delete and rename refuse shipped macros and active runs; the CLI exposes authoring verbs; and `macro_help` lists the CLI verbs and tool catalogue.

## Context

- Authoring verbs in `src/command.ts` are only `new`, `show`, `validate`, `specs`, `update`; `specs` prints only `<origin> <name> <path>`, `show` returns raw source, and there is no description, params, step summary, AST view, or search.
- `validate` is parse-oriented; no call site checks hot-swap frozen work. There is no delete or rename verb/tool; `new --repo` is not honored; the CLI has no authoring commands; `macro_help` lists no CLI verbs or tool catalogue.
- Real data: 18 user macros (69,623 bytes); `v1-pre-golive-ship.macro` is 332 lines with 18 near-identical `foreach` blocks; `noncontroversial-backlog-ship.macro` repeats a ~1 KB pick prompt.
- Archived `macro-loop_agent-help-surface.md` built `macro_help`; `macro-loop_opencode-command-surface.md` built the `/macro` command; `macro-loop_hot-swap-spec-reload.md` built hot-swap. None covers describe/search/delete/rename or authoring CLI verbs.

## Approach

1. Add `macro_describe` (and a search verb/tool) over the existing parser/resolver: AST params with defaults, step/verb summary, leading-comment description, origin, and shadowing; add a macro search over name/description/verb.
2. Extend `validate` with a hot-swap preflight against live runs that reports frozen work a reload would violate.
3. Add guarded delete and rename with a shipped-tier guard and an active-run check; make `new --repo` honor the repo store tier.
4. Add authoring verbs to the CLI and list every CLI verb and tool in `macro_help`.
5. Add tests for describe/search, preflight refusal, guarded delete/rename, `new --repo`, CLI authoring verbs, and help catalogue coverage.

**Out of scope:**

- A reusable block/sub-macro construct; do it later once describe/search and lint expose duplication.

## Acceptance

- `macro_describe` reports params with defaults, steps/verbs, leading-comment description, origin, and shadowing; search finds a macro by name, description, or verb.
- `validate` refuses or reports a hot-swap that would violate frozen work on a live run.
- Delete and rename refuse shipped macros and active runs; a non-shipped, inactive macro can be deleted/renamed; `new --repo` writes to the repo store tier.
- The CLI exposes the authoring verbs and `macro_help` lists the CLI verbs and the tool catalogue.
- `make test-packages PKG=macro-loop` and `bun run typecheck` in `harness-plugins/opencode_v2/macro-loop` pass.
