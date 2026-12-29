#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../../.." && pwd)"
HOOK="${HOOK:-${REPO_ROOT}/plugins/ai_dev/hooks/charter_guardrail.sh}"
DEPLOY="${REPO_ROOT}/deployment/deployment.sh"

TMP_ROOT="$(mktemp -d)"
trap 'rm -rf "$TMP_ROOT"' EXIT

fail() {
  printf 'FAIL: %s\n' "$*" >&2
  exit 1
}

# doc_has PATTERN FILE...  -> exit 0 if the ERE PATTERN matches in any FILE.
# Prefer ripgrep; fall back to grep -E when rg is absent. Inside Claude Code
# `rg` is a shell function that a bare `bash` subshell does not inherit, so the
# fallback keeps these doc-content assertions runnable from any shell.
doc_has() {
  local pattern=$1
  shift
  if command -v rg >/dev/null 2>&1; then
    rg -q "$pattern" "$@"
  else
    grep -qE "$pattern" "$@"
  fi
}

run_hook() {
  local input_json=$1
  local out_file="${TMP_ROOT}/hook.out"
  local err_file="${TMP_ROOT}/hook.err"

  set +e
  printf '%s' "$input_json" | "$HOOK" >"$out_file" 2>"$err_file"
  HOOK_RC=$?
  set -e

  HOOK_ERR="$(cat "$err_file")"
  HOOK_OUT="$(cat "$out_file")"
}

create_git_fixture() {
  local fixture=$1
  mkdir -p "$fixture"
  git -C "$fixture" init -q
  git -C "$fixture" checkout -q -b main
  git -C "$fixture" config user.email "tests@example.invalid"
  git -C "$fixture" config user.name "Test Runner"
}

# Shell-tool hook input. Both Claude and Codex report the shell tool as
# tool_name "Bash" and carry the command at tool_input.command.
bash_json() {
  jq -n --arg cwd "$1" --arg command "$2" \
    '{cwd: $cwd, tool_name: "Bash", tool_input: {command: $command}}'
}

antigravity_json() {
  jq -n --arg cwd "$1" --arg tool "$2" --arg command "$3" \
    '{toolCall: {name: $tool, args: {CommandLine: $command, Cwd: $cwd}}, workspacePaths: [$cwd]}'
}

# expect_block DESC JSON -> the hook must deny (rc 2) and name the branch gate.
expect_block() {
  run_hook "$2"
  [[ "$HOOK_RC" -eq 2 ]] ||
    fail "$1: expected block (rc 2), got rc=$HOOK_RC (stderr: $HOOK_ERR)"
  grep -q 'guardrail/charter-\*' <<< "$HOOK_ERR" ||
    fail "$1: block reason should name the guardrail branch pattern"
}

# expect_pass DESC JSON -> the hook must allow (rc 0).
expect_pass() {
  run_hook "$2"
  [[ "$HOOK_RC" -eq 0 ]] ||
    fail "$1: expected pass (rc 0), got rc=$HOOK_RC (stderr: $HOOK_ERR)"
}

expect_antigravity_block() {
  run_hook "$2"
  [[ "$HOOK_RC" -eq 0 ]] ||
    fail "$1: expected Antigravity block at rc 0, got rc=$HOOK_RC (stderr: $HOOK_ERR stdout: $HOOK_OUT)"
  jq -e '.decision == "deny" and (.reason | length > 0)' <<< "$HOOK_OUT" >/dev/null ||
    fail "$1: expected Antigravity deny decision with reason, got stdout: $HOOK_OUT"
}

expect_antigravity_pass() {
  run_hook "$2"
  [[ "$HOOK_RC" -eq 0 ]] ||
    fail "$1: expected Antigravity pass (rc 0), got rc=$HOOK_RC (stderr: $HOOK_ERR stdout: $HOOK_OUT)"
  [[ -z "$HOOK_OUT" ]] ||
    fail "$1: expected no Antigravity deny decision, got stdout: $HOOK_OUT"
}

charter_repo="${TMP_ROOT}/charter repo"
create_git_fixture "$charter_repo"
printf '# Fixture Charter\n' > "${charter_repo}/CHARTER.md"
git -C "$charter_repo" add CHARTER.md
git -C "$charter_repo" commit -q -m "add charter"

# A scratch PATH provides every tool the script needs except jq for jq-missing
# scenarios. It must exist before the Antigravity envelope checks use it.
nojq_bin="${TMP_ROOT}/nojq-bin"
mkdir -p "$nojq_bin"
for tool in cat git mktemp dirname basename sed grep tr; do
  ln -sf "$(command -v "$tool")" "${nojq_bin}/${tool}"
done

claude_json="$(jq -n \
  --arg cwd "$charter_repo" \
  --arg path "${charter_repo}/CHARTER.md" \
  '{cwd: $cwd, tool_name: "Edit", tool_input: {file_path: $path}}')"
run_hook "$claude_json"
[[ "$HOOK_RC" -eq 2 ]] || fail "Claude-shaped CHARTER.md edit should block on main, got rc=$HOOK_RC"
grep -q 'guardrail/charter-\*' <<< "$HOOK_ERR" ||
  fail "Claude-shaped block reason should name the guardrail branch pattern"

codex_patch=$'*** Begin Patch\n*** Update File: CHARTER.md\n@@\n-old\n+new\n*** End Patch\n'
codex_json="$(jq -n \
  --arg cwd "$charter_repo" \
  --arg command "$codex_patch" \
  '{cwd: $cwd, tool_name: "apply_patch", tool_input: {command: $command}}')"
run_hook "$codex_json"
[[ "$HOOK_RC" -eq 2 ]] || fail "Codex-shaped CHARTER.md patch should block on main, got rc=$HOOK_RC"
grep -q 'guardrail/charter-\*' <<< "$HOOK_ERR" ||
  fail "Codex-shaped block reason should name the guardrail branch pattern"

non_charter_json="$(jq -n \
  --arg cwd "$charter_repo" \
  --arg path "${charter_repo}/README.md" \
  '{cwd: $cwd, tool_name: "Edit", tool_input: {file_path: $path}}')"
run_hook "$non_charter_json"
[[ "$HOOK_RC" -eq 0 ]] || fail "Non-charter edit should pass when CHARTER.md exists, got rc=$HOOK_RC"

# --- Shell-tool bypass coverage (on main) -----------------------------------
# A charter mutation through the Bash tool must be blocked no matter which shell
# idiom carries it: redirection, here-doc, in-place editor, file mover, or a
# ref restore. These are the paths that never hit the Edit|Write / apply_patch
# matchers and so previously slipped the gate.
expect_block "redirect overwrite"           "$(bash_json "$charter_repo" 'echo drift > CHARTER.md')"
expect_block "redirect overwrite (glued)"   "$(bash_json "$charter_repo" 'echo drift >CHARTER.md')"
expect_block "redirect append"              "$(bash_json "$charter_repo" "printf 'x\\n' >> CHARTER.md")"
expect_block "dot-slash redirect"           "$(bash_json "$charter_repo" 'echo x > ./CHARTER.md')"
expect_block "quoted redirect target"       "$(bash_json "$charter_repo" 'echo x > "CHARTER.md"')"
expect_block "here-doc redirect"            "$(bash_json "$charter_repo" "cat > CHARTER.md <<'EOF'
drift
EOF")"
expect_block "here-string then rm charter"   "$(bash_json "$charter_repo" $'cat <<< "x"\nrm CHARTER.md')"
expect_block "sed in place"                 "$(bash_json "$charter_repo" "sed -i 's/Charter/Drift/' CHARTER.md")"
expect_block "sed in place with backup"     "$(bash_json "$charter_repo" "sed -i.bak 's/a/b/' CHARTER.md")"
expect_block "sed combined flags"           "$(bash_json "$charter_repo" "sed -ri 's/a/b/' CHARTER.md")"
expect_block "sed combined flags -iE"       "$(bash_json "$charter_repo" "sed -iE 's/a/b/' CHARTER.md")"
expect_block "perl in place"                "$(bash_json "$charter_repo" "perl -i -pe 's/a/b/' CHARTER.md")"
expect_block "perl combined flags -pie"     "$(bash_json "$charter_repo" "perl -pie 's/a/b/' CHARTER.md")"
expect_block "tee overwrite"                "$(bash_json "$charter_repo" 'echo x | tee CHARTER.md')"
expect_block "mv onto charter"              "$(bash_json "$charter_repo" 'mv /tmp/new.md CHARTER.md')"
expect_block "mv charter away (rename)"     "$(bash_json "$charter_repo" 'mv CHARTER.md CHARTER.old')"
expect_block "cp onto charter"              "$(bash_json "$charter_repo" 'cp other.md CHARTER.md')"
expect_block "rm charter"                   "$(bash_json "$charter_repo" 'rm -f CHARTER.md')"
expect_block "git checkout ref -- charter"  "$(bash_json "$charter_repo" 'git checkout main -- CHARTER.md')"
expect_block "git restore charter"          "$(bash_json "$charter_repo" 'git restore --source=main -- CHARTER.md')"
expect_block "mutation after a read chain"  "$(bash_json "$charter_repo" 'cat README.md && sed -i s/a/b/ CHARTER.md')"
expect_block "quoted dollar-paren rm charter" "$(bash_json "$charter_repo" 'echo "$(rm CHARTER.md)"')"
expect_block "quoted backtick rm charter"    "$(bash_json "$charter_repo" 'echo "`rm CHARTER.md`"')"

