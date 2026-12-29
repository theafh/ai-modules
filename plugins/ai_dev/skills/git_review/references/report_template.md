# Review report template

Worked examples of the report form pinned by `SKILL.md`'s `<report>` stage
and its `<form>` rule. Use these examples to see those rules on the page;
the skill body owns the binding form, heading presence, labels, and variants.

---

I reviewed `<sha>` (`<ref>`) and left the tree `<clean | dirty, unchanged>`.
When a prior review was found, name the range-start commit and, when it differs,
the prior-findings source as a separate commit beside the reviewed commit: This
re-review starts the range at `<range-start commit>` and takes its prior
findings from `<the conversation commit | the prior post on the pull request |
the review record on disk>` at its own commit `<prior-findings commit>`. When
the user named the range-start commit and no prior findings exist, say so: no
prior findings were available, so the findings below are new.
The change is `<approvable | approvable once ... | not approvable because ...>`,
with `<the one change that would flip the verdict>` as the shortest path to yes.
The forge layer is `<available via gh | unavailable because ...>`.
The diff contains `<n>` changed files, `<a>` added and `<r>` removed lines,
with `<p>`% binary or generated (`<paths>`).
`<Gate names>` ran `<locally | on the forge only>`, with `<skipped gates>` skipped
(or: no CI workflow or forge check source is present).
The discussion contains `<review, issue-comment, and thread counts>`.
`<Unread paths or ranges>` remain unread.

When the checked-out head and the reviewed forge head differ, name both in
the lead before any fast-forward wording:

I found checked-out `HEAD` at `<local-sha>` while the forge head is
`<forge-sha>` (`<ref>`); the review covers `<forge-sha>`. The tree was
clean and behind, so the checkout was fast-forwarded before reading the
diff. …

## What the changes do and implement

## What it retires

## What of the existing workflow changes

## What is critical

## Bugs it may introduce

## What should be fixed though it is not a clear bug

## Decisions the implementer must make before fixing

## Can it be structurally merged as it is

---

## A finding on the page

**`<path>:<line>`: `<the defect in one clause>` — the `<class>` class (`verified`, `non-blocking`).**

`<The evidence, quoted from the diff or reproduced by a command that was run>`.
`<The consequence, as what goes wrong and for whom>`. `<The governing document
and nearest precedent, when the finding rests on one>`.
Fix: `<the minimum anchored change at this location>`. Sweep the class with
`<selector>`, which finds every instance in `<the covered places>`, so the
recurrence map is read alongside the anchored change rather than as further
edit sites. `<A clause pointing to the decisions section when the fix needs a
judgement call>`.

A genuinely single-instance finding states that in one clause and carries the
selector it ran with that selector's hit count, instead of naming a sweep:

**`<path>:<line>`: `<the defect in one clause>` (`verified`, `non-blocking`).**

`<The evidence and the consequence>`.
Fix: `<the change at that one site>`. The selector `<selector>` returned one
hit, so this defect appears once.

## A decision on the page

> **`<the decision>`.** Option A `<...>`. Option B `<...>`. Suggested default:
> `<A or B>`, because `<reason>`.

## The closing answer on the page

> **Yes.** The test merge against `<base>` is conflict-free, the branch is
> `<n>` ahead and `<m>` behind, and `<k>` of `<k>` checks pass on `<sha>`.
> Context outside this answer: the branch protection requires `<n>` approvals
> and currently has `<m>`.

## A delta tag on the page

> **`<path>:<line>` — `<the prior finding>`.** `closed`: `<what in the tree
> closed it>`.
>
> **`<path>:<line>` — `<the routed unanswered finding>`.** `open and not
> acknowledged`: `<who it was routed to, and that they have not answered>`.
>
> **`<path>:<line>` — `<the defect this delta introduced>`.** `new`: `<what
> the follow-up added>`.

The tag vocabulary is closed and `<re_review>` owns it.
