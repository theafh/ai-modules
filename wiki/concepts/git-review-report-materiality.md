---
title: git_review report materiality and the exotic list
created: 2026-12-11
updated: 2026-12-11
type: concept
tags: [skill, authoring]
confidence: high
---

# git_review report materiality and the exotic list

## Definition

`git_review` answers with one report, and most of that report is should-fix
material rather than bugs. Materiality is the rule that decides **where** such a
finding sits in the report, not whether it is reported at all. A finding meets
the bar when it names a behaviour a user of the changed surface can reach, a
contradiction of a declared invariant or a guardrail document, or a maintenance
hazard the change itself introduces.

A defect falls below the bar when reproducing it needs a configuration, branch
state, or environment the repository's documented entry points never exercise. An
exotic configuration, an unborn branch, a suppressed default, and an unusual
environment illustrate that test rather than exhausting it, so the test settles
any case the four do not name. The rank applies only to non-critical findings: a
`CHARTER.md` crossing stays under `What is critical` whatever its reproduction
trigger, because a guardrail breach is a declared boundary rather than a reachable
behaviour (see [Guardrail documents as normative rules](guardrail-documents-as-rules.md)).

## Placement, not inclusion

The bar deliberately stops short of eligibility. A prior change removed the
severity floor from `git_auto_review` because the floor kept concrete, small
findings out of the fix loop, and the user then asked for those fixes by hand;
that removal stays in force. The materiality bar therefore lives in
`git_review`'s review criteria and changes nothing about what may be fixed: every
heading name, the `verified` / `inferred` label, and the severity stay as they
are, and `git_auto_review` reads the same finding blocks as before.

This is the line between report shape and loop eligibility. The
[verification surfaces](verification-surfaces.md) page draws the neighbouring
line, between what a script pins and what only a model run shows; materiality is
neither, it is a ranking rule over one report's own content.

## The exotic-but-reproduced list

A finding below the bar that the run did reproduce is reproduced evidence that
ranks below the bar. It joins a labelled list, the exotic-but-reproduced list,
introduced by one line and written as list items, so it stays visible without
competing with the actionable items. That list closes `What should be fixed
though it is not a clear bug`, after the minor-item fold. A below-bar finding the
run did **not** reproduce goes to the existing minor-item fold instead, because
an unreproduced exotic case is a possibility rather than evidence.

## One home for the closing order

`<report>`'s `<finding_shape>` owns the should-fix closing order and the routing
of a reproduced below-bar finding. `<materiality>` names the bar and points at
that block rather than repeating either statement, and the `<non_findings>` and
`<no_nitpicking>` rules defer to it for where the fold sits. The reason is the
gate: the `auto_gate_git` agent composes this report as the `git_auto_review`
gate and reproduces "the same finding shape" verbatim, so a second copy of the
order would drift and a gate return would follow whichever copy its reader
reached (see [Agent-delegated automation](agent-delegated-automation.md)).

## Why the report needed a rank

Across 241 gate returns and 817 finding blocks, 506 sat under `What should be
fixed though it is not a clear bug`, 307 under `Bugs it may introduce`, and 4
under `What is critical`; 810 of the 817 carried the non-blocking mark. The tail
was dominated by reproduced-but-exotic cases: `suppressBlankEmpty` appeared in 15
Claude transcripts, and the same textconv area was widened and narrowed across
successive reviews in 134 transcripts. The report needed a rank for material it
already carried, not another filter over it.

## Derived from

- `plugins/ai_dev/skills/git_review/SKILL.md`
- `plugins/ai_dev/agents/auto_gate_git.md`
- `tasks/archive/git-review_materiality-bar.md`
