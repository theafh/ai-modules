# language_humanizer write-path no-restatement measurement on DeepSeek/OpenCode

The strengthened pass-two and pass-three one-home guidance did not reach the
bar on `write_path`: both five-pass runs scored 4 of 5, and
`no_filler_or_restatement` diverged once in each. The first miss took the
task's single permitted worked-example fallback, which was re-measured; the
second miss ends the measurement with the judge and fixture unchanged.

## First measurement (strengthened guidance, no worked example)

- **Run:** `run-20261220-190046`, `write_path` only, fixed denominator 5.
- **Worker and judge:** DeepSeek via OpenCode (`deepseek/deepseek-v41-flash-high`
  for both, `reasoning: true`), through the local llm-gateway
  (`http://127.0.0.1:65533/v1`), recorded in `provider_identity` and
  `judge_provider_identity`.
- **Command:** `python3 tests/language_humanizer/evals/run.py write_path`
  with no `--vendor` flag.
- **Protocol:** the judge rubric, the `write_path` fixture, and the five-pass
  denominator are unchanged.
- **Result:** 4 of 5 passes passed every assertion (passes 1, 2, 3, and 4
  passed; pass 5 failed `no_filler_or_restatement`).
- **Delivered words per pass:** 98, 104, 92, 129, 140 (fixture: 99).
- **Diverging assertion:** `no_filler_or_restatement` 4/5.
- **Pass 5 judge reason:** "The opening sentence \"Two follow-ups have named
  owners\" only previews the two ownership sentences that immediately follow,
  adding a light restatement rather than new information."

## Fallback applied once

On this first measured miss, the task's step 4 fallback added one worked
example to `pass_two_produce_the_text_for_first_read_comprehension` in
`plugins/ai_editorial/skills/language_humanizer/SKILL.md`, naming the
opening-versus-later-section split and the lead-in preview sentence. This is a
deliberate departure from the rules-without-worked-examples convention, made
once under the task's Approach; no second worked example was added after the
second miss.

## Second measurement (with the worked example)

- **Run:** `run-20261220-190643`, `write_path` only, fixed denominator 5.
- **Worker and judge:** DeepSeek via OpenCode (`deepseek/deepseek-v41-flash-high`
  for both, `reasoning: true`), through the same local llm-gateway, recorded
  in `provider_identity` and `judge_provider_identity`.
- **Command:** `python3 tests/language_humanizer/evals/run.py write_path`
  with no `--vendor` flag.
- **Protocol:** the judge rubric, the `write_path` fixture, and the five-pass
  denominator are unchanged.
- **Result:** 4 of 5 passes passed every assertion (passes 1, 2, 3, and 5
  passed; pass 4 failed `item_strength_must` and `no_filler_or_restatement`).
- **Delivered words per pass:** 136, 91, 163, 129, 95 (fixture: 99).
- **Diverging assertions:** `item_strength_must` 4/5 and
  `no_filler_or_restatement` 4/5.
- **Pass 4 judge reason for `no_filler_or_restatement`:** "The Postmortem
  template section only repeats the opening sentence's statement that Marco
  Weiss owns the template refresh."
- **Pass 4 `item_strength_must` detail:** deterministic grade, "pattern
  `/\bmust\b/` in delivered text"; the delivered text rewrote the error
  budget's must as a hard limit and never used the word "must".

## Final measured state

Neither run held `no_filler_or_restatement` on all five passes, so the
Acceptance bar is not met. Per the task's step 6, the judge rubric, the
fixture, and the five-pass protocol stay unchanged and the residual
disposition is left to the user. Both workspaces sit under
`tests/language_humanizer/workspace/` (gitignored).
