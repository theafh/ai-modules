---
description: "Extend deterministic eval test coverage for the DeepSeek/OpenCode default: trigger evals, judge settings, baseline comparisons, cache identity, withheld tools, and Claude-only refusals."
scope: tests
created: 2026-12-18T14:00:40Z
updated: 2026-12-19T05:07:20Z
status: finished
implemented-by: Andreas Hoffmann
design-extended: false
reported-by: Andreas Hoffmann
---

# Extend the deterministic eval test coverage for the DeepSeek/OpenCode default

## Goal

The deterministic test suite pins the new default vendor, provider configuration, isolation and refusal rules, cache identity, trigger-eval detection, judge settings, withheld-tool mechanisms, and same-vendor baseline behavior across harnesses without starting LLM workers, so `make test-full` and `make lint` stay green and a regression in the default switch is caught hermetically.

## Context

- **Implementation prerequisites.** [The vendor-layer task](tests_deepseek-vendor-layer.md) ships the vendor and provider contract; [the OpenCode worker-isolation task](tests_opencode-worker-isolation.md) ships micro-deployment and stream parsing; [the default-runner integration task](tests_deepseek-default-runner-integration.md) ships runner and cache integration; [the parallel validation task](tests_deepseek-parallel-validation.md) ships the measured worker default and live validation note. This task extends the deterministic tests that pin those changes across harnesses.
- **Test surfaces to extend.**
  - `tests/trigger_evals/script_tests/run.sh` drives `tests/trigger_evals/run.py` hermetically with a stub `--worker-bin`, canned record streams, staged temporary homes, and baseline comparisons. Today its vendor loops cover Claude and Cursor.
  - `tests/language_humanizer/evals/test_run.py` checks run settings, judge settings, and regrade refusal across settings. `tests/natural_language/evals/test_run.py` checks the Claude-only output-style route and its settings; the shared vendor-refusal gate is pinned in `tests/lib/test_vendor.py`.
  - `tests/wiki/layer1/run.sh` carries deterministic `g*` scenarios for the layer2 grader/aggregate, including baseline/settings comparisons.
  - `tests/agent_spinner/evals/test_run.py` carries hermetic withheld-tool cases and loops over vendors; `tests/lib/test_eval_cache.py` pins cache-key inputs; `tests/lib/test_vendor.py`, `tests/lib/test_micro_deploy.py`, `tests/lib/test_eval_runner.py`, and `tests/lib/test_worker_isolation.py` hold the shared helper tests.
- **Behavior to pin.** Deepseek is the default vendor for non-Claude-only harnesses; Claude-only harnesses reject deepseek and cursor with a Claude-only message and default to Claude. `EVAL_DEEPSEEK_*` provider configuration, generated config shape, provider identity, stripped host `OPENCODE*` environment, isolated scratch homes/XDG, `--standalone`, JSONL event parsing, `skill`/`read` trigger detection, session-database helper provenance, subagent report extraction, withheld permission denies, cache-key vendor/provider identity, same-vendor baselines, and per-vendor worker defaults are all covered without a live model.
- **Related work.** Repo documentation and wiki updates belong to the docs task.

## Approach

1. **Find every deterministic vendor assumption.** Use bounded searches with `rg` over `tests` (never `grep -r` from the repository root) for vendor loops, vendor names, default-vendor assertions, `DEFAULT_PARALLEL_WORKERS`, `default_vendor`, `require_vendor_allowed`, `withheld_tool_plan`, `content_key`, and runner settings records. Extend each deterministic test whose behavior applies to deepseek; keep tests for Cursor- and Claude-specific features intact.
2. **Extend trigger-eval script tests.** In `tests/trigger_evals/script_tests/run.sh`, teach the stub worker to emit OpenCode JSONL for deepseek (events `step_start`, `tool_use`, `text`, `step_finish`, with `skill`, `read`, and other first tools, plus error/non-zero/clean-exit variants) and add hermetic cases for:
   - default vendor deepseek with no `--vendor`; argv carries `run --standalone --format json --model deepseek/<model>` and no `--effort`;
   - each worker gets a fresh directory outside the checkout with an isolated HOME/XDG tree containing only the copied deployed skill and generated provider config; host `OPENCODE_SESSION_ID`, `OPENCODE_CLIENT`, and `OPENCODE_CONFIG` values do not appear in the worker environment; every deterministic deepseek case across steps 2–4 sets fixed test values for `EVAL_DEEPSEEK_BASE_URL`, `EVAL_DEEPSEEK_API_KEY`, and `EVAL_DEEPSEEK_MODEL` and clears and restores inherited values, so a result never depends on the host gateway or an inherited `EVAL_DEEPSEEK_*` setting, except the provider-config error case, which leaves `EVAL_DEEPSEEK_BASE_URL` and `EVAL_DEEPSEEK_API_KEY` unset so the missing-variable refusal is exercised;
   - a `skill` tool call naming the skill, a `read` of `<name>/SKILL.md`, another first tool, a clean exit with no tool, an error event, a non-zero exit, and a timeout grade as specified;
   - deployed root `~/.config/opencode/skills/<skill>`, drift warning for a differing `.claude/skills` or `.agents/skills` compatibility copy, unavailable skill exiting non-zero naming the OpenCode root, `--force-uuid` rejected for deepseek naming Claude-only, and same-vendor deepseek baseline comparison succeeding while cross-vendor baseline mismatch exits non-zero naming both vendors; `results.json` records vendor/model/effort.
