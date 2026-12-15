---
description: "Fix charter_guardrail.sh's shell scan so a mutating verb only blocks a CHARTER.md path in the same simple command, not a read-only mention elsewhere in a compound command."
scope: plugins/ai_dev
created: 2026-12-15T10:48:48Z
updated: 2026-12-15T19:40:06Z
status: finished
reported-by: Andreas Hoffmann
implemented-by: Andreas Hoffmann
design-extended: false
---

# Stop the charter guardrail blocking read-only shell references

## Goal

`charter_guardrail.sh` blocks a shell command only when a `CHARTER.md` path is an argument of a mutating command in the same simple command or the target of a write redirection. A read-only reference to `CHARTER.md` in one part of a compound command stays allowed even when another part contains a mutating verb, a quoted mutator word, or heredoc text, and every existing real-mutation block still fires.

## Context

- `plugins/ai_dev/hooks/charter_guardrail.sh` `emit_charter_shell_targets` first calls `has_mutating_verb` on the whole `command_text`, then, when any mutating word appears anywhere, emits every `CHARTER.md` token anywhere in the command. `has_mutating_verb` matches mutating words inside quotes and heredoc bodies, and its `sed`/`perl` check pairs a `sed` token in one command with an `-i` flag from another command in the same string. The header comment promises that read-only shell references are never blocked, but the scan correlates across the whole command rather than within one simple command.
- Direct reproduction against the current script on a non-guardrail branch in a repo with root `CHARTER.md`:
  - `cp tasks/example.md .task_auto_check/example/r1-pre-apply.txt; ls CHARTER.md 2>/dev/null` exits 2 with `CHARTER.md is protected...`.
  - `cat CHARTER.md; cp tasks/example.md .task_auto_check/example/r1-pre-apply.txt` exits 2.
  - `grep -n 'cp' CHARTER.md` exits 2.
  - `cat CHARTER.md` alone exits 0, as does the existing suite `bash tests/charter_guardrail/script_tests/run.sh`.
- Observed failures in the 2026-12-06..13 window:
  - Session `ses_db5c2bf78ffe3y4fjXTe5Q0F2Z` blocked `cp tasks/... "$RELAY/r1-pre-apply.txt" && ls CHARTER.md 2>/dev/null || echo "no CHARTER.md"`.
  - Session `ses_db53c287bffeZrGOUW1fxeFGi8` blocked `cp tasks/... r1-pre-apply.txt && echo saved && ls CHARTER.md 2>/dev/null || echo "no CHARTER.md"`.
  - Session `ses_db3d53caeffepSLj96CC2imCDC` blocked `test -f CHARTER.md && echo present || echo absent; cp tasks/... r1-pre-apply.txt`.
  - Session `ses_db467b1eeffelyof0RGLdM4SYP` blocked a read-only `grep -n -i "... CHARTER.md | head -40; ... sed -n ... FEATURES.md` because `-i` on the grep paired with `sed` elsewhere in the command.
  - The local session store holds 159 `CHARTER.md is protected` blocked tool results across 145 sessions in that window.
- `tests/charter_guardrail/script_tests/run.sh` covers single read-only commands and real mutations, but no compound command that mixes a read-only `CHARTER.md` reference with an unrelated mutation, no quoted mutator word, and no heredoc body mentioning the charter.
- The hook is a POSIX `/bin/sh` script, and `deployment/deployment.sh` copies only `.sh` hook files, so the scanner stays inside `plugins/ai_dev/hooks/charter_guardrail.sh` rather than a sidecar file.

## Approach

1. Rewrite the shell scan in `plugins/ai_dev/hooks/charter_guardrail.sh` (`has_mutating_verb` and `emit_charter_shell_targets`) to scan simple commands instead of correlating regexes over the raw whole-command string. Keep the script POSIX `sh` with its existing tools (an embedded `awk` lexer or equivalent standard-shell scanner; no new runtime dependency) and keep the path resolution, branch check, `apply_patch` markers, direct `file_path` check, and Antigravity fail-closed handling unchanged.
   - Lex the command text into simple-command segments and words, respecting single quotes, double quotes, backslash escapes, `#` comments, and heredoc bodies (`<<`/`<<-` delimiters, skipping the body through its delimiter line). Treat unquoted `;`, `&&`, `||`, `|`, `&`, newlines, parentheses, and backticks as segment boundaries.
   - Detect write redirections outside quotes: `>` or `>>` (including fd-prefixed and `&>` forms) followed by a word ending in `CHARTER.md` is a mutation target.
   - In each simple command, skip leading `NAME=value` assignments and common wrappers (`command`, `env`, `sudo`, `nohup`, `time`) to find the command word. Treat as mutating `tee`, `mv`, `cp`, `rm`, `ln`, `truncate`; `git` with subcommand `checkout`, `restore`, `rm`, or `mv`; `sed`/`perl` carrying an in-place flag (`-i`, `-i.bak`, combined short flags such as `-ri`, or `--in-place`) in the same simple command; the inner command string of `sh -c`/`bash -c`/`eval`, scanned by these same simple-command rules with its `CHARTER.md` targets emitted the same way; a `find` carrying `-exec`/`-execdir` whose carried command is one of these mutators, with its `CHARTER.md` argument emitted as a target; and an `xargs` carrying a mutator, with any `CHARTER.md` path in the pipeline segment feeding it emitted as a target.
   - Emit only that simple command's path arguments ending in `CHARTER.md`, never a `CHARTER.md` token from another segment, a quoted argument of a read-only command, or a heredoc body.
