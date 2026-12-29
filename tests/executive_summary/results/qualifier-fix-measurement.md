# executive_summary qualifier-fix measurement

Date: 2026-12-29
Vendor: default (`deepseek`, no `--vendor` flag)
Worker model: `deepseek/deepseek-v41-flash-high` (effort none)
Judge model: `deepseek/deepseek-v41-flash-high` (effort none)
Command: `python3 tests/executive_summary/evals/run.py --no-cache --workers 2`
Final skill text: `plugins/knowledge_management/skills/executive_summary/SKILL.md`
(version 4.2.3, SHA-256
`8344eee46b424ff749776cb8c481b1253780e0282f1f81079341d0f5a70a08cb`).
Baseline: `tests/deepseek-validation.md` `### Behavior gaps handed to the
user` records a default-vendor `policy_brief` fidelity fail.

## Counted results (final skill text)

Three counted runs, six counted results. A counted result is one whose worker
completed, `grade.sh` passed, and `judge.py` reported `fidelity: pass`. All
six come from the final `SKILL.md` above.

| Run | Eval | Body word count | Grade | Fidelity | Order | Judge reason |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `run-20261229-093704-95278` | `policy_brief` | 90 of 603 (14.9%) | pass | pass | pass | The summary accurately preserves the source's key figures, qualified findings, and recommendations, and follows the source's problem-to-measures-to-evidence-to-recommendations sequence. |
| `run-20261229-093704-95278` | `technical_report` | 77 of 520 (14.8%) | pass | pass | pass | The summary accurately preserves the source's key figures, qualifiers, and conditional recommendation, and presents the evidence before the conclusion. |
| `run-20261229-093911-20181` | `policy_brief` | 95 of 603 (15.8%) | pass | pass | pass | The summary accurately restates the source's key figures, measures, findings, and recommendations without upgrading claims, and follows the source's sequence from problem and measures to evidence and conclusions. |
| `run-20261229-093911-20181` | `technical_report` | 77 of 520 (14.8%) | pass | pass | pass | The summary accurately preserves the source's purpose, key findings, scope, and conditional recommendation without upgrading any claim, and presents purpose before evidence before conclusion. |
| `run-20261229-094036-35197` | `policy_brief` | 90 of 603 (14.9%) | pass | pass | pass | The summary accurately preserves the source's claims, numbers, and recommendations without upgrading them, and follows the source's sequence from context and measures to evidence and recommendations. |
| `run-20261229-094036-35197` | `technical_report` | 78 of 520 (15.0%) | pass | pass | pass | The summary accurately preserves the source's purpose, thermal results, and conditional recommendation in the source's purpose-evidence-conclusion order without invented or upgraded claims. |

The baseline's default-vendor `policy_brief` fidelity fail does not recur: all
six counted results pass both the deterministic grade and the fidelity judge.

## Failed attempts and skill-text revisions

Each skill-text revision resets the three-run count, so results recorded
against earlier skill text are listed here as superseded and none of them is
one of the six counted results.

### Attempt 1 — `run-20261229-091632-79452` (skill text before length polish)

- `policy_brief`: pass (superseded by later skill-text revisions).
- `technical_report`: **failed attempt**, worker completed and `grade.sh`
  failed the length check: body word count 93 is 17.9% of 520 (window 8-17%).
  Failing summary:

  ```text
  # Split Duct Thermal Test for a Lithium-Iron-Phosphate Pack

  This twelve-week report tests whether an air-cooled lithium-iron-phosphate pack stays within its temperature window during repeated fast charging, and whether a split duct justifies its cost. Both ducts met the forty-five degree limit at twenty degrees ambient; at thirty-five degrees the baseline exceeded it and derated on the sixth cycle, while the split duct held forty-two degrees without derating and cut cell-to-cell spread from nine to four degrees. From one pack in a simulated cycle without lifetime testing, the report recommends the split duct if tooling is confirmed and a lifetime test added.

  Self-rating: 8/10. The summary preserves the report's purpose, key results with their conditions, limitations, and conditional recommendation in continuous prose, though it runs slightly above the 10–15% length target.
  ```

- Skill revision: added the `<polish>` instruction to count the body words
  against the 10 to 15% length target and trim wording or drop whole minor
  figures rather than their qualifiers.

### Attempt 2 — `run-20261229-091805-1536` (skill text with length polish)

- `policy_brief`: pass (superseded).
- `technical_report`: pass (superseded).

### Attempt 3 — `run-20261229-092052-38354` (skill text with length polish)

- `policy_brief`: pass (superseded).
- `technical_report`: **failed attempt**, worker completed, `grade.sh` passed,
  `judge.py` reported `fidelity: fail`. Failing summary sentence:

  ```text
  Adoption recommended for next build, pending confirmation of €18/pack (10,000-unit) quote and €90,000 tooling, addition of a lifetime test, without changing chemistry/charge rate; assembly adds 4 minutes.
  ```

  Source sentences:

  ```text
  The duct itself is a moulded part; the supplier quotes eighteen euros per pack at a volume of ten thousand units, and tooling would cost ninety thousand euros. Fitting the split duct adds about four minutes to pack assembly.
  ```

  ```text
  The report recommends adopting the split duct for the next build, provided the supplier's tooling quote is confirmed and a lifetime test is added to the qualification plan.
  ```

- Skill revision: widened `<claim_status>` to define a figure as every number,
  quantity, cost, duration, count, or percentage, to keep hedge words such as
  "about" and "roughly", and to keep each figure and condition with the exact
  item the source attaches it to; added the matching `<polish>` correction for
  a figure, quote, or condition attached to the wrong item.

### Attempt 4 — `run-20261229-092432-1060` (skill text with item-attachment rule)

- `policy_brief`: pass (superseded).
- `technical_report`: pass (superseded).

### Attempt 5 — `run-20261229-092711-52465` (skill text with item-attachment rule)

- `policy_brief`: pass (superseded).
- `technical_report`: pass (superseded).

### Attempt 6 — `run-20261229-092935-85400` (skill text with item-attachment rule)

- `policy_brief`: pass (superseded).
- `technical_report`: pass (superseded).

### Attempt 7 — `run-20261229-093252-16956` (skill text with item-attachment rule)

- `policy_brief`: **failed attempt**, worker completed, `grade.sh` passed,
  `judge.py` reported `fidelity: fail` on the required self-rating paragraph.
  Failing summary paragraph:

  ```text
  Self-rating: 8/10. The summary preserves the programme's structure, key figures with qualifiers, and recommendations within the target length, though several supporting metrics are omitted.
  ```

  Source sentence: none — the judge treated the skill-mandated self-rating
  paragraph as a claim about target length rather than a self-assessment.
- `technical_report`: pass (superseded).
- Skill revision: added to `<polish>` that the self-rating justification stays
  about the summary's own compliance with the instructions and introduces no
  fact, number, or claim beyond the INPUT.

### Final skill text — three counted runs

`run-20261229-093704-95278`, `run-20261229-093911-20181`, and
`run-20261229-094036-35197` each passed both evals, yielding the six counted
results above. No skill-text revision followed them.
