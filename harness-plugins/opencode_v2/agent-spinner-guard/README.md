# agent-spinner-guard

An OpenCode 2 plugin that enforces the `agent_spinner` load-before-spawn order
on OpenCode. It refuses a `subagent` permission call from the `spin` agent, or
from any session that recorded loading the `agent_spinner` skill, while no open
`.agent_spinner/run.json` exists at the repository root, except the pre-run
probe spawn carved out for `init --probe`.

## Branch taken: hook

This package takes the **hook branch**. The decision rests on the
`@opencode/plugin` 2.2.5 type declarations, the version this package pins:

- `PermissionEvaluation` in `dist/promise/permission.d.ts` exposes
  `readonly sessionID`, `readonly action: string`, `readonly agent?: Agent.ID`,
  and `readonly resources: ReadonlyArray<string>`.
- `tool.execute.before` exposes `tool`, `sessionID`, `agent`, and `input`, and
  `ctx.storage` exposes `get` and `set` for a persisted per-session record.
- The observed 2.2.5 `skill` tool input is `{"id": "<skill-name>"}` (recorded
  2026-12-18 in `wiki/entities/sst-opencode.md`).
- `permission.evaluate` runs for `allow` and `ask` decisions before the action
  runs, and a hook sets `effect = "deny"` plus a `message` to refuse it. An
  explicit configured `deny` is final and never reaches the hook.

No recorded live OpenCode 2.2.5 observation shows `agent` absent on a `subagent`
event, so the hook branch is taken rather than the fallback branch.

**Verification gap.** Whether the pinned runtime actually populates
`PermissionEvaluation.agent` and `sessionID` on every `subagent` event, and what
`resources` carries there, is not recorded in this repository. If `sessionID` is
never populated, the skill-load record cannot be read and the guard falls back
to the `spin`-agent rule alone; if `agent` is never populated, only loaded
sessions are guarded.

## Behaviour

- A non-`subagent` action is left untouched.
- `tool.execute.before` records each `skill` tool call whose input names
  `agent_spinner`, keyed by `sessionID` and persisted through `ctx.storage` so
  the record survives a plugin process restart.
- Precedence on a `subagent` call: a `spin` agent session is guarded regardless
  of any skill-load record; otherwise a session that recorded loading
  `agent_spinner` is guarded on the same condition; a session with no such
  record, including one resumed from before the tracker existed, is left
  untouched.
- A guarded `subagent` call is allowed when `.agent_spinner/run.json` exists at
  the repository root and parses with `closed: false`.
- With no open run, the call is allowed when `.agent_spinner/roster.tsv` carries
  a `probe:*` row whose state is `pending` (written by `init --probe` before the
  run opens, for the capability-probe spawn).
- Otherwise the call is denied with a message naming `agent_spinner` and the
  `init` command.

The repository root resolves the way `run_ledger.py`'s `repo_root` does: the
git toplevel of the session's `location.directory`, falling back to that
directory when it is not inside a git work tree. A denial sets the event's
`effect` to `deny` and its `message`; an allow leaves the event untouched so
configured rules keep their effect.

## Host coverage

The guard is enforced only on OpenCode. The ordering obligation is unenforced on
Claude, Codex, Antigravity, Copilot in VS Code, and Cursor, because the guard is
built only for OpenCode's V2 hook surface.

## Limits

- Whether a permission hook fires inside a subagent spawned through the
  subagent tool is unverified on V2, so the guard does not cover nested spawns.
- An explicit configured `deny` on `subagent` never reaches the hook; the guard
  must sit behind an `ask` or `allow` posture to see calls.
- A session that loaded `agent_spinner` through a path other than the `skill`
  tool, such as an attached slash-command prompt, has no recorded load.

## Development

```bash
bun install
bun test
bun run typecheck
```

The tests drive `src/guard.ts` over isolated temporary trees, including a real
git repository for the nested-directory case, and exercise the plugin's
`permission.evaluate` and `tool.execute.before` wiring through a fake context,
including a storage-only load record that models a plugin restart.

## License

MIT. See the repository [LICENSE](../../../LICENSE).
