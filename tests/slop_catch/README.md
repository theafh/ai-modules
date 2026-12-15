# tests/slop_catch/

Pattern A (skill-creator-aligned) harness for the `slop_catch` skill in the
`ai_editorial` plugin. The skill ships a bundled Python detector and a
structural-tell reference ruleset, so its deterministic surface covers the
static skill and ruleset contract, the detector's ported inventory and CLI
behavior, the grader's fail directions, and registration lockstep. The
behavioral measurement runs out-of-band through `evals/run.py`.

```text
tests/slop_catch/
├── README.md            # this file
├── RUNBOOK.md           # how to run it and read the result
├── run_all.sh           # deterministic surface: script tests + grader tests
├── script_tests/
│   ├── run.sh           # static contract, registration lockstep, detector unit tests
│   └── test_detect_slop.py
├── results/             # recorded measurement and SUMMARY.md
└── evals/
    ├── evals.json       # the three scenarios and expectations
    ├── stage.sh         # stage one scenario, print the agent-ready inputs
    ├── grade.py         # deterministic grader
    ├── test_grade.py    # grader unit tests: faithful passes, lossy variants fail
    ├── judge.py         # LLM grader for framing assertions
    ├── run.py           # multi-pass runner over the fixed five-pass denominator
    └── fixtures/<id>/setup.sh
```

## What it measures

Three scenarios put the skill's accumulation read under pressure from three
directions.

| Scenario | Fixture | What it proves |
| --- | --- | --- |
| `tell_dense` | Three slop-vocabulary terms, one phrase template, one zero-width character, and three structural tells from three groups | Heavy band, all eight tells named with layers and tiers, quoted locations, replacements, reduction target with top contributors in order, reduction framing rather than authorship proof |
| `sparse_hit` | 700 words of plain human prose carrying exactly two slop-vocabulary terms | Density 2.86 lands clean, both swaps still listed as available reductions, likelihood reading that falls when terms are replaced, zero points to clean |
| `false_positive` | Human prose with em dashes and curly quotes throughout and one genuine "not X, but Y" contrast | Clean band, weak typography grouped and contributing zero, genuine contrast dismissed and not reported, zero target, no authorship verdict |

## Measurement contract

Each scenario runs over a fixed denominator of five passes. The recorded
per-scenario pass rate over that denominator lives in `results/SUMMARY.md`
together with the run it came from. The bar is every assertion holding on all
five passes; a miss is reported with its measured rate and diverging
assertions rather than re-rolled.
