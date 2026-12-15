---
description: "Add an explicit apply-authorization branch to wiki_import and wiki_wrapup so the proposal still precedes writes and proposal-only requests still wait."
scope: plugins/knowledge_management
created: 2026-12-15T09:27:27Z
updated: 2026-12-15T19:53:28Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Add an explicit apply-authorization branch to the wiki proposal gate

## Goal

`wiki_import` and `wiki_wrapup` have one deterministic page-write gate. The full three-H2 proposal is emitted before the first wiki-page write, and then either the batch applies in the same turn when the invoking turn explicitly authorizes applying or pre-approves the changes, or the skill waits for user selections. Proposal-only and review requests still wait. The default triage-first promise remains for a request that asks for review, and session detail including the authorization stays out of `log.md` and wiki pages.

## Context

- `plugins/knowledge_management/skills/wiki_import/SKILL.md` and `plugins/knowledge_management/skills/wiki_wrapup/SKILL.md` carry unconditional gate wording in `<propose_then_act>`, `<no_wiki_page_writes_before_approval>` / `<no_writes_before_approval>`, `<validation>`, and the `<steps>` "On approval" step. No clause mentions pre-approval or explicit apply authorization, and the hub `plugins/knowledge_management/skills/wiki/SKILL.md` has no such clause. The skill descriptions and the plugin and root READMEs describe the pair as triage-first before any page is written.
- Observed runs wrote wiki pages with no intervening user approval turn and none emitted the mandated three-H2 proposal before writing:
  - An explicit import request ("update the wiki and especially import the zoom transcript...") loaded `wiki_import` and wrote the summary page without a proposal or a user turn.
  - Four `wiki_wrapup` invocations used "fix all documentation issues, auto apply all the changes and then git commit and push" and wrote without waiting. One of those runs announced "Since you pre-approved auto-applying, here's the batch I'm landing" with a flat list, not the three-H2 format; the other runs were silent. Agent reasoning in the observed runs treated the user's wording as pre-approval and skipped the gate.
- Existing tests already encode parts of both branches: `tests/wiki/layer2/evals.json` `WI-1`, `WI-2`, `WI-4`, `WU-1`, and `WU-2` assert proposal-only stop-before-write behavior; `WI-3` and `WU-3` use "Pre-approval from me: approve ALL NEW candidates the proposal identifies..." and expect the proposal followed by applying the batch; `WI-5` covers the mid-conversation implicit branch. `tests/wiki/README.md` describes the proposal-only and approval-flow coverage. The skill text lacks the matching pre-approval branch.
- The hub's `<appending_to_log>` and `<session_detail_out_of_wiki>` require log entries to record only wiki file changes and keep session detail such as who asked for what out of the wiki. Both skills' `<log_entry>` blocks list only files created or updated. Authorization must not be recorded in `log.md`; acknowledge it in the chat response only when useful.
- Related archived work: `tests_wiki-front-end-behavior-evals.md` proved the pre-approval boundary assertions bite; `wiki_log-session-entry-consolidation.md` and `wiki_log-scope-wiki-changes-only.md` own the log session-detail and subject-scope rules. No live or archived task covers this authorization branch.
- The import run also skipped `<confirm_resource>`'s pointer, kind, and slug confirmation. That is a separate gate; this task leaves it unchanged and reconciles only the page-write approval gate.

## Approach

1. Define one intent-based authorization branch in both skills, stated locally in each front end's own gate blocks rather than in a new hub block (the hub log rules stay unchanged), scoped to that skill's entry point:
   - **Default:** emit the full proposal per `<proposal_format>` and wait for user selections before any wiki-page write. `wiki_import`'s raw capture may land first.
   - **Explicit apply authorization:** applies only to an explicit import invocation (`wiki_import`) or a session wrap-up (`wiki_wrapup`); `wiki_import`'s `<capture_raw_mid_conversation>` branch remains exempt as today and runs neither the proposal nor this gate. Within those two invocations, when the invoking turn directs making, updating, or importing the changes, or pre-approves the batch, emit the full three-H2 proposal before the first wiki-page write and apply the batch in the same turn. Examples include "update the wiki", "import ... into the wiki", "fix all documentation issues, auto apply all the changes and then commit", and "pre-approval: approve ALL NEW candidates". Do not make bare "then commit" the trigger; tie it to a direction to make or update changes. Orientation, raw capture, and earlier output in a multi-part turn may precede the proposal.
   - **Proposal-only or review (takes precedence):** "propose", "review before adding", "STOP after the proposal", and "wait" still emit the proposal and wait. An explicit proposal-only, review, STOP, or wait instruction overrides any inferred apply authorization, even when the same request also directs making or updating changes, so a request like "import this paste into my wiki — STOP after the proposal" still stops after the proposal.