# Mutations wrapped in prefixes, a compound tail, or fd/combined redirections
# still block.
expect_block "sudo rm charter"               "$(bash_json "$charter_repo" 'sudo rm CHARTER.md')"
expect_block "env prefix rm charter"         "$(bash_json "$charter_repo" 'env X=1 rm CHARTER.md')"
expect_block "env charter variable sh -c rm charter" "$(bash_json "$charter_repo" 'env f=CHARTER.md sh -c '\''rm "$f"'\''')"
expect_block "absolute-path env rm charter"  "$(bash_json "$charter_repo" '/usr/bin/env rm CHARTER.md')"
expect_block "command rm charter"            "$(bash_json "$charter_repo" 'command rm CHARTER.md')"
expect_block "nohup rm charter"              "$(bash_json "$charter_repo" 'nohup rm CHARTER.md')"
expect_block "time rm charter"               "$(bash_json "$charter_repo" 'time rm CHARTER.md')"
expect_block "sudo -u root rm charter"       "$(bash_json "$charter_repo" 'sudo -u root rm CHARTER.md')"
expect_block "if then rm charter"            "$(bash_json "$charter_repo" 'if true; then rm CHARTER.md; fi')"
expect_block "cp onto charter with tail"     "$(bash_json "$charter_repo" 'cp other.md CHARTER.md || true')"
expect_block "fd-prefixed redirect"          "$(bash_json "$charter_repo" 'echo x 1> CHARTER.md')"
expect_block "combined &> redirect"          "$(bash_json "$charter_repo" 'echo x &> CHARTER.md')"
expect_block "redirect >& charter target"    "$(bash_json "$charter_repo" 'echo x >& CHARTER.md')"
expect_block "ls then rm charter"            "$(bash_json "$charter_repo" 'ls CHARTER.md && rm CHARTER.md')"
expect_block "read then redirect charter"    "$(bash_json "$charter_repo" 'cat CHARTER.md; echo x > CHARTER.md')"
expect_block "sed -i in compound chain"      "$(bash_json "$charter_repo" "echo hi; sed -i 's/a/b/' CHARTER.md")"
expect_block "sh -c rm charter"              "$(bash_json "$charter_repo" "sh -c 'rm CHARTER.md'")"
expect_block "sh -c positional rm charter"   "$(bash_json "$charter_repo" "sh -c 'rm \"\$1\"' _ CHARTER.md")"
expect_block "sh -c positional redirect"     "$(bash_json "$charter_repo" "sh -c 'echo hi > \"\$1\"' _ CHARTER.md")"
expect_block "sh -c for positional rm charter" "$(bash_json "$charter_repo" "sh -c 'for f in \"\$@\"; do rm \"\$f\"; done' _ CHARTER.md")"
expect_block "sh -c assignment positional rm charter" "$(bash_json "$charter_repo" "sh -c 'f=\"\$1\"; rm \"\$f\"' _ CHARTER.md")"
expect_block "sh -c assignment positional redirect" "$(bash_json "$charter_repo" "sh -c 'x=\$1; echo hi > \$x' _ CHARTER.md")"
expect_block "sh -c for positional redirect charter" "$(bash_json "$charter_repo" "sh -c 'for f in \"\$@\"; do echo hi > \"\$f\"; done' _ CHARTER.md")"
expect_block "bash -c sed -i charter"        "$(bash_json "$charter_repo" "bash -c \"sed -i 's/a/b/' CHARTER.md\"")"
expect_block "eval rm charter"               "$(bash_json "$charter_repo" "eval 'rm CHARTER.md'")"
expect_block "find -exec rm charter"         "$(bash_json "$charter_repo" 'find . -name CHARTER.md -exec rm {} \;')"
expect_block "piped xargs rm charter"        "$(bash_json "$charter_repo" 'echo CHARTER.md | xargs rm')"
expect_block "xargs rm charter argument"     "$(bash_json "$charter_repo" 'xargs rm CHARTER.md')"
expect_block "exec rm charter"               "$(bash_json "$charter_repo" 'exec rm CHARTER.md')"
expect_block "timeout 10 cp charter"         "$(bash_json "$charter_repo" 'timeout 10 cp x CHARTER.md')"
expect_block "nice -n 5 rm charter"          "$(bash_json "$charter_repo" 'nice -n 5 rm CHARTER.md')"
expect_block "setsid rm charter"             "$(bash_json "$charter_repo" 'setsid rm CHARTER.md')"
expect_block "stdbuf -o0 rm charter"         "$(bash_json "$charter_repo" 'stdbuf -o0 rm CHARTER.md')"
expect_block "sudo -r role rm charter"       "$(bash_json "$charter_repo" 'sudo -r role rm CHARTER.md')"
expect_block "sudo -t type rm charter"       "$(bash_json "$charter_repo" 'sudo -t type rm CHARTER.md')"
expect_block "sudo -a pam rm charter"        "$(bash_json "$charter_repo" 'sudo -a pam rm CHARTER.md')"
expect_block "env -S rm charter"             "$(bash_json "$charter_repo" 'env -S "rm CHARTER.md"')"
expect_block "env --split-string rm charter" "$(bash_json "$charter_repo" 'env --split-string="rm CHARTER.md"')"
expect_block "xargs env -S rm charter"       "$(bash_json "$charter_repo" 'echo CHARTER.md | xargs env -S "rm"')"
expect_block "xargs env --split-string rm"   "$(bash_json "$charter_repo" 'echo CHARTER.md | xargs env --split-string="rm"')"
expect_block "xargs env -S rm other"         "$(bash_json "$charter_repo" "echo CHARTER.md | xargs env -S 'rm other.txt'")"
expect_block "git -C . rm charter"           "$(bash_json "$charter_repo" 'git -C . rm CHARTER.md')"
expect_block "git -c core.x=y rm charter"    "$(bash_json "$charter_repo" 'git -c core.x=y rm CHARTER.md')"
expect_block "git --git-dir rm charter"      "$(bash_json "$charter_repo" 'git --git-dir=.git rm CHARTER.md')"
expect_block "xargs sed -i charter"          "$(bash_json "$charter_repo" 'echo x | xargs sed -i s/a/b/ CHARTER.md')"
expect_block "xargs git checkout charter"    "$(bash_json "$charter_repo" 'echo x | xargs git checkout -- CHARTER.md')"
expect_block "xargs sh -c rm charter"        "$(bash_json "$charter_repo" 'echo x | xargs sh -c "rm CHARTER.md"')"
expect_block "find -exec sh -c rm charter"   "$(bash_json "$charter_repo" "find . -name CHARTER.md -exec sh -c 'rm \"\$1\"' _ {} \\;")"
expect_block "find -exec sh -c positional redirect" "$(bash_json "$charter_repo" "find . -name CHARTER.md -exec sh -c 'echo hi > \"\$1\"' _ {} \\;")"
expect_block "xargs sh -c positional redirect" "$(bash_json "$charter_repo" "echo CHARTER.md | xargs sh -c 'echo hi > \"\$1\"' _")"
expect_block "find -exec sudo rm charter"    "$(bash_json "$charter_repo" 'find . -exec sudo rm {} \; -name CHARTER.md')"
expect_block "xargs -n 1 rm charter"         "$(bash_json "$charter_repo" 'echo x | xargs -n 1 rm CHARTER.md')"
expect_block "find -exec sh -c rm placeholder"      "$(bash_json "$charter_repo" "find . -name CHARTER.md -exec sh -c 'rm {}' \\;")"
expect_block "find -exec sh -c quoted placeholder" "$(bash_json "$charter_repo" "find . -name CHARTER.md -exec sh -c 'rm \"{}\"' \\;")"
expect_block "find -exec env -S rm placeholder"    "$(bash_json "$charter_repo" "find . -name CHARTER.md -exec env -S 'rm {}' \\;")"
expect_block "find -exec env --split-string placeholder" "$(bash_json "$charter_repo" "find . -name CHARTER.md -exec env --split-string='rm {}' \\;")"
expect_block "sh -c xargs positional rm charter" "$(bash_json "$charter_repo" "sh -c 'echo x | xargs rm \"\$1\"' _ CHARTER.md")"
expect_block "sh -c find positional rm charter" "$(bash_json "$charter_repo" "sh -c 'find . -exec rm \"\$1\" \\;' _ CHARTER.md")"
expect_block "sh -c find env -S positional rm charter" "$(bash_json "$charter_repo" "sh -c 'find . -exec env -S \"rm \\\"\$1\\\"\" \\;' _ CHARTER.md")"
expect_block "sh -c xargs env -S positional rm charter" "$(bash_json "$charter_repo" "sh -c 'echo x | xargs env -S \"rm \\\"\$1\\\"\"' _ CHARTER.md")"
expect_block "sh -c eval find env -S positional rm charter" "$(bash_json "$charter_repo" "sh -c 'eval \"find . -exec env -S \\\"rm \\\\\\\"\$1\\\\\\\"\\\" \\\\;\"' _ CHARTER.md")"
expect_block "sh -c find nested sh -c supplied positional rm charter" "$(bash_json "$charter_repo" "sh -c 'find . -exec sh -c \"rm \\\"\$1\\\"\" _ \"\$1\" \\;' _ CHARTER.md")"
expect_block "sh -c find eval positional rm charter" "$(bash_json "$charter_repo" "sh -c 'find . -exec eval \"rm \\\"\$1\\\"\" \\;' _ CHARTER.md")"
expect_block "sh -c find env -S derived positional rm charter" "$(bash_json "$charter_repo" "sh -c 'f=\"\$1\"; find . -exec env -S \"rm \\\"\$f\\\"\" \\;' _ CHARTER.md")"
expect_block "sh -c find derived script word rm charter" "$(bash_json "$charter_repo" "sh -c 'f=\"\$1\"; find . -exec sh -c \"rm \\\"\$f\\\"\" \\;' _ CHARTER.md")"
expect_block "sh -c find script word positional rm charter" "$(bash_json "$charter_repo" "sh -c 'find . -exec sh -c \"rm \\\"\$1\\\"\" _ x \"\$2\" \\;' _ CHARTER.md other.txt")"
expect_block "sh -c find nested sh -c placeholder positional rm charter" "$(bash_json "$charter_repo" "sh -c 'find . -exec sh -c \"rm \\\"\$1\\\"\" _ {} \\;' _ CHARTER.md")"
expect_block "sh -c find single-quoted script word enclosing positional rm charter" "$(bash_json "$charter_repo" "sh -c 'find . -exec sh -c '\\''rm \"\$1\"'\\'' _ \"\$2\" \\;' _ other CHARTER.md")"
expect_block "sh -c positional bound charter variable rm charter" "$(bash_json "$charter_repo" 'f=CHARTER.md; sh -c '\''rm "$1"'\'' _ "$f"')"
expect_block "sh -c all positional bound charter variable rm charter" "$(bash_json "$charter_repo" 'f=CHARTER.md; sh -c '\''rm "$@"'\'' _ "$f"')"
expect_block "find -exec sh -c positional bound charter variable rm charter" "$(bash_json "$charter_repo" 'f=CHARTER.md; find . -exec sh -c '\''rm "$1"'\'' _ "$f" \;')"
expect_block "find -exec sh -c positional dot-slash placeholder rm charter" "$(bash_json "$charter_repo" 'find . -name CHARTER.md -exec sh -c '\''rm "$1"'\'' _ ./{} \;')"
expect_block "find -exec xargs sh -c positional dot-slash placeholder rm charter" "$(bash_json "$charter_repo" 'find . -name CHARTER.md -exec xargs sh -c '\''rm "$1"'\'' _ ./{} \;')"

# Unquoted command, arithmetic, and process substitutions and backtick
# substitutions stay attached to their simple command instead of splitting it.
expect_block "cp dollar-paren expansion before charter" "$(bash_json "$charter_repo" 'cp $(cat a) CHARTER.md')"
expect_block "mv dollar-paren expansion before charter" "$(bash_json "$charter_repo" 'mv $(ls) CHARTER.md')"
expect_block "tee dollar-paren expansion before charter" "$(bash_json "$charter_repo" 'tee $(cat a) CHARTER.md')"
expect_block "cp dollar-paren path prefix before charter" "$(bash_json "$charter_repo" 'cp $(pwd)/src CHARTER.md')"
expect_block "truncate arithmetic expansion before charter" "$(bash_json "$charter_repo" 'truncate -s $((0)) CHARTER.md')"
expect_block "tee process substitution before charter" "$(bash_json "$charter_repo" 'tee >(cat) CHARTER.md')"
expect_block "cp process substitution before charter" "$(bash_json "$charter_repo" 'cp <(cat a) CHARTER.md')"
expect_block "rm backtick substitution before charter" "$(bash_json "$charter_repo" 'rm `cat a` CHARTER.md')"
expect_pass "cat dollar-paren read charter passes" "$(bash_json "$charter_repo" 'cat $(echo CHARTER.md)')"
expect_block "rm dollar-paren echo charter" "$(bash_json "$charter_repo" 'rm "$(echo CHARTER.md)"')"
expect_block "mv dollar-paren echo charter" "$(bash_json "$charter_repo" 'mv "$(echo CHARTER.md)" x')"
expect_block "tee dollar-paren echo charter" "$(bash_json "$charter_repo" 'tee "$(echo CHARTER.md)" <<< x')"
expect_block "cp dollar-paren echo charter" "$(bash_json "$charter_repo" 'cp x "$(echo CHARTER.md)"')"
expect_block "sed -i dollar-paren echo charter" "$(bash_json "$charter_repo" "sed -i s/a/b/ \"\$(echo CHARTER.md)\"")"
expect_block "rm backtick echo charter" "$(bash_json "$charter_repo" 'rm `echo CHARTER.md`')"
expect_block "redirect dollar-paren echo charter" "$(bash_json "$charter_repo" 'echo x > "$(echo CHARTER.md)"')"
expect_pass "rm dollar-paren cat charter passes" "$(bash_json "$charter_repo" 'rm "$(cat CHARTER.md)"')"
expect_pass "cp dollar-paren cat charter passes" "$(bash_json "$charter_repo" 'cp "$(cat CHARTER.md)" out')"
expect_pass "mv dollar-paren head charter passes" "$(bash_json "$charter_repo" 'mv "$(head -1 CHARTER.md)" dest')"
expect_pass "rm dollar-paren grep charter passes" "$(bash_json "$charter_repo" 'rm "$(grep -m1 path CHARTER.md)"')"
expect_pass "rm backtick cat charter passes" "$(bash_json "$charter_repo" 'rm `cat CHARTER.md`')"
expect_pass "redirect dollar-paren cat charter passes" "$(bash_json "$charter_repo" 'echo x > "$(cat CHARTER.md)"')"
expect_block "rm dollar-paren ls charter" "$(bash_json "$charter_repo" 'rm "$(ls CHARTER.md)"')"
expect_block "rm dollar-paren find charter" "$(bash_json "$charter_repo" 'rm "$(find . -name CHARTER.md)"')"
expect_block "rm dollar-paren realpath charter" "$(bash_json "$charter_repo" 'rm "$(realpath CHARTER.md)"')"
expect_block "rm dollar-paren readlink charter" "$(bash_json "$charter_repo" 'rm "$(readlink -f CHARTER.md)"')"
expect_block "cp dollar-paren ls charter" "$(bash_json "$charter_repo" 'cp "$(ls CHARTER.md)" /tmp/out')"
expect_block "redirect dollar-paren ls charter" "$(bash_json "$charter_repo" 'echo x > "$(ls CHARTER.md)"')"
expect_block "sed -i dollar-paren ls charter" "$(bash_json "$charter_repo" 'sed -i s/a/b/ "$(ls CHARTER.md)"')"
expect_block "rm dollar-paren basename charter" "$(bash_json "$charter_repo" 'rm "$(basename /tmp/CHARTER.md)"')"
expect_block "rm dollar-paren basename no suffix charter" "$(bash_json "$charter_repo" 'rm "$(basename CHARTER.md)"')"
expect_pass "rm dollar-paren basename stripped suffix passes" "$(bash_json "$charter_repo" 'rm "$(basename CHARTER.md .md)"')"
expect_pass "rm dollar-paren dirname charter passes" "$(bash_json "$charter_repo" 'rm "$(dirname CHARTER.md)"')"
expect_pass "rm dollar-paren git show charter passes" "$(bash_json "$charter_repo" 'rm "$(git show CHARTER.md)"')"
expect_pass "rm dollar-paren git log charter passes" "$(bash_json "$charter_repo" 'rm "$(git log -- CHARTER.md)"')"
expect_pass "rm dollar-paren stat charter passes" "$(bash_json "$charter_repo" 'rm "$(stat CHARTER.md)"')"
expect_pass "rm dollar-paren file charter passes" "$(bash_json "$charter_repo" 'rm "$(file CHARTER.md)"')"
expect_pass "rm dollar-paren python3 charter passes" "$(bash_json "$charter_repo" 'rm "$(python3 -c "print(1)" CHARTER.md)"')"
expect_block "rm dollar-paren printf charter" "$(bash_json "$charter_repo" 'rm "$(printf %s CHARTER.md)"')"
expect_block "rm dollar-paren printf newline escape charter" "$(bash_json "$charter_repo" "rm \"\$(printf '%s\\n' CHARTER.md)\"")"
expect_block "cp dollar-paren printf newline escape charter" "$(bash_json "$charter_repo" "cp x \"\$(printf '%s\\n' CHARTER.md)\"")"
expect_block "redirect dollar-paren printf newline escape charter" "$(bash_json "$charter_repo" "echo x > \"\$(printf '%s\\n' CHARTER.md)\"")"
expect_block "rm dollar-paren basename long path charter" "$(bash_json "$charter_repo" 'rm "$(basename /tmp/CHARTER.md)"')"
expect_block "rm dollar-paren git ls-files charter" "$(bash_json "$charter_repo" 'rm "$(git ls-files CHARTER.md)"')"
expect_block "rm dollar-paren stat name format N charter" "$(bash_json "$charter_repo" 'rm "$(stat -f %N CHARTER.md)"')"
expect_block "rm dollar-paren stat name format n charter" "$(bash_json "$charter_repo" 'rm "$(stat -c %n CHARTER.md)"')"
expect_block "rm dollar-paren grep -l charter" "$(bash_json "$charter_repo" 'rm "$(grep -l Fixture CHARTER.md)"')"
expect_block "rm dollar-paren grep -L charter" "$(bash_json "$charter_repo" 'rm "$(grep -L Fixture CHARTER.md)"')"
expect_block "rm dollar-paren basename -s nonmatching suffix charter" "$(bash_json "$charter_repo" 'rm "$(basename -s .txt CHARTER.md)"')"
expect_block "rm dollar-paren basename --suffix nonmatching charter" "$(bash_json "$charter_repo" 'rm "$(basename --suffix=.txt CHARTER.md)"')"
expect_pass "rm dollar-paren basename -s matching suffix passes" "$(bash_json "$charter_repo" 'rm "$(basename -s .md CHARTER.md)"')"
expect_pass "rm dollar-paren git ls-files other passes" "$(bash_json "$charter_repo" 'rm "$(git ls-files other.txt)"')"
expect_pass "rm dollar-paren grep -l other passes" "$(bash_json "$charter_repo" 'rm "$(grep -l Fixture other.txt)"')"
expect_block "rm dollar-paren echo charter prefix" "$(bash_json "$charter_repo" 'rm ./$(echo CHARTER.md)')"
expect_block "rm backtick echo charter prefix" "$(bash_json "$charter_repo" 'rm ./`echo CHARTER.md`')"
expect_block "rm dollar-paren dirname suffix charter" "$(bash_json "$charter_repo" 'rm $(dirname CHARTER.md)/CHARTER.md')"
expect_block "redirect dollar-paren echo charter prefix" "$(bash_json "$charter_repo" 'echo x > ./$(echo CHARTER.md)')"
expect_pass "rm dollar-paren echo charter suffix passes" "$(bash_json "$charter_repo" 'rm "$(echo CHARTER.md).bak"')"
expect_block "sh -c positional dollar-paren echo charter" "$(bash_json "$charter_repo" "sh -c 'rm \"\$1\"' _ \"\$(echo CHARTER.md)\"")"
expect_block "find -exec dollar-paren echo charter" "$(bash_json "$charter_repo" 'find . -exec rm $(echo CHARTER.md) \;')"
expect_block "xargs dollar-paren echo charter" "$(bash_json "$charter_repo" 'xargs rm "$(echo CHARTER.md)"')"
expect_block "redirect charter variable" "$(bash_json "$charter_repo" 'f=CHARTER.md; echo x > "$f"')"
expect_block "sh -c redirect charter variable" "$(bash_json "$charter_repo" "sh -c 'f=CHARTER.md; echo x > \"\$f\"'")"
expect_block "for redirect charter variable" "$(bash_json "$charter_repo" 'for f in CHARTER.md; do echo x > "$f"; done')"
expect_block "find placeholder redirect charter variable" "$(bash_json "$charter_repo" "find . -name CHARTER.md -exec sh -c 'f={}; echo x > \"\$f\"' \\;")"

