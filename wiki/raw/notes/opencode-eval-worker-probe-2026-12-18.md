---
ingested: 2026-12-19
sha256: 0a2c1ff9458c33751994adf1f01be8bde2dfb28dc65f52f969b8df2df18312fc
---

# OpenCode 2.2.5 eval-worker probe, 2026-12-18

Local probes on the author's workstation against OpenCode 2.2.5 (`opencode
--version` reported `2.2.5`), outside the repository; the verified facts are
recorded below as the authoritative copy. No endpoint value, key, home path, or
machine-specific path is given.

## Headless command and JSONL stream

- Headless worker command shape: `opencode run --standalone --auto --format json
  --model <provider>/<model> <prompt>`. `--standalone` runs a private server
  instead of connecting to the background service; `opencode run --session
  <id>` continues an existing session (per `opencode run --help`).
- Stdout is JSONL with event `type` values `step_start`, `tool_use`, `text`,
  and `step_finish`. Each line carries a top-level `sessionID`.
- A `text` event carries `part.text`; a `step_start` event carries no required
  field; a clean `step_finish` carries `part.reason == "stop"`; an error event
  has `type == "error"` with `error.data.message`.
- A `tool_use` event's `part` carries `id`, `tool`, `state.status`,
  `state.input`, and `state.output`.
- Observed tool names: `read` (`state.input.path`), `write` (`state.input.path`
  and `state.input.content`), `shell` (`state.input.command`), `skill`
  (`state.input.id` naming the loaded skill), and `subagent` (`state.input`
  carries `agent`, `description`, and `prompt`).
- A `subagent` tool's output wraps the helper report as `<subagent
  sessionID="..." state="completed">...</subagent>`.

## Path discovery and environment

- Path discovery follows `HOME` plus `XDG_CONFIG_HOME`, `XDG_DATA_HOME`,
  `XDG_CACHE_HOME`, and `XDG_STATE_HOME`; `opencode debug paths` reported config
  `~/.config/opencode` and data `~/.local/share/opencode`.
- The binary recognises `OPENCODE_CONFIG`, `OPENCODE_CONFIG_CONTENT`,
  `OPENCODE_CONFIG_DIR`, `OPENCODE_DB`, and `OPENCODE_SESSION_ID`. The host
  OpenCode session exported `OPENCODE`, `OPENCODE_CLIENT`,
  `OPENCODE_SESSION_ID`, `OPENCODE_TERMINAL`, and
  `OPENCODE_DISABLE_CLAUDE_CODE_SKILLS`.
- With `HOME` set to a scratch directory and `XDG_CONFIG_HOME`,
  `XDG_DATA_HOME`, `XDG_CACHE_HOME`, and `XDG_STATE_HOME` under that home,
  OpenCode writes its config, logs, and `$XDG_DATA_HOME/opencode/opencode.db`
  inside the scratch tree.
- A skill at `$XDG_CONFIG_HOME/opencode/skills/<name>/SKILL.md` loads by name
  through the `skill` tool. OpenCode's native skill root is
  `~/.config/opencode/skills`; it also reads `~/.claude/skills` and
  `~/.agents/skills` unless `OPENCODE_DISABLE_CLAUDE_CODE=1` disables foreign
  discovery.
- The deploy script's OpenCode target writes skills and agents under
  `~/.config/opencode/` globally and output styles plus an `instructions` entry
  under a project's `.opencode/` tree.

## Provider configuration schema

- `opencode.json` provider schema: top-level `providers.<id>` with
  `package: "aisdk:@ai-sdk/openai-compatible"`, `settings.baseURL`,
  `settings.apiKey` accepting `{env:VAR}` interpolation, and `models.<id>` with
  `name`, `capabilities`, and `limit`; top-level `model: "<provider>/<model>"`;
  `experimental.disable_models_fetch`; top-level `permissions` list of
  `action`/`resource`/`effect` rules.
- A probe with provider id `deepseek`, the base URL from the local gateway, and
  `apiKey: "{env:EVAL_DEEPSEEK_API_KEY}"` returned `PROBE_OK`. The generated
  config therefore holds no literal key.
- A probe with `shell`, `edit`, and `subagent` deny rules was accepted by
  `opencode debug config`.

## Session database and provenance

- The OpenCode session database has `session_v2` (`id`, `parent_id`,
  `directory`, `title`), `session_message` (`session_id`, `type`, `seq`, `data`
  JSON), and `session_part`.
- A `session_message` row counts as an assistant row when its `data` JSON
  carries `content` items, regardless of its `type` value; within a session,
  rows are ordered by `seq` ascending, so "last" means the highest `seq`.
- An assistant `session_message.data` carries `content` items shaped
  `{type: "tool", name, state: {status, input, output}}` and
  `{type: "text", text}`. A `tool` content item carries no tool-call id field.
- A spawned helper gets a `session_v2` row whose `parent_id` names the parent;
  its `read` tool call appears in the child session's `session_message` rows
  even when the parent's stream omits it, and its final assistant text is in
  the child session's last `text` content item.

## Eval-worker isolation contract

- `vendor.worker_env("deepseek")` strips every inherited `OPENCODE` and
  `OPENCODE_*` key and sets `OPENCODE_DISABLE_AUTOUPDATE=1`,
  `OPENCODE_DISABLE_CLAUDE_CODE=1`, and `OPENCODE_DISABLE_MODELS_FETCH=1`.
- Each pass runs in a per-pass scratch home with the XDG variables pinned under
  it, a generated project config at `<sandbox>/.opencode/opencode.json`, and a
  removed deploy log; the scratch home is removed after the pass.
