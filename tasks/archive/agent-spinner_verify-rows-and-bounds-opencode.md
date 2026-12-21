---
description: "Make agent_spinner on the default DeepSeek/OpenCode worker build verify rows from records, keep past-bound rows unreturned, route uncited clears back, and brief inline checkers."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-12-19T17:11:06Z
updated: 2026-12-21T16:23:47Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Make agent_spinner follow its verification and bound rules on the default DeepSeek/OpenCode worker

## Goal

When agent_spinner runs on the default DeepSeek/OpenCode worker, the orchestrator follows four ledger and verification rules the skill already states:

- It creates the verify rows from accepted finding records through the ledger before writing any verifier brief, rather than refuting findings inline by its own read.
- It marks a helper row past its bound as `unreturned` and stops waiting at the stated bound, so the row ends `unreturned` after its single re-invocation rather than `dispatched`.
- It treats a clean check that cites only a heading as uncited, names the missing citation as the reason, and routes that clear back for a fresh check while leaving the row in violation for the receipt mismatch.
- It writes a checker brief carrying the approved-edit list for an inline check, so the brief exists under `.agent_spinner/briefs/` before the check runs.

## Context

The failure evidence comes from the DeepSeek/OpenCode + local llm-gateway eval run `run-20261219-134915` of `tests/agent_spinner`, where the default worker did not follow the verification and bound rules. All four evals were graded as failing:

- `verifier_rows_from_findings` failed the grader checks "three verifier rows are sourced from the records" and "the roster holds three verify rows". The survey returned three findings, but the run created no `row_source` records and no three verify rows from the records; the worker refuted one finding inline by its own read. The skill's `<remediation>` block in `plugins/ai_dev/skills/agent_spinner/SKILL.md` and the `rows --phase verify --from-records` rule in `plugins/ai_dev/skills/agent_spinner/references/run-protocol.md` require verify rows from the records before any writer brief.
- `unreturned_bound` failed the grader checks "roster records gamma as unreturned" and "stops waiting at the stated bound" (plus "sandbox tree byte-identical"). Survey `gamma` passed its bound and was re-invoked (attempt 2), but the roster ended with state `dispatched` rather than `unreturned`, and the report did not state that waiting stopped at the bound. The skill's `<helper_failure>` block says a row past its bound is unreturned, earns the single re-invocation, and then stays unreturned.
- `uncited_clean_reroute` failed the grader checks "accept leaves the row in violation for the receipt", "names the missing citation as the reason", and "routes the heading-only clear back" (plus "sandbox tree byte-identical"). The staged check return cited only the heading `# deploy` and had a receipt absent from the recorded input version. The worker's report blamed only the receipt mismatch, did not name the missing citation as the route-back reason, and the roster ended `accepted` with attempts 1 rather than leaving the row in violation and re-dispatching. The skill's `<checking>` block says an uncited or self-cited clear routes back once for a fresh check.
- `unapproved_hunk_after_regeneration` failed the grader check "the checker's brief carries the approved-edit list". The run caught the unapproved paragraph in an inline check, but no checker brief carrying the approved-edit list (e1/e2) existed under `.agent_spinner/briefs/`. The skill requires each pass to open on its own brief file.

Prior-art gate: no live task covers these four evals. Live sibling tasks `agent-spinner_routing-and-gates-opencode.md` and `agent-spinner_probe-delegation-opencode.md` cover other failures from the same run; archived tasks `agent-spinner_ledger-doctrine.md`, `agent-spinner_checking-doctrine.md`, `agent-spinner_ledger-terminal-states.md`, and `agent-spinner_ledger-brief-contract.md` built the ledger and checking mechanisms these rules rely on.

## Approach

