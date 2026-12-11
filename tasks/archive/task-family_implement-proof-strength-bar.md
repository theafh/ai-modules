---
description: "Give task_implement the audit's proof-strength bar, so a self-audited acceptance item cannot pass on an assertion a false statement also satisfies."
scope: plugins/ai_dev
created: 2026-12-09T22:30:37Z
updated: 2026-12-11T14:13:45Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Ledger Tests
design-extended: false
---

# Make task_implement prove an assertion can fail

## Goal

`task_implement` requires every acceptance proof it writes or accepts to be able to fail on the defect it claims to catch. Its own cross-check can no longer declare an acceptance item met on an assertion that a deliberately false statement also satisfies, so its judgment matches the bar `task_audit` already applies.

## Context

- [`task_implement`](../../plugins/ai_dev/skills/task_implement/SKILL.md) carries the workflow steps that build the tests and cross-check the acceptance items. Its cross-check confirms each item against the code and the suite, but it states no bar for what makes a named proof actually prove its claim.
- [`task_audit`](../../plugins/ai_dev/skills/task_audit/SKILL.md) audits the test surface, reading [`TESTING.md`](../../TESTING.md) for the project's testing details, and treats a missing or incomplete test as a gap. The falsifiability bar is `TESTING.md`'s `**State the fail branch.**` principle: a check proves the failure case fails rather than only that the hoped-for direction passes, and a fixture that cannot fail measures nothing. This task makes the implementer apply that bar during its own cross-check.
- Failure shape this closes: an acceptance item required a description to state that a `repo` argument widens a lookup, and the proof asserted the separate words `repo` and `widens` occur in the text. A description saying `repo` is ignored and never widens anything satisfies both assertions. Implement declared the item met in two consecutive rounds while audit rejected it in both.
- [The macro relay task](macro-loop_audit-findings-relay.md) delivers the audit's gaps to the fixer. This task makes the implementer's own judgment match the audit's, so a relayed gap is fixed rather than re-judged.
- The `implement` eval in [`evals.json`](../../tests/task/evals/evals.json) is the behavioral harness this task extends; the eval table in [`evals/README.md`](../../tests/task/evals/README.md) lists every id.

## Approach

1. **State the bar in the cross-check step.** Add the rule to `task_implement`'s cross-check step: for each acceptance item's proof, whatever its form, name the defect the proof must catch and confirm a deliberately wrong variant fails it. Assert a claim as a unit; a pair of independent substring checks that a false statement satisfies proves nothing about the clause. Keep one brief illustration of the description-and-argument shape.
2. **Cite, don't copy.** Cite `TESTING.md`'s `**State the fail branch.**` as the falsifiability bar rather than restating it, and describe `task_audit` step 4 (`**Audit the tests as first-class.**`) only as the audit-side missing/incomplete-test gap rule, so the family keeps one canonical statement per rule and the contract runner stays green.
3. **Prove it behaviorally.** Add an `implement_proof_strength` eval to `evals.json`, including its `files` entry naming `evals/fixtures/implement_proof_strength/setup.sh`, with a fixture under `tests/task/evals/fixtures/implement_proof_strength/` that stages a task whose acceptance names a text proof, whose existing test asserts disconnected substrings, and whose `## Acceptance` requires the false-variant check in a `proof-strength.md` at the sandbox project root, one line per acceptance item in the shape `item: <n> | assertion: <text> | defect: <text> | false-variant: <text>`. Register the eval at the runner's per-id dispatch sites: add its id to `stage.sh`'s usage line and its `case` arm, and add a `grade.sh` `case` arm that grades the clause assertion and the `proof-strength.md` lines. The eval requires the implementer to strengthen the assertion to the clause and to record the false-variant check in `proof-strength.md`; the file is final-state evidence, so the eval states no ordering against the `implemented` stamp.
4. **Keep the docs current.** Add the new eval to the `evals/README.md` table.

The rule belongs in `task_implement` rather than the base `task` skill because it governs implementation-time judgment; the base skill's acceptance contract already requires verifiable items, and `task_audit` owns the audit-side statement.

**Out of scope:** adding a falsifiability clause to `task_audit` step 4, whose missing/incomplete-test gap rule is already correct and whose bar `TESTING.md` `**State the fail branch.**` already states; and delivering the audit's findings to the fixer, owned by the macro relay task.

## Acceptance

- The rule appears exactly once, inside `task_implement`'s step 7 cross-check paragraph, anchored by the verbatim label `Prove the assertion can fail`: `rg "Prove the assertion can fail" plugins/ai_dev/skills/task_implement/SKILL.md | wc -l` prints `1`, and `sed -n '/^7\. \*\*Cross-check/,/^8\. /p' plugins/ai_dev/skills/task_implement/SKILL.md | rg -c "Prove the assertion can fail"` prints `1`.
- The new rule cites `TESTING.md`'s `**State the fail branch.**` and `task_audit` step 4's `**Audit the tests as first-class.**` gap rule instead of copying either: the added step 7 rule contains both labels `State the fail branch` and `Audit the tests as first-class`, and the skill's diff adds no duplicate of `task_audit`'s test-audit wording.
- The eval `implement_proof_strength` is registered in `tests/task/evals/evals.json` with a `files` entry naming `evals/fixtures/implement_proof_strength/setup.sh` and a fixture under `tests/task/evals/fixtures/implement_proof_strength/` that stages the disconnected-substring test, and its expectations require the clause assertion and one `proof-strength.md` line per acceptance item carrying the assertion, the defect, and the false-variant that failed it.
- Running `python3 tests/task/evals/run.py implement_proof_strength` against the staged fixture passes.
- The eval's fail branch is pinned deterministically: a new scenario in `tests/task/script_tests/run.sh` stages `implement_proof_strength`, grades the staged, un-strengthened fixture with an empty `RESPONSE_FILE`, and asserts the grader's clause-assertion check and its recorded-false-variant check each print `FAIL`; `bash tests/task/script_tests/run.sh` passes.
- The eval table in `tests/task/evals/README.md` names `implement_proof_strength` with what it proves.
- The family contract runner stays green: `./tests/task/run_all.sh` passes, including the contract assertions that each rule is authored once and siblings cite it.
