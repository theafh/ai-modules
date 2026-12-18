---
description: "Validate DeepSeek/OpenCode evals live across harness families in parallel, measure throughput, choose the deepseek default worker count, and record the validation note."
scope: tests
created: 2026-12-18T14:00:40Z
updated: 2026-12-18T14:00:40Z
status: open
reported-by: Andreas Hoffmann
---

# Validate DeepSeek/OpenCode evals in parallel and set the measured throughput default

## Goal

A recorded live validation on the deepseek default proves representative behavioral evals across harness families run end-to-end on OpenCode with meaningful skill and agent loading, passing read checks, no main-harness leakage, working subagent reports and trigger detection, and parallel passes safe. A measured throughput pass determines the default concurrent worker count for deepseek, recorded in a committed validation note and encoded in the vendor/worker default when higher concurrency wins without infrastructure failures.

## Context

- **Prerequisites.** [The vendor-layer task](tests_deepseek-vendor-layer.md) adds the deepseek vendor and provider contract; [the OpenCode worker-isolation task](tests_opencode-worker-isolation.md) adds per-pass scratch homes, standalone servers, stream parsing, provenance, and helper reports; [the default-runner integration task](tests_deepseek-default-runner-integration.md) wires the shared layers into every runner and the cache. This task exercises that stack live and records the evidence.
- **Parallel mechanism today.** `tests/lib/eval_runner.py` provides `run_jobs` and `add_workers_argument`; `vendor.DEFAULT_PARALLEL_WORKERS` is currently `4`; each job receives a fresh `TMPDIR`/`TEMP`/`TMP`. `tests/CLAUDE.md` and `tests/AGENTS.md` document the shared default and the serial subsets that share resources. `tests/trigger_evals/run.py` and `tests/natural_language/evals/run.py` have their own pools/defaults. Deepseek workers add a per-pass scratch home, XDG tree, OpenCode config, and session database, and run with `--standalone`, so independent passes can overlap without sharing server state.
- **Observed environment.** OpenCode 2.2.5 is installed (`opencode --version` reported `2.2.5`). A simple probe against the operator's local gateway returned `PROBE_OK`; the gateway is OpenAI-compatible and configured through the `EVAL_DEEPSEEK_*` environment variables. The model reference default is `deepseek/deepseek-v41-flash-high`, overridable through `EVAL_DEEPSEEK_MODEL` or `--model`. The validation note must record the OpenCode version and environment variable names only, never an endpoint value, key, or absolute machine path.
- **Validation artifact.** This task creates `tests/deepseek-validation.md` as the committed record of the validation subset, commands, results, throughput protocol, measurements, and chosen default. The docs task later links it from the tests documentation.

## Approach

1. **Fix the validation subset before running.** Record in `tests/deepseek-validation.md` the exact eval ids and commands for a subset spanning these harness families: one Pattern A skill with bundled scripts (for example one `git_commit` eval), one prose skill with a judge (for example one `executive_summary` eval or one `language_humanizer` scenario/pass), one task-family micro-deploy/subagent eval (for example one `task_create` or `task_auto_check` eval), one `wiki` layer2 scenario that spawns `auto_shaper_wiki` (`--scenario <id> --passes 1`), and a trigger-eval run over a small existing eval set with a temporary `HOME` holding a staged skill copy under `~/.config/opencode/skills` (avoiding `make deploy`). Run every validation command with the default vendor (no `--vendor`), with caching bypassed (`--force` or `--no-cache` as the runner supports), and capture the command, date, OpenCode version, worker model, worker count, and results.
2. **Validate infrastructure and meaning.** For each live run, check and record:
   - the worker exits 0 and produces a non-empty final response; the deterministic grader runs;
   - `artefacts_read_from_micro_deployment`, `checkout_unread`, and `harness_copy_unread` pass, with no host OpenCode skill or checkout path in the recorded paths;
   - a subagent eval records a usable helper report and a trigger eval records the expected skill trigger with no `__worker_failed__` run;
   - worker scratch homes, configs, and databases are created per pass and removed after the pass, and the worker environment carries no host `OPENCODE_SESSION_ID`/`OPENCODE_CONFIG`/`OPENCODE_CLIENT` value;
   - an escape guard, where the harness provides one, sees no host checkout write.
   If an infrastructure check fails, fix the owning implementation defect or stop and report the gap with the failing check named; do not weaken a grader or accept an infrastructure failure as a behavior result. If a behavior check fails while infrastructure passes, record the failing check and verdict as a skill/model behavior gap and hand the disposition to the user; the infrastructure validation still stands.
