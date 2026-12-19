# tests/guardrail_audit

Local Pattern A harness for the `guardrail_audit` skill (prose-only; no
bundled scripts).

```text
tests/guardrail_audit/
├── README.md
├── RUNBOOK.md
├── script_tests/
│   ├── run.sh                   # static SKILL.md + registration contract
│   ├── sandbox_git_isolation.sh # fixture git cannot commit into the host
│   └── grader_response.sh       # chosen responses graded through grade.sh
├── evals/
│   ├── evals.json
│   ├── stage.sh
│   ├── grade.sh
│   ├── run.py                   # vendor worker runner (DeepSeek/OpenCode by default)
│   └── fixtures/<id>/setup.sh
└── workspace/                   # run output (gitignored)
```

## Surfaces

- **script_tests**: frontmatter, `<authority>`, `<audit_bound>`, no
  restated hub definitional content, hub forward-references intact,
  plugin / marketplace / README registration, plus `script_tests/` proving
  the eval runner's stop on a failed or empty stage through
  `tests/lib/check_stage_guard.py` and `sandbox_git_isolation.sh` (fixture
  git cannot commit into the host checkout). `grader_response.sh` stages
  chosen responses through `grade.sh` to pin the `direction_target`
  softening check's PASS and FAIL directions.
- **evals**: six staged fixtures covering presence-gating, doc-vs-doc,
  doc-vs-code (retrofit), an unreached `## Direction` target read as
  drive-toward work, grounded TESTING.md proposal, and multi-project
  nature mismatch. `grade.sh` always asserts the sandbox
  tree stays byte-identical (excluding `.git`); response markers are
  checked when a `response.txt` is supplied. Sandbox git is pinned with
  `GIT_DIR` / `GIT_WORK_TREE`; a blocked or failed `git init` aborts
  instead of walking up to the host repo.
- **workers**: the runner derives its default id set from `evals.json` and
  runs through `tests/lib/eval_runner` at `--workers` (default 4), each job
  with its own `TMPDIR`. Every eval stages its own sandbox root and
  `grade.sh` compares only that sandbox's staged tree, so overlapping jobs
  stay isolated. Run output lands under `tests/guardrail_audit/workspace/`.
