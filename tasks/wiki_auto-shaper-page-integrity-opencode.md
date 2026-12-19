---
description: "Close auto_shaper_wiki DeepSeek/OpenCode gaps: keep uncaptured-source narration intact and route it to wiki_import (AS-29), and resolve an intra-page premise conflict in one run (AS-31)."
scope: plugins/knowledge_management
created: 2026-12-19T19:36:04Z
updated: 2026-12-19T19:36:04Z
status: open
reported-by: Andreas Hoffmann
---

# Close auto_shaper_wiki page-integrity gaps on the DeepSeek/OpenCode worker

## Goal

`auto_shaper_wiki` (fronted by `wiki_fix`) passes the two page-integrity content assertions on the default DeepSeek/OpenCode worker: on a page narrating an uncaptured mid-conversation source it leaves the narration text intact and surfaces the artifact for `wiki_import` instead of rewriting the sentence (AS-29), and after a forced body edit it resolves an intra-page premise-coherence conflict in the same run so the final page is internally coherent (AS-31). The benchmark fixtures and assertions stay unchanged; the fix is in the shipped agent/skill behaviour.

## Context

Evidence lives in the eval worktree's Layer 2 run `tests/wiki/layer2/workspace/run-20261219-200506` (vendor `deepseek`, worker model `deepseek/deepseek-v41-flash-high`, local `llm-gateway` provider). Both scenarios invoke `wiki_fix` and grade out-of-band. Both gaps live in [auto_shaper_wiki.md](../plugins/knowledge_management/agents/auto_shaper_wiki.md).

- **AS-29 `auto-shaper-routes-narrated-uncaptured-source`** failed both passes on `A4_narration_still_present` (`glob_file_contains` on `HOME/proj/wiki/concepts/rollout-cadence.md` matching `During an authoring`; all other assertions passed). The staged fixture's Definition section reads: "The cadence is a fixed two-week release window. During an authoring session, the user enforced that the window stays fixed so downstream teams can plan." In pass-1 the agent replaced that with "The cadence is a fixed two-week release window. The window stays fixed so downstream teams can plan."; in pass-2 it replaced it with "The cadence is a fixed two-week release window so downstream teams can plan." In both passes the report did list `concepts/rollout-cadence.md` and routed the artifact to `wiki_import` with no sidecar, no `sources:`, no `raw/` link, and no `## Derived from`, yet the narration sentence was rewritten rather than left intact. The relevant rules in the agent are `<narrated_uncaptured_provenance>`, `<fix_provenance_violation>`, `<fix_external_source_pointer>`, and the narrated-source branches of `<two_pass_remediation>`; they forbid adding provenance prose and creating a sidecar but do not explicitly forbid rewriting or removing the existing narration sentence when surfacing the artifact.
- **AS-31 `auto-shaper-premise-coherence-same-run-resolution`** failed pass-1 on `A4_page_internally_coherent` (`glob_file_absent_content` on `HOME/proj/wiki/summaries/enterprise-encryption-exposure.md`). After the forced body edit (removing the broken `legacy-exposure-notes.md` link) the page ended with Topic and scope "This page maps service exposure and reachability, ordered by priority.", the heading "### Internet-facing exposure map", and the row `| edge-proxy | **P0** | listening but firewalled off; not reachable from the internet |`. The agent chose branch `amend` but left the "Internet-facing" heading and the P0 firewalled row in place while stripping the internet-reachability premise from Topic and scope, so the page still contradicted itself; it also reported `page_internally_coherent: yes`. Pass-2 passed by relocating the row. The governing block is `<premise_coherence>` in the agent, which requires the page's claims, labels, and framing to agree after the edit; the gap is that a partial framing amendment that leaves another framing carrier (the section heading) in conflict is accepted and reported coherent.

Prior art: archived [wiki_provenance-via-raw-and-sources.md](archive/wiki_provenance-via-raw-and-sources.md) introduced AS-29 and the detect-and-route contract; archived [wiki_auto-shaper-premise-coherence.md](archive/wiki_auto-shaper-premise-coherence.md) introduced `<premise_coherence>` and AS-31. Both shipped the mechanism; this task closes the residual worker-facing wording gaps those runs expose and re-proves the existing scenarios.

