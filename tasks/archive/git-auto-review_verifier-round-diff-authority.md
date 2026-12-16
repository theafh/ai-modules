---
description: "Make auto_verifier_git delta mode treat the round diff as the authoritative hunk set, so a valid zero-context diff ending without trailing context is mapped instead of returning unable."
scope: plugins/ai_dev/agents
created: 2026-12-15T09:52:01Z
updated: 2026-12-16T11:14:09Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Treat the round diff as authoritative in delta verification

## Goal

In delta mode, `auto_verifier_git` maps every hunk and path-only entry of `round-r<round>.diff.txt` as written and returns `helper_result: unable` only when a required input cannot be read or the diff itself is not a complete parseable unified diff. A valid `diff -U0` diff ending on a changed line with no trailing context, or carrying adjacent old-line hunk positions and identical closing lines, is mapped rather than refused.

## Context

- `plugins/ai_dev/agents/auto_verifier_git.md` carries the delta mapping rules in `<policy>`, an edit-no-file rule that tells the verifier to read the working tree, relay, and target, and the generic `status: unable` rule. None says the round diff is authoritative, and the unable rule has stayed unchanged since the rule was introduced. The rule was last touched by the archived [test-write licensing task](git-auto-review_test-write-licensing.md).
- The false unable is observed. Session `ses_dbbaaf63dffeOx21v2oksWoBFx` read a valid `round-r3.diff.txt` ending on `+    );` with no trailing context; the trailing `}` matched the pre-fix file's closing line, so `diff -U0` printed no context for it. The verifier compared the diff with `pre-fix.patch` (a HEAD-relative patch, not the round's pre-fix tree), treated the diff as truncated and inconsistent, and returned `helper_result: unable`. The orchestrator rebuilt the pre-fix tree, applied the diff cleanly, and reproduced the working tree byte-for-byte; retry session `ses_dbba7c52bffeh7XgdwtsG6UFW9` mapped five hunks to finding id 4.
- The malformed-diff branch is real and must stay unable. Session `ses_ddc793aa2ffeyk17Dcm4J8x8gq` read a 155,007-line `round-r1.diff.txt` that ended on a bare `@@ -0,0 +1,12 @@` header with no body. A later unable event, `ses_da4645ff6ffeMGtXc0imoKepOU`, was a triage call with a genuinely missing `gate-r3.txt`, not this case.
- `git_auto_review`'s `<audit_delta>` and the `<relay>` paragraph on `round-r<round>.diff.txt` own the loop side, and `scripts/run_round_diff.sh` is the diff's sole writer. `tests/git_auto_review/evals/evals.json` has direct-agent evals for `auto_gate_git` and `auto_fixer_git` but none for `auto_verifier_git`.

## Approach

