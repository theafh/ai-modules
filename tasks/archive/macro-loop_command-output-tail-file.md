---
description: "Stream a running command's stdout/stderr tail to its output file incrementally so a restart preserves non-empty output and result metadata."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-28T13:19:07Z
updated: 2026-12-29T15:18:52Z
status: finished
reported-by: "Andreas Hoffmann"
implemented-by: "Andreas Hoffmann"
design-extended: false
---

# Stream running command output to a tail file

## Goal

Running command output is written incrementally to a tail file so a restart does not lose it: the output file contains output before the process exits and survives a restart with non-empty content while the existing exit/interruption result metadata stays accurate.

## Context

- Running `command` output lives in memory (`TailBuffer` in `src/command-capture.ts`) until exit; `writeCommandOutput` in `src/tick.ts` writes it at exit/interruption, and a restart's `interruptedCommandResult` overwrites the output paths with empty buffers, so a restart loses output.
- A running command's own marker is `CommandMarker`, written via `commandMarkerPath` (`src/state.ts`) in `runCommand` (`src/tick.ts`) with the runtime and child pid/start time plus shell, cwd, and attempt; `killStrandedCommandGroup` reads it after a restart. The separate background marker in `src/background.ts` belongs to the idle-hook background decision, not to command capture.
- This task was split from [the child introspection task](macro-loop_child-introspection-steering.md). Live sibling tasks [the child activity summary task](macro-loop_child-activity-summary.md) and [the child message verb task](../macro-loop_child-message-verb.md) edit the same runtime surfaces (`src/tick.ts`, README, and tests); keep each other's edits when landing.
- Archived `macro-loop_command-step.md` established command capture; none covers live output.

## Approach

1. Stream a running command's stdout/stderr tail to its output file incrementally, keeping each file at or below `COMMAND_OUTPUT_LIMIT_BYTES` by retaining the newest tail, and keep the existing result paths/bytes reporting. On the restart/interruption path with no live handle (`interruptedCommandResult` in `src/tick.ts`), preserve an existing output file instead of overwriting it with fresh empty `TailBuffer`s, and create an absent output file empty so every advertised path exists on disk; report the retained bytes read back from that file as `stdoutBytes`/`stderrBytes`, and set `stdoutTruncated`/`stderrTruncated` from the read-back file size: `true` when the file is at or above `COMMAND_OUTPUT_LIMIT_BYTES`, since a full-limit tail may be a truncated tail and the file alone cannot prove otherwise, and `false` when it is smaller, since a truncated tail is always exactly `COMMAND_OUTPUT_LIMIT_BYTES`. Rewrite the output/bytes passage in `README.md` `## Command steps` in place (currently "and at exit writes them to `<runDir>/command/<step-id>/attempt-<n>.stdout` and `.stderr`. The record and log carry the full captured byte counts and a truncation flag") so it states that output is written to the tail files incrementally while the command runs and that a restart reports the retained read-back bytes, and extend the `## Command steps` assertions in `test/docs.test.ts` to pin that statement.
2. Add a test for incremental command output across a simulated restart.

## Acceptance

- A running command's output file contains output before the process exits, and while the command runs each output file stays at or below `COMMAND_OUTPUT_LIMIT_BYTES` with the newest tail retained.
- An exit or interruption result records the same field set as the exit path (`stdoutPath`/`stderrPath`, `stdoutBytes`/`stderrBytes`, `stdoutTruncated`/`stderrTruncated`, exit code, signal), with an interrupted attempt reporting null exit code and signal; after a simulated restart with no live handle, the output file retains its non-empty tail, `stdoutBytes`/`stderrBytes` equal the retained read-back file sizes, and `stdoutTruncated`/`stderrTruncated` are `true` for a file at `COMMAND_OUTPUT_LIMIT_BYTES` and `false` for a shorter file.
- When no output file exists at the restart/interruption path, both `stdoutPath` and `stderrPath` are created as empty files and reported with zero bytes, so the existing stranded-restart `existsSync` assertions still pass.
- A test asserts incremental output before exit, the running-file bound with newest-tail retention, and the simulated-restart read-back byte counts and truncation flags.
- `README.md` `## Command steps` states the incremental tail writing and the restart read-back byte semantics, and `test/docs.test.ts` pins that statement.
- `make test-packages PKG=macro-loop` and `bun run typecheck` in `harness-plugins/opencode_v2/macro-loop` pass.
