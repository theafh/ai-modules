# agent-spinner-guard

An OpenCode 2 plugin that enforces the `spin` agent's load-before-spawn order on
OpenCode. It refuses a `subagent` permission call from the `spin` agent while no
open `.agent_spinner/run.json` exists at the repository root, except the pre-run
probe spawn carved out for `init --probe`.

## Branch taken: hook

This package takes the **hook branch**. The decision rests on the
`@opencode/plugin` 2.2.5 type declarations, the version this package pins:

- `PermissionEvaluation` in `dist/effect/permission.d.ts` exposes
  `readonly action: string`, `readonly agent?: Agent.ID`, and
  `readonly resources: ReadonlyArray<string>`.
- `permission.evaluate` runs for `allow` and `ask` decisions before the action
  runs, and a hook sets `effect = "deny"` plus a `message` to refuse it. An
  explicit configured `deny` is final and never reaches the hook.

No recorded live OpenCode 2.2.5 observation shows `agent` absent on a `subagent`
event, so the hook branch is taken rather than the fallback branch.

**Verification gap.** Whether the pinned runtime actually populates
`PermissionEvaluation.agent` on a `subagent` event, and what `resources`
carries there, is not recorded in this repository. If `agent` is never
populated, the guard is inert: the absent-agent clause leaves every event
untouched.

## Behaviour

- A non-`subagent` action is left untouched.
- An absent `agent` or any agent other than `spin` is left untouched.
- A `spin` `subagent` call is allowed when `.agent_spinner/run.json` exists at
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
every other host (Claude, Codex, Cursor, Antigravity, and Copilot in VS Code),
because the guard is built only for OpenCode's V2 permission hook.

## Limits

- Whether a permission hook fires inside a subagent spawned through the
  subagent tool is unverified on V2, so the guard does not cover nested spawns.
- An explicit configured `deny` on `subagent` never reaches the hook; the guard
  must sit behind an `ask` or `allow` posture to see calls.
- The guard keys on the event's `agent` field; if the runtime does not populate
  it, the guard is inert as noted above.

## Development

```bash
bun install
bun test
bun run typecheck
```

The tests drive `src/guard.ts` over isolated temporary trees, including a real
git repository for the nested-directory case, and exercise the plugin's
`permission.evaluate` wiring through a fake context.

## License

MIT. See the repository [LICENSE](../../../LICENSE).
