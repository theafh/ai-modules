---
description: "Let the tasks selector accept a status list, so one foreach covers open, ready, and implemented items and a re-run reaches work a prior run left half-finished."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-02T08:09:48Z
updated: 2026-12-02T08:09:48Z
status: open
reported-by: Andreas Hoffmann
---

# Accept a status list in the tasks selector

## Goal

`tasks(status=open,ready,implemented)` resolves to the union of those statuses, so one `foreach` covers the untouched backlog and the items a prior run left ready or implemented.

## Context

`parseSelector` splits a selector's inner text on whitespace and stores each `key=value`, and `taskItems` keeps a task only when its `status` equals the argument exactly. A task that a prior run left `ready` or `implemented` is therefore invisible to `tasks(status=open)`, which is why a re-run of the aurora macro cannot reach the item its audit stopped on: that item's file is `implemented` because the run's implement and commit returned before the audit stopped.

The selector parser rejects more than one key for `tasks`, and a comma is just another character in the value today, so `status=open,ready` currently matches no task rather than erroring. `Selector.args` is a `Record<string, string>` and `renderSelector` renders each value with `key=value`, so the comma list stays a raw string in the AST and is split in the resolver.

This task depends on [the inventory task](macro-loop_spec-inventory-pruning.md) leaving `stacked-task-loop.macro` as the single shipped backlog spec; it repoints that spec and records the user-store `bugfix-backlog-driver` edit as an operator step outside this repository.

## Approach

1. **Split in the resolver.** In `taskItems` in `language/selector.ts`, split a `status` value on commas and keep the non-empty entries. Leave every other `tasks` key as a single value, and leave `parseSelector` and `Selector.args` unchanged so `renderSelector` stays lossless.
2. **Match the union.** Keep a task when its status is in the parsed set; keep the single-status path identical for a one-entry list.
3. **Keep the single-key rule.** `tasks` still accepts exactly one argument key, so `status=open,ready` is one key with a multi-entry value.
4. **Point the shipped spec.** In `stacked-task-loop.macro`, change the `foreach` to `tasks(status=open,ready,implemented)`, and update `test/specs.test.ts`'s selector assertion. The operator's `bugfix-backlog-driver` macro in the user store takes the same one-line edit as an operator step.
5. **Document.** Add a `## Selectors` section to the macro-loop README that names the comma-separated form; the README has no selector description today.

**Out of scope:** a general predicate grammar for selectors. This task adds one comma-separated value to one key. Editing the user-store macro is the operator's step, not an acceptance item.

## Acceptance

1. A selector unit test resolves `tasks(status=open,ready,implemented)` to the union of the three statuses and asserts an item of any other status is excluded, adding a fixture status the tree does not carry today.
2. A test asserts a one-entry `tasks(status=open)` list matches only `open`, so the single-status path is unchanged.
3. A parser test accepts `status=open,ready` as one key and rejects a second key in the same selector.
4. `stacked-task-loop.macro`'s `foreach` carries `tasks(status=open,ready,implemented)`, and `test/specs.test.ts`'s selector assertion matches it.
5. The README's new `## Selectors` section names the comma-separated form.