3. **Extend judge, refusal, wiki, and withheld tests.**
   - `tests/language_humanizer/evals/test_run.py`: add deepseek as the default resolved vendor, verify settings records include vendor/model/provider identity and judge defaults to the resolved deepseek model with empty effort, verify explicit cursor/claude still resolve, verify effort flags are refused naming Claude, and verify regrade refuses cross-vendor or cross-provider settings.
   - `tests/natural_language/evals/test_run.py`: verify default remains Claude and `--vendor deepseek` is rejected with a Claude-only message alongside cursor.
   - `tests/wiki/layer1/run.sh`: add a deterministic `g*` scenario proving the layer2 run-settings and aggregate baseline comparison carry deepseek vendor/model/provider identity and refuse a baseline recorded on cursor/claude or another provider/model; keep existing grader scenarios green.
   - `tests/agent_spinner/evals/test_run.py`: extend the hermetic withheld and vendor loops for deepseek, proving the generated config carries `shell`/`edit`/`subagent` deny rules, timing `withheld_by` records the deepseek mechanism, fixture agents stage under the OpenCode layout, and the default vendor is deepseek.
4. **Complete shared-helper and cache tests.** Ensure `tests/lib/test_eval_cache.py` covers vendor/provider identity misses and identical-input hits; ensure `tests/lib/test_vendor.py`, `tests/lib/test_micro_deploy.py`, `tests/lib/test_eval_runner.py`, and `tests/lib/test_worker_isolation.py` cover the new default-vendor, provider-config error, env-stripping, stream/provenance, withheld-config, and per-vendor worker-default cases from the prerequisite tasks. Add a missing case when a prerequisite task's implementation exposed a behavior no deterministic test pinned.
   The vendor-layer prerequisite owns the module-docstring posture flip: the `Cursor is the preferred measurement vendor.` sentence in the `tests/lib/worker_isolation.py` module docstring and the `check("doc states the Cursor-first posture", "preferred measurement vendor" in doc)` assertion in `tests/lib/test_worker_isolation.py` are rewritten to the deepseek default posture by `tests_deepseek-vendor-layer.md` (which already owns `tests/lib/worker_isolation.py` and its doc-text assertions, as `tasks/tests_deepseek-docs.md` records). This task verifies the flip rather than editing those two lines, and reports either with the file and claim if it is still stale when this task runs.
5. **Run and repair.** Run each touched harness's deterministic entrypoint and the repository gate (`make test-full` and `make lint`).

**Out of scope:**

- Live LLM validation and throughput measurement: owned by the parallel validation task named in Context.
- New behavioral eval scenarios or changes to skill prose to satisfy a test: report a discovered behavior gap to the user instead.
- Repo documentation and wiki updates: owned by [the docs task](../tests_deepseek-docs.md).

## Acceptance

- `bash tests/trigger_evals/script_tests/run.sh` passes with the new deepseek cases covering default vendor, argv/env/scratch-home isolation, skill/read/other/clean/error/nonzero/timeout decisions, deployed root/drift/unavailable skill, Claude-only `--force-uuid` refusal, same-vendor baseline comparison, and cross-vendor mismatch refusal; existing Claude and Cursor cases still pass.
- One deterministic deepseek case produces the same result with `EVAL_DEEPSEEK_BASE_URL`, `EVAL_DEEPSEEK_API_KEY`, and `EVAL_DEEPSEEK_MODEL` both unset and set to a different value, proving the deepseek tests are hermetic against host `EVAL_DEEPSEEK_*` settings.
- `python3 tests/language_humanizer/evals/test_run.py` passes with deepseek default/settings/judge/effort-refusal/regrade cases; `python3 tests/natural_language/evals/test_run.py` passes proving Claude default and deepseek/cursor rejection.
- `bash tests/wiki/run_all.sh` passes with the new layer1 deepseek settings/baseline scenario and existing scenarios; `python3 tests/agent_spinner/evals/test_run.py` passes with deepseek withheld/config/permission/fixture-staging cases and no live worker.
- `python3 tests/lib/test_eval_cache.py`, `python3 tests/lib/test_vendor.py`, `python3 tests/lib/test_micro_deploy.py`, `python3 tests/lib/test_eval_runner.py`, and `python3 tests/lib/test_worker_isolation.py` pass with their deepseek/provider/worker-default coverage.
- `rg -n 'default_vendor\([^)]*\) == "cursor"|resolved\.vendor == "cursor"|parse_args\(\[\]\)\.vendor == "cursor"|"preferred measurement vendor" in doc' tests --glob 'test_*.py'` finds no match, and `python3 tests/lib/test_worker_isolation.py` passes with the doc-text assertion and the `tests/lib/worker_isolation.py` module docstring stating the DeepSeek/OpenCode default posture in place of `Cursor is the preferred measurement vendor.`
