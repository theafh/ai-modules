---
description: "Sort the agent_spinner tree-hash inventory and its fresh rebuild under LC_ALL=C, so a re-grade from another locale no longer fails the byte-identity checks."
scope: tests/agent_spinner
created: 2026-12-13T03:40:39Z
updated: 2026-12-13T03:40:39Z
status: open
reported-by: Andreas Hoffmann
---

# Pin the locale of the agent_spinner tree-hash comparison

## Goal

The byte-identity checks `tree_unchanged` and `outside_unchanged` in `tests/agent_spinner/evals/grade.sh` give the same verdict whatever locale grades a run, so re-grading a recorded run from a shell with a different `LANG` no longer fails a byte-identical tree.

## Context

- `record_tree_hashes` in `tests/agent_spinner/evals/fixtures/_common.sh` writes the inventory at stage time, and `_hash_of` in `grade.sh` rebuilds it at grading time, each with an unpinned `sort -z`. Re-grading recorded draws from a shell with no `LANG` set failed "sandbox tree byte-identical" only because a capitalised path sorted differently.
- `tests/run_all.sh` already pins `LC_ALL=C sort` where it compares path lists.

## Approach

1. Run both `sort -z` calls that feed the comparison (`grep -rn 'sort -z' tests/agent_spinner/evals` finds them) under `LC_ALL=C`.
2. Add a `tests/agent_spinner/script_tests/grade_cases.sh` case that stages a tree with a capitalised path and grades it under a different locale than staging used.

## Acceptance

- Both sort sites that feed `tree_unchanged` and `outside_unchanged` run under `LC_ALL=C`.
- The new grade case passes "sandbox tree byte-identical" when staging and grading use different locales, and fails it when a file in the tree changed.
