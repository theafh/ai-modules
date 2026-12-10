---
description: "Give task_implement the audit's proof-strength bar, so a self-audited acceptance item cannot pass on an assertion a false statement also satisfies."
scope: plugins/ai_dev
created: 2026-12-09T22:30:37Z
updated: 2026-12-10T01:41:22Z
status: ready
reported-by: Andreas Hoffmann
---

# Make task_implement prove an assertion can fail

## Goal

`task_implement` requires every acceptance proof it writes or accepts to be able to fail on the defect it claims to catch. Its own cross-check can no longer declare an acceptance item met on an assertion that a deliberately false statement also satisfies, so its judgment matches the bar `task_audit` already applies.

## Context

- [`task_implement`](../plugins/ai_dev/skills/task_implement/SKILL.md) carries the workflow steps that build the tests and cross-check the acceptance items. Its cross-check confirms each item against the code and the suite, but it states no bar for what makes a named proof actually prove its claim.
- [`task_audit`](../plugins/ai_dev/skills/task_audit/SKILL.md) already audits the test surface at that bar, treating a missing or incomplete test as a gap. The repo's standing rules already require a check to observe the defect it claims to catch; this task makes the implementer apply that same bar during its own cross-check.
- Failure shape this closes: an acceptance item required a description to state that a `repo` argument widens a lookup, and the proof asserted the separate words `repo` and `widens` occur in the text. A description saying `repo` is ignored and never widens anything satisfies both assertions. Implement declared the item met in two consecutive rounds while audit rejected it in both.
- [The macro relay task](archive/macro-loop_audit-findings-relay.md) delivers the audit's gaps to the fixer. This task makes the implementer's own judgment match the audit's, so a relayed gap is fixed rather than re-judged.
- The `implement` eval in [`evals.json`](../tests/task/evals/evals.json) is the behavioral harness this task extends; the eval table in [`evals/README.md`](../tests/task/evals/README.md) lists every id.

## Approach

1. **State the bar in the cross-check step.** Add the rule to `task_implement`'s cross-check step: for each acceptance item whose proof is an assertion on text or behaviour, name the defect the assertion must catch and confirm a deliberately wrong variant fails it. Assert a claim as a unit; a pair of independent substring checks that a false statement satisfies proves nothing about the clause. Keep one brief illustration of the description-and-argument shape.
2. **Cite, don't copy.** Point at the audit's test bar and the standing repo rule rather than restating either, so the family keeps one canonical statement per rule and the contract runner stays green.
3. **Prove it behaviorally.** Add an `implement_proof_strength` eval to `evals.json`, including its `files` entry naming `evals/fixtures/implement_proof_strength/setup.sh`, with a fixture under `tests/task/evals/fixtures/implement_proof_strength/` that stages a task whose acceptance names a text proof and whose existing test asserts disconnected substrings. Register the eval at the runner's per-id dispatch sites: add its id to `stage.sh`'s usage line and its `case` arm, and add a `grade.sh` `case` arm that grades the clause assertion and the recorded false-variant check. The eval requires the implementer to strengthen the assertion to the clause and record the false-variant check before stamping `implemented`.
4. **Keep the docs current.** Add the new eval to the `evals/README.md` table. Raise the skill's version at commit time under the repo's versioning rules.

The rule belongs in `task_implement` rather than the base `task` skill because it governs implementation-time judgment; the base skill's acceptance contract already requires verifiable items, and `task_audit` owns the audit-side statement.

**Out of scope:** changing `task_audit`'s bar, which is already correct; and delivering the audit's findings to the fixer, owned by the macro relay task.

## Acceptance

- The rule appears once in `task_implement`'s cross-check step, anchored by the verbatim label `Prove the assertion can fail`, and `rg "Prove the assertion can fail" plugins/ai_dev/skills/task_implement/SKILL.md` matches.
- The new rule cites the audit bar and the standing repo rule instead of copying either: the skill's diff adds no duplicate of `task_audit`'s test-audit wording.
- The eval `implement_proof_strength` is registered in `tests/task/evals/evals.json` with a `files` entry naming `evals/fixtures/implement_proof_strength/setup.sh` and a fixture under `tests/task/evals/fixtures/implement_proof_strength/` that stages the disconnected-substring test, and its expectations require the clause assertion plus the recorded false-variant check.
- Running `python3 tests/task/evals/run.py implement_proof_strength` against the staged fixture passes.
- The eval table in `tests/task/evals/README.md` names `implement_proof_strength` with what it proves.
- The family contract runner stays green: `./tests/task/run_all.sh` passes, including the contract assertions that each rule is authored once and siblings cite it.