# pwd resolves to the scan's working directory and the other path-printing
# commands resolve their long-option forms, so a substitution target composes
# to the charter path.
expect_block "rm dollar-paren pwd charter" "$(bash_json "$charter_repo" 'rm "$(pwd)/CHARTER.md"')"
expect_block "redirect dollar-paren pwd charter" "$(bash_json "$charter_repo" 'echo x > "$(pwd)/CHARTER.md"')"
expect_block "find delete dollar-paren pwd charter" "$(bash_json "$charter_repo" 'find . -path "$(pwd)/CHARTER.md" -delete')"
expect_block "rm dollar-paren pwd -P charter" "$(bash_json "$charter_repo" 'rm "$(pwd -P)/CHARTER.md"')"
expect_block "rm dollar-paren pwd -L charter" "$(bash_json "$charter_repo" 'rm "$(pwd -L)/CHARTER.md"')"
expect_block "rm backtick pwd charter" "$(bash_json "$charter_repo" 'rm "`pwd`/CHARTER.md"')"
expect_pass "cat dollar-paren pwd charter passes" "$(bash_json "$charter_repo" 'cat "$(pwd)/CHARTER.md"')"
expect_block "rm dollar-paren stat --printf charter" "$(bash_json "$charter_repo" 'rm "$(stat --printf=%n CHARTER.md)"')"
expect_block "rm dollar-paren grep --regexp charter" "$(bash_json "$charter_repo" 'rm "$(grep --regexp=x -l CHARTER.md)"')"
expect_block "rm dollar-paren grep --file charter" "$(bash_json "$charter_repo" 'rm "$(grep --file=patterns -l CHARTER.md)"')"

# A charter variable bound in an enclosing scan stays visible to nested scans
# (eval, sh -c, and command substitution).
expect_block "enclosing charter variable eval rm charter" \
  "$(bash_json "$charter_repo" 'f=CHARTER.md; eval "rm $f"')"
expect_block "enclosing charter variable sh -c rm charter" \
  "$(bash_json "$charter_repo" 'f=CHARTER.md; sh -c "rm $f"')"
expect_block "exported charter variable sh -c rm charter" \
  "$(bash_json "$charter_repo" 'export f=CHARTER.md; sh -c '"'"'rm "$f"'"'"'')"
expect_block "enclosing charter variable command substitution rm charter" \
  "$(bash_json "$charter_repo" 'f=CHARTER.md; echo "$(rm "$f")"')"
expect_pass "leading charter assignment scoped to its command passes" \
  "$(bash_json "$charter_repo" 'f=CHARTER.md true; rm "$f"')"

# Assignment and for-header bindings whose value is a path-printing
# substitution bind the charter too.
expect_block "assignment dollar-paren echo charter variable rm charter" \
  "$(bash_json "$charter_repo" 'f=$(echo CHARTER.md); rm "$f"')"
expect_block "assignment backtick echo charter variable rm charter" \
  "$(bash_json "$charter_repo" 'f=`echo CHARTER.md`; rm "$f"')"
expect_block "for dollar-paren echo charter variable rm charter" \
  "$(bash_json "$charter_repo" 'for f in $(echo CHARTER.md); do rm "$f"; done')"
expect_block "assignment dollar-paren echo charter variable sh -c rm charter" \
  "$(bash_json "$charter_repo" "f=\$(echo CHARTER.md); sh -c 'rm \"\$f\"'")"

# A multi-value for-loop header and a multi-word variable value resolve the
# command word the shell runs, so each listed value and each split field
# reaches the mutator set.
expect_block "multi-value for header command word rm charter" \
  "$(bash_json "$charter_repo" 'for X in rm rm; do $X CHARTER.md; done')"
expect_block "multi-word single-quoted variable command word rm charter" \
  "$(bash_json "$charter_repo" "X='rm -f'; \$X CHARTER.md")"
expect_block "multi-word double-quoted variable command word rm charter" \
  "$(bash_json "$charter_repo" 'X="rm -f"; $X CHARTER.md')"
expect_block "multi-value for header mutator after non-mutator" \
  "$(bash_json "$charter_repo" 'for X in echo rm; do $X CHARTER.md; done')"
expect_block "multi-value for target rm charter after non-charter value" \
  "$(bash_json "$charter_repo" 'for f in README.md CHARTER.md; do rm "$f"; done')"
expect_block "multi-value for target sed charter after non-charter value" \
  "$(bash_json "$charter_repo" "for f in other.txt CHARTER.md; do sed -i s/a/b/ \"\$f\"; done")"
expect_block "multi-value for target mv charter after non-charter value" \
  "$(bash_json "$charter_repo" 'for f in other.txt CHARTER.md; do mv "$f" /tmp/; done')"
expect_block "assignment-prefixed variable command word rm charter" \
  "$(bash_json "$charter_repo" "X='FOO=1 rm'; \$X CHARTER.md")"
expect_block "env-prefixed variable command word rm charter" \
  "$(bash_json "$charter_repo" "X='env rm'; \$X CHARTER.md")"
expect_block "sudo-prefixed variable command word rm charter" \
  "$(bash_json "$charter_repo" "X='sudo rm'; \$X CHARTER.md")"
expect_pass "quoted variable command word with space passes" \
  "$(bash_json "$charter_repo" 'X="rm -f"; "$X" CHARTER.md')"
expect_block "wrapper-only env variable command word rm charter" \
  "$(bash_json "$charter_repo" "X='env'; \$X rm CHARTER.md")"
expect_block "wrapper-only command variable command word rm charter" \
  "$(bash_json "$charter_repo" "X='command'; \$X rm CHARTER.md")"
expect_block "wrapper-only nohup variable command word rm charter" \
  "$(bash_json "$charter_repo" "X='nohup'; \$X rm CHARTER.md")"
expect_block "quoted wrapper-only env variable command word rm charter" \
  "$(bash_json "$charter_repo" "X='env'; \"\$X\" rm CHARTER.md")"
expect_block "for header wrapper-only env command word rm charter" \
  "$(bash_json "$charter_repo" 'for X in env; do $X rm CHARTER.md; done')"
expect_block "multi-value for header wrapper-only env command word rm charter" \
  "$(bash_json "$charter_repo" 'for X in echo env; do $X rm CHARTER.md; done')"
expect_block "variable command word carrying env -S rm charter" \
  "$(bash_json "$charter_repo" "X='env -S rm CHARTER.md'; \$X")"
expect_block "variable command word carrying rm and target charter" \
  "$(bash_json "$charter_repo" "X='rm CHARTER.md'; \$X")"
expect_block "variable command word carrying rm -f and target charter" \
  "$(bash_json "$charter_repo" "X='rm -f CHARTER.md'; \$X")"
expect_block "variable command word carrying cp and target charter" \
  "$(bash_json "$charter_repo" "X='cp CHARTER.md /tmp/x'; \$X")"
expect_block "variable command word carrying sed -i and target charter" \
  "$(bash_json "$charter_repo" "X='sed -i s/a/b/ CHARTER.md'; \$X")"
expect_block "variable command word carrying git rm subcommand" \
  "$(bash_json "$charter_repo" "X='git rm'; \$X CHARTER.md")"
expect_block "variable command word carrying sh -c option" \
  "$(bash_json "$charter_repo" "X='sh -c'; \$X 'rm CHARTER.md'")"
expect_block "scoped prefix assignment preserves for-loop values" \
  "$(bash_json "$charter_repo" 'for X in echo rm; do X=foo true; $X CHARTER.md; done')"
expect_block "leading prefix assignment keeps outer command binding" \
  "$(bash_json "$charter_repo" 'X=rm; X=foo $X CHARTER.md')"
expect_block "loop prefix assignment keeps outer command binding" \
  "$(bash_json "$charter_repo" 'for X in echo rm; do X=foo $X CHARTER.md; done')"
expect_pass "variable command word read-only passes" \
  "$(bash_json "$charter_repo" "X='cat'; \$X CHARTER.md")"
expect_block "subshell reassignment preserves outer command binding" \
  "$(bash_json "$charter_repo" 'X=rm; (X=cat; true); $X CHARTER.md')"
expect_pass "subshell assignment does not leak to parent" \
  "$(bash_json "$charter_repo" '(X=rm); $X CHARTER.md')"
expect_pass "single-quoted variable value is not re-expanded" \
  "$(bash_json "$charter_repo" "X=rm; Y='\$X CHARTER.md'; \$Y")"
expect_pass "single-quoted command substitution value is literal" \
  "$(bash_json "$charter_repo" "X='rm \$(echo CHARTER.md)'; \$X")"
expect_pass "single-quoted variable reference is not re-expanded" \
  "$(bash_json "$charter_repo" "X='\$Y'; Y=rm; \$X CHARTER.md")"

# A nested sh -c keeps the enclosing positional owner unless its script word is
# single-quoted.
expect_block "nested sh -c derived positional rm charter" \
  "$(bash_json "$charter_repo" "sh -c 'f=\"\$1\"; sh -c \"rm \\\"\$f\\\"\"' _ CHARTER.md")"
