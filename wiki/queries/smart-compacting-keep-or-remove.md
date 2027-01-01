---
title: Does smart-compacting still earn its place after substitution instrumentation?
created: 2027-01-01
updated: 2027-01-01
type: query
tags: [opencode, plugin, experiment, verification-gap]
confidence: low
---

# Does smart-compacting still earn its place after substitution instrumentation?

## Question

Does smart-compacting still earn its place once substitution logging and counters are live? Ask this after a 14-day observation window and decide whether the plugin should be kept or removed.

## Synthesized answer

The question is open. The first 15-day assessment could not tell whether substitutions avoided rejections: logging was off, counters were absent, and the key-value store kept only the latest summary. The sibling instrumentation work (`smart-compacting_substitution-observability`) adds dated `[smart-compacting]` log lines and `RequestState` counters in the deployed [OpenCode](../entities/sst-opencode.md) plugin; once that instrumentation is live, collect a full 14-day window of recorded substitutions, forced substitutions, compactions, compaction-hook serves, and gateway rejections.

Compare the re-measured rejection rate and plugin cost against the first window's recorded baseline. Two complications belong to the question itself:

- The gateway's client-facing cold-rejection message has been generic since 2026-12-24, so the plugin classifies those rejections as `unknown-size`; the keep/remove rule must state how that class counts before the window can be judged.
- A keep/remove outcome is a record of measurement and judgment, not shipped code or an implementation unit. The detailed measurement protocol and baseline figures live in the archived deferred task `tasks/archive/smart-compacting_post-instrumentation-remeasure.md` if the question is revisited.

The plugin is loaded through [OpenCode plugin loading](../concepts/opencode-plugin-loading.md) and deployed through the repository's [deployment model](../concepts/deployment-model.md).

## Confidence and caveats

Low: the answer depends on future instrumentation data that does not exist yet. The baseline figures come from one machine's local log window and cannot be re-derived from the repository, and the `unknown-size` classification leaves the post-change rejection rate ambiguous until the rule is restated.
