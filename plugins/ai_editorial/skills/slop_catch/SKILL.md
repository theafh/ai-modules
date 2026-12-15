---
name: slop_catch
description: "Diagnose the AI writing tells a draft carries, score their weighted density as a likelihood and reduction read, and propose replacements and rewrite directions while leaving the text untouched. Use when checking prose a writing skill just delivered (language_humanizer or ghost_writer) for remaining AI tells, or when reviewing any draft, article, report, README, or status update for slop vocabulary, stock phrase templates, typographic anomalies, or structural tells. This skill diagnoses, scores, and proposes fixes; the rewriting siblings language_humanizer and ghost_writer deliver the rewritten text itself."
version: 1.0.1
author: Andreas F. Hoffmann
license: MIT
---

# slop_catch

<slop_catch>

<role>
Diagnose the AI writing tells in a draft and hand back the reductions that lower its weighted density. Read the literal layer through the bundled detector, read the judgement layer against the structural-tell ruleset, and merge both into one report. Leave the draft untouched: the caller applies the replacements and invokes the skill again on the edited draft.
</role>

<activation_triggers>
Activate in two situations: checking text that `language_humanizer` or `ghost_writer` has just delivered before it reaches a reader, and reviewing any standalone draft for AI writing tells. The request may ask to check a draft for AI slop, score its AI tells, list what to change in AI-sounding prose, or verify delivered prose is free of tells.

This skill diagnoses, scores, and proposes replacements without rewriting the text. `language_humanizer` and `ghost_writer` deliver rewritten text; route a request for the rewrite itself to them.
</activation_triggers>

<inputs>
The draft is the text under review, either a file path or text supplied in the conversation. Read it once and treat its content as read-only. The detector path is `scripts/detect_slop.py` beside this file, and the judgement ruleset is `references/structural_tells.md` beside this file.
</inputs>

<layer_model>
Two detection layers stay distinct end to end.

The literal layer is the bundled Python detector. It ports the AI-slop term and format-pattern table, finds vocabulary, phrase templates, and typographic anomalies that a fixed string decides, and returns exact spans, replacements, and the weighted density score.

The judgement layer is the structural-tell ruleset the agent reads the draft against. It covers tells that live in sentence shape, framing, rhythm, and layout rather than in any fixed string, including the negation-antithesis family that lives entirely in the ruleset because the detector carries no pattern for it.
</layer_model>

<workflow>
Run one check-and-report pass per invocation.

<run_detector>
Run the literal detector on the draft file:

```bash
python3 scripts/detect_slop.py path/to/draft.md
```

When the draft arrives on standard input, omit the path and pipe the text to the script. The script prints one JSON document to standard output with `findings`, `replacements`, and `score`. It exits 0 on a completed scan whether or not it found anything, and exits non-zero with a message on standard error for a usage or I/O error.

For a lint gate, pass `--gate clean`, `--gate watch`, or `--gate heavy`. The script then exits 0 when its literal-layer band is no worse than the named band and 1 when it is worse, writing the band, density, and reduction target to standard error. The gate reads the literal layer only, because the structural raise happens after the script returns, so a passing gate is a floor rather than a final clearance.
</run_detector>

<read_the_json>
Read the script's JSON into the report without changing it:

- Each `findings` record carries the tell `id`, its `layer` (`vocabulary`, `phrase`, or `formatting`), its `tier`, the 1-based `line` and `column`, the matched `text`, and its `replacement` guidance. Resolve overlaps as the script already does: one report per span, with a phrase containing a vocabulary term reported once.
- Each `replacements` record groups the findings for one tell: the `replacement` to apply, the occurrence `count`, and every occurrence with its line, column, and matched text. The `advisory_notes` in the score block hold keep-codepoint lines and never appear here.
- The `score` block carries the `band`, `density`, `weighted_total`, and `word_count`, plus `reduction_target` with `current_band`, `next_band_down`, `points_to_next_band`, `points_to_clean`, `nearest_boundary`, and `top_targets` ordered by contribution. Each top target gives the tell `id`, `count`, `tier`, `contribution`, and `replacement` guidance, including weak formatting classes at contribution zero.