3. **Measure parallel throughput.** Choose a fixed set of independent eval jobs from the validation subset (record the exact ids; enough jobs to expose concurrency, such as a small multi-eval set from one or more harnesses). Run that same set once at each of at least two worker counts: `--workers 1` and a candidate higher count (for example `8`; include `4` or another intermediate count when useful). Use caching disabled so each count runs the same work. Record wall-clock start-to-finish, per-job duration from `timing.json` where present, completed-job count, infrastructure pass/fail count, and any timeout or rate-limit failure. Treat a higher count as unsafe when any job times out or fails an infrastructure check; treat it as no improvement when wall-clock does not improve over the lower safe count. Record the fail branch explicitly: when no higher count improves throughput safely, keep the existing default and record why.
4. **Encode the measured default.** Add `vendor.default_parallel_workers(vendor_name)` (or an equivalent per-vendor field) returning the measured safe default for `deepseek` and `4` for `claude` and `cursor`; expose the choice in `Resolved` or through the existing resolution path. Update `eval_runner.add_workers_argument` and every runner that sets a `--workers` default from `vendor.DEFAULT_PARALLEL_WORKERS` (find them with `rg -n 'DEFAULT_PARALLEL_WORKERS|--workers' tests --glob '*.py'`) so the default resolves from the selected vendor after `vendor.resolve`, while an explicit `--workers N` still wins. Update the unit tests that pin the helper/default in `tests/lib/test_vendor.py` and `tests/lib/test_eval_runner.py` to the new helper and measured value.
5. **Record and re-confirm.** Write `tests/deepseek-validation.md` with the validation subset, commands, environment names, date, OpenCode version, per-run outcomes (worker rc, completed/infrastructure checks, grader result, subagent/trigger outcome), the throughput protocol and table, the fail-branch outcome, the chosen default, and the re-run of a default no-flag subset confirming the chosen worker count and isolation. Keep the note free of secrets, endpoint values, and absolute machine paths.

**Out of scope:**

- Implementing the vendor layer, micro-deployment, stream parsing, provenance, or runner integration: owned by the prerequisite tasks named in Context.
- Expanded deterministic cross-harness test coverage: owned by [the runner test-coverage task](tests_deepseek-runner-test-coverage.md).
- Repo documentation and wiki updates: owned by [the docs task](tests_deepseek-docs.md).
- Adding new behavioral eval scenarios beyond the fixed validation subset; a discovered behavior gap is reported to the user with its failing check.

## Acceptance

- `tests/deepseek-validation.md` exists and records the fixed validation subset (exact ids and commands), date, OpenCode version, environment variable names only, and for each validation run: worker return code, completed/infrastructure check results (`artefacts_read_from_micro_deployment`, `checkout_unread`, `harness_copy_unread`), grader verdict, and subagent/trigger outcome. Every infrastructure check passes; any behavior failure is recorded with its failing check and handed to the user.
- The note records the parallel measurement protocol with a fixed job set and one timed run per worker setting including `1` and a candidate higher count, a table with wall-clock, per-job timings where available, completed count, and infrastructure failures/timeouts, and the fail-branch outcome: either the higher safe count wins and is chosen, or the existing default stays and the note states why.
- `vendor.default_parallel_workers("deepseek")` equals the chosen count recorded in the note, `vendor.default_parallel_workers("claude") == 4`, and `vendor.default_parallel_workers("cursor") == 4`; `python3 tests/lib/test_vendor.py` and `python3 tests/lib/test_eval_runner.py` pass with the helper/default checks.
- Every runner found by `rg -l 'DEFAULT_PARALLEL_WORKERS|add_workers_argument' tests --glob '*.py'` resolves its `--workers` default for the selected vendor, an explicit `--workers` still overrides it, and a default no-flag deepseek subset run confirms the chosen worker count with per-job isolated scratch homes/databases and no host OpenCode environment leakage.
