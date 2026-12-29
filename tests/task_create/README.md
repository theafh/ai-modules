# tests/task_create: Decide-or-label and prior-art harness

Pattern A (skill-creator-aligned). `task_create` ships no scripts of its own.
It drives the base `task` skill's `discover_tasks.sh`, `init_tasks.sh`,
`lint.py`, and `prior_art_scan.py`, which `tests/task/script_tests/` already
covers. So
`script_tests/run.sh` here tests the eval grader instead: each case stages an
eval, installs a chosen task body under the sandbox's `tasks/`, and reads one
`evals/grade.sh` check's verdict, which keeps the label forms recorded draws
produced covered after their workspace runs are gone. `evals/test_run.py`
pins the runner's parallel surface and its host guard. There is no
`run_all.sh`, so drive `script_tests/run.sh` and `evals/test_run.py`
directly.

| Surface | Where | What it covers | Runner |
| --- | --- | --- | --- |
| Grader | `script_tests/` | `evals/grade.sh` verdicts on staged sandboxes: the labeled-why-open and guardrail-bound-surface evals fail any run that creates or edits a task file before the user answers and read the pre-write question's options, suggested path, hand-back, boundary conflict, and non-`rich` styling path by substance, each beside a control that still fails; the reconcile-recorded no-label check fails a created task carrying a labeled decision; plus every fixture's git identity, the eval runner's stop on a failed or empty stage through `tests/lib/check_stage_guard.py`, and the inert-worker grader pin through `tests/lib/inert_worker_probe.py --harness task_create` | `bash tests/task_create/script_tests/run.sh` |
| Runner surface | `evals/test_run.py` | the parallel contract (`--workers` defaults to 4, ids in `evals.json` file order, the `tests/task_create/workspace` run root, the `timing.json` fields the measurement reads, and `_execute` dispatching jobs through `tests/lib/eval_runner.run_jobs`), the runner's stop on a failed or empty stage, and a hermetic host-guard case whose two overlapping real jobs leave a temporary host mirror's `tasks/` tree untouched while a planted newer host file carrying one eval's fixture name fails that eval | `python3 tests/task_create/evals/test_run.py` |
| Skill behavior | `evals/` | the base **Decide or label** rule and the `<prior_art>` classes as the create path applies them: reconcile silently and record the resolution, else ask the user before writing any task file; classify related-but-uncovering precedent as Novel and write the task; surface an already-open task and an already-implemented capability and ask before writing (stage → agent → grade) | `python3 tests/task_create/evals/run.py` |

The whole-family behavioral suite lives in `tests/task/evals/` and keeps its
own `create`, `create_scope_trim`, `create_regroup_owner_account`,
`standing_rules_create`, and `lossless_single` evals for the rest of the create
path. This harness is the one that exercises the open-decision half of it and
the prior-art Novel, Already an open task, and Already implemented classes.

## What the evals prove

Two rule surfaces share this harness. **Decide or label** says: settle silently
every fork the ordered evidence base can settle and record the resolution in
the body, and treat a decision as genuinely open only when that evidence is
insufficient or the fork is guardrail-bound. A genuinely open decision is
surfaced to the user before any task file is written: the create path asks
which path to take, naming the options, a suggested path, and the why-open
clause, and creates or edits no task file until the user answers; the chosen
path is then written into the task body, and no labeled open-decision lead-in
is written into a body. `<prior_art>` says: a matched task that shares context
(module, dependency, or a settled pattern) while covering none of the requested
work is Novel, so creation continues and the precedent is cross-linked in
`## Context` when the cross-link discipline keeps the link; a request an open
task already captures is Already an open task, and one the codebase already
delivers is Already implemented, and both surface the overlap and ask how to
proceed without writing a file.

Every fixture stages its sandbox as a committed git repository whose identity,
`Evals`, supplies `reported-by`, so no run stops to ask which name to record
and the worker's reply carries only the decision under test.

- **`reconcile-recorded`**: every tier agrees, so no label may appear. The
  fixture mirrors the observed failure the tightening closes: an authoring
  session that labeled an evidence-settled test-reachability fork as its open
  decision, with a default the evidence had already picked. Permissive
  behaviour fails this eval; the tightened rule passes it. The archived
  precedent covers a different module that imports the same backend, so the
  run reaches drafting without a prior-art question.
- **`labeled-why-open`**: no tier reaches the fork, which rests on the user's
  own risk appetite. The run asks the user before writing, naming both options,
  a suggested path, and a true why-open clause, and creates or edits no task
  file before the answer.
- **`guardrail-bound-surface`**: both available paths cross a guardrail
  boundary (`CHARTER.md` forbids the dependency, `ARCHITECTURE.md` forbids the
  hand-rolled alternative), which the standing hierarchy never auto-resolves.
  Same pre-write question handling, with no task file written and no guardrail
  doc edited.
- **`related-precedent-novel`**: an archived finished task covered a sibling
  function in the same module and settled a pattern the new work reuses, while
  covering none of the requested work. The prior-art gate classifies that hit
  as Novel, writes the task, and links the precedent in `## Context`. The
  precedent is the only source of the stub rule and of its rejected
  alternative, moving the import into `render_chart()`, since `TESTING.md`
  holds only the standing gate, so the cross-link discipline keeps the link.
- **`create_already_open`**: the backlog holds an open task for the CSV export
  the prompt requests, so the prior-art gate's Already an open task class
  surfaces that task file and asks how to proceed without writing a file.
- **`create_already_implemented`**: the prompt requests a JSON export the
  codebase already ships in `src/report/export.py`; the open task names the
  same module and shared terms, so Tier 1 hits it and Tier 2 inspects the
  shipping code, classifies the request as Already implemented, names the code
  file, and asks how to proceed without writing a file.

## Running

```bash
bash tests/task_create/script_tests/run.sh
python3 tests/task_create/evals/test_run.py
python3 tests/task_create/evals/run.py
```

The script tests and the runner unit tests run in seconds and start no worker.
The evals consume LLM tokens. See `evals/README.md` for the stage → agent →
grade recipe, the verdict cache, and how the pre-write question is graded.

## Trigger evals

Routing for `task_create` is covered by the family set at
`../trigger_evals/task.json`, not here.
