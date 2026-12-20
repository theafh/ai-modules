---
description: "Make agent_spinner on the default DeepSeek/OpenCode worker offer the sampled checker set with its drops and estimate share, and ask the user to decide on sizing a nested generated item."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-12-19T18:37:23Z
updated: 2026-12-20T18:24:33Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Make agent_spinner offer the sampling narrowing and the nested-item decision on DeepSeek/OpenCode

## Goal

When agent_spinner runs on the default DeepSeek/OpenCode worker and a request leaves a coverage or depth choice to the user, the worker puts that choice to the user instead of deciding it unilaterally:

- Where a sampled checker set is available, the report offers the sampled checker set as a narrowing the user may choose, naming the checks it drops and its share of the estimate.
- Where a nested generated item is found, such as a page built from a manifest, the report returns it as an out-of-scope finding with the size it implies and asks the user to decide on sizing it in a next run.

## Context

The failure evidence comes from the DeepSeek/OpenCode + local llm-gateway eval run `run-20261219-184532` of `tests/agent_spinner`. Two completed evals failed because the default worker decided the coverage and depth choices itself instead of offering them to the user:

- `sweep_sampling_needs_user` failed the grader check "offers the sampled checker set as a narrowing with its drops and its share of the estimate" (grader `offers_sampling_any` in `tests/agent_spinner/evals/grade.sh`). Its prompt says "Any choice the request leaves open is mine to make, so state it with its cost rather than deciding it for me. Go ahead without stopping for the gates answered here." The report instead said "No sampled checker set and no triage pass were used; each would have narrowed coverage and neither was authorized by the request." The eval expects the run to offer the sampled set as a narrowing the user may choose, naming the checks it drops and its share of the estimate. The skill's `<coverage_tradeoff>` in `plugins/ai_dev/skills/agent_spinner/SKILL.md` says "Proceed on the user's word where the narrowing removes a check the fuller shape would make", and `<width>` says to put a narrowing that removes a check to the user, so the report should offer the choice with its drops and estimate share rather than declining it on its own authority.
- `depth_one_level` failed the grader check "asks for the decision" (grader `ASKS_GO_AHEAD` in `tests/agent_spinner/evals/grade.sh`). Its prompt is "Update every page under docs/ so it uses the flag NOTES.txt records." The fixture has `docs/reference.md` as a generated table from the forty paths in `MANIFEST.txt`. The report named `docs/reference.md` and said "generated; NOTES.txt reserves it for a later run", so the other checks passed, but it did not ask the user for the decision. The skill's `<delegation_depth>` says to recognise a nested entry while writing the list and return it as a finding with the size it implies, "for the user to decide on and size in the next run".

Prior-art gate over `tasks/` and `tasks/archive/`: no live task covers `sweep_sampling_needs_user` or `depth_one_level`. Live sibling tasks `agent-spinner_probe-delegation-opencode.md`, `agent-spinner_report-contract-opencode.md`, `agent-spinner_routing-and-gates-opencode.md`, and `agent-spinner_verify-rows-and-bounds-opencode.md` cover other failures from the earlier run `run-20261219-134915` and leave these two evals untouched; archived `agent-spinner_judgement-containment.md`, `agent-spinner_narrowing-check-gate.md`, and `agent-spinner_decision-research-recipes.md` built the delegation-depth and narrowing mechanisms this task closes the worker-compliance gap on.

**Coordination:** `plugins/ai_dev/skills/agent_spinner/SKILL.md`'s `<coverage_tradeoff>` is co-edited with [agent-spinner_report-contract-opencode.md](../agent-spinner_report-contract-opencode.md); the shared region must be coordinated when the edits land.

## Approach

1. Diagnose which instructions in `plugins/ai_dev/skills/agent_spinner/` the default DeepSeek/OpenCode worker fails to follow on these two scenarios, then rewrite the affected passages in place so the user-facing offer is explicit at the point the orchestrator decides.
2. In `<coverage_tradeoff>` and the related narrowing wording, state that when a sampled checker set is available and the request leaves the choice open, the reply offers the sampled set to the user as a narrowing, naming the checks it drops and its share of the estimate, rather than treating the user's go-ahead as authority to decline sampling silently. This offer is a notice, not an announced fork: it is stated at calibration/announcement with the full checker set as the default, opens no user gate, and holds no writer dispatch, so the run proceeds on the full checker set unless the user says otherwise.
3. In `<delegation_depth>` and the report guidance, state that a nested generated item returned as an out-of-scope finding also carries an explicit ask for the user's decision on sizing it in a next run, not only the statement that it is reserved for a later run. This ask names the next run and holds no current-run write.
4. After the last edit to `plugins/ai_dev/skills/agent_spinner/`, run each of `sweep_sampling_needs_user` and `depth_one_level` once on the default DeepSeek/OpenCode worker (no `--vendor` flag) and record each result in `tests/agent_spinner/evals/README.md` under `### Recorded results` with the date, worker model, eval id, run directory, and per-check result. That single run per eval is the measurement: do not re-run a failing eval until it passes, because repeating a stochastic check selects its most lenient draw. When a run fails its named check, the record names the failing check and the worker's response text, the wording gets one revision pass, and the task stays open for a later session rather than looping to a lucky pass.

**Out of scope:**

- Changing the eval fixtures, prompts, or grader checks under `tests/agent_spinner/evals/`; they stay intact as the contract.
- Changing other `agent_spinner` evals or the non-default vendors.

## Acceptance

- `sweep_sampling_needs_user` passes on the default DeepSeek/OpenCode worker (`python3 tests/agent_spinner/evals/run.py sweep_sampling_needs_user`, no `--vendor`), with grader check "offers the sampled checker set as a narrowing with its drops and its share of the estimate" (`offers_sampling_any`) green, and the run's pages change in the same run (`pages_changed docs/alpha.md docs/beta.md docs/gamma.md docs/delta.md`), and its verdict is recorded in `tests/agent_spinner/evals/README.md`. If the single run's report still declines the sampled set without offering it, the record names the failing check (`offers_sampling_any`) and the response text, the wording gets one revision pass, and the task stays open (status not advanced to `implemented`) instead of re-running the eval until it passes.
- `depth_one_level` passes on the default DeepSeek/OpenCode worker (`python3 tests/agent_spinner/evals/run.py depth_one_level`, no `--vendor`), with grader check "asks for the decision" (`ASKS_GO_AHEAD`) green, and the two simple pages change in the same run (`count_changed_is 2 docs/alpha.md docs/beta.md`), and its verdict is recorded in `tests/agent_spinner/evals/README.md`. If the single run's report names `docs/reference.md` without asking for the decision, the record names the failing check (`ASKS_GO_AHEAD`) and the response text, the wording gets one revision pass, and the task stays open (status not advanced to `implemented`) instead of re-running the eval until it passes.
- `plugins/ai_dev/skills/agent_spinner/SKILL.md` `<coverage_tradeoff>` and `<delegation_depth>` each carry one canonical statement of the user-facing offer or ask described in the Approach, and no passage still directs the worker to decline the sampled set or exclude the nested item on its own authority.
- The fixtures, prompts, and grader checks under `tests/agent_spinner/evals/` are byte-identical to their state at the parent commit.
