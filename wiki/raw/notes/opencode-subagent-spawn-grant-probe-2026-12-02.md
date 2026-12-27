---
ingested: 2026-12-27
sha256: 8c6dd430bfef5e641fe0a5573a7ff9d60541c68aba7bd44ec103ce8d59d5527e
---

# OpenCode subagent spawn grant probe, 2026-12-02

Local session records on the author's workstation, outside the repository; the
relevant content is excerpted below as the authoritative copy. No machine path
or session id is given.

## Observation

- A capability probe asked the built-in `general` and `explore` subagents
  whether they exposed a tool that spawns another agent or session; both
  reported none.
- A temporary subagent definition carrying this permission rule exposed the
  spawn tool and ran a helper-spawning skill in its own context:

  ```yaml
  permissions:
    - action: read
      resource: "*"
      effect: allow
    - action: subagent
      resource: "*"
      effect: allow
  ```

- A batch of nine `task_auto_check` readiness loops then ran as such subagents,
  each spawning its own drift, dry-run, gate, reviewer, and verifier helpers.

## Reading

A subagent's access to the spawn tool follows its effective permissions, so a
subagent definition that grants `action: subagent` with `effect: allow` can
spawn helpers of its own; a built-in subagent without that grant exposes no
spawn tool.
