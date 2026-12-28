---
description: "Make task_implement resolve implemented-by and timestamps through the base task skill's user_name_chain and timestamp command, with a deterministic pin."
scope: plugins/ai_dev/skills/task_implement
created: 2026-12-27T10:34:14Z
updated: 2026-12-28T07:50:36Z
status: ready
reported-by: "Andreas Hoffmann"
---

# Resolve task_implement's identity and timestamps from the base skill

## Goal

`task_implement`'s workflow requires the agent to read the base `task` skill's `<user_name_chain>` and `<frontmatter>` timestamp command before stamping, and to resolve `implemented-by` by running `git config user.name` (falling back to the user ask or `default_user`) and copy the exact `date -u` output for `updated`; it never copies `reported-by`, an archived task's identity, or a hand-written timestamp. A deterministic assertion pins the read and the resolution commands.

## Context

- `plugins/ai_dev/skills/task_implement/SKILL.md` `<authority>` says to read the base `task` skill's `<file_format>` / `<body>` sections, and step 5 says "write `implemented-by` resolved via `<user_name_chain>`" and "bump `updated`". The base `task/SKILL.md` `<user_name_chain>` defines the resolution as reading `git config user.name`, asking the user when empty or not a git repo, else writing `default_user`; its `<frontmatter>` timestamp section requires copying `date -u +%Y-%m-%dT%H:%M:%SZ`.
- Observed in sessions `ses_d578685caffeHnnI4e4ETBQjWV`, `ses_d523a2c96ffe7OO0zbfdtnDfaV`, `ses_d5603e098ffe357wC17gvwDrud`, `ses_d58335ed0ffeJCKqj55kZZ7h3A`, and `ses_d65eb245`: the agents never read the base task skill, wrote `implemented-by` by copying `reported-by` or an archived task's frontmatter, and in one session wrote a hand-calculated future timestamp instead of the `date -u` output. The verifier noted the rule is stated but skipped.
- [The implement stamp-order task](task-family_implement-stamp-order.md) moves the stamp after verification and edits the same skill and `tests/task/script_tests/contract_run.sh`; that task rewrites the stamp step and adds assertions to the same script, so the two edits overlap on the same block.

## Approach

- **Ship order:** [the implement stamp-order task](task-family_implement-stamp-order.md) lands first. This task's stamp-step wording and its `tests/task/script_tests/contract_run.sh` assertions land on the post-verification stamp step that task creates, and each assertion anchors on a verbatim label inside that stamp sentence (such as the `implemented-by` clause) rather than on a step ordinal.
- In `plugins/ai_dev/skills/task_implement/SKILL.md`, make the base-skill read explicit in `<authority>` and the stamp step: read the base `task/SKILL.md` `<user_name_chain>`, `<frontmatter>` timestamp command, and `<backward_move_guard>` before stamping; resolve `implemented-by` by running `git config user.name` and the fallback chain, and obtain `updated` by running `date -u +%Y-%m-%dT%H:%M:%SZ` and copying its output verbatim. Forbid copying `reported-by` or archived frontmatter values.
- Add deterministic assertions to `tests/task/script_tests/contract_run.sh` that the stamp step names `git config user.name`, the `date -u` command, and the base skill read, and that a "copy reported-by" instruction does not appear.
- Amend `plugins/ai_dev/skills/task_implement/SKILL.md` `<authority>`'s `Do not restate task-skill rules here.` sentence so it exempts the stamp-resolution commands the stamp step names, carried as a quoted citation of the base `<user_name_chain>` and `<frontmatter>` rules rather than a divergent copy, so the new text does not contradict the block it sits in.
- **Out of scope:** changing `reported-by` resolution on the create path or the base `<user_name_chain>` rule itself.

## Acceptance

- `plugins/ai_dev/skills/task_implement/SKILL.md` requires reading the base `<user_name_chain>` and timestamp command before stamping, names `git config user.name` and `date -u +%Y-%m-%dT%H:%M:%SZ`, and forbids copying `reported-by` or archived identity values for `implemented-by`.
- `bash tests/task/script_tests/contract_run.sh` passes and includes assertions that fail if the resolution commands or the base-skill read are removed.
- The existing `implemented-by`, `design-extended`, and `updated` stamp fields remain required on the stamp step.
