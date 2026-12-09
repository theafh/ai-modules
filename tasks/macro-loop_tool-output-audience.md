---
description: "Make tool output address the tool surface while the CLI and command keep their command hint, and relax the parity assertion to the rendered body."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-09T11:35:40Z
updated: 2026-12-09T13:13:48Z
status: checked
reported-by: Andreas Hoffmann
---

# Address tool output to the tool surface

## Goal

A tool answer names the tool that continues the work, while the CLI and the `/macro` command keep the `macro status` hint their readers can run. The tool-command parity assertion covers the rendered body of each answer instead of a sentence addressed to a terminal reader.

## Context

- `src/tool.ts`, `src/command.ts`, and `src/cli.ts` each emit the string `check with macro status <run> --repo <repo>` after a successful `run`, so one sentence written for a terminal reaches a model whose tool list already contains `macro_status`.
- The deployment copies the package into the plugin directory without linking an executable, so `macro` is absent from `PATH` unless the operator ran `bun link`; a tool answer instructing the model to run it points at a command that may not exist.
- `test/tool.test.ts` asserts the tool's answer byte-equals the command's answer in the test `macro_run returns the run id and passes the tool session as origin`, which is what pins the CLI-shaped hint into tool output.
- Observed in real use: of the run answers carrying the hint, most were followed by a `macro_status` tool call, five were followed by a shell call, and two of those shell calls were literal `macro status` invocations.

## Approach

Split the hint by audience. The CLI and the `/macro` command keep the `macro status` sentence, because their reader has a terminal. The tool answers with the run id and names `macro_status` as the call that continues.

Relax the parity assertion to the rendered body: keep the tool and the command sharing `formatSnapshot` and `formatRunList` output byte-for-byte, and stop asserting equality over the continuation sentence. The shared renderers remain the single source of the body text, so the two surfaces cannot drift on what they report.

Add a guard test that fails when any tool answer contains a runnable `macro` command invocation, defined as a predicate over one answer string: the word `macro`, whitespace, one of the verbs `/macro` dispatches (`new`, `show`, `validate`, `specs`, `update`, `run`, `status`, `list`, `pause`, `stop`, `resume`, `answer`, `logs`, `stats`, `registry`), then whitespace, with the match outside a backtick-quoted span. That flags a copied `check with macro status <run> --repo <dir>` hint while the `macro_status` token (no whitespace after `macro`), the `macro <verb>:` refusal prefixes (colon after the verb), and the backticked `macro answer` usage template stay unmatched, so a later copy of a CLI hint into a tool fails the suite.

**Out of scope:** the CLI and command hint wording itself, which stays as it is; and the `--json` and `--server` flags, which stay CLI-only because they serve a script and a transport choice rather than a model.

## Acceptance

- `macro_run`'s tool answer names `macro_status` and carries no `macro` command invocation, proven by asserting the answer text.
- The CLI and the `/macro` command still print the `check with macro status` sentence, proven by their existing suites.
- Tool and command bodies still agree byte-for-byte for `status`, `list`, `logs`, and `stats`, proven by the parity test over the shared renderers.
- The guard's predicate flags a fixture answer carrying a runnable `macro` command invocation (`check with macro status run-1 --repo <dir>`), and clears a fixture answer that names `macro_status` beside a `macro run:` refusal and the backticked `macro answer` usage template, proven by asserting both verdicts.
- The tool-only `macro_return` answer keeps its own confirmation text, proven by its existing assertions passing.
