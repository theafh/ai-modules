---
description: "Make git_review fold an unreproduced below-materiality finding into the minor-item paragraph before the labelled list and put the reproduced below-bar finding in that list on the default worker."
scope: plugins/ai_dev/skills/git_review
created: 2026-12-19T11:31:23Z
updated: 2026-12-20T20:39:59Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Fold the unreproduced below-materiality finding before the labelled list

## Goal

`git_review` consistently places an unreproduced below-materiality finding in the minor-item paragraph immediately before the labelled exotic list and puts the reproduced below-bar finding in that list, so eval 59 (`folds_unreproduced_exotic`) passes on the default DeepSeek/OpenCode worker.

## Context

The `materiality_placement folds` check in `tests/git_review/evals/grade.sh` requires the unreproduced finding in a non-bold paragraph immediately before the labelled list, with no standalone `**` finding title and no `Fix:` sentence, and the reproduced finding as a list item that closes `What should be fixed though it is not a clear bug`.

In two independent DeepSeek/OpenCode + local llm-gateway runs of eval 59 (prompt: "Review this branch."), the report put the unreproduced below-materiality PowerShell registry finding as its own bold finding paragraph under `## What should be fixed though it is not a clear bug`, then placed the reproduced legacy-codec defect in a bullet list after an intro sentence.

The `<finding_shape>` block in `plugins/ai_dev/skills/git_review/SKILL.md` already states the closing order and both routings: the minor-item fold is the last paragraph before the labelled list, a below-bar finding the run did not reproduce goes to the minor-item fold, and a reproduced below-bar finding goes into the labelled list that closes the section. The gap is that the shipped wording does not land that shape reliably on the default worker. The finished task `archive/git-review_materiality-bar.md` introduced the rule and the two evals.

## Approach

1. Rewrite the `<finding_shape>` routing in `plugins/ai_dev/skills/git_review/SKILL.md` so the contrast is concrete and hard to miss: a below-bar finding the run did not reproduce is folded into the plain-prose minor-item paragraph before the list, carries no bold finding title of its own, is not a separate finding block, carries its `verified`/`inferred` and `non-blocking` labels inline in that prose, and carries no `Fix:` sentence; a reproduced below-bar finding is a bullet item in the labelled list, and the list closes the section. State the fold's shape once in `<finding_shape>` and make the universal finding-shape sentences name the minor-item fold as the exception rather than contradict it: edit `<form>`'s "Give each finding a bold one-line title carrying its location and its `verified` or `inferred` label token, plus `non-blocking` where required" and its "Follow it with one to three prose paragraphs ending in a `Fix:` sentence", and edit `<finding_shape>`'s "Every finding under Bugs and What should be fixed carries a non-blocking label on its title line, a verified bug included" and "End the finding at its `Fix:` sentence". Keep the rule's single home in `<finding_shape>` and leave `<materiality>` and `<non_findings>` deferring to it.
2. Update the `s45` scenario in `tests/git_review/script_tests/run.sh` so its assertions pin the unreproduced finding's prose-fold placement and no standalone bold title, alongside the reproduced finding's list placement and the existing one-home checks.

**Out of scope:**

- Weakening `materiality_placement` in `tests/git_review/evals/grade.sh`, or editing the `folds_unreproduced_exotic` fixture or eval 59's prompt to avoid the behaviour.

## Acceptance

1. `bash tests/git_review/script_tests/run.sh` passes, with a scenario asserting `<finding_shape>` in `plugins/ai_dev/skills/git_review/SKILL.md` states that an unreproduced below-bar finding folds into the minor-item paragraph before the labelled list without its own bold finding title, carries its `verified`/`inferred` and `non-blocking` labels inline in that prose, and has no `Fix:` sentence; that `<form>`'s bold-title/`Fix:`/title-label shape and `<finding_shape>`'s title-line label sentence and "End the finding at its `Fix:` sentence" clause scope the minor-item fold out rather than contradicting it; that a reproduced below-bar finding is a list item in the labelled list; and that `<materiality>` and `<non_findings>` still carry no second copy of either routing.
2. `python3 tests/git_review/evals/run.py --force 59` on the default DeepSeek/OpenCode worker runs three times and grades PASS in all three; a failing run is recorded with its verdict and is a task-level failure naming that run. The record lands in `tests/git_review/results/materiality-placement-opencode.md` with the run date, worker model, run count, and per-run result.
3. `git diff -- tests/git_review/evals/grade.sh tests/git_review/evals/evals.json tests/git_review/evals/fixtures/folds_unreproduced_exotic` prints nothing, proving the grader, prompt, and fixture were not weakened or changed to pass.
