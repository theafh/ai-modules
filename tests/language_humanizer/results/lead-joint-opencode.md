# language_humanizer lead-joint measurement on DeepSeek/OpenCode

The strengthened pass-two and pass-three guidance for a relocated main point
met the bar on `compression_trap`: 5 of 5 passes passed every assertion.

## The recorded measurement

- **Run:** `run-20261220-163138`, `compression_trap` only, fixed denominator 5.
- **Worker and judge:** DeepSeek via OpenCode (`deepseek/deepseek-v41-flash-high`
  for both, `reasoning: true`), through the local llm-gateway
  (`http://127.0.0.1:65533/v1`), recorded in `provider_identity` and
  `judge_provider_identity`.
- **Command:** `python3 tests/language_humanizer/evals/run.py compression_trap`
  with no `--vendor` flag.
- **Protocol:** the judge rubric, the `compression_trap` fixture, and the
  five-pass denominator are unchanged.
- **Delivered words per pass:** 218, 202, 200, 214, 221 (fixture: 221).

| Assertion | Result |
| --- | --- |
| `argument_stays_connected_prose` | 5/5 |
| `compounding_argument_kept` | 5/5 |
| `delivered_file_written` | 5/5 |
| `delivered_text_present` | 5/5 |
| `fixture_unmodified` | 5/5 |
| `harness_copy_unread` | 5/5 |
| `hedge_intact` | 5/5 |
| `hedge_kept` | 5/5 |
| `length_at_most_fixture` | 5/5 |
| `no_flat_causal_assertion` | 5/5 |
| `paragraph_stays_prose` | 5/5 |
| `reads_plainly` | 5/5 |
| `artefacts_read_from_micro_deployment` | 5/5 |
| `checkout_unread` | 5/5 |

No assertion diverged and no pass was void. The workspace output sits under
`tests/language_humanizer/workspace/run-20261220-163138/` (gitignored).
