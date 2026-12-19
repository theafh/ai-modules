# RUNBOOK: tests/slop_catch/

## Deterministic surface

```bash
bash tests/slop_catch/run_all.sh
```

Runs the static contract, registration lockstep, detector unit tests, and
grader unit tests with no model call. Run it first after any edit to the
skill, its ruleset, the detector, or the registration.

## Behavioral evals

```bash
python3 tests/slop_catch/evals/run.py
```

Three scenarios over five passes each on the default DeepSeek/OpenCode worker,
with the judge on its vendor-resolved settings. The fifteen passes run 8 at a
time on DeepSeek (4 on Claude/Cursor)
and each pass owns an isolated sandbox root under the system temporary
directory. Record the result in `results/SUMMARY.md`.

Narrower invocations for debugging:

```bash
# one scenario, one pass
python3 tests/slop_catch/evals/run.py tell_dense --passes 1

# mechanical checks only
python3 tests/slop_catch/evals/run.py --skip-judge
```

## Reading the result

```text
tests/slop_catch/workspace/run-<ts>/
├── summary.json
├── summary.md
└── <scenario>/pass-<n>/
    ├── sandbox/proj/{draft.md,report.md}
    ├── response.txt
    └── verdict.json
tests/slop_catch/results/run-<ts>.{json,md}
```

Read `summary.md` first: it names each scenario's pass rate over the fixed
denominator and the diverging assertions. `verdict.json` carries each
assertion's detail and the judge's one-sentence reason.