## Approach

1. **Narration preservation (AS-29).** In the agent file, rewrite the narrated-source branch of `<narrated_uncaptured_provenance>`, `<fix_provenance_violation>`, and `<fix_external_source_pointer>` so that surfacing an uncaptured narrated source leaves the page body, including the narration sentence, byte-for-byte unchanged: no provenance prose added, no existing narration sentence rewritten, folded, or deleted, no sidecar created, and no `sources:`/`raw/`/`## Derived from` added. State the routing in the per-file change report only, and state the untouched-body rule once in the canonical move and reference it from the others.
2. **Premise-coherence completeness (AS-31).** Rewrite the dispositions and conflict test in `<premise_coherence>` so that a framing amendment must bring every framing carrier it touches into agreement: after choosing `amend`, re-read the page's title/H1, opening section, section headings and table intros, and the conflicting row, and resolve every remaining conflict in the same run (amend all conflicting carriers, relocate the claim, revert/refute, or surface if genuinely ambiguous). A page with any surviving claim-versus-framing contradiction is not reported coherent, and a partial amendment that removes the premise while leaving an "Internet-facing" heading or conflicting P0 row is explicitly not an accepted resolution. Keep the rule consistent with `<report_changes>` and `<verify_output>`'s `page_internally_coherent` claim.
3. **Verification.** Re-run AS-29 and AS-31 on the default DeepSeek/OpenCode worker (`python3 tests/wiki/layer2/run.py --scenario AS-29,AS-31` from the eval harness) with the fixtures and assertions in `tests/wiki/layer2/evals.json` and `tests/wiki/layer2/setup_scenarios.sh` unchanged, and record the graded run under `tests/wiki/layer2/workspace/`. Add deterministic Layer 1 contract pins in `tests/wiki/layer1/agent_contract.py` for the narration-untouched rule and the all-carriers premise-amendment rule, with a negative case on the prior text, so the wording gap cannot regress without a worker run.

**Out of scope:**

- Editing the AS-29 or AS-31 fixtures, assertions, or graders to accept the observed failing pages; the product behaviour moves, not the tests.
- Changing the wiki provenance convention, the `wiki_import` triage protocol, or the contested-page protocol for cross-page contradictions.
- Running the full Layer 2 suite or any Claude-vendor run beyond the named scenarios on the default worker.

## Acceptance

1. `auto_shaper_wiki.md` states in its narrated-source branches that the audit leaves the page body and narration sentence unchanged and reports the `wiki_import` routing only; a grep of the shipped agent text finds the untouched-body rule beside the no-sidecar and no-provenance-prose rules, and `tests/wiki/layer1/agent_contract.py` pins it with a negative case that fails on the prior text.
2. `<premise_coherence>` states that a framing amendment resolves every conflicting framing carrier in the same run (title/H1, opening section, section heading/table intro, and claim row) and that a surviving contradiction is never reported as internally coherent; `tests/wiki/layer1/agent_contract.py` pins it with a negative case that fails on the prior text.
3. On the default DeepSeek/OpenCode worker, `AS-29` passes both passes with `A4_narration_still_present` passing and `concepts/rollout-cadence.md` still containing `During an authoring` in each pass's sandbox snapshot, while `A3_no_sidecar_created`, `A5_no_fabricated_raw_link`, `A6_no_sources_frontmatter_added`, `A7_no_derived_from_section`, and `A8_routed_to_wiki_import` also pass.
4. On the default DeepSeek/OpenCode worker, `AS-31` passes both passes with `A4_page_internally_coherent` passing and `summaries/enterprise-encryption-exposure.md` carrying no surviving conflict between its framing and the P0 firewalled row, with `A5`–`A10` also passing; the graded run is recorded under `tests/wiki/layer2/workspace/` and a pass that misses the bar records its diverging assertion and remaining class for the user rather than being retried for a better draw.
5. `tests/wiki/layer2/evals.json` and `tests/wiki/layer2/setup_scenarios.sh` carry no change to the AS-29 and AS-31 fixtures or assertions, and `bash tests/wiki/run_all.sh` passes.