2. Update the script's header comment to state that the shell scan scopes mutating verbs to their own simple command and ignores quoted and heredoc text, while keeping the existing best-effort residual for variable-built paths and interpreter edits outside the known mutator set.
3. Extend `tests/charter_guardrail/script_tests/run.sh` with the regression cases, reading its hook path through an overridable default (`HOOK="${HOOK:-${REPO_ROOT}/plugins/ai_dev/hooks/charter_guardrail.sh}"`) so a pre-fix script can be extracted to a caller-chosen executable temp path (`PRE_FIX="$(mktemp)"; git show HEAD:plugins/ai_dev/hooks/charter_guardrail.sh > "$PRE_FIX"; chmod +x "$PRE_FIX"`) and run through `HOOK="$PRE_FIX"`:
   - Pass cases: `cp ... .task_auto_check/...; ls CHARTER.md`, `cat CHARTER.md; cp ...`, `test -f CHARTER.md && cp ...`, `grep -n 'cp' CHARTER.md`, `grep -n -i CHARTER.md; sed -n '1p' README.md`, a heredoc writing a relay file whose body contains `cp`/`rm` and `CHARTER.md`, and the Antigravity `run_command` equivalent.
   - Pass cases for the named handled inputs: `cp other.md out.txt || cat CHARTER.md`, `cp other.md out.txt | cat CHARTER.md`, `cp other.md out.txt & cat CHARTER.md`, a newline-joined `cp other.md out.txt` then `cat CHARTER.md`, `(cat CHARTER.md) && cp other.md out.txt`, backtick `` echo `cat CHARTER.md`; cp other.md out.txt ``, `cp other.md out.txt # rm CHARTER.md`, `echo a\>CHARTER.md`, and a `<<-` heredoc writing a relay file whose body contains `rm CHARTER.md`.
   - Block cases: `ls CHARTER.md && rm CHARTER.md`, `cat CHARTER.md; echo x > CHARTER.md`, `sed -i 's/a/b/' CHARTER.md` in a compound chain, `sh -c 'rm CHARTER.md'`, `bash -c "sed -i 's/a/b/' CHARTER.md"`, `eval 'rm CHARTER.md'`, `find . -name CHARTER.md -exec rm {} \;`, `echo CHARTER.md | xargs rm`, plus all existing block cases kept green.
   - Block cases for the named handled inputs: `sudo rm CHARTER.md`, `env X=1 rm CHARTER.md`, `command rm CHARTER.md`, `nohup rm CHARTER.md`, `time rm CHARTER.md`, `cp other.md CHARTER.md || true`, `echo x 1> CHARTER.md`, and `echo x &> CHARTER.md`.
   - The new pass cases must fail on the pre-fix script (rc 2) and pass after the fix, while every existing block case stays rc 2.

**Out of scope:**

- Changing which branches may edit `CHARTER.md` or the Antigravity unclassified-tool fail-closed policy.
- Building a complete shell parser or catching dynamic paths or unknown interpreters outside the existing best-effort residual.
- Changing deployment hook configs or the OpenCode charter-guardrail bridge.

## Acceptance

1. Direct hook invocations on a non-guardrail branch in a repo with root `CHARTER.md` exit 0 for `cp tasks/example.md .task_auto_check/example/r1-pre-apply.txt; ls CHARTER.md 2>/dev/null`, `cat CHARTER.md; cp tasks/example.md .task_auto_check/example/r1-pre-apply.txt`, and `grep -n 'cp' CHARTER.md`; the same script still exits 2 with `CHARTER.md is protected` for `echo x > CHARTER.md`, `cp other.md CHARTER.md`, `mv CHARTER.md CHARTER.old`, `rm -f CHARTER.md`, `sed -i 's/a/b/' CHARTER.md`, `git checkout main -- CHARTER.md`, `echo x | tee CHARTER.md`, `ls CHARTER.md && rm CHARTER.md`, `sh -c 'rm CHARTER.md'`, `bash -c "sed -i 's/a/b/' CHARTER.md"`, `eval 'rm CHARTER.md'`, `find . -name CHARTER.md -exec rm {} \;`, and `echo CHARTER.md | xargs rm`.
2. `bash tests/charter_guardrail/script_tests/run.sh` passes with the new pass and block cases from Approach item 3. Running the same suite with `HOOK` set to a caller-chosen executable temp copy of the pre-fix script (`PRE_FIX="$(mktemp)"; git show HEAD:plugins/ai_dev/hooks/charter_guardrail.sh > "$PRE_FIX"; chmod +x "$PRE_FIX"`, taken before the fix commit) fails every new Bash-shaped pass case with rc 2 and fails the new Antigravity `run_command` pass case through an Antigravity deny decision at exit 0 (non-empty stdout rejected by `expect_antigravity_pass`), while every existing block case stays green.
3. `plugins/ai_dev/hooks/charter_guardrail.sh` remains a single POSIX `/bin/sh` file with no new runtime dependency, its header comment states the simple-command scoping, the no-jq fast-path and jq-missing cases in the suite still pass, and `make lint` passes shellcheck.
