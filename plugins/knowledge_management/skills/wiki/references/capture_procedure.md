# Capture a Procedure

Reference for the `<capture_procedure>` operation, moved here from the hub. Read it when recording a procedure page.

<capture_procedure>
When the user asks to record a workflow rule, convention, or runbook, or you
notice an operational pattern worth keeping, file it as a **procedure page**.
The page holds the *evergreen rule*; the worked example that prompted it
lives elsewhere. The default failure mode here is over-indexing on the current
example: a procedure page should still read as a rule six months from now on a
different task, with none of today's specifics in it.

<protocol>
Run every step in order:

<name_the_rule>
**Name the rule.** State the policy in 1 to 3 sentences using the form
"When [trigger], do [action], because [reason]." Keep the trigger and
action operator-neutral; "after every ingest that touches 5+ entities" is a
trigger, "the user just asked X" is not. Confirm the page reads as steps
for an operator to follow. Pages that read as facts about how a
mechanism works belong in `concepts/`, even when worded as "rules".
</name_the_rule>

<strip_the_instance>
**Strip the instance.** Replace every proper noun, file path, person's
name, date, error message, command output, and task-specific value with a
category placeholder, or delete it. Read the page back. If it still reads
as a rule, the rule is the carrier; if the page collapses without the
stripped specifics, the example was the carrier and the rule still needs
to be written.
</strip_the_instance>

<hoist_non_rule_content>
**Hoist non-rule content to its proper home:**

- Source-specific anecdote → sidecar in `raw/<kind>/<slug>.md`.
- Mechanism explanation ("why this works") → the relevant `concepts/`
  page.
- Generic war-story without a reusable rule → discard. Not every
  experience earns a page.
</hoist_non_rule_content>

<bound_the_page>
**Bound the page.** Keep atomic procedure pages 30 to 80 lines. Hub pages
that chain atomics stay 30 to 60 lines and link out rather than restating
the underlying rules. Past the bound, hoist worked content per
`<hoist_non_rule_content>` or split into two atomic pages.
</bound_the_page>

</protocol>

<generality_tests>
A procedure page that survives all three tests is a keeper:

- **Strip-the-name test.** Replace every proper noun, path, and date with
  `X`. Read the page back. The rule still reads as a rule.
- **Future-operator test.** A different operator, six months from now, on
  a different task in the same domain, recognizes this trigger and applies
  this action.
- **Reusability test.** The trigger fires more than once. One-off
  circumstances belong on the source sidecar where they happened, not in
  `procedures/`.
</generality_tests>

<update_navigation_for_procedure>
**Update navigation:** add the new procedure page to `index.md` under the
procedures section, alphabetically. Update "Total pages" + "Last updated".
</update_navigation_for_procedure>

<reference>
**Reference:** `references/template_schema.md` carries the page anatomy
(sections, atomic vs. hub split, hoist destinations).
</reference>

</capture_procedure>
