---
description: "Reconcile the finding record schema: the ledger accepts four fields while SKILL.md and checks.md mandate a verdict, confidence, and claim type the ledger neither records nor enforces."
scope: plugins/ai_dev/skills/agent_spinner
created: 2026-11-30T06:57:20Z
updated: 2026-11-30T21:05:45Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# agent_spinner findings schema: make the ledger and the doctrine agree

## Goal

Make the finding record carry what the checking doctrine says it carries. A finding should record its
verdict, confidence, and claim type, and the ledger should enforce that shape, so a downstream pass can
tell a confirmed defect from a narrowed suspicion without reading prose.

## Context

`RETURN_LIST_FIELDS` in `plugins/ai_dev/skills/agent_spinner/scripts/run_ledger.py` declares
`("findings", ("claim", "severity", "quote", "anchor"))`, and the per-finding validator checks only
those four fields. `SKILL.md` `<checking>` and `references/checks.md` C2 and C8 instead mandate a
verdict from a closed set, a confidence from a closed set, and a claim type for every atomic finding.

The divergence is current, not historical: a commit narrowed the schema to four fields while the
doctrine kept the three, so a return that carries only the four fields is accepted and a return that
carries the doctrine's fields is silently dropped. The checking pass in a real run relied on verdict
tokens the ledger does not record.

## Approach

- Extend `RETURN_LIST_FIELDS["findings"]` and the validator to carry and validate `verdict`,
  `confidence`, and `claim_type` against the closed sets in `references/checks.md`, and render them in
  the brief's return block.
- Keep `claim`, `severity`, `quote`, and `anchor` required. Accept a missing verdict/confidence on a
  legacy return only through an explicit, recorded default rather than silently.
- Update `SKILL.md` `<checking>` and `references/checks.md` only if their wording names the fields
  differently from the enforced schema, so one canonical statement remains.
- Add a test that a finding with the full field set is accepted and one missing a required field is
  rejected.

## Acceptance

- A test accepts a return whose finding carries `claim`, `severity`, `quote`, `anchor`, `verdict`,
  `confidence`, and `claim_type`, and asserts all seven are recorded.
- A test rejects a finding whose `verdict` is outside the closed set, and one whose `claim_type` is
  outside the C8 set.
- The rendered brief's return block lists the same fields the validator enforces.
- `SKILL.md` `<checking>`, `references/checks.md`, and `run_ledger.py` name the same finding fields,
  and `make lint` plus `tests/agent_spinner/run_all.sh` pass.