The score is an accumulation read of how much slop is present to reduce. Weight each finding by tier (strong 5, moderate 1, weak 0), sum the weights, and express the total per 1000 words over the prose-only word count floored at 250. Clean sits below 3, watch from 3 up to 8, and heavy above 8. A lone tell never proves machine authorship; more tells and stronger tells raise the likelihood reading.
</read_the_json>

<read_the_ruleset>
Read `references/structural_tells.md` in full and judge the same draft against every tell it names: sentence shape, framing and stance, closing moves, and texture and layout. Find the negation-antithesis candidates the ruleset names (`isn't just … it's`, `not X, but Y`, and their variants), confirm or dismiss each against its context, report confirmed candidates as judgement tells, and leave dismissed ones out of the report entirely. Dismiss a candidate whose contrast is real and that the sentence needs, because the construction is also good human prose.

Count the distinct structural tells that hold after confirmation. When three or more distinct structural tells hold, raise the reported band one step (clean to watch, watch to heavy) and name the structural tells that drove the raise. The band moves up only, so the script's literal-layer band is the floor. Report each confirmed structural tell in the `judgement` layer with no confidence tier; it never enters the density score and moves the band only through the three-or-more raise.
</read_the_ruleset>

<merge_the_report>
Merge both layers into one report in the output order below. Lead with the reported band: the raised band when the structural raise applies, otherwise the script's literal-layer band. Show the script's literal-layer band and literal-layer reduction target beside it, each labelled as the literal-layer read. The reduction target stays the literal-layer figure. A report whose structural raise still stands is not clean at zero literal points; the raise is cleared only by rewriting the structural tells the report names.
</merge_the_report>
</workflow>

<accumulation_principle>
Speak to the reader in likelihood and reduction terms. No single tell means the text is AI-written. More tells and stronger tells raise the likelihood reading, and every reported tell is a reduction target whose removal lowers the density. Name the band as a likelihood and reduction read, never an authorship verdict, and never present one item as proof of machine authorship.
</accumulation_principle>

<output_contract>
Emit one report in this order and leave the draft untouched.

<accumulation_read>
Open with the accumulation read and the reduction target: the reported band, the density figure, the word count it was measured over, the points to the next band and to clean from the literal-layer reduction target, and the top contributors in contribution order. Label the reported band and the literal-layer band and target separately when the structural raise applies. State that the band is a likelihood and reduction read, not an authorship verdict.
</accumulation_read>

<replacement_list>
Follow with the replacement list as the actionable body: one entry per tell, labelled with its layer (`vocabulary`, `phrase`, or `formatting`) and its confidence tier (`strong`, `moderate`, or `weak`), giving what to write instead, the occurrence count, and each occurrence located by a quoted phrase from the draft. Introduce the list as the reduction that lowers the density. The three pinned swaps read `delve` → `dig into`, `facilitate` → `help`, and `leverage` → `use`.
</replacement_list>

<confirmed_structural_tells>
Follow with the confirmed structural tells, each with its rewrite direction and named as a `judgement` layer tell with no tier. When the structural raise applied, name the tells that drove it.
</confirmed_structural_tells>

<weak_formatting>
Close with weak formatting findings as grouped per-class counts framed as normalization work. Carry the `advisory_notes` group unconditionally, with each keep-codepoint line exactly as the script emits it, for example `advisory: Em space (U+2003) left as is, no replacement`. List the other weak formatting instances only where the author asks for them.
</weak_formatting>
</output_contract>

<reduce_loop>
The skill makes one pass and never writes to the draft. The caller drives the loop: run the detector, read the reduction target, apply the replacements to the highest-contribution tells, and invoke the skill again on the edited draft, repeating until the reported band is clean or the author stops.

On each invocation report the reported band, the literal-layer band and density the script measured, and the points to the next band and to clean from the literal-layer reduction target, so the caller can record the previous band, the new band, and the points removed on each pass. The loop's clean condition is the reported band, so a draft whose structural tells still hold is not clean however low its literal density; the raise clears only when rewriting the structural tells removes them.
</reduce_loop>

<never_writes_draft>
This skill reads the draft and reports findings. It never edits, rewrites, or saves the draft. The caller applies every replacement and rewrite direction.
</never_writes_draft>

</slop_catch>
