---
description: "Settle the spr non-overlap bar: align the skill's one-concept, non-overlapping bullet rule with the judge's non_overlap rubric so both evals can pass, and record a Claude and Cursor run."
scope: plugins/knowledge_management/skills/spr
created: 2026-12-04T20:52:40Z
updated: 2026-12-04T20:52:40Z
status: open
reported-by: Andreas Hoffmann
---

# Settle the spr non-overlap bar between the skill and its judge

## Goal

The `spr` skill and the `non_overlap` rubric of its behavioural judge agree on what one concept per bullet and non-overlapping bullets mean, so an SPR that follows the skill passes the judge. Both `tests/spr` evals (`priming_basics`, `memory_systems`) then pass on Claude and on Cursor, or a recorded run names what still fails and the user decides what follows.

## Context

- **The rule as the skill states it.** `plugins/knowledge_management/skills/spr/SKILL.md` asks for one concept per statement in `<atomicity>` and `<idea_separation>`, non-overlapping statements in `<density>`, and a closing `<verify>` step that drops a bullet another bullet already states (a summary bullet over its detail bullets included) and splits a bullet that joins two concepts. `<validation>` repeats "no bullet collapses distinct concepts".
- **The rule as the judge applies it.** The `"non_overlap"` rubric in `tests/spr/evals/judge.py` passes only when each bullet carries one distinct concept and no two bullets restate the same content, and the judge is refute-biased, so a hedged "mostly" reads as a fail.
- **Measured state.** Every recorded judge run fails `non_overlap` on both evals, on both vendors. The Cursor run of 2026-11-27 failed it on both. Three Claude runs on 2026-12-04 (worker `opus` at high effort, judge `opus` at xhigh) failed it on both, while the last of them passed `reconstructability` on both. The remaining calls are narrow:
  - a bullet that mirrors the source paragraph's own topic sentence ("holds a small amount of information for a short time") beside the bullets that carry its details ("roughly four chunks", "decays within seconds");
  - a single-subject compound such as "interleaving feels harder and produces more errors during practice", read as two concepts;
  - two bullets stating one trade from two sides ("trades detail for generalisation", "keeps the gist rather than every instance").
- **Where the bar can move.** Either side can change: the skill can ask for stricter splitting and merging, or the rubric can state which of the shapes above count as one concept and which as overlap. The deterministic grader `tests/spr/evals/grade.sh` checks bullet coverage, list form, punctuation, scope, and the rating, and stays as it is.

## Approach

1. **Open decision:** where the non-overlap bar sits. (a) Tighten the skill: extend `<verify>` so a bullet mirroring a topic sentence merges into its detail bullets and a compound predicate always splits, keeping the rubric as it is. (b) Sharpen the rubric: state in the `"non_overlap"` rubric that a bullet carrying the source's own topic sentence is coverage rather than duplication, and that one subject with two predicates the source joins counts as one concept, keeping the skill as it is. (c) Both, so the skill and the rubric name the same shapes. Suggested default: (c), because the shapes the judge fails are the ones neither side names today. Why open: how fine-grained an SPR should be is a call on the user's own preference that no evidence tier settles, since the skill and the rubric already agree in wording and differ only in how strictly each reads it.
2. Apply the chosen side's edit in place: rewrite `<verify>` (and `<atomicity>` where the choice reaches it) in the skill, or the `"non_overlap"` bullet in the judge's rubric, so one canonical statement of the bar remains on each side the choice touches.
3. Run both evals on Claude and on the default vendor, and record the result.

## Acceptance

- The edited passage on each side the decision reaches names the topic-sentence, compound-predicate, and two-sides-of-one-trade shapes, and `rg -n 'topic sentence' plugins/knowledge_management/skills/spr/SKILL.md tests/spr/evals/judge.py` returns the edited statement on that side.
- `bash tests/spr/run_all.sh` passes.
- `python3 tests/spr/evals/run.py --vendor claude --force` and `python3 tests/spr/evals/run.py --force` each run both evals once, and their per-eval judge verdicts are recorded in a results note under `tests/spr/results/` that names the vendor, the worker and judge model and effort, and the run date. When an eval still fails `non_overlap`, the note quotes the judge's reason and the user decides whether to repeat the cycle or accept the bar.
