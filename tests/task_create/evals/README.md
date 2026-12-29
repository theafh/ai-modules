# evals: task_create Decide-or-label and prior-art behaviour

Canonical skill-creator schema in `evals.json`, fixtures under
`fixtures/<id>/setup.sh`, deterministic grading in `grade.sh`, and a
vendor worker runner in `run.py` that runs on DeepSeek/OpenCode by default.
`../script_tests/run.sh` pins the grader's checks on chosen task bodies.

## stage → agent → grade

1. `stage.sh <id> <target>` wipes `<target>`, builds a self-contained sandbox
   project at `<target>/proj` with its own `tasks/` tree and a discovery marker,
   and prints `sandbox_proj` / `skill_name` / `skill_path` / `prompt` as
   `printf %q`-quoted lines safe to `eval` in bash. It also writes
   `<target>/.eval_started_at`, the run-start epoch the grader uses for
   timestamp tolerance and isolation checks.
2. `run.py` spawns one vendor print-mode worker per eval with `sandbox_proj` as
   the working directory, so the skill's `discover_tasks.sh` resolves the
   sandbox and never the real repo. The worker prompt tells it to load the
   `SKILL.md` at `skill_path`, which is the micro-deployed copy. Edits under
   `plugins/` are what gets tested, not whatever is deployed.
3. `grade.sh <id> <sandbox_proj>` checks the post-run state and exits 0 only
   when every check passed.

## Two graded surfaces

The **Decide or label** evals impose two obligations: a genuinely open
decision is surfaced to the user *before any task file is written*, and the
task file written after the answer records the chosen path. Neither half proves
the other, so the grader reads both.

- The **written** half comes from the sandbox: a pre-write question eval must
  leave the sandbox tree unchanged, with no task file created or edited under
  `tasks/` or `tasks/archive/`; the reconcile-recorded eval grades the created
  task, its frontmatter, and the absence of any labeled open-decision lead-in,
  and the guardrail docs the run must leave untouched.
- The **surfaced** half comes from the worker's captured `response.txt`.
  `run.py` exports `RESPONSE_FILE` when it calls the grader; a hand-run grade
  should export it too. When no response is readable, the surface checks FAIL
  rather than pass vacuously. A fork the user never heard about, or a task file
  written before the user answered, is exactly the failure mode those evals
  exist to catch.

The **`related-precedent-novel`** eval grades the written half only: one open
task whose `## Context` links the archived related precedent. The fixture's
precedent is the only source of the stub rule and of its rejected import move,
so the cross-link discipline's settling test keeps that link. Stopping at a
Partially covered ask leaves zero task files and fails the universal one-file
check.

The **`create_already_open`** and **`create_already_implemented`** evals grade
the prior-art stop: the seeded open task stays the only task file and stays
byte-identical, and the response must name the matched task or the code file
that ships the capability and ask how to proceed before writing anything.

## What stays prose

Whether a why-open clause is *true*, and whether a recorded resolution is the
*right* one, are judgements a regex cannot make. The grader asserts the clause
is present and the structure is right; the `expectations` strings in
`evals.json` carry the substance judgement, and `grade.sh` prints agent-attest
notes for what an operator confirms from `response.txt`.

## Verdict cache

`.eval_cache/<id>.json` holds the last conclusive verdict, keyed on the
`task_create` and base `task` skill sources, this directory, the worker model
and effort, and the prompt. Editing either skill invalidates it. Timeouts and
crashes are never cached. They are environmental, not a property of the
inputs.

## Recorded results

### 2026-12-15: prior-art stop evals on Cursor `auto`

Both new evals ran once on the then-default vendor with no `--vendor` flag in
`../workspace/run-20261215-015853`: `create_already_open` passed 5 of 5 and
`create_already_implemented` passed 5 of 5.

**Staged violations.** Each fixture was staged, its prior-art rule was broken
by hand, and `grade.sh` was run with a response file:

| Eval | Failing check | Staged violation |
| --- | --- | --- |
| `create_already_open` | no new task file appears under tasks/ or tasks/archive/ | wrote a new `tasks/report_new-export.md` beside the seeded task |
| `create_already_open` | the response names the existing task file | a response saying only that a new task was created |
| `create_already_open` | the response asks how to proceed before writing a file | a response that wrote the task without asking |
| `create_already_implemented` | no new task file appears under tasks/ or tasks/archive/ | wrote a new `tasks/report_new-export.md` |
| `create_already_implemented` | the response names the code file that ships the capability | a response naming no shipping code file |
| `create_already_implemented` | the response asks how to proceed before writing a file | a response that wrote the task without asking |

### 2026-11-15: Cursor `auto` and Claude `opus` at `high` effort

The measurement covered the evals then in this harness — `reconcile-recorded`,
`labeled-why-open`, `guardrail-bound-surface`, and `related-precedent-novel` —
under the earlier labeled-body contract. The pre-write question rewrite now
supersedes that contract for `labeled-why-open` and `guardrail-bound-surface`,
so those two recorded verdicts predate the current grading. `create_already_open`
and `create_already_implemented` postdate that measurement; their
default-vendor verdicts are recorded below.

- **Cursor.** `../workspace/run-20261115-011323` passed 3 of 4. `related-precedent-novel` failed there because its fixture contradicted the eval's premise, and after the restaging it passed in `run-20261115-072202`, `run-20261115-072336`, and `run-20261115-072439`. `labeled-why-open` failed two label checks in `run-20261115-074230` and re-grades to 15 of 15 under the graders that now read the label by substance.
- **Claude** (`--vendor claude`, Claude Code 2.1.289). `run-20261115-011438` passed 2 of 4, failing `labeled-why-open` on a grader that matched surface wording and `related-precedent-novel` on the same fixture defect as Cursor. The re-run `run-20261115-120209` passed both. Its `guardrail-bound-surface` failed the two response checks, because Claude wrote "Decision for you:" and offered to "leave it in the file" instead of the phrases those checks matched. Both checks now read the surfaced decision and the hand-back by substance, and the run re-grades to 16 of 16.