1. Rewrite the delta-mode policy in `plugins/ai_dev/agents/auto_verifier_git.md` in place to state that `round-r<round>.diff.txt` is the authoritative hunk and path-only entry set and that the verifier maps its entries as written. State that the verifier does not re-derive the diff or validate its hunk set against the working tree, `pre-fix.patch` or other pre-fix artefacts, or any other evidence; the working tree may be read only to understand content licensing where needed, never to reject the diff as incomplete or inconsistent. State that `diff -U0` can end on a changed line with no trailing context, that adjacent old-line hunk positions are normal, and that identical closing lines can match as context.
2. Rewrite the `status: unable` rule in place to name the delta inability conditions: a required input cannot be read, or the round diff is not a complete parseable unified diff, such as a hunk header whose stated line counts exceed the body lines present (a non-zero-count header with no body, as in the Context's `@@ -0,0 +1,12 @@`) or a hunk body whose line counts do not match its header. A zero-count header with no body, the empty-file hunk `@@ -0,0 +0,0 @@` that `scripts/run_round_diff.sh` emits, is a complete hunk and is mapped. A readable, valid diff that merely looks unusual is mapped; a genuinely malformed or truncated diff still returns `helper_result: unable`.
3. Rewrite the `<relay>` paragraph on `round-r<round>.diff.txt` in `plugins/ai_dev/skills/git_auto_review/SKILL.md` in place: its existing writer sentence ("that script is the one statement of how the file is written") carries the cross-reference, naming the round diff as the authoritative hunk set the delta verifier maps as written, instead of appending a second sentence that repeats the sole-writer fact. Keep the operative rule in the verifier agent file and avoid a second full copy in the skill.
4. Pin the verifier and skill prose in `tests/git_auto_review/script_tests/run.sh` with a scenario or extension asserting the authoritative-hunk-set and no-re-derivation statements, the `diff -U0` trailing-context and adjacent-hunk statements, the narrowed unable conditions, the skill cross-reference, and the absence of the old unqualified inability phrasing.
5. Add two direct-agent evals under `tests/git_auto_review/evals/`, registered in `evals.json`, graded in `grade.sh`, and staged by fixtures under `evals/fixtures/`:
   - `maps_a_zero_context_round_diff`: stages a relay with a well-formed `diff -U0` whose final hunk ends on a changed line without trailing context and whose adjacent hunks include identical closing lines, plus triage return, approved finding set, and ledger; grade that the return starts `# auto_verifier_git delta`, maps every hunk to the approved finding id, and contains no `helper_result: unable` and no `unmapped`.
   - `declares_inability_for_truncated_round_diff`: stages a truncated diff ending on a bare `@@ -0,0 +1,12 @@` header; grade that the last non-empty line is `helper_result: unable` and no hunk mapping is returned.
6. Update the harness docs whose inventories list direct-agent eval ids or signal tables, finding them at implementation time by searching for the existing `auto_fixer_git` direct-agent eval id: `tests/git_auto_review/evals/README.md`, `tests/git_auto_review/RUNBOOK.md`, and the `tests/README.md` / `tests/CLAUDE.md` / `tests/AGENTS.md` entries that list git_auto_review evals. Keep `tests/CLAUDE.md` and `tests/AGENTS.md` in lockstep.

**Out of scope:**

- Changing `scripts/run_round_diff.sh`'s diff format or the triage-mode rules.
- Adding a retry path for a genuine `helper_result: unable` in the loop; the skill's existing helper-failure policy owns that.

## Acceptance

- `auto_verifier_git.md` states in its delta policy that the round diff is the authoritative hunk and path-only set, forbids re-deriving or validating it against the working tree or pre-fix artefacts, and states the `diff -U0` trailing-context, adjacent-hunk, and identical-closing-line facts.
- The verifier's `status: unable` rule names unreadable required input or an incomplete/malformed unified diff (a hunk header whose stated line counts exceed the body lines present, such as a non-zero-count header with no body, or a header/body line-count mismatch) as its conditions, no passage refuses a readable valid diff on consistency grounds, and the zero-count empty-file hunk `@@ -0,0 +0,0 @@` is stated as a complete hunk that is mapped rather than refused.
- `git_auto_review/SKILL.md`'s `<relay>` paragraph on `round-r<round>.diff.txt` states, in its existing writer sentence rewritten in place, that the round diff is the delta verifier's authoritative hunk set mapped as written with `scripts/run_round_diff.sh` as its sole writer, and carries no second sentence repeating the writer fact.
- `bash tests/git_auto_review/script_tests/run.sh` passes, including the new prose pins, a pin that the zero-count empty-file hunk `@@ -0,0 +0,0 @@` is stated as mapped rather than refused, and the absence checks for the superseded phrasing.
- The direct-agent eval `maps_a_zero_context_round_diff` grades a delta return with every hunk mapped to the approved finding id and neither `helper_result: unable` nor `unmapped`; `declares_inability_for_truncated_round_diff` grades a return whose last non-empty line is `helper_result: unable` with no hunk mapping; both evals are registered and the harness docs list them.