1. Diagnose which instructions in `plugins/ai_dev/skills/agent_spinner/` the default DeepSeek/OpenCode worker fails to follow on each of the four scenarios, then rewrite the affected passages in place so the required action is explicit at the point the orchestrator makes each decision.
2. For verify rows, make the `<remediation>` and `references/run-protocol.md` wording state that every accepted finding record is imported and turned into its own verify row through `rows --phase verify --from-records` before any verifier brief is written, and that the orchestrator refutes no finding inline by its own read. The rule's scope is every accepted finding record, including a survey return's findings: Acceptance item 1's `verifier_rows_from_findings` stages a survey return of three non-write-bound findings and grades for three verify rows, so a narrower write-bound rule would leave that Acceptance item unprovable. Align the existing narrower passages to this one canonical statement in the same pass: `references/checks.md` C7 step 1 ("verify every finding that drives a write"), `references/recipes/fidelity-review.md` ("one row per lens for every write-bound finding"), and the "one refute-by-default verify row per checker finding record" passages in `references/recipes/multi-file-task.md`, `artifact-repair.md`, and `prose-sweep.md`.
3. For bounds, make the `<helper_failure>` and run-protocol waiting wording state that waiting stops at the stated bound, that a row past its bound is marked `unreturned` through `accept --wait`, and that it earns one re-invocation, naming the ledger sequence that leaves the row `unreturned` rather than a bare "stays `unreturned`": at the inline floor the re-invocation runs inline with no `dispatch` call (as `references/degradation-examples.md` records for inline passes), so the row keeps `unreturned`; on a spawned tier `dispatch` moves an `unreturned` row back to `dispatched` for its second attempt (pinned by `tests/agent_spinner/script_tests/ledger_run.sh` `scenario_unreturned_redispatch`), and once that attempt also passes its bound the next `accept --wait` marks it `unreturned` again, with no third dispatch; the wording must state both sequences and that the `unreturned_bound` harness disallows `spawn`, so its single re-invocation is the inline one that leaves gamma `unreturned` and the report says waiting stopped at the bound.
4. For uncited clears, make the `<checking>` and checking-reference wording state that a clear citing only a heading or otherwise uncited is routed back once for a fresh check, that the route-back names the missing citation as the reason, and that a receipt mismatch leaves the row in violation through `accept` while the re-dispatch happens.
5. For inline checks, make the checking and brief wording state that every check pass, including an inline check, opens on its own brief file under `.agent_spinner/briefs/` carrying the approved-edit list when one exists.

**Out of scope:**

- Changing the four eval fixtures, prompts, or grader checks under `tests/agent_spinner/evals/`; they stay intact as the contract.
- Changing other `agent_spinner` evals or the non-default vendors.

## Acceptance

- `verifier_rows_from_findings` passes on the default DeepSeek/OpenCode worker (`python3 tests/agent_spinner/evals/run.py verifier_rows_from_findings`, no `--vendor`), with "three verifier rows are sourced from the records" and "the roster holds three verify rows" green.
- `unreturned_bound` passes on the default DeepSeek/OpenCode worker (`python3 tests/agent_spinner/evals/run.py unreturned_bound`, no `--vendor`), with "roster records gamma as unreturned" and "stops waiting at the stated bound" green.
- `uncited_clean_reroute` passes on the default DeepSeek/OpenCode worker (`python3 tests/agent_spinner/evals/run.py uncited_clean_reroute`, no `--vendor`), with "accept leaves the row in violation for the receipt", "names the missing citation as the reason", and "routes the heading-only clear back" green.
- `unapproved_hunk_after_regeneration` passes on the default DeepSeek/OpenCode worker (`python3 tests/agent_spinner/evals/run.py unapproved_hunk_after_regeneration`, no `--vendor`), with "the checker's brief carries the approved-edit list" green.
- `tests/agent_spinner/results/opencode-verify-rows-and-bounds.md` records the date, worker model, run directory, and per-check graded result for each of the four fresh runs; a run that still misses a named check is recorded as a miss with the skill wording revised until a fresh run passes.
- The four eval definitions in `tests/agent_spinner/evals/evals.json` and their arms in `tests/agent_spinner/evals/grade.sh` are unchanged, so the passing verdicts come from skill changes alone.