expect_block "nested sh -c derived positional redirect charter" \
  "$(bash_json "$charter_repo" "sh -c 'f=\"\$1\"; sh -c \"echo x > \\\"\$f\\\"\"' _ CHARTER.md")"
expect_pass "nested sh -c derived positional rm other passes" \
  "$(bash_json "$charter_repo" "sh -c 'f=\"\$1\"; sh -c \"rm \\\"\$f\\\"\"' _ other.txt")"
expect_pass "nested sh -c single-quoted script word rm passes" \
  "$(bash_json "$charter_repo" "sh -c 'f=\"\$1\"; sh -c '\\''rm \"\$f\"'\\''' _ CHARTER.md")"

# An unquoted heredoc delimiter expands command and backtick substitutions in
# the body, while a quoted delimiter and plain body text do not.
expect_block "unquoted heredoc dollar-paren rm charter" \
  "$(bash_json "$charter_repo" "cat <<EOF
\$(rm CHARTER.md)
EOF")"
expect_block "unquoted heredoc backtick rm charter" \
  "$(bash_json "$charter_repo" "cat <<EOF
\`rm CHARTER.md\`
EOF")"
expect_pass "quoted heredoc dollar-paren rm charter passes" \
  "$(bash_json "$charter_repo" "cat <<'EOF'
\$(rm CHARTER.md)
EOF")"
expect_pass "unquoted heredoc plain rm charter passes" \
  "$(bash_json "$charter_repo" "cat <<EOF
rm CHARTER.md
EOF")"
expect_block "unquoted heredoc bound variable rm charter" \
  "$(bash_json "$charter_repo" "f=CHARTER.md; cat <<EOF
\$(rm \$f)
EOF")"
expect_block "unquoted heredoc second substitution bound variable rm charter" \
  "$(bash_json "$charter_repo" "f=CHARTER.md; cat <<EOF
\$(true)
\$(rm \$f)
EOF")"
expect_block "unquoted heredoc positional rm charter" \
  "$(bash_json "$charter_repo" "sh -c 'f=\"\$1\"; cat <<EOF
\$(rm \$f)
EOF' _ CHARTER.md")"

# A single-quoted word is literal: substitutions and charter variables inside
# it do not resolve, while a literal single-quoted CHARTER.md still blocks.
expect_pass "rm single-quoted dollar-paren echo charter passes" \
  "$(bash_json "$charter_repo" "rm '\$(echo CHARTER.md)'")"
expect_pass "rm single-quoted backtick echo charter passes" \
  "$(bash_json "$charter_repo" "rm '\`echo CHARTER.md\`'")"
expect_pass "mv single-quoted dollar-paren echo charter passes" \
  "$(bash_json "$charter_repo" "mv notes.txt '\$(echo CHARTER.md)'")"
expect_pass "rm single-quoted charter variable passes" \
  "$(bash_json "$charter_repo" "f=CHARTER.md; rm '\$f'")"
expect_pass "redirect single-quoted dollar-paren target passes" \
  "$(bash_json "$charter_repo" "echo x > '\$(echo CHARTER.md)'")"
expect_block "rm single-quoted literal charter" \
  "$(bash_json "$charter_repo" "rm 'CHARTER.md'")"

# xargs -I placeholder substitution reaches inner commands and nested clauses.
expect_block "xargs placeholder sh -c rm charter" "$(bash_json "$charter_repo" "echo CHARTER.md | xargs -I{} sh -c 'rm {}'")"
expect_block "xargs placeholder bash -c quoted rm charter" "$(bash_json "$charter_repo" "echo CHARTER.md | xargs -I{} bash -c 'rm \"{}\"'")"
expect_block "xargs placeholder eval rm charter" "$(bash_json "$charter_repo" "echo CHARTER.md | xargs -I{} eval 'rm {}'")"
expect_block "xargs placeholder env -S rm charter" "$(bash_json "$charter_repo" "echo CHARTER.md | xargs -I{} env -S 'rm {}'")"
expect_block "xargs placeholder find -exec rm charter" "$(bash_json "$charter_repo" 'echo CHARTER.md | xargs -I{} find . -name {} -exec rm {} \;')"
expect_pass "xargs placeholder sh -c cat charter passes" "$(bash_json "$charter_repo" "echo CHARTER.md | xargs -I{} sh -c 'cat {}'")"
expect_pass "xargs placeholder find -exec rm other passes" "$(bash_json "$charter_repo" 'echo CHARTER.md | xargs -I{} find . -name {} -exec rm other.txt \;')"

# find -exec clauses carrying xargs route through the find/xargs reach rules.
expect_block "find -exec xargs rm charter" "$(bash_json "$charter_repo" 'find . -name CHARTER.md -exec xargs rm \;')"
expect_block "find -exec xargs sh -c placeholder rm charter" "$(bash_json "$charter_repo" "find . -name CHARTER.md -exec xargs sh -c 'rm {}' \\;")"
expect_pass "find -exec xargs cat charter passes" "$(bash_json "$charter_repo" 'find . -name CHARTER.md -exec xargs cat \;')"

# git global options with separate operands before the subcommand.
expect_block "rm dollar-paren git -C ls-files charter" "$(bash_json "$charter_repo" 'rm "$(git -C . ls-files CHARTER.md)"')"
expect_block "rm dollar-paren git -c ls-files charter" "$(bash_json "$charter_repo" 'rm "$(git -c core.x=y ls-files CHARTER.md)"')"
expect_block "rm dollar-paren git --git-dir ls-files charter" "$(bash_json "$charter_repo" 'rm "$(git --git-dir .git ls-files CHARTER.md)"')"
expect_block "sed -i dollar-paren git -C ls-files charter" "$(bash_json "$charter_repo" "sed -i s/a/b/ \"\$(git -C . ls-files CHARTER.md)\"")"

# --- Stdin-fed shells, wrapper operands, and find/xargs target emission -----
# A shell script fed on stdin through a here-doc, here-string, or pipeline
# feeder, wrapper operands that take values, and find/xargs placeholder
# targets that reach the charter must still block.
expect_block "sh stdin here-doc rm charter" "$(bash_json "$charter_repo" "sh <<'EOF'
rm CHARTER.md
EOF")"
expect_block "bash stdin here-string rm charter" "$(bash_json "$charter_repo" "bash <<< 'rm CHARTER.md'")"
expect_block "echo feeder to sh rm charter" "$(bash_json "$charter_repo" "echo 'rm CHARTER.md' | sh")"
expect_block "echo -e feeder to sh rm charter" "$(bash_json "$charter_repo" "echo -e 'rm CHARTER.md' | sh")"
expect_block "echo -n feeder to sh rm charter" "$(bash_json "$charter_repo" "echo -n 'rm CHARTER.md' | sh")"
expect_block "printf feeder to sh rm charter" "$(bash_json "$charter_repo" "printf 'rm %s\\n' CHARTER.md | sh")"
expect_pass "printf -v feeder to sh emits nothing" "$(bash_json "$charter_repo" "printf -v x 'rm %s\\n' CHARTER.md | sh")"
expect_block "cat here-string pipe sh rm charter" "$(bash_json "$charter_repo" "cat <<< 'rm CHARTER.md' | sh")"
expect_block "env -P operand rm charter" "$(bash_json "$charter_repo" 'env -P /usr/bin rm CHARTER.md')"
expect_block "env -a operand rm charter" "$(bash_json "$charter_repo" 'env -a foo rm CHARTER.md')"
expect_block "env --argv0 operand rm charter" "$(bash_json "$charter_repo" 'env --argv0 foo rm CHARTER.md')"
expect_block "xargs --process-slot-var operand rm charter" "$(bash_json "$charter_repo" 'xargs --process-slot-var FOO rm CHARTER.md')"
expect_block "xargs -I exact charter target" "$(bash_json "$charter_repo" 'echo CHARTER.md | xargs -I{} rm {}')"
expect_block "xargs here-string rm charter" "$(bash_json "$charter_repo" 'xargs rm <<< CHARTER.md')"
expect_pass "xargs here-string non-charter passes" "$(bash_json "$charter_repo" 'xargs rm <<< CHARTER.md.bak')"
expect_block "xargs here-doc rm charter" "$(bash_json "$charter_repo" "xargs rm <<'EOF'
CHARTER.md
EOF")"
expect_block "find -exec sh -c rm placeholder other" "$(bash_json "$charter_repo" "find . -name CHARTER.md -exec sh -c 'rm {} other' \\;")"
expect_pass "find -exec rm non-matching name passes" "$(bash_json "$charter_repo" "find . -name '*.txt' -exec rm {} \\;")"
expect_pass "find -exec mv non-matching name passes" "$(bash_json "$charter_repo" "find . -name '*.log' -exec mv {} /tmp/ \\;")"
expect_pass "find -exec tee non-matching name passes" "$(bash_json "$charter_repo" "find . -name '*.txt' -exec tee {} \\;")"
expect_pass "find -exec rm non-matching path passes" "$(bash_json "$charter_repo" "find . -path './other/*' -exec rm {} \\;")"
expect_block "find -exec rm placeholder without charter name" "$(bash_json "$charter_repo" "find . -type f -exec rm {} \\;")"
expect_block "find -iname charter placeholder" "$(bash_json "$charter_repo" "find . -iname 'charter.md' -exec rm {} \\;")"
expect_block "find -iname charter delete" "$(bash_json "$charter_repo" "find . -iname 'charter.md' -delete")"
expect_block "find type f delete" "$(bash_json "$charter_repo" "find . -type f -delete")"
expect_block "find delete" "$(bash_json "$charter_repo" "find . -delete")"
expect_pass "find delete unrelated subdir passes" "$(bash_json "$charter_repo" 'find .task_auto_check/foo -mindepth 1 -delete')"
expect_pass "find exec unrelated subdir passes" "$(bash_json "$charter_repo" 'find .task_auto_check/foo -mindepth 1 -maxdepth 1 -exec rm -rf {} +')"
expect_pass "find delete unrelated subdir chained passes" "$(bash_json "$charter_repo" 'find .task_auto_check/foo -mindepth 1 -delete && ls -la')"
expect_pass "find delete unrelated subdir trailing slash passes" "$(bash_json "$charter_repo" 'find .task_auto_check/foo/ -mindepth 1 -delete')"
# A symlink to the repo root lets find reach CHARTER.md through the symlink:
# a trailing-slash operand or a `..` after a symlink forces symlink resolution,
# and -L/-H follow symlinks.
ln -s . "${charter_repo}/link_to_root"
mkdir -p "${charter_repo}/sub_link"
ln -s .. "${charter_repo}/sub_link/up"
expect_block "find delete trailing-slash symlink operand" "$(bash_json "$charter_repo" 'find link_to_root/ -name CHARTER.md -delete')"
expect_block "find delete symlink intermediate link to charter" "$(bash_json "$charter_repo" 'find link_to_root/CHARTER.md -delete')"
expect_block "find delete symlink intermediate dot operand" "$(bash_json "$charter_repo" 'find link_to_root/. -name CHARTER.md -delete')"
expect_block "find delete dotdot through symlink to root" "$(bash_json "$charter_repo" "find 'link_to_root/../charter repo/CHARTER.md' -delete")"
expect_block "find delete dotdot through symlink directory operand" "$(bash_json "$charter_repo" "find 'link_to_root/../charter repo' -name CHARTER.md -delete")"
expect_block "find delete -L over symlink to root" "$(bash_json "$charter_repo" 'find -L sub_link -name CHARTER.md -delete')"
expect_block "find delete -L after path operand" "$(bash_json "$charter_repo" 'find sub_link -L -name CHARTER.md -delete')"
expect_block "find delete -H over symlink to root" "$(bash_json "$charter_repo" 'find -H sub_link -name CHARTER.md -delete')"
expect_block "find delete -H after path operand" "$(bash_json "$charter_repo" 'find sub_link -H -name CHARTER.md -delete')"
expect_block "find delete -follow over symlink to root" "$(bash_json "$charter_repo" 'find sub_link -follow -name CHARTER.md -delete')"
expect_block "find delete charter name" "$(bash_json "$charter_repo" 'find . -name CHARTER.md -delete')"
expect_block "find delete charter operand" "$(bash_json "$charter_repo" 'find CHARTER.md -delete')"
expect_block "find delete lowercase charter operand" "$(bash_json "$charter_repo" 'find charter.md -delete')"
expect_block "find exec explicit charter argument" "$(bash_json "$charter_repo" 'find .task_auto_check/foo -exec rm CHARTER.md \;')"
expect_block "find delete unresolved variable path" "$(bash_json "$charter_repo" 'find $HOME -name CHARTER.md -delete')"
expect_block "find delete tilde path" "$(bash_json "$charter_repo" 'find ~ -name CHARTER.md -delete')"
expect_pass "find delete negated charter name passes" "$(bash_json "$charter_repo" "find . ! -name CHARTER.md -delete")"
expect_pass "find delete -not charter name passes" "$(bash_json "$charter_repo" "find . -not -name CHARTER.md -delete")"
expect_pass "find delete OR charter then non-matching passes" "$(bash_json "$charter_repo" "find . -name CHARTER.md -o -name '*.txt' -delete")"
expect_block "find delete OR non-matching then charter blocks" "$(bash_json "$charter_repo" "find . -name '*.txt' -o -name CHARTER.md -delete")"
expect_block "find -exec absolute path charter" "$(bash_json "$charter_repo" "find '$charter_repo' -path '$charter_repo/CHARTER.md' -exec rm {} \\;")"
expect_block "find -exec rm OR alternative charter" "$(bash_json "$charter_repo" "find . -name '*.txt' -o -name 'CHARTER.md' -exec rm {} \\;")"
expect_block "find -exec parenthesized OR alternative charter" "$(bash_json "$charter_repo" "find . \\( -name '*.txt' -o -name 'CHARTER.md' \\) -exec rm {} \\;")"
expect_block "find -exec OR path alternative charter" "$(bash_json "$charter_repo" "find . -name '*.txt' -o -path './CHARTER.md' -exec rm {} \\;")"
expect_pass "find -exec OR both non-matching passes" "$(bash_json "$charter_repo" "find . -name '*.txt' -o -name '*.log' -exec rm {} \\;")"
expect_pass "find -exec parenthesized non-matching passes" "$(bash_json "$charter_repo" "find . \\( -name '*.txt' -o -name '*.log' \\) -exec rm {} \\;")"
expect_pass "find -exec rm reversed OR charter passes" "$(bash_json "$charter_repo" "find . -name 'CHARTER.md' -o -name '*.txt' -exec rm {} \\;")"
expect_pass "find -exec rm negated charter name passes" "$(bash_json "$charter_repo" "find . ! -name 'CHARTER.md' -exec rm {} \\;")"
expect_pass "find -exec sh -c rm placeholder suffix passes" "$(bash_json "$charter_repo" "find . -name CHARTER.md -exec sh -c 'rm {}.bak other' \\;")"
expect_pass "find -exec sh -c cat placeholder redirect passes" "$(bash_json "$charter_repo" "find . -name CHARTER.md -exec sh -c 'cat {} > out.txt' \\;")"
expect_pass "find -exec sh -c echo placeholder redirect passes" "$(bash_json "$charter_repo" "find . -name CHARTER.md -exec sh -c 'echo {} > out.txt' \\;")"
expect_pass "find -exec sh -c echo placeholder then rm other passes" "$(bash_json "$charter_repo" "find . -name CHARTER.md -exec sh -c 'echo {}; rm other.txt' \\;")"
expect_pass "find -exec nested sh -c cat placeholder redirect passes" "$(bash_json "$charter_repo" "find . -name CHARTER.md -exec sh -c 'sh -c \"cat {} > out.txt\"' \\;")"
expect_block "find -exec sh -c assigned placeholder rm charter" "$(bash_json "$charter_repo" "find . -name CHARTER.md -exec sh -c 'f={}; rm \"\$f\"' \\;")"
expect_block "find -exec sh -c exported placeholder rm charter" "$(bash_json "$charter_repo" "find . -name CHARTER.md -exec sh -c 'export f={}; rm \"\$f\"' \\;")"
expect_block "find -exec sh -c for-loop placeholder rm charter" "$(bash_json "$charter_repo" "find . -name CHARTER.md -exec sh -c 'for f in {}; do rm \"\$f\"; done' \\;")"
expect_block "find -exec sh -c chained placeholder rm charter" "$(bash_json "$charter_repo" "find . -name CHARTER.md -exec sh -c 'g={}; f=\"\$g\"; rm \"\$f\"' \\;")"
expect_block "ansi-c quoted rm charter" "$(bash_json "$charter_repo" "rm \$'CHARTER.md'")"
expect_block "ansi-c quoted feeder to sh rm charter" "$(bash_json "$charter_repo" "echo \$'rm CHARTER.md' | sh")"
expect_pass "ansi-c quoted read charter passes" "$(bash_json "$charter_repo" "cat \$'CHARTER.md'")"
expect_block "echo -e tab feeder to sh rm charter" "$(bash_json "$charter_repo" "echo -e 'rm\\tCHARTER.md' | sh")"
expect_pass "echo -E literal feeder passes" "$(bash_json "$charter_repo" "echo -E 'rm\\tCHARTER.md' | sh")"
expect_block "sh process-sub stdin rm charter" "$(bash_json "$charter_repo" "sh < <(echo 'rm CHARTER.md')")"
expect_block "xargs process-sub stdin rm charter" "$(bash_json "$charter_repo" 'xargs rm < <(echo CHARTER.md)')"
expect_block "sh -c dollar-paren echo script rm charter" "$(bash_json "$charter_repo" 'sh -c "$(echo rm CHARTER.md)"')"
expect_block "eval dollar-paren echo script rm charter" "$(bash_json "$charter_repo" 'eval "$(echo rm CHARTER.md)"')"
expect_block "bash here-string dollar-paren echo rm charter" "$(bash_json "$charter_repo" 'bash <<< "$(echo rm CHARTER.md)"')"
expect_block "sh process-sub printf stdin rm charter" "$(bash_json "$charter_repo" "sh < <(printf 'rm %s\\n' CHARTER.md)")"
expect_block "bash here-string dollar-paren printf rm charter" "$(bash_json "$charter_repo" "bash <<< \"\$(printf '%s' 'rm CHARTER.md')\"")"
expect_block "xargs process-sub printf stdin rm charter" "$(bash_json "$charter_repo" "xargs rm < <(printf '%s' CHARTER.md)")"
expect_block "printf newline escape feeder to xargs rm charter" "$(bash_json "$charter_repo" "printf 'CHARTER.md\\n' | xargs rm")"
expect_block "echo -e newline escape feeder to xargs rm charter" "$(bash_json "$charter_repo" "echo -e 'CHARTER.md\\n' | xargs rm")"
expect_block "printf octal escape feeder to xargs rm charter" "$(bash_json "$charter_repo" "printf 'CHARTER.md\\040' | xargs rm")"
expect_block "printf hex escape feeder to xargs rm charter" "$(bash_json "$charter_repo" "printf 'CHARTER.md\\x20' | xargs rm")"
expect_block "printf nul escape feeder to sh rm charter" "$(bash_json "$charter_repo" "printf 'rm CHARTER.md\\0' | sh")"
expect_block "printf nul escape feeder to xargs -0 rm charter" "$(bash_json "$charter_repo" "printf 'CHARTER.md\\000' | xargs -0 rm")"
expect_block "printf %b octal escape feeder to xargs rm charter" "$(bash_json "$charter_repo" "printf '%b' 'CHARTER.md\\040' | xargs rm")"
expect_block "printf %b newline escape feeder to sh rm charter" "$(bash_json "$charter_repo" "printf '%b' 'rm CHARTER.md\\n' | sh")"
expect_block "printf %b nul escape feeder to xargs -0 rm charter" "$(bash_json "$charter_repo" "printf '%b' 'CHARTER.md\\000' | xargs -0 rm")"
expect_block "env echo feeder to xargs rm charter" "$(bash_json "$charter_repo" 'env echo CHARTER.md | xargs rm')"
expect_block "env -S echo feeder to xargs rm charter" "$(bash_json "$charter_repo" 'env -S "echo CHARTER.md" | xargs rm')"
expect_block "env --split-string echo feeder to xargs rm charter" "$(bash_json "$charter_repo" 'env --split-string="echo CHARTER.md" | xargs rm')"
expect_block "env assignment echo feeder to xargs rm charter" "$(bash_json "$charter_repo" 'env FOO=1 echo CHARTER.md | xargs rm')"
expect_block "sudo echo feeder to xargs rm charter" "$(bash_json "$charter_repo" 'sudo echo CHARTER.md | xargs rm')"
expect_block "command echo feeder to xargs rm charter" "$(bash_json "$charter_repo" 'command echo CHARTER.md | xargs rm')"
expect_block "command -p echo feeder to xargs rm charter" "$(bash_json "$charter_repo" 'command -p echo CHARTER.md | xargs rm')"
expect_block "nohup echo feeder to xargs rm charter" "$(bash_json "$charter_repo" 'nohup echo CHARTER.md | xargs rm')"
expect_block "timeout echo feeder to xargs rm charter" "$(bash_json "$charter_repo" 'timeout 5 echo CHARTER.md | xargs rm')"
expect_block "nice echo feeder to xargs rm charter" "$(bash_json "$charter_repo" 'nice echo CHARTER.md | xargs rm')"
expect_block "exec echo feeder to xargs rm charter" "$(bash_json "$charter_repo" 'exec echo CHARTER.md | xargs rm')"
expect_block "busybox echo feeder to xargs rm charter" "$(bash_json "$charter_repo" 'busybox echo CHARTER.md | xargs rm')"
expect_block "sh -c nested dollar-paren echo script rm charter" "$(bash_json "$charter_repo" 'sh -c "$(echo $(echo rm) CHARTER.md)"')"
expect_block "eval nested dollar-paren echo script rm charter" "$(bash_json "$charter_repo" 'eval "$(echo $(echo rm) CHARTER.md)"')"
expect_block "bash here-string nested dollar-paren echo rm charter" "$(bash_json "$charter_repo" 'bash <<< "$(echo $(echo rm) CHARTER.md)"')"
expect_block "sh process-sub nested dollar-paren echo script rm charter" "$(bash_json "$charter_repo" 'sh < <(echo $(echo rm CHARTER.md))')"
expect_block "xargs process-sub nested dollar-paren echo charter" "$(bash_json "$charter_repo" 'xargs rm < <(echo $(echo CHARTER.md))')"
expect_block "sh process-sub variable-bound charter rm charter" "$(bash_json "$charter_repo" 'f=CHARTER.md; sh < <(echo "rm $f")')"
expect_block "sh -c dollar-paren echo ansi-c script rm charter" "$(bash_json "$charter_repo" "sh -c \"\$(echo \$'rm CHARTER.md')\"")"

# A shell variable bound to a CHARTER.md path resolves through a pipeline
# feeder, a stdin here-doc or here-string, and the xargs feeder tokens, while
# a quoted feeder that suppresses shell expansion still passes.
expect_block "echo variable-bound feeder to sh rm charter" "$(bash_json "$charter_repo" 'f=CHARTER.md; echo "rm $f" | sh')"
expect_block "printf variable-bound feeder to sh rm charter" "$(bash_json "$charter_repo" "f=CHARTER.md; printf 'rm %s\\n' \"\$f\" | sh")"
expect_block "braced variable-bound feeder to sh rm charter" "$(bash_json "$charter_repo" 'f=CHARTER.md; echo "rm ${f}" | sh')"
expect_block "sh here-doc variable-bound charter rm charter" "$(bash_json "$charter_repo" 'f=CHARTER.md; sh <<EOF
rm $f
EOF')"
expect_block "bash here-string variable-bound charter rm charter" "$(bash_json "$charter_repo" 'f=CHARTER.md; bash <<< "rm $f"')"
expect_block "echo variable-bound feeder to xargs rm charter" "$(bash_json "$charter_repo" 'f=CHARTER.md; echo "$f" | xargs rm')"
expect_block "printf variable-bound feeder to xargs rm charter" "$(bash_json "$charter_repo" "f=CHARTER.md; printf '%s\\n' \"\$f\" | xargs rm")"
expect_block "ls variable-bound feeder to xargs rm charter" "$(bash_json "$charter_repo" 'f=CHARTER.md; ls "$f" | xargs rm')"
expect_block "xargs here-string variable-bound charter rm charter" "$(bash_json "$charter_repo" 'f=CHARTER.md; xargs rm <<< "$f"')"
expect_block "xargs here-doc variable-bound charter rm charter" "$(bash_json "$charter_repo" 'f=CHARTER.md; xargs rm <<EOF
$f
EOF')"
expect_pass "echo single-quoted variable feeder to sh passes" "$(bash_json "$charter_repo" "f=CHARTER.md; echo 'rm \$f' | sh")"
expect_pass "sh quoted here-doc variable-bound passes" "$(bash_json "$charter_repo" "f=CHARTER.md; sh <<'EOF'
rm \$f
EOF")"
expect_pass "bash single-quoted variable here-string passes" "$(bash_json "$charter_repo" "f=CHARTER.md; bash <<< 'rm \$f'")"
expect_pass "echo single-quoted variable feeder to xargs passes" "$(bash_json "$charter_repo" "f=CHARTER.md; echo '\$f' | xargs rm")"
expect_pass "xargs single-quoted here-string variable passes" "$(bash_json "$charter_repo" "f=CHARTER.md; xargs rm <<< '\$f'")"

# An escaped dollar stays a literal dollar through the lexer, so a variable
# bound to a CHARTER.md path is not resolved through it in a double-quoted or
# unquoted feeder word, a here-string, an unquoted here-doc, or an xargs feeder.
expect_pass "echo double-quoted escaped dollar feeder to sh passes" "$(bash_json "$charter_repo" 'f=CHARTER.md; echo "rm \$f" | sh')"
expect_pass "echo unquoted escaped dollar feeder to sh passes" "$(bash_json "$charter_repo" 'f=CHARTER.md; echo rm \$f | sh')"
expect_pass "bash double-quoted escaped dollar here-string passes" "$(bash_json "$charter_repo" 'f=CHARTER.md; bash <<< "rm \$f"')"
expect_pass "sh unquoted here-doc escaped dollar passes" "$(bash_json "$charter_repo" 'f=CHARTER.md; sh <<EOF
rm \$f
EOF')"
expect_pass "echo escaped dollar feeder to xargs rm passes" "$(bash_json "$charter_repo" 'f=CHARTER.md; echo "\$f" | xargs rm')"
expect_pass "xargs escaped dollar here-string passes" "$(bash_json "$charter_repo" 'f=CHARTER.md; xargs rm <<< "\$f"')"
expect_pass "xargs unquoted here-doc escaped dollar passes" "$(bash_json "$charter_repo" 'f=CHARTER.md; xargs rm <<EOF
\$f
EOF')"

# A shell-removed backslash from \\ leaves a literal backslash, so a live
# variable bound to a CHARTER.md path after it still resolves, and the
# shell-removed backslash in an emitted target is normalized.
expect_block "sh -c literal backslash variable-bound rm charter" "$(bash_json "$charter_repo" 'f=CHARTER.md; sh -c "rm \\$f"')"
expect_block "bash here-string literal backslash variable-bound rm charter" "$(bash_json "$charter_repo" 'f=CHARTER.md; bash <<< "rm \\$f"')"
expect_block "echo literal backslash variable-bound feeder to sh rm charter" "$(bash_json "$charter_repo" 'f=CHARTER.md; echo "rm \\$f" | sh')"
expect_block "sh unquoted here-doc literal backslash variable-bound rm charter" "$(bash_json "$charter_repo" 'f=CHARTER.md; sh <<EOF
rm \\$f
EOF')"
expect_block "sh unquoted here-doc double-backslash charter rm charter" "$(bash_json "$charter_repo" 'sh <<EOF
rm \\CHARTER.md
EOF')"
expect_block "echo literal backslash variable-bound feeder to xargs rm charter" "$(bash_json "$charter_repo" 'f=CHARTER.md; echo "\\$f" | xargs rm')"
expect_block "xargs here-string literal backslash variable-bound rm charter" "$(bash_json "$charter_repo" 'f=CHARTER.md; xargs rm <<< "\\$f"')"
expect_block "xargs unquoted here-doc literal backslash variable-bound rm charter" "$(bash_json "$charter_repo" 'f=CHARTER.md; xargs rm <<EOF
\\$f
EOF')"

# A printed command substitution resolves in a non-single-quoted feeder word
# and in an unquoted here-doc body before the downstream shell scan.
expect_block "echo double-quoted dollar-paren feeder to sh rm charter" "$(bash_json "$charter_repo" 'echo "$(echo rm) CHARTER.md" | sh')"
expect_block "printf double-quoted dollar-paren feeder to sh rm charter" "$(bash_json "$charter_repo" "printf '%s\\n' \"\$(echo rm) CHARTER.md\" | sh")"
expect_block "echo escaped dollar dollar-paren feeder to sh rm charter" "$(bash_json "$charter_repo" 'echo "\$(echo rm) CHARTER.md" | sh')"
expect_block "sh unquoted here-doc dollar-paren echo rm charter" "$(bash_json "$charter_repo" 'sh <<EOF
$(echo rm) CHARTER.md
EOF')"
expect_block "sh unquoted here-doc dollar-paren echo charter path" "$(bash_json "$charter_repo" 'sh <<EOF
$(echo rm CHARTER.md)
EOF')"
expect_block "echo dollar-paren feeder to xargs rm charter" "$(bash_json "$charter_repo" 'echo "$(echo rm) CHARTER.md" | xargs rm')"

# --- Brace/glob expansions, -c option clusters, and argv-executing wrappers --
# A CHARTER.md path reached through shell brace or glob expansion, a shell
# short-option cluster carrying c, or an argv-executing wrapper must still
# block, while a read-only command through the same form stays allowed.
expect_block "rm brace expansion charter"    "$(bash_json "$charter_repo" 'rm CHARTER.md{,.bak}')"
expect_block "mv brace expansion charter"    "$(bash_json "$charter_repo" 'mv CHARTER.md{,.bak}')"
expect_block "rm glob expansion charter"     "$(bash_json "$charter_repo" 'rm CHARTER.md*')"
expect_block "redirect brace expansion charter" "$(bash_json "$charter_repo" 'echo x > CHARTER.md{,.bak}')"
expect_block "rm brace list charter"         "$(bash_json "$charter_repo" 'rm {CHARTER.md,README.md}')"
expect_block "rm brace list charter md old"  "$(bash_json "$charter_repo" 'rm CHARTER.{md,old}')"
expect_block "rm glob wildcard charter"      "$(bash_json "$charter_repo" 'rm CHARTER.*')"
expect_block "rm glob question charter"      "$(bash_json "$charter_repo" 'rm CHARTER.m?')"
expect_block "rm glob prefix charter"        "$(bash_json "$charter_repo" 'rm *CHARTER.md')"
expect_block "redirect glob prefix charter"  "$(bash_json "$charter_repo" 'echo x > *CHARTER.md')"
expect_block "find delete glob prefix name charter" "$(bash_json "$charter_repo" "find . -name '*CHARTER.md' -delete")"
expect_block "find delete glob dir path charter" "$(bash_json "$charter_repo" "find . -path '*/CHARTER.md' -delete")"
expect_pass "single-quoted charter glob passes" "$(bash_json "$charter_repo" "rm 'CHARTER.md*'")"
expect_pass "glob with required extra suffix passes" "$(bash_json "$charter_repo" 'rm CHARTER.md?.bak')"
expect_block "rm glob expansion hidden charter" "$(bash_json "$charter_repo" 'rm CHART*.md')"
expect_block "rm brace expansion hidden charter" "$(bash_json "$charter_repo" 'rm CHART{ER.md,X}')"
expect_block "rm single-quoted charter"       "$(bash_json "$charter_repo" "rm 'CHART'ER.md")"
expect_block "rm doubled single-quote charter" "$(bash_json "$charter_repo" "rm CHART''ER.md")"
expect_block "rm double-quoted charter"       "$(bash_json "$charter_repo" 'rm "CHART"ER.md')"
expect_block "rm backslash-escaped charter"   "$(bash_json "$charter_repo" 'rm CHART\ER.md')"
expect_block "rm mid-word backslash charter"  "$(bash_json "$charter_repo" 'rm CHA\RTER.md')"
expect_block "rm ANSI-C charter"              "$(bash_json "$charter_repo" "rm CHART\$'\\x45'R.md")"
expect_block "rm ANSI-C hex-escaped charter"  "$(bash_json "$charter_repo" "rm \$'\\x43HARTER.md'")"
expect_block "rm ANSI-C octal-escaped charter" "$(bash_json "$charter_repo" "rm \$'\\103HARTER.md'")"
expect_block "rm ANSI-C unicode-escaped charter" "$(bash_json "$charter_repo" "rm \$'\\u0043HARTER.md'")"
expect_block "rm ANSI-C fully-escaped charter" "$(bash_json "$charter_repo" "rm \$'\\x43\\x48\\x41\\x52\\x54\\x45\\x52.md'")"
expect_block "echo -e hex escape xargs rm charter" "$(bash_json "$charter_repo" "echo -e '\\x43HARTER.md' | xargs rm")"
expect_block "printf hex escape xargs rm charter" "$(bash_json "$charter_repo" "printf '\\x43HARTER.md' | xargs rm")"
expect_block "xargs here-string echo -e hex escape rm charter" "$(bash_json "$charter_repo" "xargs rm <<< \"\$(echo -e '\\x43HARTER.md')\"")"
expect_block "rm backtick printf charter split" "$(bash_json "$charter_repo" 'rm `printf CHART`ER.md')"
expect_block "rm backtick printf charter prefix split" "$(bash_json "$charter_repo" 'rm `printf C`HARTER.md')"
expect_block "rm dollar-paren printf charter split" "$(bash_json "$charter_repo" 'rm $(printf CHART)ER.md')"
expect_block "rm double-quoted dollar-paren printf charter split" "$(bash_json "$charter_repo" 'rm "$(printf CHART)ER.md"')"
expect_block "sh -ce option cluster rm charter" "$(bash_json "$charter_repo" "sh -ce 'rm CHARTER.md'")"
expect_block "bash -ce option cluster rm charter" "$(bash_json "$charter_repo" "bash -ce 'rm CHARTER.md'")"
expect_block "bash -cx option cluster rm charter" "$(bash_json "$charter_repo" "bash -cx 'rm CHARTER.md'")"
expect_block "sh -ec option cluster rm charter" "$(bash_json "$charter_repo" "sh -ec 'rm CHARTER.md'")"
expect_pass "sh -ce read-only script passes" "$(bash_json "$charter_repo" "sh -ce 'echo shell_ok'")"
expect_block "watch wrapper rm charter"      "$(bash_json "$charter_repo" 'watch rm CHARTER.md')"
expect_block "flock wrapper rm charter"      "$(bash_json "$charter_repo" 'flock /tmp/lock rm CHARTER.md')"
expect_block "chroot wrapper rm charter"     "$(bash_json "$charter_repo" 'chroot . rm CHARTER.md')"
expect_block "runuser wrapper rm charter"    "$(bash_json "$charter_repo" 'runuser -u root -- rm CHARTER.md')"
expect_block "runuser attached user= rm charter" "$(bash_json "$charter_repo" 'runuser --user=root rm CHARTER.md')"
expect_block "runuser attached -u rm charter" "$(bash_json "$charter_repo" 'runuser -uroot rm CHARTER.md')"
expect_block "su attached -u rm charter"      "$(bash_json "$charter_repo" 'su -uroot rm CHARTER.md')"
expect_block "flock attached timeout= rm charter" "$(bash_json "$charter_repo" 'flock --timeout=5 /tmp/lock rm CHARTER.md')"
expect_block "chroot attached userspec= rm charter" "$(bash_json "$charter_repo" 'chroot --userspec=root . rm CHARTER.md')"
expect_block "doas wrapper rm charter"       "$(bash_json "$charter_repo" 'doas rm CHARTER.md')"
expect_block "ionice wrapper rm charter"     "$(bash_json "$charter_repo" 'ionice rm CHARTER.md')"
expect_block "taskset wrapper rm charter"    "$(bash_json "$charter_repo" 'taskset -c 0 rm CHARTER.md')"
expect_block "taskset attached cpu-list= rm charter" "$(bash_json "$charter_repo" 'taskset --cpu-list=0 rm CHARTER.md')"
expect_block "unshare wrapper rm charter"    "$(bash_json "$charter_repo" 'unshare rm CHARTER.md')"
expect_block "strace wrapper rm charter"     "$(bash_json "$charter_repo" 'strace rm CHARTER.md')"
expect_block "busybox wrapper rm charter"    "$(bash_json "$charter_repo" 'busybox rm CHARTER.md')"
expect_block "su -c command string rm charter" "$(bash_json "$charter_repo" "su -c 'rm CHARTER.md'")"
expect_block "runuser -c command string rm charter" "$(bash_json "$charter_repo" "runuser -c 'rm CHARTER.md'")"
expect_pass "watch wrapper read charter passes" "$(bash_json "$charter_repo" 'watch cat CHARTER.md')"
expect_pass "su -c read-only command passes" "$(bash_json "$charter_repo" "su -c 'cat CHARTER.md'")"

# --- Read-only and non-charter shell commands must never block --------------
# The every-session consumption model reads CHARTER.md constantly; blocking a
# read would break it. A subdir CHARTER.md is not the protected root contract.
mkdir -p "${charter_repo}/docs"
expect_pass "cat charter (read)"            "$(bash_json "$charter_repo" 'cat CHARTER.md')"
expect_pass "grep charter (read)"           "$(bash_json "$charter_repo" 'grep -n Charter CHARTER.md')"
expect_pass "test -f charter (read)"        "$(bash_json "$charter_repo" 'test -f CHARTER.md && echo yes')"
expect_pass "sed print charter (no -i)"     "$(bash_json "$charter_repo" "sed -n '1,3p' CHARTER.md")"
expect_pass "git show charter (read)"       "$(bash_json "$charter_repo" 'git show HEAD:CHARTER.md')"
expect_pass "git log charter (read)"        "$(bash_json "$charter_repo" 'git log --oneline -- CHARTER.md')"
expect_pass "git diff charter (read)"       "$(bash_json "$charter_repo" 'git diff -- CHARTER.md')"
expect_pass "redirect to non-charter"       "$(bash_json "$charter_repo" 'echo x > README.md')"
expect_pass "sed -i on non-charter"         "$(bash_json "$charter_repo" "sed -i 's/a/b/' README.md")"
expect_pass "perl -Mstrict read charter"    "$(bash_json "$charter_repo" 'perl -Mstrict -e "print" CHARTER.md')"
expect_pass "mutate a subdir CHARTER.md"    "$(bash_json "$charter_repo" 'echo x > docs/CHARTER.md')"
expect_pass "xargs -I operand charter name" "$(bash_json "$charter_repo" 'echo x | xargs -I CHARTER.md rm')"
expect_pass "xargs -E operand charter name" "$(bash_json "$charter_repo" 'echo x | xargs -E CHARTER.md rm')"
expect_pass "xargs -L operand charter name" "$(bash_json "$charter_repo" 'echo x | xargs -L CHARTER.md rm')"
expect_pass "xargs -n operand charter name" "$(bash_json "$charter_repo" 'echo x | xargs -n CHARTER.md rm')"
expect_pass "xargs -P operand charter name" "$(bash_json "$charter_repo" 'echo x | xargs -P CHARTER.md rm')"
expect_pass "xargs -s operand charter name" "$(bash_json "$charter_repo" 'echo x | xargs -s CHARTER.md rm')"
expect_pass "xargs -a operand charter name" "$(bash_json "$charter_repo" 'echo x | xargs -a CHARTER.md rm')"
expect_pass "xargs -d operand charter name" "$(bash_json "$charter_repo" 'echo x | xargs -d CHARTER.md rm')"
expect_pass "find -exec rm suffix placeholder" "$(bash_json "$charter_repo" 'find . -name CHARTER.md -exec rm {}.bak \;')"
expect_pass "find -exec ls placeholder then rm other" "$(bash_json "$charter_repo" 'find . -name CHARTER.md -exec ls {} \; -exec rm other.txt \;')"
expect_pass "find -exec sh suffix placeholder" "$(bash_json "$charter_repo" "find . -name CHARTER.md -exec sh -c 'rm {}.bak' \\;")"
expect_pass "xargs -I suffix placeholder" "$(bash_json "$charter_repo" 'echo CHARTER.md | xargs -I{} rm {}.bak')"

# --- Inner commands reach the supplied CHARTER path only when they use it ----
# A `sh -c`/`eval` or `env -S` inner command that names only other targets must
# not block merely because find/xargs carried a CHARTER path, while an inner
# command that reaches the supplied path stays blocked.
expect_pass "find -exec sh -c rm other" \
  "$(bash_json "$charter_repo" "find . -name CHARTER.md -exec sh -c 'rm other.txt' \\;")"
expect_pass "xargs sh -c rm other" \
  "$(bash_json "$charter_repo" "cat CHARTER.md | xargs sh -c 'rm other.txt'")"
expect_pass "xargs sh -c redirect other then read charter" \
  "$(bash_json "$charter_repo" "echo CHARTER.md | xargs sh -c 'echo hi > /tmp/x; cat CHARTER.md'")"
expect_pass "cat charter xargs sh -c redirect other then read charter" \
  "$(bash_json "$charter_repo" "cat CHARTER.md | xargs sh -c 'echo hi > /tmp/x; cat CHARTER.md'")"
expect_pass "echo assignment-shaped arg then rm unset var" \
  "$(bash_json "$charter_repo" 'echo f=CHARTER.md; rm "$f"')"
expect_pass "echo export assignment-shaped arg then rm unset var" \
  "$(bash_json "$charter_repo" 'echo export f=CHARTER.md; rm "$f"')"
expect_pass "echo declare assignment-shaped arg then rm unset var" \
  "$(bash_json "$charter_repo" 'echo declare f=CHARTER.md; rm "$f"')"
expect_pass "echo local assignment-shaped arg then rm unset var" \
  "$(bash_json "$charter_repo" 'echo local f=CHARTER.md; rm "$f"')"
expect_pass "echo readonly assignment-shaped arg then rm unset var" \
  "$(bash_json "$charter_repo" 'echo readonly f=CHARTER.md; rm "$f"')"
expect_pass "echo for header arg then rm unset var" \
  "$(bash_json "$charter_repo" 'echo for x in CHARTER.md; rm "$x"')"
expect_pass "xargs eval rm other" \
  "$(bash_json "$charter_repo" "cat CHARTER.md | xargs eval 'rm other.txt'")"
expect_pass "find -exec env -S rm other" \
  "$(bash_json "$charter_repo" "find . -name CHARTER.md -exec env -S 'rm other.txt' \\;")"
expect_pass "find -exec env --split-string rm other" \
  "$(bash_json "$charter_repo" "find . -name CHARTER.md -exec env --split-string='rm other.txt' \\;")"
expect_pass "find -exec nested env -S rm other" \
  "$(bash_json "$charter_repo" "find . -name CHARTER.md -exec env -S \"env -S 'rm other.txt'\" \\;")"
expect_pass "sh -c positional read charter" \
  "$(bash_json "$charter_repo" "sh -c 'cat \"\$1\"' _ CHARTER.md")"
expect_pass "sh -c non-positional brace rm other" \
  "$(bash_json "$charter_repo" "sh -c 'rm \"\${HOME}/x\"' _ CHARTER.md")"
expect_pass "sh -c redirect other then read positional charter" \
  "$(bash_json "$charter_repo" "sh -c 'echo hi > out.txt; cat \"\$1\"' _ CHARTER.md")"
expect_pass "sh -c rm other then read positional charter" \
  "$(bash_json "$charter_repo" "sh -c 'rm other.txt; cat \"\$1\"' _ CHARTER.md")"
expect_pass "find -exec sh -c redirect other then read positional" \
  "$(bash_json "$charter_repo" "find . -name CHARTER.md -exec sh -c 'echo hi > out.txt; cat \"\$1\"' _ {} \\;")"
expect_pass "xargs sh -c redirect other then read positional" \
  "$(bash_json "$charter_repo" "echo CHARTER.md | xargs sh -c 'echo hi > out.txt; cat \"\$1\"' _")"

# A mutating inner command reaches only the positional argument it references;
# a read-only CHARTER.md positional argument beside it stays allowed.
expect_pass "sh -c read positional then rm other positional" \
  "$(bash_json "$charter_repo" "sh -c 'cat \"\$1\"; rm \"\$2\"' _ CHARTER.md other.txt")"
expect_pass "sh -c rm other positional before charter positional" \
  "$(bash_json "$charter_repo" "sh -c 'rm \"\$1\"' _ other.txt CHARTER.md")"
expect_pass "sh -c read positional then redirect other positional" \
  "$(bash_json "$charter_repo" "sh -c 'cat \"\$1\"; echo hi > \"\$2\"' _ CHARTER.md out.txt")"
expect_pass "sh -c read positional then eval rm other positional" \
  "$(bash_json "$charter_repo" "sh -c 'cat \"\$1\"; eval \"rm \\\"\$2\\\"\"' _ CHARTER.md other.txt")"
expect_pass "sh -c read positional then nested sh rm other positional" \
  "$(bash_json "$charter_repo" "sh -c 'cat \"\$1\"; sh -c \"rm \\\"\$1\\\"\" _ \"\$2\"' _ CHARTER.md other.txt")"
expect_pass "sh -c find nested sh -c rm other positional" \
  "$(bash_json "$charter_repo" "sh -c 'find . -exec sh -c \"rm \\\"\$2\\\"\" _ x \"\$1\" \\;' _ CHARTER.md")"
expect_pass "sh -c find single-quoted script word own positional rm other" \
  "$(bash_json "$charter_repo" "sh -c 'find . -exec sh -c '\\''rm \"\$1\"'\\'' _ x \\;' _ CHARTER.md")"
expect_pass "sh -c read positional then env -S rm other positional" \
  "$(bash_json "$charter_repo" "sh -c 'cat \"\$1\"; env -S \"rm \\\"\$2\\\"\"' _ CHARTER.md other.txt")"
expect_pass "sh -c xargs env -S rm other positional" \
  "$(bash_json "$charter_repo" "sh -c 'echo x | xargs env -S \"rm \\\"\$2\\\"\"' _ CHARTER.md other.txt")"

# A read-only sh -c/find/xargs command that mutates another file through an
# unbound shell variable beside a positional read must not block; only a
# variable derived from the positional parameters reaches the charter path.
expect_pass "sh -c positional read then rm unbound var" \
  "$(bash_json "$charter_repo" "sh -c 'echo \"\$1\"; rm \"\$tmp\"' _ CHARTER.md")"
expect_pass "sh -c redirect unbound var then positional read" \
  "$(bash_json "$charter_repo" "sh -c 'echo hi > \"\$tmp\"; cat \"\$1\"' _ CHARTER.md")"
expect_pass "sh -c positional read then redirect unbound var" \
  "$(bash_json "$charter_repo" "sh -c 'cat \"\$1\"; echo hi > \"\$x\"' _ CHARTER.md")"
expect_pass "sh -c for loop read then rm unbound var" \
  "$(bash_json "$charter_repo" "sh -c 'for f in \"\$@\"; do echo \"\$f\"; done; rm \"\$tmp\"' _ CHARTER.md")"
expect_pass "find -exec sh -c redirect unbound var then positional read" \
  "$(bash_json "$charter_repo" "find . -name CHARTER.md -exec sh -c 'echo hi > \"\$tmp\"; cat \"\$1\"' _ {} \\;")"
expect_pass "xargs sh -c rm unbound var then positional read" \
  "$(bash_json "$charter_repo" "echo CHARTER.md | xargs sh -c 'rm \"\$tmp\"; cat \"\$1\"' _")"

# --- Simple-command scoping: read-only references stay allowed --------------
# A read-only mention of CHARTER.md in one simple command must not be blocked by
# an unrelated mutating verb, quoted mutator word, or heredoc body elsewhere in
# a compound command.
expect_pass "cp then ls charter" \
  "$(bash_json "$charter_repo" 'cp tasks/example.md .task_auto_check/example/r1-pre-apply.txt; ls CHARTER.md 2>/dev/null')"
expect_pass "cat charter then cp" \
  "$(bash_json "$charter_repo" 'cat CHARTER.md; cp tasks/example.md .task_auto_check/example/r1-pre-apply.txt')"
expect_pass "test charter then cp" \
  "$(bash_json "$charter_repo" 'test -f CHARTER.md && cp tasks/example.md r1-pre-apply.txt')"
expect_pass "quoted mutator word in grep" \
  "$(bash_json "$charter_repo" "grep -n 'cp' CHARTER.md")"
expect_pass "grep -i charter then sed print" \
  "$(bash_json "$charter_repo" "grep -n -i CHARTER.md; sed -n '1p' README.md")"
expect_pass "heredoc relay body with mutators and charter" \
  "$(bash_json "$charter_repo" "cat > relay.txt <<'EOF'
rm CHARTER.md
cp CHARTER.md backup.txt
EOF")"
expect_pass "cp || cat charter" \
  "$(bash_json "$charter_repo" 'cp other.md out.txt || cat CHARTER.md')"
expect_pass "cp | cat charter" \
  "$(bash_json "$charter_repo" 'cp other.md out.txt | cat CHARTER.md')"
expect_pass "cp & cat charter" \
  "$(bash_json "$charter_repo" 'cp other.md out.txt & cat CHARTER.md')"
expect_pass "newline cp then cat charter" \
  "$(bash_json "$charter_repo" 'cp other.md out.txt
cat CHARTER.md')"
expect_pass "subshell cat charter then cp" \
  "$(bash_json "$charter_repo" '(cat CHARTER.md) && cp other.md out.txt')"
expect_pass "backtick cat charter then cp" \
  "$(bash_json "$charter_repo" 'echo `cat CHARTER.md`; cp other.md out.txt')"
expect_pass "comment with mutator and charter" \
  "$(bash_json "$charter_repo" 'cp other.md out.txt # rm CHARTER.md')"
expect_pass "escaped redirect-like charter word" \
  "$(bash_json "$charter_repo" 'echo a\>CHARTER.md')"
expect_pass "dash heredoc relay body with rm charter" \
  "$(bash_json "$charter_repo" "cat > relay.txt <<-EOF
	rm CHARTER.md
	EOF")"

# --- Antigravity envelope coverage (on main) --------------------------------
expect_antigravity_block "antigravity run_command write" \
  "$(antigravity_json "$charter_repo" run_command 'echo x > CHARTER.md')"
expect_antigravity_pass "antigravity run_command read" \
  "$(antigravity_json "$charter_repo" run_command 'cat CHARTER.md')"
expect_antigravity_pass "antigravity run_command compound read and cp" \
  "$(antigravity_json "$charter_repo" run_command 'cp tasks/example.md .task_auto_check/example/r1-pre-apply.txt; ls CHARTER.md 2>/dev/null')"

ag_write_json="$(jq -n --arg cwd "$charter_repo" --arg path "${charter_repo}/CHARTER.md" \
  '{toolCall: {name: "write_to_file", args: {AnyKey: $path, Cwd: $cwd}}, workspacePaths: [$cwd]}')"
expect_antigravity_block "antigravity write_to_file arbitrary key" "$ag_write_json"

ag_view_json="$(jq -n --arg cwd "$charter_repo" --arg path "${charter_repo}/CHARTER.md" \
  '{toolCall: {name: "view_file", args: {AbsolutePath: $path, Cwd: $cwd}}, workspacePaths: [$cwd]}')"
expect_antigravity_pass "antigravity view_file charter read" "$ag_view_json"

ag_grep_json="$(jq -n --arg cwd "$charter_repo" --arg path "${charter_repo}/CHARTER.md" \
  '{toolCall: {name: "grep_search", args: {Pattern: "CHARTER.md", Path: $path, Cwd: $cwd}}, workspacePaths: [$cwd]}')"
expect_antigravity_pass "antigravity grep_search charter read" "$ag_grep_json"

ag_find_json="$(jq -n --arg cwd "$charter_repo" \
  '{toolCall: {name: "find_by_name", args: {Pattern: "CHARTER.md", Cwd: $cwd}}, workspacePaths: [$cwd]}')"
expect_antigravity_block "antigravity unclassified find_by_name fails closed" "$ag_find_json"

outside_dir="${TMP_ROOT}/outside"
mkdir -p "$outside_dir"
ag_workspace_json="$(jq -n --arg root "$charter_repo" \
  '{toolCall: {name: "write_to_file", args: {TargetFile: "CHARTER.md"}}, workspacePaths: [$root]}')"
(
  cd "$outside_dir"
  expect_antigravity_block "antigravity workspacePaths fallback" "$ag_workspace_json"
)

malformed_ag_json="{\"toolCall\":{\"name\":\"write_to_file\",\"args\":{\"TargetFile\":\"${charter_repo}/CHARTER.md\""
set +e
printf '%s' "$malformed_ag_json" | "$HOOK" >"${TMP_ROOT}/malformed.out" 2>"${TMP_ROOT}/malformed.err"
malformed_rc=$?
set -e
[[ "$malformed_rc" -eq 2 ]] || fail "Malformed Antigravity envelope should exit 2, got rc=$malformed_rc"
grep -q 'not valid JSON' "${TMP_ROOT}/malformed.err" || fail "Malformed JSON stderr should explain the parse failure"
jq -e '.decision == "deny" and (.reason | test("not valid JSON"))' "${TMP_ROOT}/malformed.out" >/dev/null ||
  fail "Malformed JSON stdout should carry an Antigravity deny decision"

set +e
nojq_ag_out="$(printf '%s' "$ag_write_json" | env -i PATH="$nojq_bin" /bin/sh "$HOOK" 2>"${TMP_ROOT}/nojq-ag.err")"
nojq_ag_rc=$?
set -e
[[ "$nojq_ag_rc" -eq 2 ]] || fail "Antigravity jq-missing scenario should exit 2, got rc=$nojq_ag_rc"
grep -q 'jq is required' "${TMP_ROOT}/nojq-ag.err" || fail "Antigravity jq-missing stderr should name jq"
jq -e '.decision == "deny" and (.reason | test("jq is required"))' <<< "$nojq_ag_out" >/dev/null ||
  fail "Antigravity jq-missing stdout should carry a deny decision"

claude_marker_json="$(bash_json "$charter_repo" "printf 'the toolCall envelope\n' >> CHARTER.md")"
run_hook "$claude_marker_json"
[[ "$HOOK_RC" -eq 2 ]] || fail "Claude-shaped payload mentioning toolCall should still block by rc 2, got rc=$HOOK_RC"
grep -q 'guardrail/charter-\*' <<< "$HOOK_ERR" || fail "Claude marker block reason should name the guardrail branch"
[[ -z "$HOOK_OUT" ]] || fail "Claude-shaped marker payload should not emit an Antigravity decision"

expect_antigravity_block "antigravity structural toolCall selection" \
  "$(antigravity_json "$charter_repo" run_command "printf 'the toolCall envelope\n' >> CHARTER.md")"

printf 'Antigravity envelope scenarios passed\n'

git -C "$charter_repo" checkout -q -b guardrail/charter-test
run_hook "$claude_json"
[[ "$HOOK_RC" -eq 0 ]] || fail "Claude-shaped CHARTER.md edit should pass on guardrail branch, got rc=$HOOK_RC"
run_hook "$codex_json"
[[ "$HOOK_RC" -eq 0 ]] || fail "Codex-shaped CHARTER.md patch should pass on guardrail branch, got rc=$HOOK_RC"

# The same shell mutations are the reviewed path on a guardrail/charter-* branch.
expect_pass "guardrail: sed -i charter"     "$(bash_json "$charter_repo" "sed -i 's/a/b/' CHARTER.md")"
expect_pass "guardrail: redirect charter"   "$(bash_json "$charter_repo" 'echo x > CHARTER.md')"
expect_pass "guardrail: rm charter"         "$(bash_json "$charter_repo" 'rm -f CHARTER.md')"
expect_pass "guardrail: git checkout charter" "$(bash_json "$charter_repo" 'git checkout main -- CHARTER.md')"

no_charter_repo="${TMP_ROOT}/no charter repo"
create_git_fixture "$no_charter_repo"
printf '# Fixture Readme\n' > "${no_charter_repo}/README.md"
git -C "$no_charter_repo" add README.md
git -C "$no_charter_repo" commit -q -m "add readme"

no_charter_json="$(jq -n \
  --arg cwd "$no_charter_repo" \
  --arg path "${no_charter_repo}/CHARTER.md" \
  '{cwd: $cwd, tool_name: "Write", tool_input: {file_path: $path}}')"
run_hook "$no_charter_json"
[[ "$HOOK_RC" -eq 0 ]] || fail "Hook should stay inert when no CHARTER.md exists, got rc=$HOOK_RC"

# A shell command that names CHARTER.md in a repo that has none stays inert.
expect_pass "shell charter mention, no charter file" \
  "$(bash_json "$no_charter_repo" 'echo x > CHARTER.md')"

# hook_registers <hooks-json> <tool> <command-substring> — assert some matcher
# group in the file covers <tool> and runs a handler whose command contains
# <command-substring>. The matcher is treated as the regex the harness reads it
# as, so a group may be one tool ("Bash"), an alternation ("Edit|Write"), or an
# anchored set ("^(apply_patch|Bash)$"). Pinning matcher strings by equality is
# what rotted here: harness_portability's <codex_hook_schema> sanctions both one
# combined group and separate groups, so the shape is the author's call and only
# the coverage is the contract.
hook_registers() {
  jq -e --arg tool "$2" --arg cmd "$3" \
    '.hooks.PreToolUse[]
       | select(.matcher as $m | $tool | test($m))
       | .hooks[] | select(.command | contains($cmd))' \
    "$1" >/dev/null
}

CLAUDE_HOOKS="${REPO_ROOT}/plugins/ai_dev/hooks/hooks.json"
CODEX_PLUGIN_HOOKS="${REPO_ROOT}/plugins/ai_dev/hooks/codex-plugin-hooks.json"
CODEX_DEPLOY_HOOKS="${REPO_ROOT}/plugins/ai_dev/hooks/codex-custom-deploy-hooks.json"

# The harness resolves these at hook time, so the shell must pass them through
# unexpanded — the literal text is what has to appear in the JSON.
# shellcheck disable=SC2016
CLAUDE_ROOT_CMD='${CLAUDE_PLUGIN_ROOT}/hooks/charter_guardrail.sh'
# shellcheck disable=SC2016
PLUGIN_ROOT_CMD='${PLUGIN_ROOT}/hooks/charter_guardrail.sh'

# Claude plugin surface: file-writing tools plus the shell, since the hook fences
# shell-command edits of the charter too.
for tool in Edit Write Bash; do
  hook_registers "$CLAUDE_HOOKS" "$tool" "$CLAUDE_ROOT_CMD" ||
    fail "Claude plugin hooks.json should register charter_guardrail.sh for $tool"
done
hook_registers "$CLAUDE_HOOKS" apply_patch "$CLAUDE_ROOT_CMD" ||
  fail "Shared plugin hooks.json should also register the Codex apply_patch matcher"

# Codex plugin surface: the file the Codex manifest points at, resolving the
# script through ${PLUGIN_ROOT}. This is the layer that actually runs inside
# Codex, so it carries both the patch and the shell tool.
for tool in apply_patch Bash; do
  hook_registers "$CODEX_PLUGIN_HOOKS" "$tool" "$PLUGIN_ROOT_CMD" ||
    fail "Codex plugin hooks config should register charter_guardrail.sh for $tool"
done

# Codex config-layer deploy source: plugin-relative ./hooks/ command that
# deployment.sh rewrites to the deployed absolute path.
for tool in apply_patch Bash; do
  hook_registers "$CODEX_DEPLOY_HOOKS" "$tool" './hooks/charter_guardrail.sh' ||
    fail "Codex deploy-source hooks config should use ./hooks/charter_guardrail.sh for $tool"
done

jq -e '.hooks == "./hooks/codex-plugin-hooks.json"' \
  "${REPO_ROOT}/plugins/ai_dev/.codex-plugin/plugin.json" >/dev/null ||
  fail "Codex plugin manifest should point at ./hooks/codex-plugin-hooks.json"

# No repo-local Codex hook activation. A committed <repo>/.codex/hooks.json is an
# additive layer on top of the installed plugin hook, so the guardrail would run
# twice in this repo; harness_portability's <codex_project_hooks> keeps project
# hooks out of a plugin source repo for exactly that reason.
if [[ -e "${REPO_ROOT}/.codex/hooks.json" ]]; then
  fail "Repo should carry no .codex/hooks.json — it duplicates the plugin hook layer"
fi

if doc_has 'dormant until openai/codex#16430|plugin-declared hook installs but does not run|fires hooks only from config-layer files' \
  "${REPO_ROOT}/tasks/archive/task-family_charter-guardrail-for-autonomy.md" \
  "${REPO_ROOT}/plugins/ai_dev/skills/harness_portability/SKILL.md" \
  "${REPO_ROOT}/plugins/ai_dev/README.md" \
  "${REPO_ROOT}/README.md"; then
  fail "Published docs should describe current Codex plugin-hook trust behavior, not the obsolete dormant-hook gap"
fi

# The skill keeps the rule; the dated harness fact behind it moved to wiki/ when
# harness_portability was shrunk to rules, so each side is pinned where it lives.
doc_has 'document the trust, enablement, reload, or cache-refresh step that makes the hook active' \
  "${REPO_ROOT}/plugins/ai_dev/skills/harness_portability/SKILL.md" ||
  fail "harness_portability should carry the runtime-loading rule for plugin-bundled hooks"

doc_has 'skipped until the user reviews and trusts the current definition' \
  "${REPO_ROOT}/wiki/concepts/hook-surface-portability.md" \
  "${REPO_ROOT}/wiki/entities/openai-codex.md" ||
  fail "wiki should document current Codex plugin-hook trust behavior"

if jq -e 'has("hooks")' "${REPO_ROOT}/plugins/ai_dev/.claude-plugin/plugin.json" >/dev/null; then
  fail "Claude plugin manifest should not declare a hooks key"
fi

if find "${REPO_ROOT}/plugins/ai_dev/skills" -maxdepth 1 -type d -name 'task_charter' | grep -q .; then
  fail "task_charter skill should not exist"
fi

deploy_project="${TMP_ROOT}/deploy project"
mkdir -p "$deploy_project"
deploy_out="${TMP_ROOT}/deploy.out"
"$DEPLOY" --project-dir "$deploy_project" --target codex --type hook --dry-run >"$deploy_out"
grep -q 'would-copy.*\.codex/hooks/charter_guardrail\.sh' "$deploy_out" ||
  fail "Codex dry-run should copy charter_guardrail.sh into the Codex hooks dir"
grep -q 'would-merge.*\.codex/hooks\.json' "$deploy_out" ||
  fail "Codex dry-run should merge hooks into .codex/hooks.json"
grep -q "would-rewrite.*${deploy_project}/.codex/hooks/" "$deploy_out" ||
  fail "Codex dry-run should rewrite ./hooks/ commands to the deployed absolute hooks dir"
if grep -q 'Hook deployment not implemented for codex' "$deploy_out"; then
  fail "Codex hook deployment should not fall through to the unimplemented skip"
fi

# --- Fast path stays jq-independent ------------------------------------------
# The hook now fires on every Bash call. A command that never names the charter
# must exit before the jq requirement, so a jq-less machine is not bricked; a
# command that does name the charter with jq gone fails closed with an
# actionable message.

clean_cmd_json="$(bash_json "$charter_repo" 'echo hello world')"
set +e
printf '%s' "$clean_cmd_json" | env -i PATH="$nojq_bin" /bin/sh "$HOOK" >/dev/null 2>&1
rc_nojq_clean=$?
set -e
[[ "$rc_nojq_clean" -eq 0 ]] ||
  fail "Fast path should exit 0 without jq for a command that never names the charter, got rc=$rc_nojq_clean"

# Quoted, $-bearing, and backslash-bearing non-charter commands must also stay
# on the fast path, so the gate admits only input that can spell CHARTER.md.
for non_charter_cmd in 'echo "hello"' "git commit -m 'fix'" 'echo $HOME' "grep 'foo' bar.txt"; do
  non_charter_json="$(bash_json "$charter_repo" "$non_charter_cmd")"
  set +e
  printf '%s' "$non_charter_json" | env -i PATH="$nojq_bin" /bin/sh "$HOOK" >/dev/null 2>&1
  rc_nojq_non_charter=$?
  set -e
  [[ "$rc_nojq_non_charter" -eq 0 ]] ||
    fail "Fast path should exit 0 without jq for quoted non-charter command ${non_charter_cmd}, got rc=$rc_nojq_non_charter"
done

charter_cmd_json="$(bash_json "$charter_repo" 'echo x > CHARTER.md')"
set +e
nojq_err="$(printf '%s' "$charter_cmd_json" | env -i PATH="$nojq_bin" /bin/sh "$HOOK" 2>&1 >/dev/null)"
rc_nojq_charter=$?
set -e
[[ "$rc_nojq_charter" -eq 2 ]] ||
  fail "A charter-naming command with jq unavailable should fail closed (rc 2), got rc=$rc_nojq_charter"
grep -q 'jq' <<< "$nojq_err" ||
  fail "The jq-missing block should name jq in its reason"

printf 'ok\n'