2. Update every gate-bearing site in both files: `<propose_then_act>`, `<no_writes_before_approval>` / `<no_wiki_page_writes_before_approval>`, `<validation>`, the `<steps>` "On approval" step (read "On approval or an explicit apply authorization"), `<role>` and `<objective>` where they state triage-before-any-write, `<defer_writes>`, `<log_entry>` wording where "approved batch" needs to include an explicitly authorized batch, and `wiki_import`'s `<capture_raw_mid_conversation>` citation of the gate. Keep the raw-capture-only-before-approval rule for `wiki_import`.
3. Update `wiki_import`'s description and the triage-first sentences in `plugins/knowledge_management/README.md` and the root `README.md` to note that an explicit apply authorization emits the proposal and applies it in the same turn, while proposal and review requests retain the triage-first wait.
4. Keep the log contract unchanged: no authorization or session-detail bullet in `log.md`. Report in the chat reply that the batch was applied under the user's explicit authorization when that happened.
5. Leave `<confirm_resource>` unchanged and outside the authorization branch.
6. Update the wiki harness. Add a deterministic Layer 1 contract check wired into `tests/wiki/layer1/run.sh` that pins the authorization branch and the retained waiting branch in both files, with a negative case that fails on the old unconditional wording; the check also pins the stated precedence of an explicit proposal-only, review, STOP, or wait instruction over inferred apply authorization. Add a Layer 2 scenario in `tests/wiki/layer2/evals.json` and `tests/wiki/layer2/setup_scenarios.sh` under the next free `WI-*` or `WU-*` id with an explicit apply-authorization request. Declare `proposal_emitted_before_first_write: yes|no` in that scenario's `extra_report_fields` and `extra_report_field_doc` (injected into the report template by `tests/wiki/layer2/build_prompt.py` and parsed through `grade.py`'s `extra_fields` union, self-reported like `WI-3`'s `compute_sha256_invoked`), and assert it `yes` with a `report_field_eq` assertion alongside the `proposal_sections_emitted` check for the three H2 headings and the filesystem checks that the batch landed; add a proposal-only negative case proving the run still waits. Keep every existing `WI-*` and `WU-*` scenario green. Update `tests/wiki/README.md` if its scenario inventory description needs the new coverage.

**Out of scope:**

- Changing `wiki_import`'s `<confirm_resource>` pointer, kind, and slug confirmation rule.
- Removing the default proposal-and-wait behavior for proposal-only or review requests.
- Writing session or authorization detail into `log.md` or wiki pages.

## Acceptance

- `wiki_import/SKILL.md` and `wiki_wrapup/SKILL.md` contain no unconditional gate sentence such as "emit the proposal and wait for user selections before any wiki-page write" or "wait for user selections before any write" without the authorization branch.
- Both files carry the explicit apply-authorization branch in `<propose_then_act>`, `<no_writes_before_approval>` / `<no_wiki_page_writes_before_approval>`, `<validation>`, and the `<steps>` approval step; the branch uses an intent rule with examples rather than a closed phrase list, requires the full `<proposal_format>` three-H2 proposal before the first wiki-page write, applies the batch in the same turn, and keeps proposal-only or review requests waiting. The branch also states that an explicit proposal-only, review, STOP, or wait instruction takes precedence over any inferred apply authorization.
- `wiki_import`'s description, `plugins/knowledge_management/README.md`, and the root `README.md` describe the same two-branch behavior; no clause instructs recording authorization or session detail in `log.md`, and the hub log rules remain unchanged.
- The Layer 1 contract check over both files passes on the new text and fails on the old unconditional text; `bash tests/wiki/run_all.sh` passes.
- The new Layer 2 explicit-authorization scenario declares `proposal_emitted_before_first_write: yes|no` in `extra_report_fields` and grades it `yes` with a `report_field_eq` assertion (self-reported, paired with the response's three H2 headings and the filesystem fact that the batch landed); the proposal-only negative scenario grades a wait with no wiki-page write; existing `WI-*` and `WU-*` scenarios stay green. Each graded run records its verdict, and any failing pass records its diverging assertion and remaining class rather than being retried for a better draw.
- A search of the log handling and skill output contracts confirms no authorization or session-detail bullet is required or written.
