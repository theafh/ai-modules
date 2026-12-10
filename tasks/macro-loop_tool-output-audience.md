---
description: "Make tool output address the tool surface while the CLI and command keep their command hint, and relax the parity assertion to the rendered body."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-09T11:35:40Z
updated: 2026-12-10T03:56:34Z
status: ready
reported-by: Andreas Hoffmann
---

# Address tool output to the tool surface

## Goal

A tool answer names the tool that continues the work, while the CLI and the `/macro` command keep the `macro status` hint their readers can run. The tool-command parity assertion covers the rendered body of each answer instead of a sentence addressed to a terminal reader.

## Context

- `src/tool.ts`, `src/command.ts`, and `src/cli.ts` each emit the string `check with macro status <run> --repo <repo>` after a successful `run`, so one sentence written for a terminal reaches a model whose tool list already contains `macro_status`.
- The deployment copies the package into the plugin directory without linking an executable, so `macro` is absent from `PATH` unless the operator ran `bun link`; a tool answer instructing the model to run it points at a command that may not exist.
- Three tool-side sites in `test/tool.test.ts` pin that CLI-shaped hint: the exact-literal assertions in the tests `macro_run returns the run id and passes the tool session as origin` and `macro_show and macro_run resolve a macro path containing a space`, and the `macro_run` row of the `pairs` table under `macro tools match the command text`, whose parameterized test compares the tool answer against the command's answer. Those three sites, together with the second-repository continuation test that the cross-repo run addressing task adds in `test/tool.test.ts` to assert the continuation sentence names the run's repository, are the tool-side edit set.
- Observed in real use: of the run answers carrying the hint, most were followed by a `macro_status` tool call, five were followed by a shell call, and two of those shell calls were literal `macro status` invocations.

## Approach

Split the hint by audience. The CLI and the `/macro` command keep the `macro status` sentence, because their reader has a terminal. The tool answers with the run id and names `macro_status` as the call that continues, together with the run's repository as the value to pass it so a run created in another checkout stays reachable.

This task owns the tool answer's continuation wording, and it ships after [the cross-repo run addressing task](archive/macro-loop_cross-repo-run-addressing.md), which widens that same `src/tool.ts` sentence to name a resolved `repo` and whose acceptance keeps the exact-literal expectations in the tests `macro_run returns the run id and passes the tool session as origin` and `macro_show and macro_run resolve a macro path containing a space` pinning that sentence. This rewrite supersedes that task's continuation-sentence paragraph, its two-test pin, and its Acceptance row for the continuation sentence; the second-repository continuation test that row adds is re-derived by this task to assert that `macro_run`'s tool answer names `macro_status` and the run's repository and carries no `macro` command invocation, in place of the `check with macro status` sentence, and the repository that paragraph names carries through as the repository argument this answer tells the reader to pass to `macro_status`.

Relax the parity assertion to the rendered body. The parity set is the tool/command parity table in `test/tool.test.ts`, which pairs each tool answer with its `/macro` command, and each body in it is produced by code both surfaces already share: `status` and `list` through `formatSnapshot` and `formatRunList`, `logs` and `stats` through `viaCommand` into the command's own cases. Keep every body byte-for-byte equal, the run answer's run-id line included, and stop asserting equality only over the run answer's continuation sentence, so the two surfaces cannot drift on what they report.

Add a guard test that fails when any tool answer contains a runnable `macro` command invocation, defined as a predicate over one answer string: the word `macro`, a space or tab, one of the verbs `/macro` dispatches, then a space or tab followed by a non-blank character on that same line, with the match outside a backtick-quoted span. The predicate takes its verb list from `AUTHORING` and `RUN_VERBS` in `src/command.ts`, the two sets `executeCommand` dispatches through, exported from that module so the test imports the dispatcher's own sets instead of restating them. Skipping the declaration line is what separates an invocation from a macro declaration: the predicate walks the answer line by line, strips a `#` comment outside a double-quoted span and tokenizes each line the way `src/language/parser.ts` does, and skips every line whose first token is `macro` before applying the invocation match. `macro_show` returns the stored source verbatim (`readMacro`), `src/macros.ts` admits any name matching `^[a-z0-9][a-z0-9-]*$`, and the parser takes `tokens[1]` of the `macro` line as the name and ignores the rest, so a legal macro named `list`, `status`, or `run` declares on a `macro <verb>` line that may carry a trailing `#` comment or trailing tokens (`macro list # note`, `macro list extra`) and stays unmatched; the shipped specs declare after a `#` comment header, so the rule reads the declaration line rather than the first line. The guard's coverage is every tool answer, `macro_show`'s stored source included. That flags a copied `check with macro status <run> --repo <dir>` hint, whose verb always carries `--repo` on the same line, while the `macro_status` token (no whitespace after `macro`), the `macro <verb>:` refusal prefixes (colon after the verb), and the backticked `macro answer` usage template stay unmatched, so a later copy of a CLI hint into a tool fails the suite.

**Out of scope:** the CLI and command hint wording itself, which stays as it is; and the `--json` and `--server` flags, which stay CLI-only because they serve a script and a transport choice rather than a model.

## Acceptance

- `macro_run`'s tool answer names `macro_status` and the run's repository, and carries no `macro` command invocation, proven by asserting the answer text.
- The CLI and the `/macro` command still print the `check with macro status` sentence, proven by their existing suites.
- Tool and command bodies still agree byte-for-byte for `status`, `list`, `logs`, and `stats`, proven by the tool/command parity table in `test/tool.test.ts` (`status` and `list` through `formatSnapshot` / `formatRunList`, `logs` and `stats` through `viaCommand`) and, for `stats`, additionally by the CLI-command-tool comparison in `test/cli.test.ts`.
- The `macro_run` answer's run-id line still agrees byte-for-byte with the command's, proven by comparing the first line of the two answers.
- The guard's predicate flags a fixture answer carrying a runnable `macro` command invocation (`check with macro status run-1 --repo <dir>`), and clears a fixture answer that names `macro_status` beside a `macro run:` refusal and the backticked `macro answer` usage template, plus fixture stored-source answers whose declaration line names a verb — the bare `macro list`, a comment-bearing `macro list # note`, and a trailing-token `macro list extra`, each followed by a `param` line — proven by asserting every verdict.
- The guard runs over every tool answer it collects and reports no runnable `macro` command invocation, and it fails when that set includes a fixture answer carrying `check with macro status run-1 --repo <dir>`, proven by asserting the guard's verdict over the collected answers and over the fixture-seeded set.
- The tool-only `macro_return` answer keeps its own confirmation text, proven by its existing assertions passing.
