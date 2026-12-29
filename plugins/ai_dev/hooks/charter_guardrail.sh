#!/bin/sh
set -u

# charter_guardrail
#
# Block any mutation of the repo-root CHARTER.md unless the operator is on a
# human-reviewed guardrail/charter-* branch. The guard runs as a PreToolUse
# hook on Anthropic Claude, OpenAI Codex, Google Antigravity, and VS Code
# Copilot, and as a permission-evaluate hook through the OpenCode
# charter-guardrail bridge, and inspects the mutation surfaces each harness
# exposes, because a charter rewrite can arrive through any of them:
#
#   1. A direct file edit (Claude Edit/Write, VS Code Copilot edit/write ->
#      tool_input.file_path).
#   2. An apply_patch envelope (Codex -> tool_input.command patch markers).
#   3. An Antigravity file-writing tool, detected by scanning string values in
#      toolCall.args for any non-read tool whose argument schema is unpublished.
#   4. A shell command (Claude/Codex Bash tool, VS Code Copilot shell ->
#      tool_input.command; Antigravity run_command -> toolCall.args.CommandLine)
#      that redirects into, moves, copies, removes, restores, or edits
#      CHARTER.md in place (code.claude.com/docs/en/hooks,
#      developers.openai.com/codex/hooks, antigravity.google/docs/hooks,
#      code.visualstudio.com/docs/agent-customization/hooks). The OpenCode
#      bridge sends the same envelope shape from a permission-evaluate action.
#
# The shell scan is a best-effort static reading of the command. It lexes the
# command into simple-command segments, respecting single and double quotes,
# backslash escapes, `#` comments, ANSI-C `$'...'` quoting, and heredoc bodies
# (`<<`/`<<-`, read through their delimiter line), and treats unquoted `;`,
# `&&`, `||`, `|`, `&`, newlines, and parentheses as segment boundaries. It
# keeps `$(...)`, `<(...)`/`>(...)`, and backtick substitutions attached to
# their word and scans their contents as nested commands. A mutating verb only
# blocks a CHARTER.md path when that path is an argument of the same simple
# command, the target of a write redirection (including a target produced by a
# command or backtick substitution naming it), or reached through the inner
# command of `sh -c`/`bash -c`/`eval`/`env -S`, a mutating
# `find -exec`/`-execdir`, an `xargs`, a shell reading its script from stdin
# (here-doc, here-string, or an `echo`/`printf` pipeline feeder), a shell
# variable the scan bound to the charter or to a positional parameter, or a
# find/xargs placeholder bound to the charter. A read-only reference in another
# segment, a quoted word, or a heredoc body never blocks by itself; a heredoc
# body blocks only when it feeds a shell that runs it. A path built from a
# shell variable the scan cannot resolve to CHARTER.md, or an in-place edit by
# an interpreter outside the known mutator set, is not caught here; that
# residual relies on the agents' read-and-respect contract with the charter.
# Read-only shell references (cat, grep, test -f, git show/log/diff) and
# Antigravity's documented read tools (view_file, grep_search) emit no
# candidate and are never blocked, so the every-session consumption that reads
# CHARTER.md keeps working. Other Antigravity tool names fail closed when they
# pass a CHARTER.md string, because their argument semantics are not documented.
# Antigravity's treatment of a stdout decision paired with a non-zero exit is
# undocumented; the two pre-JSON aborts emit both contracts so every harness
# receives a denial signal.

emit_antigravity_deny() {
  ead_reason=$1
  ead_escaped=$(printf '%s' "$ead_reason" | sed 's/\\/\\\\/g; s/"/\\"/g')
  printf '{"decision":"deny","reason":"%s"}\n' "$ead_escaped"
}

block() {
  block_reason=$1
  if [ "${is_antigravity:-false}" = true ]; then
    emit_antigravity_deny "$block_reason"
    exit 0
  fi
  printf '%s\n' "$block_reason" >&2
  exit 2
}

abort_all_contracts() {
  abort_reason=$1
  printf '%s\n' "$abort_reason" >&2
  emit_antigravity_deny "$abort_reason"
  exit 2
}

resolve_path() {
  rg_candidate=$1

  case "$rg_candidate" in
    /*) rg_full=$rg_candidate ;;
    *) rg_full=$cwd/$rg_candidate ;;
  esac

  rg_dir=$(dirname "$rg_full") || return 1
  rg_base=$(basename "$rg_full") || return 1

  [ -d "$rg_dir" ] || return 1
  (
    # -P makes cd resolve symlinks in kernel order before applying "..", so a
    # `..` after a symlink resolves to the parent of the symlink target.
    cd -P "$rg_dir" 2>/dev/null || exit 1
    printf '%s/%s\n' "$(pwd -P)" "$rg_base"
  )
}

# emit_charter_shell_targets COMMAND -> print, one per line, every path the
# shell COMMAND would write, move, copy, remove, or restore whose basename is
# CHARTER.md. The caller resolves each against the repo root, so only the root
# CHARTER.md is ever treated as protected. The scanner lexes the command into
# simple-command segments and only correlates a mutating verb with a CHARTER.md
# path inside the same simple command.
emit_charter_shell_targets() {
  esst_cmd=$1
  printf '%s' "$esst_cmd" | awk -v cwd="$cwd" -v raw_cwd="${raw_cwd:-$cwd}" -v repo_root="$repo_root" '
BEGIN {
  sq = "\047"
  ed = sprintf("%c", 3)
  sub_re = "\\$\\(|" ed "\\(" "|`"
  call_seq = 0
  lex_w = ""
  lex_inw = 0
  lex_expect = 0
  lex_nh = 0
  pos_hits = 0
  var_hits = 0
  dvar_hits = 0
  pos_owner_req = 0
  charter_prints = 0
  suppress_print = 0
  fp_cbase_r = ""
  fp_rbase_r = ""
}

function ends_charter(s) {
  return s ~ /CHARTER\.md$/
}

# split_top_commas splits a brace group body on commas outside nested braces,
# writing each top-level part into parts and returning the part count.
function split_top_commas(inner, parts,    i, len, depth, cur, n, c) {
  n = 0
  cur = ""
  depth = 0
  len = length(inner)
  for (i = 1; i <= len; i++) {
    c = substr(inner, i, 1)
    if (c == "{") { depth++; cur = cur c; continue }
    if (c == "}") { depth--; cur = cur c; continue }
    if (c == "," && depth == 0) {
      n++
      parts[n] = cur
      cur = ""
      continue
    }
    cur = cur c
  }
  n++
  parts[n] = cur
  return n
}

# brace_expand expands shell brace groups carrying a top-level comma in s into
# out, returning the number of alternatives (bounded by limit). A group with no
# top-level comma stays literal, as the shell keeps it.
function brace_expand(s, out, limit,    iter, n, i, cur, changed, cnt, nxt, parts, nparts, pos, j, depth, c, inner, pre, suf, k) {
  n = 1
  out[1] = s
  for (iter = 0; iter < 8; iter++) {
    changed = 0
    cnt = 0
    for (i = 1; i <= n; i++) {
      cur = out[i]
      nparts = 0
      pos = 1
      while (pos <= length(cur)) {
        c = substr(cur, pos, 1)
        if (c != "{") { pos++; continue }
        depth = 1
        j = pos + 1
        while (j <= length(cur) && depth > 0) {
          c = substr(cur, j, 1)
          if (c == "{") depth++
          else if (c == "}") depth--
          if (depth == 0) break
          j++
        }
        if (depth != 0) break
        inner = substr(cur, pos + 1, j - pos - 1)
        nparts = split_top_commas(inner, parts)
        if (nparts > 1) break
        pos = j + 1
      }
      if (nparts <= 1) {
        if (cnt < limit) { cnt++; nxt[cnt] = cur }
        continue
      }
      changed = 1
      pre = substr(cur, 1, pos - 1)
      suf = substr(cur, j + 1)
      for (k = 1; k <= nparts; k++) {
        if (cnt >= limit) break
        cnt++
        nxt[cnt] = pre parts[k] suf
      }
    }
    if (!changed) break
    n = cnt
    for (i = 1; i <= n; i++) out[i] = nxt[i]
  }
  return n
}

# glob_match reports whether shell glob pattern p can match the literal string
# s, honoring `*`, `?`, character classes, and backslash escapes.
function glob_match(p, s,    c, sc, k, neg, matched, first, ch, lo, hi, n) {
  while (1) {
    if (p == "") return (s == "")
    c = substr(p, 1, 1)
    if (c == "*") {
      while (substr(p, 1, 1) == "*") p = substr(p, 2)
      if (p == "") return 1
      while (1) {
        if (glob_match(p, s)) return 1
        if (s == "") return 0
        s = substr(s, 2)
      }
    }
    if (s == "") return 0
    sc = substr(s, 1, 1)
    if (c == "?") { p = substr(p, 2); s = substr(s, 2); continue }
    if (c == "[") {
      n = length(p)
      k = 2
      neg = 0
      if (substr(p, k, 1) == "!" || substr(p, k, 1) == "^") { neg = 1; k++ }
      matched = 0
      first = 1
      while (k <= n && (substr(p, k, 1) != "]" || first)) {
        ch = substr(p, k, 1)
        if (k + 2 <= n && substr(p, k + 1, 1) == "-" && substr(p, k + 2, 1) != "]") {
          lo = ch
          hi = substr(p, k + 2, 1)
          if (sc >= lo && sc <= hi) matched = 1
          k += 3
        } else {
          if (sc == ch) matched = 1
          k++
        }
        first = 0
      }
      if (k > n) {
        if (sc != "[") return 0
        p = substr(p, 2)
        s = substr(s, 2)
        continue
      }
      if (matched == neg) return 0
      p = substr(p, k + 1)
      s = substr(s, 2)
      continue
    }
    if (c == "\\" && length(p) > 1) {
      p = substr(p, 2)
      c = substr(p, 1, 1)
    }
    if (c != sc) return 0
    p = substr(p, 2)
    s = substr(s, 2)
  }
}

# word_has_glob_meta reports whether w carries a brace or glob metacharacter,
# so a word with one is resolved through the brace/glob branch rather than
# returned as a literal path.
function word_has_glob_meta(w) {
  return (index(w, "{") > 0 || index(w, "*") > 0 || index(w, "?") > 0 || index(w, "[") > 0)
}

# charter_target returns the path ending in CHARTER.md that word w names
# literally or through a brace or glob expansion that can expand to
# CHARTER.md, or "" when w names no protected target. The directory part must
# be literal so a subdir path still resolves away from the root charter.
function charter_target(w,    alts, n, i, alt, slash, dir, base, k) {
  if (!word_has_glob_meta(w)) {
    if (ends_charter(w)) return w
    return ""
  }
  n = brace_expand(w, alts, 64)
  for (i = 1; i <= n; i++) {
    alt = alts[i]
    slash = 0
    for (k = length(alt); k >= 1; k--) {
      if (substr(alt, k, 1) == "/") { slash = k; break }
    }
    if (slash > 0) {
      dir = substr(alt, 1, slash)
      base = substr(alt, slash + 1)
    } else {
      dir = ""
      base = alt
    }
    if (index(dir, "*") > 0 || index(dir, "?") > 0 || index(dir, "[") > 0) continue
    if (glob_match(base, "CHARTER.md")) return dir "CHARTER.md"
  }
  return ""
}

# is_path_printer reports whether c can print a path as data rather than
# reading file contents. git, stat, and grep qualify only in their
# path-printing forms (git ls-files, stat with a name format, grep -l/-L),
# which word_sub_charter_target checks before returning a token.
function is_path_printer(c) {
  return (c == "echo" || c == "printf" || c == "ls" || c == "find" || c == "realpath" || c == "readlink" || c == "basename" || c == "dirname" || c == "pwd" || c == "git" || c == "stat" || c == "grep")
}

# sub_printed_path returns the path a path-printing command inside a command or
# backtick substitution prints, or "" when the inner command is not a
# path-printing form. Only path-printing commands are allowed; any other command
# reads the charter contents or otherwise does not print the path. basename and
# dirname compute the path they print, including the optional basename suffix
# operand (-s/--suffix or a trailing suffix operand). git counts only for
# ls-files, stat only with a name format (%n/%N), and grep only with -l/-L, so
# content-printing forms stay read-only. pwd resolves to the working directory
# of the scan, `.`, so `$(pwd)/CHARTER.md` composes to a charter target. git
# skips the separate operand of its global options (-C, -c, --git-dir,
# --work-tree, --namespace, --super-prefix) and their `=` forms before
# selecting the subcommand.
function sub_printed_path(inner,    rest, tok, cmd, first, operand, suffix, s, b, charter_tok, name_fmt, grep_files, git_sub, git_operand, stat_fmt, grep_opt, grep_pattern, bopt, echo_out, fmt, argi, nargs, args, out, spec) {
  rest = inner
  first = 1
  cmd = ""
  operand = ""
  suffix = ""
  charter_tok = ""
  name_fmt = 0
  grep_files = 0
  git_sub = ""
  git_operand = 0
  stat_fmt = 0
  grep_opt = 0
  grep_pattern = 0
  bopt = 0
  echo_out = ""
  fmt = ""
  nargs = 0
  while (match(rest, /[^ \t\r\n]+/)) {
    tok = substr(rest, RSTART, RLENGTH)
    rest = substr(rest, RSTART + RLENGTH)
    gsub(/["]/, "", tok)
    gsub(sq, "", tok)
    if (first) {
      cmd = base_name(tok)
      first = 0
      if (!is_path_printer(cmd)) return ""
      continue
    }
    if (cmd == "basename" || cmd == "dirname") {
      if (bopt) {
        suffix = tok
        bopt = 0
        continue
      }
      if (tok == "-s" || tok == "--suffix") {
        bopt = 1
        continue
      }
      if (substr(tok, 1, 9) == "--suffix=") {
        suffix = substr(tok, 10)
        continue
      }
      if (substr(tok, 1, 2) == "-s" && length(tok) > 2) {
        suffix = substr(tok, 3)
        continue
      }
      if (substr(tok, 1, 1) != "-") {
        if (operand == "") operand = tok
        else if (cmd == "basename" && suffix == "") suffix = tok
      }
      continue
    }
    if (cmd == "git") {
      if (git_sub == "") {
        if (git_operand) {
          git_operand = 0
          continue
        }
        if (tok == "-C" || tok == "-c" || tok == "--git-dir" || tok == "--work-tree" || tok == "--namespace" || tok == "--super-prefix") {
          git_operand = 1
          continue
        }
        if (tok ~ /^--(git-dir|work-tree|namespace|super-prefix)=/) continue
        if (substr(tok, 1, 1) != "-") git_sub = tok
        continue
      }
      if (git_sub == "ls-files" && ends_charter(tok)) charter_tok = tok
      continue
    }
    if (cmd == "stat") {
      if (stat_fmt) {
        if (tok ~ /%[nN]/) name_fmt = 1
        stat_fmt = 0
        continue
      }
      if (tok == "-f" || tok == "-c" || tok == "--format" || tok == "--printf") {
        stat_fmt = 1
        continue
      }
      if (substr(tok, 1, 9) == "--format=" || substr(tok, 1, 9) == "--printf=") {
        if (substr(tok, 10) ~ /%[nN]/) name_fmt = 1
        continue
      }
      if (tok ~ /^-[fc].+/) {
        if (substr(tok, 3) ~ /%[nN]/) name_fmt = 1
        continue
      }
      if (substr(tok, 1, 1) == "-") continue
      if (ends_charter(tok)) charter_tok = tok
      continue
    }
    if (cmd == "grep") {
      if (grep_opt) {
        grep_pattern = 1
        grep_opt = 0
        continue
      }
      if (tok == "-e" || tok == "-f" || tok == "--regexp" || tok == "--file") {
        grep_opt = 1
        continue
      }
      if (tok ~ /^-[ef].+/ || tok ~ /^--(regexp|file)=/) {
        grep_pattern = 1
        continue
      }
      if (tok == "--files-with-matches" || tok == "--files-without-match") {
        grep_files = 1
        continue
      }
      if (tok == "--") continue
      if (substr(tok, 1, 1) == "-") {
        if (tok ~ /^-[^-]/ && tok ~ /[lL]/) grep_files = 1
        continue
      }
      if (!grep_pattern) {
        grep_pattern = 1
        continue
      }
      if (ends_charter(tok)) charter_tok = tok
      continue
    }
    if (cmd == "echo") {
      if (echo_out == "" && tok ~ /^-[neE]+$/) continue
      if (echo_out != "") echo_out = echo_out " "
      echo_out = echo_out tok
      continue
    }
    if (cmd == "printf") {
      if (fmt == "" && tok == "--") continue
      if (fmt == "" && tok ~ /^-./) continue
      if (fmt == "") {
        fmt = tok
        continue
      }
      nargs++
      args[nargs] = tok
      continue
    }
    if (substr(tok, 1, 1) == "-") continue
    if (operand == "") operand = tok
    if (ends_charter(tok)) charter_tok = tok
  }
  if (cmd == "basename" && operand != "") {
    b = base_name(operand)
    if (suffix != "" && length(b) >= length(suffix) && substr(b, length(b) - length(suffix) + 1) == suffix)
      b = substr(b, 1, length(b) - length(suffix))
    return b
  }
  if (cmd == "dirname" && operand != "") {
    s = operand
    sub(/\/+$/, "", s)
    if (s ~ /\//) sub(/\/[^\/]*$/, "", s)
    else s = "."
    return s
  }
  if (cmd == "pwd") {
    if (operand == "") return "."
    return ""
  }
  if (cmd == "echo") return echo_out
  if (cmd == "printf" && fmt != "") {
    out = ""
    argi = 1
    while (length(fmt) > 0) {
      if (match(fmt, /%[-+ #0-9.*]*[a-zA-Z%]/)) {
        out = out substr(fmt, 1, RSTART - 1)
        spec = substr(fmt, RSTART, RLENGTH)
        fmt = substr(fmt, RSTART + RLENGTH)
        if (spec == "%%") out = out "%"
        else {
          if (argi <= nargs) out = out args[argi]
          argi++
        }
      } else {
        out = out fmt
        fmt = ""
      }
    }
    sub(/\\n+$/, "", out)
    sub(/\n+$/, "", out)
    return out
  }
  if (cmd == "git" && git_sub == "ls-files" && charter_tok != "") return charter_tok
  if (cmd == "stat" && name_fmt && charter_tok != "") return charter_tok
  if (cmd == "grep" && grep_files && charter_tok != "") return charter_tok
  if (cmd == "find" && charter_tok != "") return charter_tok
  if (cmd == "ls" || cmd == "realpath" || cmd == "readlink") {
    if (charter_tok != "") return charter_tok
    if (operand != "") return operand
  }
  return ""
}

# find_close_paren returns the index of the ")" matching the "(" just before
# start in s, or 0 when no closing paren is present.
function find_close_paren(s, start,    j, len, c, d, in_s, in_d) {
  len = length(s)
  d = 1
  j = start
  in_s = 0
  in_d = 0
  while (j <= len) {
    c = substr(s, j, 1)
    if (in_s) {
      if (c == sq) in_s = 0
      j++
      continue
    }
    if (in_d) {
      if (c == "\\") { j += 2; continue }
      if (c == "\042") in_d = 0
      j++
      continue
    }
    if (c == "\\") { j += 2; continue }
    if (c == sq) { in_s = 1; j++; continue }
    if (c == "\042") { in_d = 1; j++; continue }
    if (c == "(") d++
    else if (c == ")") {
      d--
      if (d == 0) return j
    }
    j++
  }
  return 0
}

# find_close_backtick returns the index of the next unescaped "`" at or after
# start in s, or 0 when none is present.
function find_close_backtick(s, start,    j, len, c) {
  len = length(s)
  j = start
  while (j <= len) {
    c = substr(s, j, 1)
    if (c == "\\") { j += 2; continue }
    if (c == "`") return j
    j++
  }
  return 0
}

# word_sub_path_text resolves every command or backtick substitution in word w
# whose inner command is a path-printing form (see sub_printed_path) to the
# path text it prints, composing any literal prefix and suffix around it, and
# leaves an unresolved substitution in place.
function word_sub_path_text(w,    rest, out, start, end, inner, sub_path, guard) {
  rest = w
  out = ""
  guard = 0
  while (match(rest, sub_re)) {
    guard++
    if (guard > 10) return w
    start = RSTART
    out = out substr(rest, 1, start - 1)
    if (substr(rest, start, 2) == "$(" || (substr(rest, start, 1) == ed && substr(rest, start + 1, 1) == "(")) {
      end = find_close_paren(rest, start + 2)
      if (end == 0) return w
      inner = substr(rest, start + 2, end - start - 2)
    } else {
      end = find_close_backtick(rest, start + 1)
      if (end == 0) return w
      inner = substr(rest, start + 1, end - start - 1)
    }
    sub_path = sub_printed_path(inner)
    if (sub_path == "") out = out substr(rest, start, end - start + 1)
    else out = out sub_path
    rest = substr(rest, end + 1)
  }
  out = out rest
  return out
}

# word_sub_charter_target returns the CHARTER.md path printed by a command or
# backtick substitution inside word w, composed with any literal prefix and
# suffix text around it, or "" when the word carries no such substitution or the
# composed path does not end in CHARTER.md. Only path-printing commands are
# allowed (see sub_printed_path); any other command reads the charter contents
# or otherwise does not print the path. So "$(echo CHARTER.md)",
# "./$(echo CHARTER.md)", "$(dirname CHARTER.md)/CHARTER.md",
# "$(ls CHARTER.md)", "$(find . -name CHARTER.md)", "$(realpath CHARTER.md)",
# "$(readlink -f CHARTER.md)", "$(basename /tmp/CHARTER.md)",
# "$(git ls-files CHARTER.md)", "$(stat -f %N CHARTER.md)",
# "$(grep -l Fixture CHARTER.md)", and "$(basename -s .txt CHARTER.md)" target
# the charter, while "$(cat CHARTER.md)", "$(git show CHARTER.md)",
# "$(grep -m1 path CHARTER.md)", "$(stat CHARTER.md)", "$(dirname CHARTER.md)",
# "$(echo CHARTER.md).bak", and "$(basename CHARTER.md .md)" are read-only
# references.
function word_sub_charter_target(w,    rest, start, end, inner, prefix, suffix, sub_path, guard) {
  rest = w
  guard = 0
  while (match(rest, /\$\(|`/)) {
    guard++
    if (guard > 10) return ""
    start = RSTART
    if (substr(rest, start, 2) == "$(") {
      end = find_close_paren(rest, start + 2)
      if (end == 0) return ""
      inner = substr(rest, start + 2, end - start - 2)
    } else {
      end = find_close_backtick(rest, start + 1)
      if (end == 0) return ""
      inner = substr(rest, start + 1, end - start - 1)
    }
    prefix = substr(rest, 1, start - 1)
    suffix = substr(rest, end + 1)
    sub_path = sub_printed_path(inner)
    if (sub_path == "") return ""
    rest = prefix sub_path suffix
  }
  if (rest != w) return charter_target(rest)
  return ""
}

# substitution_or_literal_target returns the composed path a path-printing
# substitution names when it ends in CHARTER.md, or the word itself when it is a
# literal CHARTER.md path or a brace/glob expansion that can expand to it, so a
# word ending in CHARTER.md with a substitution in its prefix resolves to the
# composed path rather than the unexpanded text.
function substitution_or_literal_target(w,    rw) {
  rw = word_sub_charter_target(w)
  if (rw != "") return rw
  return charter_target(w)
}

# word_literal_target resolves a target while honoring single quotes: a word
# the lexer recorded as starting single-quoted (WSQ is 1) is a literal, so a
# `$(...)` or backtick inside it is not expanded and only a literal CHARTER.md
# path matches.
function word_literal_target(uid, seg, j,    w) {
  w = W[uid, seg, j]
  if (WSQ[uid, seg, j] == 1) {
    if (ends_charter(w) && !word_has_glob_meta(w)) return w
    return ""
  }
  return substitution_or_literal_target(w)
}

# word_target_value returns the CHARTER.md target a word names through a literal
# path, a path-printing substitution, or a bound charter variable, skipping
# substitution and variable resolution for a single-quoted word.
function word_target_value(uid, seg, j,    w, rw) {
  w = W[uid, seg, j]
  rw = word_literal_target(uid, seg, j)
  if (rw != "") return rw
  if (WSQ[uid, seg, j] != 1 && word_refs_chartervar(uid, w)) return chartervar_value(uid, w)
  return ""
}

# redirect_target_value resolves a redirection target the same way, reading the
# R word and its RWSQ flag.
function redirect_target_value(uid, seg, j,    w, rw) {
  w = R[uid, seg, j]
  if (RWSQ[uid, seg, j] == 1) {
    if (ends_charter(w) && !word_has_glob_meta(w)) return w
    return ""
  }
  rw = substitution_or_literal_target(w)
  if (rw != "") return rw
  if (word_refs_chartervar(uid, w)) return chartervar_value(uid, w)
  return ""
}

function base_name(s,    b) {
  b = s
  sub(/^.*\//, "", b)
  return b
}

function is_assignment(s) {
  return s ~ /^[A-Za-z_][A-Za-z0-9_]*=/
}

function is_wrapper(s,    b) {
  b = base_name(s)
  return (b == "command" || b == "env" || b == "sudo" || b == "nohup" || b == "time" || b == "exec" || b == "nice" || b == "timeout" || b == "setsid" || b == "stdbuf" || b == "watch" || b == "flock" || b == "chroot" || b == "runuser" || b == "doas" || b == "ionice" || b == "taskset" || b == "unshare" || b == "strace" || b == "busybox" || b == "su")
}

function is_reserved(s) {
  return (s == "if" || s == "then" || s == "else" || s == "elif" || s == "fi" || s == "do" || s == "done" || s == "while" || s == "until" || s == "for" || s == "case" || s == "esac" || s == "select" || s == "function" || s == "{" || s == "}" || s == "!" || s == "in")
}

function wrapper_option_takes_operand(wrap, opt) {
  if (wrap == "sudo")
    return (opt == "-u" || opt == "-g" || opt == "-h" || opt == "-p" || opt == "-C" || opt == "-D" || opt == "-R" || opt == "-T" || opt == "-U" || opt == "-r" || opt == "-t" || opt == "-a" || opt == "--user" || opt == "--group" || opt == "--host" || opt == "--prompt" || opt == "--close-from" || opt == "--chdir" || opt == "--chroot" || opt == "--command-timeout" || opt == "--other-user" || opt == "--role" || opt == "--type" || opt == "--auth-type")
  if (wrap == "env")
    return (opt == "-u" || opt == "-C" || opt == "-S" || opt == "-P" || opt == "-a" || opt == "--unset" || opt == "--chdir" || opt == "--split-string" || opt == "--argv0")
  if (wrap == "time")
    return (opt == "-f" || opt == "-o" || opt == "--format" || opt == "--output")
  if (wrap == "exec")
    return (opt == "-a")
  if (wrap == "nice")
    return (opt == "-n" || opt == "--adjustment")
  if (wrap == "timeout")
    return (opt == "-k" || opt == "-s" || opt == "--kill-after" || opt == "--signal")
  if (wrap == "stdbuf")
    return (opt == "-i" || opt == "-o" || opt == "-e" || opt == "--input" || opt == "--output" || opt == "--error")
  if (wrap == "watch")
    return (opt == "-n" || opt == "--interval")
  if (wrap == "flock")
    return (opt == "-w" || opt == "--timeout" || opt == "-E" || opt == "--conflict-exit-code")
  if (wrap == "chroot")
    return (opt == "--userspec" || opt == "--groups")
  if (wrap == "runuser" || wrap == "su")
    return (opt == "-u" || opt == "-g" || opt == "-G" || opt == "-s" || opt == "-w" || opt == "--user" || opt == "--group" || opt == "--supp-group" || opt == "--shell" || opt == "--whitelist-environment")
  if (wrap == "doas")
    return (opt == "-C" || opt == "-u")
  if (wrap == "ionice")
    return (opt == "-c" || opt == "-n" || opt == "-p" || opt == "-P" || opt == "-u" || opt == "--class" || opt == "--classdata" || opt == "--pid" || opt == "--pgid" || opt == "--uid")
  if (wrap == "taskset")
    return (opt == "-c" || opt == "--cpu-list" || opt == "-p" || opt == "--pid")
  if (wrap == "unshare")
    return (opt == "-S" || opt == "--setuid" || opt == "-G" || opt == "--setgid" || opt == "-R" || opt == "--root" || opt == "--propagation" || opt == "--map-user" || opt == "--map-group" || opt == "--map-users" || opt == "--map-groups" || opt == "--setgroups")
  if (wrap == "strace")
    return (opt == "-o" || opt == "--output" || opt == "-e" || opt == "--trace" || opt == "--expr" || opt == "-p" || opt == "--attach" || opt == "-s" || opt == "--string-limit" || opt == "-u" || opt == "--user" || opt == "-a" || opt == "--columns" || opt == "-b" || opt == "--detach-on" || opt == "-I" || opt == "--interruptible" || opt == "-P" || opt == "--trace-path" || opt == "-S" || opt == "--sortby" || opt == "-U" || opt == "--summary-sort-by" || opt == "-E" || opt == "--env" || opt == "-X" || opt == "--const-print-style" || opt == "--status")
  return 0
}

function xargs_option_takes_operand(opt) {
  return (opt == "-I" || opt == "-E" || opt == "-L" || opt == "-n" || opt == "-P" || opt == "-s" || opt == "-a" || opt == "-d" || opt == "--replace" || opt == "--eof" || opt == "--max-lines" || opt == "--max-args" || opt == "--max-procs" || opt == "--max-chars" || opt == "--arg-file" || opt == "--delimiter" || opt == "--process-slot-var")
}

# replace_all returns s with every literal occurrence of from replaced by to.
function replace_all(s, from, to,    out, pos) {
  if (from == "") return s
  out = ""
  while ((pos = index(s, from)) > 0) {
    out = out substr(s, 1, pos - 1) to
    s = substr(s, pos + length(from))
  }
  return out s
}

# shell_quote_word returns s wrapped in single quotes, escaping any single
# quote it carries, so a word reconstructed into a rescan string stays one word.
function shell_quote_word(s,    out, i, c) {
  out = sq
  for (i = 1; i <= length(s); i++) {
    c = substr(s, i, 1)
    if (c == sq) out = out sq "\\" sq sq
    else out = out c
  }
  return out sq
}

# normalize_target resolves backslash escapes the shell would remove from an
# emitted path and turns the escaped-dollar marker back into a literal dollar,
# so a target such as \CHARTER.md resolves to CHARTER.md.
function normalize_target(s,    out, i, len, c) {
  out = ""
  len = length(s)
  i = 1
  while (i <= len) {
    c = substr(s, i, 1)
    if (c == "\\") {
      if (i < len) {
        out = out substr(s, i + 1, 1)
        i += 2
        continue
      }
      out = out "\\"
      i++
      continue
    }
    if (c == ed) { out = out "$"; i++; continue }
    out = out c
    i++
  }
  return out
}

# emit_target prints a detected CHARTER.md mutation target and counts it, so a
# suppressed rescan can tell whether it would have emitted one.
function emit_target(s) {
  s = normalize_target(s)
  charter_prints++
  if (suppress_print == 0) print s
}


function is_mutator_simple(s,    b) {
  b = base_name(s)
  return (b == "tee" || b == "mv" || b == "cp" || b == "rm" || b == "ln" || b == "truncate")
}

function range_has_word(uid, seg, start, end, target,    k) {
  for (k = start; k <= end; k++)
    if (W[uid, seg, k] == target) return 1
  return 0
}

function range_has_charter_word(uid, seg, start, end,    k) {
  for (k = start; k <= end; k++)
    if (word_target_value(uid, seg, k) != "") return 1
  return 0
}

function range_has_placeholder(uid, seg, start, end,    k) {
  for (k = start; k <= end; k++)
    if (index(W[uid, seg, k], "{}") > 0) return 1
  return 0
}

function supplied_has_path(uid, seg, start, end) {
  return (range_has_placeholder(uid, seg, start, end) || range_has_charter_word(uid, seg, start, end))
}

function word_refs_positional(w) {
  return (w ~ /\$[0-9@*]/ || w ~ /\$\{[0-9@*]/)
}

function word_refs_shellvar(w) {
  return (w ~ /\$[A-Za-z_]/ || w ~ /\$\{[A-Za-z_]/)
}

# add_dv_index records that variable name (for scan invocation uid) can carry
# positional parameter idx.
function add_dv_index(uid, name, idx) {
  if (!DV_IDX[uid, name, idx]) {
    DV_IDX[uid, name, idx] = 1
    DV_LIST[uid, name] = DV_LIST[uid, name] "," idx
  }
}

# bind_var_from_word records the positional indices that a word (an assignment
# value or for-loop list) binds into shell variable name.
function bind_var_from_word(uid, name, val,    rest, m, inner) {
  rest = val
  while (match(rest, /\$(\{[^}]*\}|[0-9]+|[@*])/)) {
    m = substr(rest, RSTART, RLENGTH)
    rest = substr(rest, RSTART + RLENGTH)
    inner = m
    sub(/^\$/, "", inner)
    if (substr(inner, 1, 1) == "{") inner = substr(inner, 2, length(inner) - 2)
    if (inner == "@" || inner == "*") {
      DV_ALL[uid, name] = 1
    } else if (inner ~ /^[0-9]+$/) {
      add_dv_index(uid, name, inner)
    } else if (inner ~ /^[0-9]+/) {
      match(inner, /^[0-9]+/)
      add_dv_index(uid, name, substr(inner, 1, RLENGTH))
    }
  }
}

# note_word_indices records, on the positional owner of the current scan uid,
# every positional index a word directly references ($1, ${2}, $@, ...). The
# owner is the immediate inner scan uid for an sh -c script, or the inherited
# owner for eval and env -S, whose strings share the surrounding positional
# parameters.
function note_word_indices(uid, w,    rest, m, inner, o) {
  o = POS_OWNER[uid]
  if (o == 0 || SHC_CHILD[uid]) o = uid
  rest = w
  while (match(rest, /\$(\{[^}]*\}|[0-9]+|[@*])/)) {
    m = substr(rest, RSTART, RLENGTH)
    rest = substr(rest, RSTART + RLENGTH)
    inner = m
    sub(/^\$/, "", inner)
    if (substr(inner, 1, 1) == "{") inner = substr(inner, 2, length(inner) - 2)
    if (inner == "@" || inner == "*") {
      POS_ALL[o] = 1
    } else if (inner ~ /^[0-9]+$/) {
      POS_IDX[o, inner] = 1
    } else if (inner ~ /^[0-9]+/) {
      match(inner, /^[0-9]+/)
      POS_IDX[o, substr(inner, 1, RLENGTH)] = 1
    }
  }
}

# note_derived_indices records the positional indices carried by any derived
# shell variable a word references.
function note_derived_indices(uid, w,    rest, m, inner, name, arr, cnt, i, o, src) {
  o = pos_owner_of(uid)
  rest = w
  while (match(rest, /\$(\{[A-Za-z_][A-Za-z0-9_]*\}|[A-Za-z_][A-Za-z0-9_]*)/)) {
    m = substr(rest, RSTART, RLENGTH)
    rest = substr(rest, RSTART + RLENGTH)
    name = m
    sub(/^\$/, "", name)
    if (substr(name, 1, 1) == "{") name = substr(name, 2, length(name) - 2)
    src = dv_owner(uid, name)
    if (src) {
      if (DV_ALL[src, name]) POS_ALL[o] = 1
      if (DV_LIST[src, name] != "") {
        cnt = split(DV_LIST[src, name], arr, ",")
        for (i = 1; i <= cnt; i++)
          if (arr[i] != "") POS_IDX[o, arr[i]] = 1
      }
    }
  }
}

# record_mut_reach records positional reach for the arguments of a mutating
# command, the same way the generic segment fallthrough does.
function record_mut_reach(uid, seg, start, end,    j, w) {
  for (j = start; j <= end; j++) {
    w = W[uid, seg, j]
    if (word_refs_positional(w)) {
      pos_hits++
      note_word_indices(uid, w)
    }
    if (word_derived_shellvar(uid, w)) {
      dvar_hits++
      note_derived_indices(uid, w)
    }
  }
}

# cv_lookup walks the binding-owner chain from scan invocation uid and returns
# the first CHARTER.md path bound to shell variable name. CV_OWNER links a
# nested scan (eval, sh -c, env -S, command substitution) to the enclosing scan
# that created it, so a variable the enclosing scan bound to the charter still
# resolves inside the nested scan.
function cv_lookup(uid, name,    o, guard) {
  o = uid
  guard = 0
  while (o != 0 && guard < 64) {
    if (CV[o, name] != "") return CV[o, name]
    o = CV_OWNER[o]
    guard++
  }
  return ""
}

# word_refs_chartervar reports whether w references a shell variable this scan
# invocation or an enclosing one bound to a CHARTER.md path. chartervar_value
# returns the first such bound path, so a mutation through the variable reaches
# the charter target.
function word_refs_chartervar(uid, w,    i, len, c, j, name) {
  len = length(w)
  i = 1
  while (i <= len) {
    c = substr(w, i, 1)
    if (c == "$") {
      if (substr(w, i + 1, 1) == "{") {
        j = index(substr(w, i + 2), "}")
        if (j > 0) {
          name = substr(w, i + 2, j - 1)
          if (name ~ /^[A-Za-z_][A-Za-z0-9_]*$/ && cv_lookup(uid, name) != "") return 1
        }
      } else if (substr(w, i + 1, 1) ~ /[A-Za-z_]/) {
        j = i + 1
        while (j <= len && substr(w, j, 1) ~ /[A-Za-z0-9_]/) j++
        name = substr(w, i + 1, j - i - 1)
        if (cv_lookup(uid, name) != "") return 1
      }
    }
    i++
  }
  return 0
}

function chartervar_value(uid, w,    i, len, c, j, name, v) {
  len = length(w)
  i = 1
  while (i <= len) {
    c = substr(w, i, 1)
    if (c == "$") {
      if (substr(w, i + 1, 1) == "{") {
        j = index(substr(w, i + 2), "}")
        if (j > 0) {
          name = substr(w, i + 2, j - 1)
          if (name ~ /^[A-Za-z_][A-Za-z0-9_]*$/) {
            v = cv_lookup(uid, name)
            if (v != "") return v
          }
        }
      } else if (substr(w, i + 1, 1) ~ /[A-Za-z_]/) {
        j = i + 1
        while (j <= len && substr(w, j, 1) ~ /[A-Za-z0-9_]/) j++
        name = substr(w, i + 1, j - i - 1)
        v = cv_lookup(uid, name)
        if (v != "") return v
      }
    }
    i++
  }
  return ""
}

# vv_lookup walks the binding-owner chain from scan invocation uid and returns
# the first literal value bound to shell variable name by an assignment or a
# for-loop header, so a command word written through a variable such as
# `X=rm; $X CHARTER.md` resolves to the command the shell runs.
function vv_lookup(uid, name,    o, guard) {
  o = uid
  guard = 0
  while (o != 0 && guard < 64) {
    if (VV[o, name] != "") return VV[o, name]
    o = CV_OWNER[o]
    guard++
  }
  return ""
}

# expand_var_bindings_once replaces every $name or ${name} in s whose variable
# vv_lookup resolves with that bound value, leaving other text unchanged.
function expand_var_bindings_once(uid, s,    out, i, len, c, j, name, val) {
  out = ""
  len = length(s)
  i = 1
  while (i <= len) {
    c = substr(s, i, 1)
    if (c == "$") {
      if (substr(s, i + 1, 1) == "{") {
        j = index(substr(s, i + 2), "}")
        if (j > 0) {
          name = substr(s, i + 2, j - 1)
          if (name ~ /^[A-Za-z_][A-Za-z0-9_]*$/) {
            val = vv_lookup(uid, name)
            if (val != "") {
              out = out val
              i = i + 2 + j
              continue
            }
          }
        }
      } else if (substr(s, i + 1, 1) ~ /[A-Za-z_]/) {
        j = i + 1
        while (j <= len && substr(s, j, 1) ~ /[A-Za-z0-9_]/) j++
        name = substr(s, i + 1, j - i - 1)
        val = vv_lookup(uid, name)
        if (val != "") {
          out = out val
          i = j
          continue
        }
      }
    }
    out = out c
    i++
  }
  return out
}

# expand_var_bindings resolves bound shell-variable values to a fixed point so
# chained assignments such as `X=rm; Y=$X; $Y CHARTER.md` reduce to `rm`.
function expand_var_bindings(uid, s,    cur, nxt, guard) {
  cur = s
  guard = 0
  while (guard < 10) {
    nxt = expand_var_bindings_once(uid, cur)
    if (nxt == cur) return cur
    cur = nxt
    guard++
  }
  return cur
}

# expand_charter_vars replaces every $name or ${name} in s whose variable is
# bound to a CHARTER.md path through cv_lookup with that path, leaving other
# text unchanged. Callers apply it only where the shell expands variables:
# non-single-quoted feeder words, unquoted here-doc bodies, non-single-quoted
# here-strings, and unquoted xargs feeder tokens.
function expand_charter_vars(uid, s,    out, i, len, c, j, name, val) {
  out = ""
  len = length(s)
  i = 1
  while (i <= len) {
    c = substr(s, i, 1)
    if (c == "$") {
      if (substr(s, i + 1, 1) == "{") {
        j = index(substr(s, i + 2), "}")
        if (j > 0) {
          name = substr(s, i + 2, j - 1)
          if (name ~ /^[A-Za-z_][A-Za-z0-9_]*$/) {
            val = cv_lookup(uid, name)
            if (val != "") {
              out = out val
              i = i + 2 + j
              continue
            }
          }
        }
      } else if (substr(s, i + 1, 1) ~ /[A-Za-z_]/) {
        j = i + 1
        while (j <= len && substr(s, j, 1) ~ /[A-Za-z0-9_]/) j++
        name = substr(s, i + 1, j - i - 1)
        val = cv_lookup(uid, name)
        if (val != "") {
          out = out val
          i = j
          continue
        }
      }
    }
    out = out c
    i++
  }
  return out
}

# heredoc_text applies the backslash escapes an unquoted here-doc body
# performs before the downstream shell reads it: \\ becomes a literal
# backslash, \` a literal backtick, \$ an escaped-dollar marker, and a
# backslash-newline is removed; any other backslash stays for the shell.
function heredoc_text(s,    out, i, len, c, nxt) {
  out = ""
  len = length(s)
  i = 1
  while (i <= len) {
    c = substr(s, i, 1)
    if (c != "\\") { out = out c; i++; continue }
    if (i == len) { out = out "\\"; i++; continue }
    nxt = substr(s, i + 1, 1)
    if (nxt == "$") { out = out ed; i += 2; continue }
    if (nxt == "\\") { out = out "\\"; i += 2; continue }
    if (nxt == "`") { out = out "`"; i += 2; continue }
    if (nxt == "\n") { i += 2; continue }
    out = out "\\" nxt
    i += 2
  }
  return out
}

# mark_tokens prefixes each whitespace-separated token of s with marker so the
# xargs feeder token loop can keep quoted or already-resolved tokens out of
# variable expansion.
function mark_tokens(s, marker,    out, rest, tok) {
  out = ""
  rest = s
  while (match(rest, /[^ \t\r\n]+/)) {
    tok = substr(rest, RSTART, RLENGTH)
    rest = substr(rest, RSTART + RLENGTH)
    out = out " " marker tok
  }
  return out
}

function note_charter_binding(uid, name, val,    v) {
  v = substitution_or_literal_target(val)
  if (v != "") {
    CV[uid, name] = v
  } else if (word_refs_chartervar(uid, val)) {
    v = chartervar_value(uid, val)
    if (v != "") CV[uid, name] = v
  }
}

# clear_var_bindings drops every CHARTER.md, literal-value, and positional
# binding recorded for shell variable name on scan invocation uid, so a later
# assignment or for-loop header that binds a non-charter or non-positional
# value does not leave the earlier binding behind.
function clear_var_bindings(uid, name,    key, parts, n, tmp, i, k) {
  delete CV[uid, name]
  delete VV[uid, name]
  for (k = 1; k <= NVVE[uid, name]; k++) delete VVE[uid, name, k]
  delete NVVE[uid, name]
  delete DV[uid, name]
  delete DV_ALL[uid, name]
  delete DV_LIST[uid, name]
  n = 0
  for (key in DV_IDX) {
    split(key, parts, SUBSEP)
    if (parts[1] + 0 == uid && parts[2] == name) { n++; tmp[n] = key }
  }
  for (i = 1; i <= n; i++) delete DV_IDX[tmp[i]]
}

# expand_assignment_value expands a value once as the shell does at assignment
# or for-header time. A single-quoted word stays literal, so a later expansion
# of the variable never re-expands $name or $(...) that the shell left literal.
function expand_assignment_value(uid, val, single_quoted,    out) {
  if (single_quoted) return val
  out = word_sub_printed_once(val, uid)
  out = expand_var_bindings_once(uid, out)
  return out
}

# bind_assignment_word records the positional and CHARTER.md bindings of one
# assignment-shaped word (name=value), clearing the earlier bindings for the
# name so a reassignment to a non-charter or non-positional value replaces them.
function bind_assignment_word(uid, w, single_quoted,    eq, name, raw, val) {
  eq = index(w, "=")
  name = substr(w, 1, eq - 1)
  raw = substr(w, eq + 1)
  val = expand_assignment_value(uid, raw, single_quoted)
  clear_var_bindings(uid, name)
  VV[uid, name] = val
  if (!single_quoted && word_refs_positional(raw)) {
    DV[uid, name] = 1
    bind_var_from_word(uid, name, raw)
  }
  if (single_quoted) {
    if (ends_charter(val)) CV[uid, name] = val
  } else {
    note_charter_binding(uid, name, val)
  }
}

# bind_scope_save snapshots the binding state of shell variable name on scan
# invocation uid so an assignment that applies only to one command (a leading
# assignment prefix or a wrapper option assignment) can bind it for that
# command while bind_scope_restore puts the prior state back.
function bind_scope_save(uid, name,    key, parts, k) {
  scope_top++
  S_UID[scope_top] = uid
  S_NAME[scope_top] = name
  S_CV[scope_top] = CV[uid, name]
  S_VV[scope_top] = VV[uid, name]
  S_NVVE[scope_top] = NVVE[uid, name]
  for (k = 1; k <= NVVE[uid, name]; k++)
    S_VVE[scope_top, k] = VVE[uid, name, k]
  S_DV[scope_top] = DV[uid, name]
  S_DVA[scope_top] = DV_ALL[uid, name]
  S_DVL[scope_top] = DV_LIST[uid, name]
  S_IDX[scope_top] = ""
  for (key in DV_IDX) {
    split(key, parts, SUBSEP)
    if (parts[1] + 0 == uid && parts[2] == name)
      S_IDX[scope_top] = S_IDX[scope_top] " " parts[3]
  }
}

function bind_scope_restore(base,    uid, name, key, parts, tmp, n, i, arr, cnt, k) {
  while (scope_top > base) {
    uid = S_UID[scope_top]
    name = S_NAME[scope_top]
    if (S_CV[scope_top] != "") CV[uid, name] = S_CV[scope_top]
    else delete CV[uid, name]
    if (S_VV[scope_top] != "") VV[uid, name] = S_VV[scope_top]
    else delete VV[uid, name]
    for (k = 1; k <= NVVE[uid, name]; k++) delete VVE[uid, name, k]
    NVVE[uid, name] = S_NVVE[scope_top]
    for (k = 1; k <= S_NVVE[scope_top]; k++)
      VVE[uid, name, k] = S_VVE[scope_top, k]
    if (S_DV[scope_top] != "") DV[uid, name] = S_DV[scope_top]
    else delete DV[uid, name]
    if (S_DVA[scope_top] != "") DV_ALL[uid, name] = S_DVA[scope_top]
    else delete DV_ALL[uid, name]
    if (S_DVL[scope_top] != "") DV_LIST[uid, name] = S_DVL[scope_top]
    else delete DV_LIST[uid, name]
    n = 0
    for (key in DV_IDX) {
      split(key, parts, SUBSEP)
      if (parts[1] + 0 == uid && parts[2] == name) { n++; tmp[n] = key }
    }
    for (i = 1; i <= n; i++) delete DV_IDX[tmp[i]]
    cnt = split(S_IDX[scope_top], arr, " ")
    for (i = 1; i <= cnt; i++)
      if (arr[i] != "") DV_IDX[uid, name, arr[i]] = 1
    scope_top--
  }
}

# subshell_scope_push snapshots every binding for scan invocation uid when the
# lexer enters a (...) subshell, and subshell_scope_pop restores that snapshot
# when it leaves, so a subshell assignment neither clears nor leaks the parent
# shell bindings.
function subshell_scope_push(uid, depth,    key, parts, n) {
  sub_top++
  SUB_UID[sub_top] = uid
  SUB_DEPTH[sub_top] = depth
  n = 0
  for (key in CV) {
    split(key, parts, SUBSEP)
    if (parts[1] + 0 == uid) { n++; SUB_KIND[sub_top, n] = "CV"; SUB_KEY[sub_top, n] = key; SUB_VAL[sub_top, n] = CV[key] }
  }
  for (key in VV) {
    split(key, parts, SUBSEP)
    if (parts[1] + 0 == uid) { n++; SUB_KIND[sub_top, n] = "VV"; SUB_KEY[sub_top, n] = key; SUB_VAL[sub_top, n] = VV[key] }
  }
  for (key in NVVE) {
    split(key, parts, SUBSEP)
    if (parts[1] + 0 == uid) { n++; SUB_KIND[sub_top, n] = "NVVE"; SUB_KEY[sub_top, n] = key; SUB_VAL[sub_top, n] = NVVE[key] }
  }
  for (key in VVE) {
    split(key, parts, SUBSEP)
    if (parts[1] + 0 == uid) { n++; SUB_KIND[sub_top, n] = "VVE"; SUB_KEY[sub_top, n] = key; SUB_VAL[sub_top, n] = VVE[key] }
  }
  for (key in DV) {
    split(key, parts, SUBSEP)
    if (parts[1] + 0 == uid) { n++; SUB_KIND[sub_top, n] = "DV"; SUB_KEY[sub_top, n] = key; SUB_VAL[sub_top, n] = DV[key] }
  }
  for (key in DV_ALL) {
    split(key, parts, SUBSEP)
    if (parts[1] + 0 == uid) { n++; SUB_KIND[sub_top, n] = "DV_ALL"; SUB_KEY[sub_top, n] = key; SUB_VAL[sub_top, n] = DV_ALL[key] }
  }
  for (key in DV_LIST) {
    split(key, parts, SUBSEP)
    if (parts[1] + 0 == uid) { n++; SUB_KIND[sub_top, n] = "DV_LIST"; SUB_KEY[sub_top, n] = key; SUB_VAL[sub_top, n] = DV_LIST[key] }
  }
  for (key in DV_IDX) {
    split(key, parts, SUBSEP)
    if (parts[1] + 0 == uid) { n++; SUB_KIND[sub_top, n] = "DV_IDX"; SUB_KEY[sub_top, n] = key; SUB_VAL[sub_top, n] = DV_IDX[key] }
  }
  SUB_N[sub_top] = n
}

function subshell_scope_pop(uid,    key, parts, n, i, kind, keys, kn) {
  kn = 0
  for (key in CV) { split(key, parts, SUBSEP); if (parts[1] + 0 == uid) keys[++kn] = key }
  for (i = 1; i <= kn; i++) delete CV[keys[i]]
  kn = 0
  for (key in VV) { split(key, parts, SUBSEP); if (parts[1] + 0 == uid) keys[++kn] = key }
  for (i = 1; i <= kn; i++) delete VV[keys[i]]
  kn = 0
  for (key in NVVE) { split(key, parts, SUBSEP); if (parts[1] + 0 == uid) keys[++kn] = key }
  for (i = 1; i <= kn; i++) delete NVVE[keys[i]]
  kn = 0
  for (key in VVE) { split(key, parts, SUBSEP); if (parts[1] + 0 == uid) keys[++kn] = key }
  for (i = 1; i <= kn; i++) delete VVE[keys[i]]
  kn = 0
  for (key in DV) { split(key, parts, SUBSEP); if (parts[1] + 0 == uid) keys[++kn] = key }
  for (i = 1; i <= kn; i++) delete DV[keys[i]]
  kn = 0
  for (key in DV_ALL) { split(key, parts, SUBSEP); if (parts[1] + 0 == uid) keys[++kn] = key }
  for (i = 1; i <= kn; i++) delete DV_ALL[keys[i]]
  kn = 0
  for (key in DV_LIST) { split(key, parts, SUBSEP); if (parts[1] + 0 == uid) keys[++kn] = key }
  for (i = 1; i <= kn; i++) delete DV_LIST[keys[i]]
  kn = 0
  for (key in DV_IDX) { split(key, parts, SUBSEP); if (parts[1] + 0 == uid) keys[++kn] = key }
  for (i = 1; i <= kn; i++) delete DV_IDX[keys[i]]
  n = SUB_N[sub_top]
  for (i = 1; i <= n; i++) {
    kind = SUB_KIND[sub_top, i]
    key = SUB_KEY[sub_top, i]
    if (kind == "CV") CV[key] = SUB_VAL[sub_top, i]
    else if (kind == "VV") VV[key] = SUB_VAL[sub_top, i]
    else if (kind == "NVVE") NVVE[key] = SUB_VAL[sub_top, i]
    else if (kind == "VVE") VVE[key] = SUB_VAL[sub_top, i]
    else if (kind == "DV") DV[key] = SUB_VAL[sub_top, i]
    else if (kind == "DV_ALL") DV_ALL[key] = SUB_VAL[sub_top, i]
    else if (kind == "DV_LIST") DV_LIST[key] = SUB_VAL[sub_top, i]
    else if (kind == "DV_IDX") DV_IDX[key] = SUB_VAL[sub_top, i]
  }
  sub_top--
}

# record_derived_bindings records, for scan invocation uid, every shell
# variable that a segment binds to a positional parameter, either through an
# assignment (f="$1") or a for-loop header (for f in "$@"), and every variable
# bound to a CHARTER.md path. Only leading assignment words of a simple
# command, export/declare/local/readonly headers, and for-loop headers bind a
# variable, so an argument that merely looks like an assignment (echo f=x)
# binds nothing. Only those variables can carry a protected target into a
# later mutation. A leading assignment that precedes a command applies only to
# the environment of that command and is scoped to the segment; a standalone
# assignment segment persists into later segments.
function record_derived_bindings(uid, seg,    n, j, k, w, name, val, cw, prefix, vv_val, cnt, expanded, sq_flag) {
  n = NW[uid, seg]
  prefix = 0
  for (j = 1; j <= n; j++) {
    w = W[uid, seg, j]
    if (is_reserved(w)) continue
    if (w ~ /^[A-Za-z_][A-Za-z0-9_]*=/) continue
    prefix = 1
    break
  }
  for (j = 1; j <= n; j++) {
    w = W[uid, seg, j]
    if (is_reserved(w)) continue
    if (w ~ /^[A-Za-z_][A-Za-z0-9_]*=/) {
      name = substr(w, 1, index(w, "=") - 1)
      if (prefix) {
        bind_scope_save(uid, name)
        if (!PHAS[uid, seg, name]) {
          PHAS[uid, seg, name] = 1
          PVV[uid, seg, name] = VV[uid, name]
          PNVVE[uid, seg, name] = NVVE[uid, name]
          for (k = 1; k <= NVVE[uid, name]; k++)
            PVVE[uid, seg, name, k] = VVE[uid, name, k]
        }
      }
      sq_flag = (WSQ[uid, seg, j] == 1 || WSQC[uid, seg, j] == 1) ? 1 : 0
      bind_assignment_word(uid, w, sq_flag)
      continue
    }
    break
  }
  cw = 1
  while (cw <= n && (is_assignment(W[uid, seg, cw]) || (is_reserved(W[uid, seg, cw]) && W[uid, seg, cw] != "for"))) cw++
  if (cw <= n && (W[uid, seg, cw] == "export" || W[uid, seg, cw] == "declare" || W[uid, seg, cw] == "local" || W[uid, seg, cw] == "readonly")) {
    for (k = cw + 1; k <= n; k++) {
      w = W[uid, seg, k]
      if (w ~ /^-/) continue
      if (w ~ /^[A-Za-z_][A-Za-z0-9_]*=/) {
        sq_flag = (WSQ[uid, seg, k] == 1 || WSQC[uid, seg, k] == 1) ? 1 : 0
        bind_assignment_word(uid, w, sq_flag)
      } else break
    }
  }
  if (cw + 2 <= n && W[uid, seg, cw] == "for" && W[uid, seg, cw + 2] == "in") {
    name = W[uid, seg, cw + 1]
    clear_var_bindings(uid, name)
    vv_val = ""
    cnt = 0
    for (val = cw + 3; val <= n; val++) {
      w = W[uid, seg, val]
      sq_flag = (WSQ[uid, seg, val] == 1 || WSQC[uid, seg, val] == 1) ? 1 : 0
      expanded = expand_assignment_value(uid, w, sq_flag)
      if (vv_val != "") vv_val = vv_val " "
      vv_val = vv_val expanded
      cnt++
      VVE[uid, name, cnt] = expanded
    }
    NVVE[uid, name] = cnt
    if (vv_val != "") VV[uid, name] = vv_val
    for (val = cw + 3; val <= n; val++) {
      w = W[uid, seg, val]
      sq_flag = (WSQ[uid, seg, val] == 1 || WSQC[uid, seg, val] == 1) ? 1 : 0
      expanded = expand_assignment_value(uid, w, sq_flag)
      if (!sq_flag && word_refs_positional(w)) {
        DV[uid, name] = 1
        bind_var_from_word(uid, name, w)
      }
      if (sq_flag) {
        if (ends_charter(expanded)) CV[uid, name] = expanded
      } else {
        note_charter_binding(uid, name, expanded)
      }
    }
  }
}

# word_derived_shellvar returns true when w references a shell variable that
# this scan invocation bound to a positional parameter.
function pos_owner_of(uid,    o) {
  o = POS_OWNER[uid]
  if (o == 0) o = uid
  return o
}

function dv_owner(uid, name,    o) {
  if (DV[uid, name]) return uid
  o = POS_OWNER[uid]
  if (o != 0 && o != uid && DV[o, name]) return o
  return 0
}

function word_derived_shellvar(uid, w,    rest, name) {
  rest = w
  while (match(rest, /\$[A-Za-z_][A-Za-z0-9_]*/)) {
    name = substr(rest, RSTART + 1, RLENGTH - 1)
    if (dv_owner(uid, name)) return 1
    rest = substr(rest, RSTART + RLENGTH)
  }
  rest = w
  while (match(rest, /\$\{[A-Za-z_][A-Za-z0-9_]*\}/)) {
    name = substr(rest, RSTART + 2, RLENGTH - 3)
    if (dv_owner(uid, name)) return 1
    rest = substr(rest, RSTART + RLENGTH)
  }
  return 0
}

# positional_reach decides whether the inner command mutations reach the
# supplied positional target: directly, or through a shell variable that the
# inner command derived from the positional parameters.
function positional_reach(inner, pos_before, dvar_before) {
  return (pos_hits > pos_before || dvar_hits > dvar_before)
}

function inner_refs_positional(inner) {
  return (inner ~ /\$[0-9@*]/ || inner ~ /\$\{[0-9@*]/)
}

function inner_refs_placeholder(inner) {
  return inner ~ /\{\}/
}

# find_inner_arg_reach reports the enclosing positional and derived reach a
# find -exec inner sh -c script carries. For each positional the inner script
# mutates, map it to the find-supplied word at j + 2 + idx and note the
# enclosing positional or derived reference of that word on the owner. A script word the
# enclosing shell expands also reaches the owner directly, so a positional or
# derived reach recorded while scanning it counts; a single-quoted script word
# is the inner sh own text and only its mapped find-supplied words count.
function find_inner_arg_reach(uid, seg, j, n, child_uid, pos_before, dvar_before, script_sq,    key, parts, idx, t, reached) {
  reached = 0
  if (POS_ALL[child_uid]) {
    for (t = j + 3; t <= n; t++)
      if (note_sh_arg_reach(uid, W[uid, seg, t]) || index(W[uid, seg, t], "{}") > 0) reached = 1
  }
  for (key in POS_IDX) {
    split(key, parts, SUBSEP)
    if (parts[1] + 0 == child_uid) {
      idx = parts[2] + 0
      t = j + 2 + idx
      if (t >= j + 2 && t <= n)
        if (note_sh_arg_reach(uid, W[uid, seg, t]) || index(W[uid, seg, t], "{}") > 0) reached = 1
    }
  }
  if (!script_sq && positional_reach("", pos_before, dvar_before)) reached = 1
  return reached
}

# inner_reaches_supplied decides whether an inner command of a wrapper (sh -c,
# eval, or env -S) can actually reach the CHARTER path that find -exec supplies
# through `{}` or xargs appends from the pipeline, instead of only naming other
# targets. mode is "sh" for sh -c/eval and "envs" for env -S. arg_reach is set
# when a find -exec inner sh -c script word carries an enclosing positional or
# derived reference; shared_supplied is set when an eval shares enclosing
# positional parameters that were supplied.
function inner_reaches_supplied(uid, seg, start, end, inner, ctx, mode, pos_before, dvar_before, arg_reach, shared_supplied,    o) {
  if (ctx == "") return 1
  if (mode == "envs") {
    if (ctx == "find") {
      o = pos_owner_of(uid)
      if (supplied_has_path(uid, seg, start, end) || inner_refs_placeholder(inner)) return 1
      if (POS_SUPPLIED[o] && positional_reach(inner, pos_before, dvar_before)) return 1
      return 0
    }
    return 1
  }
  if (ctx == "find" && inner_refs_placeholder(inner)) return 1
  if (ctx == "find") {
    if (arg_reach) return 1
    if (shared_supplied && positional_reach(inner, pos_before, dvar_before)) return 1
    if (inner_refs_positional(inner) && positional_reach(inner, pos_before, dvar_before) && supplied_has_path(uid, seg, start, end)) return 1
    return 0
  }
  if (!inner_refs_positional(inner)) return 0
  if (!positional_reach(inner, pos_before, dvar_before)) return 0
  return 1
}

function lex_flush(    k) {
  if (!lex_inw) return
  if (lex_expect == 1) {
    k = ++RCNT[lex_uid, lex_seg]
    R[lex_uid, lex_seg, k] = lex_w
    RWSQ[lex_uid, lex_seg, k] = lex_sq
  } else if (lex_expect == 0) {
    k = ++NW[lex_uid, lex_seg]
    W[lex_uid, lex_seg, k] = lex_w
    WSQ[lex_uid, lex_seg, k] = lex_sq
    WDQ[lex_uid, lex_seg, k] = lex_dq
    WSQC[lex_uid, lex_seg, k] = lex_sqc
  } else if (lex_expect == 2) {
    if (substr(lex_w, 1, 2) == "<(") {
      k = ++NPSF[lex_uid, lex_seg]
      PSF[lex_uid, lex_seg, k] = lex_w
    }
  } else if (lex_expect == 3) {
    if (HS[lex_uid, lex_seg] != "") {
      HS[lex_uid, lex_seg] = HS[lex_uid, lex_seg] " " lex_w
      if (lex_sq != 1) HSSQ[lex_uid, lex_seg] = 0
    } else {
      HS[lex_uid, lex_seg] = lex_w
      HSSQ[lex_uid, lex_seg] = lex_sq
    }
  }
  lex_expect = 0
  lex_w = ""
  lex_inw = 0
  lex_sq = 0
  lex_dq = 0
  lex_sqc = 0
}

function lex_new_segment(is_pipe,    old) {
  old = lex_seg
  lex_seg++
  PP[lex_uid, lex_seg] = is_pipe ? old : 0
  SEG_DEPTH[lex_uid, lex_seg] = lex_depth
}

# print_positional_targets prints the CHARTER.md positional arguments supplied
# to a sh -c inner script that the inner mutation actually reaches. child_uid
# is the scan invocation of the inner script; positional indices recorded under
# its positional owner name only the mutated argument.
function print_positional_targets(uid, seg, j, n, child_uid,    key, parts, idx, t, rw, o) {
  o = pos_owner_of(child_uid)
  if (POS_ALL[o] || POS_ALL[child_uid]) {
    for (t = j + 3; t <= n; t++) {
      rw = word_target_value(uid, seg, t)
      if (rw != "") emit_target(rw)
    }
    return
  }
  for (key in POS_IDX) {
    split(key, parts, SUBSEP)
    if (parts[1] + 0 == o || parts[1] + 0 == child_uid) {
      idx = parts[2] + 0
      t = j + 2 + idx
      if (t >= j + 2 && t <= n) {
        rw = word_target_value(uid, seg, t)
        if (rw != "") emit_target(rw)
      }
    }
  }
}

# propagate_sh_args records, under the positional owner of the enclosing scan, any
# positional reference carried by the argument token a nested sh -c script
# actually mutates, so an outer sh -c sees which of its arguments is reached.
function propagate_sh_args(uid, seg, j, n, child_uid,    key, parts, idx, t, o) {
  o = pos_owner_of(child_uid)
  if (POS_ALL[o] || POS_ALL[child_uid]) {
    for (t = j + 3; t <= n; t++)
      note_sh_arg_reach(uid, W[uid, seg, t])
    return
  }
  for (key in POS_IDX) {
    split(key, parts, SUBSEP)
    if (parts[1] + 0 == o || parts[1] + 0 == child_uid) {
      idx = parts[2] + 0
      t = j + 2 + idx
      if (t >= j + 2 && t <= n)
        note_sh_arg_reach(uid, W[uid, seg, t])
    }
  }
}

function note_sh_arg_reach(uid, w,    reached) {
  reached = 0
  if (word_refs_positional(w)) {
    note_word_indices(uid, w)
    reached = 1
  }
  if (word_derived_shellvar(uid, w)) {
    note_derived_indices(uid, w)
    reached = 1
  }
  return reached
}

function resolve_command_index(uid, seg, start, end, depth, ctx,    i, w, wrap, seen_dur, inner, t, nested, pos_before, dvar_before, o, pos_done, cpu_opt, user_opt, val) {
  resolve_mut = 0
  i = start
  while (i <= end) {
    w = W[uid, seg, i]
    if (is_assignment(w)) { i++; continue }
    if (is_reserved(w)) { i++; continue }
    if (is_wrapper(w)) {
      wrap = base_name(w)
      seen_dur = 0
      pos_done = 0
      cpu_opt = 0
      user_opt = 0
      i++
      while (i <= end) {
        w = W[uid, seg, i]
        if (w == "--") { i++; break }
        if (w ~ /^-/) {
          if ((wrap == "su" || wrap == "runuser" || wrap == "flock") && (w == "-c" || w == "--command" || w == "--session-command")) {
            if (i + 1 > end) { i = end + 1; continue }
            inner = W[uid, seg, i + 1]
            if (WSQ[uid, seg, i + 1] != 1) {
              inner = word_sub_printed_text(inner, uid)
              inner = expand_charter_vars(uid, inner)
            }
            pos_before = pos_hits
            dvar_before = dvar_hits
            pos_owner_req = 0
            cv_owner_req = uid
            nested = (inner != "") ? scan(inner, depth + 1) : 0
            resolve_mut = 0
            if (nested && inner_reaches_supplied(uid, seg, start, end, inner, ctx, "sh", pos_before, dvar_before, 0, 0)) resolve_mut = 1
            i = end + 1
            continue
          }
          if ((wrap == "su" || wrap == "runuser" || wrap == "flock") && w ~ /^--(command|session-command)=/) {
            val = index(w, "=")
            inner = substr(w, val + 1)
            if (WSQ[uid, seg, i] != 1) {
              inner = word_sub_printed_text(inner, uid)
              inner = expand_charter_vars(uid, inner)
            }
            pos_before = pos_hits
            dvar_before = dvar_hits
            pos_owner_req = 0
            cv_owner_req = uid
            nested = (inner != "") ? scan(inner, depth + 1) : 0
            resolve_mut = 0
            if (nested && inner_reaches_supplied(uid, seg, start, end, inner, ctx, "sh", pos_before, dvar_before, 0, 0)) resolve_mut = 1
            i = end + 1
            continue
          }
          if (wrap == "taskset" && (w == "-c" || w == "--cpu-list" || w ~ /^-c./ || w ~ /^--cpu-list=/)) cpu_opt = 1
          if ((wrap == "runuser" || wrap == "su") && (w == "-u" || w == "--user" || w ~ /^-u./ || w ~ /^--user=/)) user_opt = 1
          if (wrap == "env" && (w == "-S" || w == "--split-string")) {
            i++
            inner = (i <= end) ? W[uid, seg, i] : ""
            if (i <= end && WSQ[uid, seg, i] != 1) inner = expand_charter_vars(uid, inner)
            for (t = i + 1; t <= end; t++) {
              w = W[uid, seg, t]
              if (WSQ[uid, seg, t] != 1) w = expand_charter_vars(uid, w)
              inner = inner " " w
            }
            pos_before = pos_hits
            dvar_before = dvar_hits
            o = POS_OWNER[uid]
            if (o == 0) o = uid
            pos_owner_req = o
            cv_owner_req = uid
            nested = (inner != "") ? scan(inner, depth + 1) : 0
            resolve_mut = 0
            if (nested && inner_reaches_supplied(uid, seg, start, end, inner, ctx, "envs", pos_before, dvar_before, 0, 0)) resolve_mut = 1
            i = end + 1
            continue
          }
          if (wrap == "env" && w ~ /^--split-string=/) {
            inner = substr(w, 16)
            if (WSQ[uid, seg, i] != 1) inner = expand_charter_vars(uid, inner)
            for (t = i + 1; t <= end; t++) {
              w = W[uid, seg, t]
              if (WSQ[uid, seg, t] != 1) w = expand_charter_vars(uid, w)
              inner = inner " " w
            }
            pos_before = pos_hits
            dvar_before = dvar_hits
            o = POS_OWNER[uid]
            if (o == 0) o = uid
            pos_owner_req = o
            cv_owner_req = uid
            nested = (inner != "") ? scan(inner, depth + 1) : 0
            resolve_mut = 0
            if (nested && inner_reaches_supplied(uid, seg, start, end, inner, ctx, "envs", pos_before, dvar_before, 0, 0)) resolve_mut = 1
            i = end + 1
            continue
          }
          if (wrap == "env" && w ~ /^-S./) {
            inner = substr(w, 3)
            if (WSQ[uid, seg, i] != 1) inner = expand_charter_vars(uid, inner)
            for (t = i + 1; t <= end; t++) {
              w = W[uid, seg, t]
              if (WSQ[uid, seg, t] != 1) w = expand_charter_vars(uid, w)
              inner = inner " " w
            }
            pos_before = pos_hits
            dvar_before = dvar_hits
            o = POS_OWNER[uid]
            if (o == 0) o = uid
            pos_owner_req = o
            cv_owner_req = uid
            nested = (inner != "") ? scan(inner, depth + 1) : 0
            resolve_mut = 0
            if (nested && inner_reaches_supplied(uid, seg, start, end, inner, ctx, "envs", pos_before, dvar_before, 0, 0)) resolve_mut = 1
            i = end + 1
            continue
          }
          i++
          if (wrapper_option_takes_operand(wrap, w) && i <= end) i++
          continue
        }
        if (is_assignment(w)) {
          bind_scope_save(uid, substr(w, 1, index(w, "=") - 1))
          sq_flag = (WSQ[uid, seg, i] == 1 || WSQC[uid, seg, i] == 1) ? 1 : 0
          bind_assignment_word(uid, w, sq_flag)
          i++
          continue
        }
        if (wrap == "timeout" && !seen_dur) {
          seen_dur = 1
          i++
          break
        }
        if ((wrap == "flock" || wrap == "chroot") && !pos_done) {
          pos_done = 1
          i++
          continue
        }
        if (wrap == "taskset" && !pos_done && !cpu_opt) {
          pos_done = 1
          i++
          continue
        }
        if ((wrap == "su" || wrap == "runuser") && !pos_done && !user_opt) {
          pos_done = 1
          i++
          continue
        }
        break
      }
      continue
    }
    break
  }
  return i
}

# var_ref_name returns the variable name when w is a bare $name or ${name}
# reference, and "" otherwise.
function var_ref_name(w,    name) {
  if (w ~ /^\$[A-Za-z_][A-Za-z0-9_]*$/) return substr(w, 2)
  if (w ~ /^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/) {
    name = substr(w, 3)
    sub(/\}$/, "", name)
    return name
  }
  return ""
}

# nvv_owner walks the binding-owner chain from uid and returns the first scan
# invocation that bound shell variable name through a for-loop header.
function nvv_owner(uid, name,    o, guard) {
  o = uid
  guard = 0
  while (o != 0 && guard < 64) {
    if (NVVE[o, name] > 0) return o
    o = CV_OWNER[o]
    guard++
  }
  return 0
}

# normalize_command_word reduces an expanded command-word value to the command
# word the shell runs. An unquoted value is word-split, so leading assignment
# words and wrapper prefixes with their option operands are stripped before the
# command word is taken; a quoted value stays one word, so it is returned
# trimmed and unsplit.
function normalize_command_word(s, quoted,    rest, n, toks, i, w, wrap, seen_dur, pos_done, cpu_opt, user_opt) {
  sub(/^[ \t\r\n]+/, "", s)
  if (quoted) {
    sub(/[ \t\r\n]+$/, "", s)
    return s
  }
  n = 0
  rest = s
  while (match(rest, /[^ \t\r\n]+/)) {
    n++
    toks[n] = substr(rest, RSTART, RLENGTH)
    rest = substr(rest, RSTART + RLENGTH)
  }
  i = 1
  while (i <= n) {
    w = toks[i]
    if (is_assignment(w)) { i++; continue }
    if (is_reserved(w)) { i++; continue }
    if (is_wrapper(w)) {
      wrap = base_name(w)
      seen_dur = 0
      pos_done = 0
      cpu_opt = 0
      user_opt = 0
      i++
      while (i <= n) {
        w = toks[i]
        if (w == "--") { i++; break }
        if (w ~ /^-/) {
          if ((wrap == "su" || wrap == "runuser" || wrap == "flock") && (w == "-c" || w == "--command" || w == "--session-command")) {
            i += 2
            continue
          }
          if (wrap == "taskset" && (w == "-c" || w == "--cpu-list" || w ~ /^-c./ || w ~ /^--cpu-list=/)) cpu_opt = 1
          if ((wrap == "runuser" || wrap == "su") && (w == "-u" || w == "--user" || w ~ /^-u./ || w ~ /^--user=/)) user_opt = 1
          i++
          if (wrapper_option_takes_operand(wrap, w) && i <= n) i++
          continue
        }
        if (is_assignment(w)) { i++; continue }
        if (wrap == "timeout" && !seen_dur) {
          seen_dur = 1
          i++
          break
        }
        if ((wrap == "flock" || wrap == "chroot") && !pos_done) {
          pos_done = 1
          i++
          continue
        }
        if (wrap == "taskset" && !pos_done && !cpu_opt) {
          pos_done = 1
          i++
          continue
        }
        if ((wrap == "su" || wrap == "runuser") && !pos_done && !user_opt) {
          pos_done = 1
          i++
          continue
        }
        break
      }
      continue
    }
    break
  }
  if (i <= n) return toks[i]
  return ""
}

# resolve_command_candidates resolves the command word at W[uid, seg, i]
# through printed substitutions, shell-variable bindings, and charter-path
# bindings, returning one command word per value a multi-value for-loop header
# can give the variable. A single-quoted word is literal and is returned
# unchanged.
function resolve_command_candidates(uid, seg, i, out,    w, name, o, k, cnt, v, quoted) {
  w = W[uid, seg, i]
  if (WSQ[uid, seg, i] == 1) { out[1] = w; return 1 }
  quoted = WDQ[uid, seg, i]
  if (!quoted) {
    name = var_ref_name(w)
    if (name != "") {
      o = nvv_owner(uid, name)
      if (o != 0) {
        cnt = 0
        for (k = 1; k <= NVVE[o, name]; k++) {
          v = VVE[o, name, k]
          v = normalize_command_word(v, 0)
          if (v != "") { cnt++; out[cnt] = v }
        }
        if (cnt > 0) return cnt
      }
    }
  }
  w = word_sub_printed_text(w, uid)
  w = expand_var_bindings(uid, w)
  w = expand_charter_vars(uid, w)
  w = word_sub_printed_text(w, uid)
  out[1] = normalize_command_word(w, quoted)
  return 1
}

function command_mutates(uid, seg, i, n, depth, ctx,    cands, cnt, k) {
  if (i > n) return 0
  cnt = resolve_command_candidates(uid, seg, i, cands)
  for (k = 1; k <= cnt; k++)
    if (command_mutates_cmd(uid, seg, i, n, depth, ctx, cands[k])) return 1
  return 0
}

function command_mutates_cmd(uid, seg, i, n, depth, ctx, cmd,    w, base, j, mut, is_inplace, inner, pos_before, dvar_before, o, child_uid, nested, arg_reach, script_sq, cstart, cend, t, ci, repl, rw) {
  base = base_name(cmd)
  if (base == "sh" || base == "bash" || base == "dash" || base == "zsh") {
    for (j = i + 1; j <= n; j++) {
      w = W[uid, seg, j]
      if (w ~ /^-[A-Za-z]*c[A-Za-z]*$/ && j + 1 <= n) {
        inner = W[uid, seg, j + 1]
        pos_before = pos_hits
        dvar_before = dvar_hits
        child_uid = call_seq + 1
        POS_SUPPLIED[child_uid] = (j + 3 <= n) ? 1 : 0
        script_sq = (WSQ[uid, seg, j + 1] == 1)
        if (ctx != "find") SHC_CHILD[child_uid] = 1
        if (!script_sq) pos_owner_req = pos_owner_of(uid)
        else pos_owner_req = 0
        cv_owner_req = uid
        nested = scan(inner, depth + 1)
        arg_reach = 0
        if (nested && ctx == "find") arg_reach = find_inner_arg_reach(uid, seg, j, n, child_uid, pos_before, dvar_before, script_sq)
        if (nested && inner_reaches_supplied(uid, seg, i, n, inner, ctx, "sh", pos_before, dvar_before, arg_reach, 0)) return 1
        return 0
      }
    }
    return 0
  }
  if (base == "eval") {
    inner = ""
    for (j = i + 1; j <= n; j++) {
      if (j > i + 1) inner = inner " "
      inner = inner W[uid, seg, j]
    }
    if (inner == "") return 0
    pos_before = pos_hits
    dvar_before = dvar_hits
    o = pos_owner_of(uid)
    pos_owner_req = o
    cv_owner_req = uid
    nested = scan(inner, depth + 1)
    if (nested && inner_reaches_supplied(uid, seg, i, n, inner, ctx, "sh", pos_before, dvar_before, 0, POS_SUPPLIED[o])) return 1
    return 0
  }
  if (base == "find") {
    for (j = i + 1; j <= n; j++) {
      w = W[uid, seg, j]
      if (w == "-exec" || w == "-execdir" || w == "-ok" || w == "-okdir") {
        cstart = j + 1
        cend = n
        for (t = cstart; t <= n; t++) {
          if (W[uid, seg, t] == ";" || W[uid, seg, t] == "+") { cend = t - 1; break }
        }
        if (cstart <= cend) {
          ci = resolve_command_index(uid, seg, cstart, cend, depth, "find")
          if (resolve_mut) return 1
          if (command_mutates(uid, seg, ci, cend, depth, "find")) return 1
        }
      } else if (w == "-delete") {
        if (find_matches_charter(uid, seg, i + 1, n, j)) return 1
      } else if (w == "-fprint" || w == "-fprintf") {
        if (j + 1 <= n && word_target_value(uid, seg, j + 1) != "") return 1
      }
    }
    return 0
  }
  if (base == "xargs") {
    j = i + 1
    repl = ""
    while (j <= n) {
      w = W[uid, seg, j]
      if (w == "--") { j++; break }
      if (w ~ /^-/) {
        if (w == "-I" || w == "--replace") {
          if (j + 1 <= n) { j++; repl = W[uid, seg, j] }
        } else if (w ~ /^-I./) {
          repl = substr(w, 3)
        } else if (w == "-i") {
          repl = "{}"
        } else if (w ~ /^-i./) {
          repl = substr(w, 3)
        } else if (w ~ /^--replace=/) {
          repl = substr(w, 11)
        } else if (xargs_option_takes_operand(w)) {
          j++
        }
        j++
        continue
      }
      break
    }
    if (j <= n) {
      ci = resolve_command_index(uid, seg, j, n, depth, "xargs")
      mut = resolve_mut
      if (!mut && command_mutates(uid, seg, ci, n, depth, (ctx == "find") ? "find" : "xargs")) mut = 1
      if (mut) {
        if (ctx == "find") {
          for (t = 1; t <= NW[uid, seg]; t++) {
            w = W[uid, seg, t]
            if (index(w, "{}") > 0) rw = charter_target(replace_all(w, "{}", "CHARTER.md"))
            else rw = word_target_value(uid, seg, t)
            if (rw != "") emit_target(rw)
          }
        }
        return 1
      }
    }
    return 0
  }
  mut = 0
  if (is_mutator_simple(cmd)) {
    mut = 1
  } else if (base == "git") {
    for (j = i + 1; j <= n; j++) {
      w = W[uid, seg, j]
      if (w == "-C" || w == "-c" || w == "--git-dir" || w == "--work-tree" || w == "--namespace" || w == "--super-prefix") {
        j++
        continue
      }
      if (w ~ /^--(git-dir|work-tree|namespace|super-prefix)=/) continue
      if (w ~ /^-/) continue
      if (w == "checkout" || w == "restore" || w == "rm" || w == "mv") mut = 1
      break
    }
  } else if (base == "sed" || base == "perl") {
    is_inplace = 0
    for (j = i + 1; j <= n; j++) {
      w = W[uid, seg, j]
      if (w ~ /^--in-place/) { is_inplace = 1; break }
      if (w ~ /^-[MI]/) continue
      if (w ~ /^-[A-Za-z]*i/) { is_inplace = 1; break }
    }
    if (is_inplace) mut = 1
  }
  return mut
}

# find_word_text resolves a find path operand or pattern word the way the shell
# expands it before find reads it: a single-quoted word stays literal, while an
# unquoted word resolves path-printing and printed command substitutions and
# bound shell variables, leaving glob metacharacters for the find predicate
# glob match.
function find_word_text(uid, seg, j,    w, cur, nxt, guard) {
  w = W[uid, seg, j]
  if (WSQ[uid, seg, j] == 1) return w
  cur = w
  guard = 0
  while (guard < 10) {
    nxt = word_sub_printed_text(cur, uid)
    nxt = word_sub_path_text(nxt)
    nxt = expand_var_bindings(uid, nxt)
    nxt = expand_charter_vars(uid, nxt)
    if (nxt == cur) return cur
    cur = nxt
    guard++
  }
  return cur
}

# find_word_target_value returns the CHARTER.md target a find word names after
# resolving substitutions and bound variables for a non-single-quoted word.
function find_word_target_value(uid, seg, j,    rw, w) {
  if (WSQ[uid, seg, j] == 1) return word_target_value(uid, seg, j)
  w = find_word_text(uid, seg, j)
  rw = substitution_or_literal_target(w)
  if (rw != "") return rw
  return word_target_value(uid, seg, j)
}

# find_matches_charter reports whether the find expression reaches a
# CHARTER.md target or its -delete action on a CHARTER.md match, directly or
# through a glob, substitution, or bound variable, or through a case-insensitive
# -iname/-ipath/-ilname predicate (or matching -name/-path), so a -delete action
# reaches the charter. The three-valued predicate parser decides reachability,
# so a -delete branch short-circuited by a negated or OR predicate does not
# match the charter.
function find_matches_charter(uid, seg, start, end, target) {
  return find_predicate_matches_charter(uid, seg, start, end, target)
}

# find_name_pattern_matches reports whether a -name/-iname pattern can match
# the charter basename.
function find_name_pattern_matches(pat, icase,    base) {
  if (icase) {
    pat = tolower(pat)
    base = "charter.md"
  } else {
    base = "CHARTER.md"
  }
  if (glob_match(pat, base) || glob_match(pat, "./" base)) return 1
  return 0
}

# find_path_pattern_matches reports whether a -path/-wholename/-ipath pattern
# can match the charter path under the find path operands. The trailing segment
# must match CHARTER.md and the prefix must match a find path operand (default
# `./`), so an absolute or prefixed path form still matches.
function find_path_pattern_matches(pat, icase,    k, p, base, slash, prefix, trailing, op_slash) {
  if (icase) {
    pat = tolower(pat)
    base = "charter.md"
  } else {
    base = "CHARTER.md"
  }
  if (glob_match(pat, base) || glob_match(pat, "./" base)) return 1
  for (k = 1; k <= fp_npaths; k++) {
    p = fp_paths[k]
    if (icase) p = tolower(p)
    if (p != "/") sub(/\/+$/, "", p)
    if (p == "") p = "."
    op_slash = (p == "/" ? "/" : p "/")
    if (glob_match(pat, op_slash base)) return 1
  }
  slash = 0
  for (k = length(pat); k >= 1; k--) {
    if (substr(pat, k, 1) == "/") { slash = k; break }
  }
  if (slash > 0) {
    prefix = substr(pat, 1, slash)
    trailing = substr(pat, slash + 1)
    if (trailing != "" && glob_match(trailing, base)) {
      for (k = 1; k <= fp_npaths; k++) {
        p = fp_paths[k]
        if (icase) p = tolower(p)
        if (p != "/") sub(/\/+$/, "", p)
        if (p == "") p = "."
        op_slash = (p == "/" ? "/" : p "/")
        if (glob_match(prefix, op_slash)) return 1
      }
    }
  }
  return 0
}

# norm_abs_path resolves p against cwd and lexically folds "." and ".."
# components, returning a normalized absolute path. The scanner only needs
# lexical reachability, not symlink resolution; find_path_reaches_charter
# resolves the path operand symlinks and find_predicate_matches_charter keeps
# the symlink-following forms conservative.
function norm_abs_path(p,    full, n, parts, i, comp, stack, top, out) {
  if (substr(p, 1, 1) == "/") full = p
  else full = cwd "/" p
  n = split(full, parts, "/")
  top = 0
  for (i = 1; i <= n; i++) {
    comp = parts[i]
    if (comp == "" || comp == ".") continue
    if (comp == "..") {
      if (top > 0) top--
      continue
    }
    top++
    stack[top] = comp
  }
  out = ""
  for (i = 1; i <= top; i++) out = out "/" stack[i]
  if (out == "") out = "/"
  return out
}

# find_path_reaches_charter reports whether the find path operand p can reach
# the repo-root CHARTER.md, i.e. whether p resolves to the charter itself or to
# an ancestor directory of it, comparing case-folded so a case-variant operand
# such as `charter.md` stays reachable on a case-insensitive filesystem. A
# glob-carrying operand or one carrying an unresolved shell expansion (a
# variable, command substitution, or tilde) stays conservatively reachable
# because the shell may expand it to such a path.
function path_reaches_base(abs, cbase,    la, lc) {
  la = tolower(abs)
  lc = tolower(cbase)
  if (la == lc) return 1
  if (la == "/") return 1
  if (substr(lc, 1, length(la) + 1) == la "/") return 1
  return 0
}

# resolve_real_path resolves every symlink in an absolute path, including an
# intermediate directory symlink or a "." component traversed through one,
# returning "" when no host resolver answers so the caller stays conservative.
function resolve_real_path(abs,    cmd, line, out) {
  out = ""
  cmd = "python3 -c " sq "import os,sys; print(os.path.realpath(sys.argv[1]))" sq " " shell_quote_word(abs) " 2>/dev/null"
  if ((cmd | getline line) > 0 && line != "") out = line
  close(cmd)
  if (out == "") {
    cmd = "realpath -m -- " shell_quote_word(abs) " 2>/dev/null"
    if ((cmd | getline line) > 0 && line != "") out = line
    close(cmd)
  }
  return out
}

function find_path_reaches_charter(p,    raw, abs) {
  if (p == "") p = "."
  if (index(p, "*") > 0 || index(p, "?") > 0 || index(p, "[") > 0) return 1
  if (index(p, "$") > 0 || index(p, "`") > 0 || substr(p, 1, 1) == "~") return 1
  # Anchor the operand without folding ".." lexically, so resolve_real_path
  # resolves symlinks in kernel order before any ".." is applied (a ".." after
  # a symlink names the parent of the symlink target, not its own parent).
  if (substr(p, 1, 1) == "/") raw = p
  else raw = cwd "/" p
  abs = resolve_real_path(raw)
  if (abs == "") return 1
  if (fp_cbase_r == "") {
    fp_cbase_r = resolve_real_path(repo_root "/CHARTER.md")
    if (fp_cbase_r == "") fp_cbase_r = norm_abs_path(repo_root "/CHARTER.md")
  }
  if (path_reaches_base(abs, fp_cbase_r)) return 1
  if (fp_rbase_r == "") {
    fp_rbase_r = resolve_real_path(raw_cwd "/CHARTER.md")
    if (fp_rbase_r == "") fp_rbase_r = norm_abs_path(raw_cwd "/CHARTER.md")
  }
  if (path_reaches_base(abs, fp_rbase_r)) return 1
  return 0
}

# find_predicate_matches_charter reports whether the find expression reaches its
# target -exec/-execdir/-ok/-okdir action on a CHARTER.md match, evaluating the
# -o/-a short-circuit, `!`/`-not` negation, and parenthesized structure with
# three-valued logic: a -name/-iname/-path/-wholename predicate is definitely
# true or false for CHARTER.md by its glob, while every other predicate and an
# action exit status is unknown (can be true or false). An action is reachable
# only when its branch is not short-circuited, so the gate returns true only
# when the target action can actually run on CHARTER.md. The leading find path
# operands and the -name/-path patterns resolve substitutions, bound variables,
# and brace/glob forms before matching, and the carried command words of each
# action are skipped so neither is read as a predicate. A find whose path
# operands cannot reach the repo-root CHARTER.md never matches it, so a -delete
# or -exec action under an unrelated subdirectory does not reach the charter.
# A find invocation carrying -L, -H, or -follow may follow a symlink into the
# repository root, so its path operands stay conservatively reachable.
function find_predicate_matches_charter(uid, seg, start, end, target,    t, np, alts, b, r, reach, follow) {
  fp_uid = uid
  fp_seg = seg
  fp_end = end
  fp_k = start
  fp_npaths = 0
  follow = 0
  for (r = start; r <= end; r++) {
    t = W[uid, seg, r]
    if (t == "-L" || t == "-H" || t == "-follow") { follow = 1; break }
  }
  while (fp_k <= fp_end) {
    t = W[fp_uid, fp_seg, fp_k]
    if (t ~ /^-/ || t == "!" || t == "(") break
    t = find_word_text(fp_uid, fp_seg, fp_k)
    np = brace_expand(t, alts, 64)
    for (b = 1; b <= np; b++) {
      fp_npaths++
      fp_paths[fp_npaths] = alts[b]
    }
    fp_k++
  }
  if (fp_npaths == 0) {
    fp_npaths = 1
    fp_paths[1] = "."
  }
  reach = follow
  if (!reach) {
    for (r = 1; r <= fp_npaths; r++) {
      if (find_path_reaches_charter(fp_paths[r])) {
        reach = 1
        break
      }
    }
  }
  if (!reach) return 0
  fp_target = target
  fp_hit = 0
  fp_active = 1
  fp_or()
  return fp_hit
}

function fp_peek(    t) {
  if (fp_k > fp_end) return ""
  return W[fp_uid, fp_seg, fp_k]
}

function fp_or(    v, t, rval, active_save) {
  v = fp_and()
  while (1) {
    t = fp_peek()
    if (t == "-o" || t == "-or") {
      fp_k++
      if (fp_active && v == 1) {
        active_save = fp_active
        fp_active = 0
        fp_and()
        fp_active = active_save
      } else {
        rval = fp_and()
        if (v == 1 || rval == 1) v = 1
        else if (v == 0 && rval == 0) v = 0
        else v = 2
      }
      continue
    }
    if (t == ",") {
      fp_k++
      v = fp_and()
      continue
    }
    break
  }
  return v
}

function fp_and(    v, t, rval, active_save) {
  v = fp_primary()
  while (1) {
    t = fp_peek()
    if (t == "" || t == ")" || t == "-o" || t == "-or" || t == ",") break
    if (t == "-a" || t == "-and") {
      fp_k++
      continue
    }
    if (fp_active && v == 0) {
      active_save = fp_active
      fp_active = 0
      fp_primary()
      fp_active = active_save
    } else {
      rval = fp_primary()
      if (v == 1 && rval == 1) v = 1
      else if (v == 0 || rval == 0) v = 0
      else v = 2
    }
  }
  return v
}

function fp_primary(    t, pat, idx, rval, icase, np, alts, b, ispath) {
  t = fp_peek()
  if (t == "") return 1
  if (t == "(") {
    fp_k++
    rval = fp_or()
    if (fp_peek() == ")") fp_k++
    return rval
  }
  if (t == "!" || t == "-not") {
    fp_k++
    rval = fp_primary()
    if (rval == 1) return 0
    if (rval == 0) return 1
    return 2
  }
  if (t == "-exec" || t == "-execdir" || t == "-ok" || t == "-okdir") {
    idx = fp_k
    fp_k++
    while (fp_k <= fp_end && W[fp_uid, fp_seg, fp_k] != ";" && W[fp_uid, fp_seg, fp_k] != "+") fp_k++
    if (fp_k <= fp_end) fp_k++
    if (fp_active && idx == fp_target) fp_hit = 1
    return 2
  }
  if (t == "-delete") {
    idx = fp_k
    fp_k++
    if (fp_active && idx == fp_target) fp_hit = 1
    return 2
  }
  if (t == "-name" || t == "-iname" || t == "-path" || t == "-wholename" || t == "-ipath" || t == "-ilname" || t == "-lname") {
    fp_k++
    if (fp_k > fp_end) return 2
    pat = find_word_text(fp_uid, fp_seg, fp_k)
    fp_k++
    icase = (t == "-iname" || t == "-ipath" || t == "-ilname")
    ispath = (t == "-path" || t == "-wholename" || t == "-ipath" || t == "-ilname" || t == "-lname")
    np = brace_expand(pat, alts, 64)
    for (b = 1; b <= np; b++) {
      if (ispath) {
        if (find_path_pattern_matches(alts[b], icase)) return 1
      } else if (find_name_pattern_matches(alts[b], icase)) return 1
    }
    return 0
  }
  fp_k++
  return 2
}

# find_placeholder_target returns the path a find -exec argument denotes once
# `{}` is replaced by a CHARTER.md stand-in, only when the carried command
# mutates that path. It rebuilds the quoted exec command with the substitution
# and rescans it through the same simple-command rules, so a read-only reference
# such as sh -c "cat {} > out.txt" emits nothing while rm {} other blocks.
# It returns "" when the argument does not name a CHARTER.md path, so a
# `{}.bak` target is not mistaken for the charter itself.
function find_placeholder_target(uid, seg, cstart, cend, w, depth,    rcmd, t, sw, parts, np, k, tok, before, pos_save, dvar_save, req_save, rw) {
  if (index(w, "{}") == 0) return ""
  rcmd = ""
  for (t = cstart; t <= cend; t++) {
    sw = replace_all(W[uid, seg, t], "{}", "CHARTER.md")
    if (rcmd != "") rcmd = rcmd " "
    rcmd = rcmd shell_quote_word(sw)
  }
  before = charter_prints
  pos_save = pos_hits
  dvar_save = dvar_hits
  req_save = pos_owner_req
  suppress_print++
  pos_owner_req = 0
  scan(rcmd, depth + 1)
  pos_owner_req = req_save
  suppress_print--
  pos_hits = pos_save
  dvar_hits = dvar_save
  if (charter_prints <= before) return ""
  sw = replace_all(w, "{}", "CHARTER.md")
  np = split(sw, parts, /[ \t]+/)
  for (k = 1; k <= np; k++) {
    tok = parts[k]
    gsub(/["]/, "", tok)
    gsub(sq, "", tok)
    gsub(/^[;|&()]+/, "", tok)
    gsub(/[;|&()]+$/, "", tok)
    if (tok ~ /^[A-Za-z_][A-Za-z0-9_]*=/) sub(/^[^=]*=/, "", tok)
    rw = charter_target(tok)
    if (rw != "") return rw
  }
  return ""
}

# printed_text_from_argv returns the text a simple command writes to stdout when
# it is an echo or printf producing a script for a downstream sh/bash on stdin,
# reading argv[1..n]. echo -e/printf escapes are decoded so the printed script
# text is what the shell would run.
function printed_text_from_argv(argv, n,    i, base, txt, fmt, argi, out, spec, val, esc, opt, k, nxt, code, cnt, d, p, c) {
  i = 1
  while (i <= n && (is_assignment(argv[i]) || is_reserved(argv[i]))) i++
  if (i > n) return ""
  base = base_name(argv[i])
  if (base != "echo" && base != "printf") return ""
  i++
  if (base == "echo") {
    esc = 0
    while (i <= n && argv[i] ~ /^-[neE]+$/) {
      opt = argv[i]
      for (k = 2; k <= length(opt); k++) {
        if (substr(opt, k, 1) == "e") esc = 1
        else if (substr(opt, k, 1) == "E") esc = 0
      }
      i++
    }
    txt = ""
    for (; i <= n; i++) {
      if (txt != "") txt = txt " "
      txt = txt argv[i]
    }
    if (esc) txt = decode_ansi_c(txt)
    return txt
  }
  while (i <= n && argv[i] ~ /^-/) {
    if (argv[i] == "-v" || argv[i] ~ /^-v./) return ""
    if (argv[i] == "--") { i++; break }
    i++
  }
  if (i > n) return ""
  fmt = decode_ansi_c(argv[i], 1)
  argi = i + 1
  out = ""
  while (length(fmt) > 0) {
    if (match(fmt, /%[-+ #0-9.*]*[a-zA-Z%]/)) {
      out = out substr(fmt, 1, RSTART - 1)
      spec = substr(fmt, RSTART, RLENGTH)
      fmt = substr(fmt, RSTART + RLENGTH)
      if (spec == "%%") {
        out = out "%"
      } else {
        val = (argi <= n) ? argv[argi] : ""
        argi++
        if (substr(spec, length(spec), 1) == "b") val = decode_ansi_c(val, 1)
        out = out val
      }
    } else {
      out = out fmt
      fmt = ""
    }
  }
  return out
}

# decode_ansi_c returns raw with backslash escapes decoded the way bash
# ANSI-C dollar-quote quoting decodes them. When nul_sep is 1, a decoded NUL
# byte becomes a space, so a NUL-delimited printf feeder keeps its token
# boundary for the scanner.
function decode_ansi_c(raw, nul_sep,    out, k, c, nxt, code, cnt, d, p) {
  out = ""
  k = 1
  while (k <= length(raw)) {
    c = substr(raw, k, 1)
    if (c != "\\") { out = out c; k++; continue }
    k++
    if (k > length(raw)) { out = out "\\"; break }
    nxt = substr(raw, k, 1)
    k++
    if (nxt == "n") out = out "\n"
    else if (nxt == "t") out = out "\t"
    else if (nxt == "r") out = out "\r"
    else if (nxt == "a") out = out sprintf("%c", 7)
    else if (nxt == "b") out = out sprintf("%c", 8)
    else if (nxt == "e" || nxt == "E") out = out sprintf("%c", 27)
    else if (nxt == "f") out = out sprintf("%c", 12)
    else if (nxt == "v") out = out sprintf("%c", 11)
    else if (nxt == "\\") out = out "\\"
    else if (nxt == sq) out = out sq
    else if (nxt == "\042") out = out "\042"
    else if (nxt == "?") out = out "?"
    else if (nxt == "x") {
      code = 0; cnt = 0
      while (k <= length(raw) && cnt < 2) {
        p = index("0123456789abcdef", tolower(substr(raw, k, 1)))
        if (p == 0) break
        code = code * 16 + p - 1
        k++; cnt++
      }
      if (cnt > 0) {
        if (code == 0 && nul_sep) out = out " "
        else out = out sprintf("%c", code)
      } else out = out "\\x"
    } else if (nxt == "u" || nxt == "U") {
      cnt = (nxt == "u") ? 4 : 8
      code = 0; d = 0
      while (k <= length(raw) && d < cnt) {
        p = index("0123456789abcdef", tolower(substr(raw, k, 1)))
        if (p == 0) break
        code = code * 16 + p - 1
        k++; d++
      }
      if (d > 0) {
        if (code == 0 && nul_sep) out = out " "
        else out = out sprintf("%c", code)
      } else out = out "\\" nxt
    } else if (nxt ~ /[0-7]/) {
      code = nxt + 0; cnt = 1
      while (k <= length(raw) && cnt < 3 && substr(raw, k, 1) ~ /[0-7]/) {
        code = code * 8 + substr(raw, k, 1)
        k++; cnt++
      }
      if (code == 0 && nul_sep) out = out " "
      else out = out sprintf("%c", code)
    } else if (nxt == "c") {
      break
    } else {
      out = out "\\" nxt
    }
  }
  return out
}

# split_shell_words splits a command string into simple-command words on
# unquoted whitespace, honoring single and double quotes, backslash escapes,
# ANSI-C dollar-quote quoting, and shell variables the scan bound to a CHARTER.md
# path (looked up through uid), and returns the word count in argv[1..n].
function split_shell_words(s, argv, uid,    n, i, len, c, w, inw, sq_on, dq_on, nc, name, val, raw, j) {
  n = 0
  w = ""
  inw = 0
  sq_on = 0
  dq_on = 0
  len = length(s)
  i = 1
  while (i <= len) {
    c = substr(s, i, 1)
    if (sq_on) {
      if (c == sq) { sq_on = 0; i++; continue }
      w = w c; i++; continue
    }
    if (dq_on) {
      if (c == "\042") { dq_on = 0; i++; continue }
      if (c == "\\") {
        nc = substr(s, i + 1, 1)
        if (nc == "\042" || nc == "\\" || nc == "$" || nc == "`") { w = w nc; i += 2; continue }
        w = w "\\"; i++; continue
      }
      if (c == "$") {
        j = i + 1
        if (substr(s, j, 1) == "{") {
          j++
          name = ""
          while (j <= len && substr(s, j, 1) != "}") { name = name substr(s, j, 1); j++ }
          if (j <= len && name ~ /^[A-Za-z_][A-Za-z0-9_]*$/) {
            val = cv_lookup(uid, name)
            if (val != "") { w = w val; i = j + 1; continue }
          }
        } else if (substr(s, j, 1) ~ /[A-Za-z_]/) {
          while (j <= len && substr(s, j, 1) ~ /[A-Za-z0-9_]/) j++
          name = substr(s, i + 1, j - i - 1)
          val = cv_lookup(uid, name)
          if (val != "") { w = w val; i = j; continue }
        }
      }
      w = w c; i++; continue
    }
    if (c == " " || c == "\t" || c == "\r" || c == "\n") {
      if (inw) { n++; argv[n] = w; w = ""; inw = 0 }
      i++; continue
    }
    if (c == sq) { sq_on = 1; inw = 1; i++; continue }
    if (c == "\042") { dq_on = 1; inw = 1; i++; continue }
    if (c == "$" && substr(s, i + 1, 1) == sq) {
      i += 2
      raw = ""
      while (i <= len) {
        c = substr(s, i, 1)
        if (c == "\\") {
          raw = raw c
          if (i + 1 <= len) {
            raw = raw substr(s, i + 1, 1)
            i += 2
          } else {
            i++
          }
          continue
        }
        if (c == sq) { i++; break }
        raw = raw c
        i++
      }
      w = w decode_ansi_c(raw)
      inw = 1
      continue
    }
    if (c == "$") {
      j = i + 1
      if (substr(s, j, 1) == "{") {
        j++
        name = ""
        while (j <= len && substr(s, j, 1) != "}") { name = name substr(s, j, 1); j++ }
        if (j <= len && name ~ /^[A-Za-z_][A-Za-z0-9_]*$/) {
          val = cv_lookup(uid, name)
          if (val != "") { w = w val; inw = 1; i = j + 1; continue }
        }
      } else if (substr(s, j, 1) ~ /[A-Za-z_]/) {
        while (j <= len && substr(s, j, 1) ~ /[A-Za-z0-9_]/) j++
        name = substr(s, i + 1, j - i - 1)
        val = cv_lookup(uid, name)
        if (val != "") { w = w val; inw = 1; i = j; continue }
      }
    }
    if (c == "\\") {
      nc = substr(s, i + 1, 1)
      if (nc != "") { w = w nc; inw = 1; i += 2; continue }
      i++; continue
    }
    w = w c; inw = 1; i++
  }
  if (inw) { n++; argv[n] = w }
  return n
}

# sub_printed_text returns the text a command substitution prints when its inner
# command is an echo or printf, decoded the same way feeder_text decodes a
# pipeline feeder, or "" when the inner command is not an echo/printf producer.
# Nested substitutions in the inner command and in the printed output resolve to
# a fixed point, and shell variables bound to a CHARTER.md path expand.
function sub_printed_text(inner, uid,    argv, n, out) {
  inner = word_sub_printed_text(inner, uid)
  n = split_shell_words(inner, argv, uid)
  if (n == 0) return ""
  out = printed_text_from_argv(argv, n)
  if (out == "") return ""
  return word_sub_printed_text(out, uid)
}

# word_sub_printed_once replaces every command or backtick substitution in word
# w whose inner command is an echo or printf with the text it prints, so a
# script word, here-string, or feeder carrying "$(echo rm CHARTER.md)" is
# scanned as its printed command text. It returns w unchanged when no
# substitution prints text.
function word_sub_printed_once(w, uid,    rest, out, start, end, inner, printed, guard) {
  rest = w
  out = ""
  guard = 0
  while (match(rest, sub_re)) {
    guard++
    if (guard > 10) return w
    start = RSTART
    out = out substr(rest, 1, start - 1)
    if (substr(rest, start, 2) == "$(" || (substr(rest, start, 1) == ed && substr(rest, start + 1, 1) == "(")) {
      end = find_close_paren(rest, start + 2)
      if (end == 0) return w
      inner = substr(rest, start + 2, end - start - 2)
    } else {
      end = find_close_backtick(rest, start + 1)
      if (end == 0) return w
      inner = substr(rest, start + 1, end - start - 1)
    }
    printed = sub_printed_text(inner, uid)
    if (printed == "") out = out substr(rest, start, end - start + 1)
    else out = out printed
    rest = substr(rest, end + 1)
  }
  out = out rest
  return out
}

# word_sub_printed_text resolves printed substitutions in word w to a fixed
# point, so nested substitutions such as "$(echo $(echo rm) CHARTER.md)" reduce
# to the command text the shell would run.
function word_sub_printed_text(w, uid,    cur, nxt, guard) {
  cur = w
  guard = 0
  while (guard < 10) {
    nxt = word_sub_printed_once(cur, uid)
    if (nxt == cur) return cur
    cur = nxt
    guard++
  }
  return cur
}

# process_sub_feeder returns the text a process-substitution stdin redirection
# supplies to a command, such as `< <(echo rm CHARTER.md)`, when the inner
# command is an echo or printf printing text. Each `<(inner)` redirection target
# is decoded with sub_printed_text, and multiple feeders are space-joined.
function process_sub_feeder(uid, seg,    j, w, end, inner, printed, txt) {
  txt = ""
  for (j = 1; j <= NPSF[uid, seg]; j++) {
    w = PSF[uid, seg, j]
    end = find_close_paren(w, 3)
    if (end == 0) continue
    inner = substr(w, 3, end - 3)
    printed = sub_printed_text(inner, uid)
    if (printed == "") continue
    if (txt != "") txt = txt " "
    txt = txt printed
  }
  return txt
}

# feeder_text returns the text a simple command writes to stdout when it is an
# echo or printf producing a script for a downstream sh/bash on stdin.
function feeder_text(uid, seg,    n, i, argv, w) {
  n = NW[uid, seg]
  for (i = 1; i <= n; i++) {
    w = W[uid, seg, i]
    if (WSQ[uid, seg, i] != 1) {
      w = word_sub_printed_text(w, uid)
      w = expand_charter_vars(uid, w)
    }
    argv[i] = w
  }
  return printed_text_from_argv(argv, n)
}

# xargs_feeder_text returns the stdin text a feeder segment supplies to xargs.
# A here-string or here-doc expands shell variables only when the shell would
# (a non-single-quoted here-string or an unquoted here-doc), so quoted text is
# marked to keep the xargs token loop from expanding variables inside it, and
# already-printed process-substitution text is marked the same way.
function xargs_feeder_text(uid, seg,    txt) {
  txt = ""
  if (HS[uid, seg] != "") {
    if (HSSQ[uid, seg] == 1)
      txt = txt " " mark_tokens(word_sub_printed_text(HS[uid, seg], uid), "\002")
    else
      txt = txt " " word_sub_printed_text(HS[uid, seg], uid)
  }
  if (HDBODY[uid, seg] != "") {
    if (HDBUNQ[uid, seg]) txt = txt " " heredoc_text(HDBODY[uid, seg])
    else txt = txt " " mark_tokens(HDBODY[uid, seg], "\002")
  }
  txt = txt " " mark_tokens(process_sub_feeder(uid, seg), "\002")
  return txt
}

# segment_prints_paths reports whether a prior pipeline segment can feed a
# CHARTER.md path token to a downstream xargs: its command is a path-printing
# producer (echo, printf, ls, find, realpath, readlink, basename, dirname, pwd,
# git ls-files, stat name format, or grep -l/-L), or its stdin is a here-string,
# here-doc, or process substitution. A read-only feeder such as cat or a
# content-printing grep prints the charter contents rather than its path, so
# it is left out.
function segment_prints_paths(uid, seg,    t, w, cmd, i, n, wrap, seen_dur, pos_done, cpu_opt, user_opt, words, inner) {
  if (HS[uid, seg] != "" || HDBODY[uid, seg] != "" || NPSF[uid, seg] > 0) return 1
  n = NW[uid, seg]
  for (t = 1; t <= n; t++) {
    w = W[uid, seg, t]
    if (WSQ[uid, seg, t] == 1) w = shell_quote_word(w)
    else {
      w = word_sub_printed_text(w, uid)
      w = expand_var_bindings(uid, w)
      w = expand_charter_vars(uid, w)
    }
    words[t] = w
  }
  i = 1
  while (i <= n) {
    w = words[i]
    if (is_assignment(w)) { i++; continue }
    if (is_reserved(w)) { i++; continue }
    if (is_wrapper(w)) {
      wrap = base_name(w)
      seen_dur = 0
      pos_done = 0
      cpu_opt = 0
      user_opt = 0
      i++
      while (i <= n) {
        w = words[i]
        if (w == "--") { i++; break }
        if (w ~ /^-/) {
          if (wrap == "env" && (w == "-S" || w == "--split-string")) {
            i++
            inner = (i <= n) ? words[i] : ""
            for (t = i + 1; t <= n; t++) inner = inner " " words[t]
            if (sub_printed_path(inner) != "") return 1
            i = n + 1
            break
          }
          if (wrap == "env" && w ~ /^--split-string=/) {
            inner = substr(w, 16)
            for (t = i + 1; t <= n; t++) inner = inner " " words[t]
            if (sub_printed_path(inner) != "") return 1
            i = n + 1
            break
          }
          if (wrap == "env" && w ~ /^-S./) {
            inner = substr(w, 3)
            for (t = i + 1; t <= n; t++) inner = inner " " words[t]
            if (sub_printed_path(inner) != "") return 1
            i = n + 1
            break
          }
          if (wrap == "taskset" && (w == "-c" || w == "--cpu-list" || w ~ /^-c./ || w ~ /^--cpu-list=/)) cpu_opt = 1
          if ((wrap == "runuser" || wrap == "su") && (w == "-u" || w == "--user" || w ~ /^-u./ || w ~ /^--user=/)) user_opt = 1
          i++
          if (wrapper_option_takes_operand(wrap, w) && i <= n) i++
          continue
        }
        if (is_assignment(w)) { i++; continue }
        if (wrap == "timeout" && !seen_dur) {
          seen_dur = 1
          i++
          break
        }
        if ((wrap == "flock" || wrap == "chroot") && !pos_done) {
          pos_done = 1
          i++
          continue
        }
        if (wrap == "taskset" && !pos_done && !cpu_opt) {
          pos_done = 1
          i++
          continue
        }
        if ((wrap == "su" || wrap == "runuser") && !pos_done && !user_opt) {
          pos_done = 1
          i++
          continue
        }
        break
      }
      continue
    }
    break
  }
  cmd = ""
  for (t = i; t <= n; t++) {
    if (cmd != "") cmd = cmd " "
    cmd = cmd words[t]
  }
  return (sub_printed_path(cmd) != "")
}

# var_is_positional reports whether shell variable name carries a positional
# binding, which the dedicated positional-reach rules resolve instead of
# literal word expansion.
function var_is_positional(uid, name,    o, guard) {
  o = uid
  guard = 0
  while (o != 0 && guard < 64) {
    if (DV[o, name] != "" || DV_ALL[o, name] != "" || DV_LIST[o, name] != "")
      return 1
    o = CV_OWNER[o]
    guard++
  }
  return 0
}

# var_binding_values returns the value alternatives bound to shell variable
# name at segment seg: the pre-prefix binding when a leading prefix assignment
# in that segment shadows the variable, otherwise every for-loop header value
# or the single assignment value from the owner chain.
function var_binding_values(uid, seg, name, out,    o, k, cnt, v) {
  cnt = 0
  if (PHAS[uid, seg, name]) {
    if (PNVVE[uid, seg, name] > 0) {
      for (k = 1; k <= PNVVE[uid, seg, name]; k++)
        out[++cnt] = PVVE[uid, seg, name, k]
    } else if (PVV[uid, seg, name] != "") {
      out[++cnt] = PVV[uid, seg, name]
    }
    return cnt
  }
  o = nvv_owner(uid, name)
  if (o != 0) {
    for (k = 1; k <= NVVE[o, name]; k++) out[++cnt] = VVE[o, name, k]
    return cnt
  }
  v = vv_lookup(uid, name)
  if (v != "") out[++cnt] = v
  return cnt
}

# expand_var_value returns a bound value as the shell yields it: the value was
# already expanded once at assignment or for-header time, so parameter and
# command substitution are not re-applied to the result.
function expand_var_value(uid, v) {
  return v
}

# splice_words_and_process replaces segment word pos with the expanded fields,
# processes the resulting segment, and restores the original word arrays.
function splice_words_and_process(uid, seg, pos, fields, fc, quoted, depth,    oldn, newn, sw, ssq, sdq, i, k, flag, res) {
  oldn = NW[uid, seg]
  for (i = 1; i <= oldn; i++) {
    sw[i] = W[uid, seg, i]
    ssq[i] = WSQ[uid, seg, i]
    sdq[i] = WDQ[uid, seg, i]
  }
  newn = oldn - 1 + fc
  if (fc > 1) {
    for (i = oldn; i > pos; i--) {
      W[uid, seg, i + fc - 1] = W[uid, seg, i]
      WSQ[uid, seg, i + fc - 1] = WSQ[uid, seg, i]
      WDQ[uid, seg, i + fc - 1] = WDQ[uid, seg, i]
    }
  } else if (fc == 0) {
    for (i = pos; i < oldn; i++) {
      W[uid, seg, i] = W[uid, seg, i + 1]
      WSQ[uid, seg, i] = WSQ[uid, seg, i + 1]
      WDQ[uid, seg, i] = WDQ[uid, seg, i + 1]
    }
  }
  for (k = 1; k <= fc; k++) {
    W[uid, seg, pos + k - 1] = fields[k]
    if (quoted) {
      WSQ[uid, seg, pos + k - 1] = 0
      WDQ[uid, seg, pos + k - 1] = 1
    } else {
      flag = (index(fields[k], "$") > 0 || index(fields[k], "`") > 0) ? 1 : 0
      WSQ[uid, seg, pos + k - 1] = flag
      WDQ[uid, seg, pos + k - 1] = 0
    }
  }
  for (i = newn + 1; i <= oldn; i++) {
    delete W[uid, seg, i]
    delete WSQ[uid, seg, i]
    delete WDQ[uid, seg, i]
  }
  NW[uid, seg] = newn
  res = process_segment_expanded(uid, seg, depth)
  for (i = 1; i <= oldn; i++) {
    W[uid, seg, i] = sw[i]
    WSQ[uid, seg, i] = ssq[i]
    WDQ[uid, seg, i] = sdq[i]
  }
  for (i = oldn + 1; i <= newn; i++) {
    delete W[uid, seg, i]
    delete WSQ[uid, seg, i]
    delete WDQ[uid, seg, i]
  }
  NW[uid, seg] = oldn
  return res
}

# process_segment_expanded expands a bare shell-variable word in the segment
# into the fields the shell runs, trying every value a for-loop header binds,
# then processes the spliced segment so wrappers, options, and arguments
# carried in the value all reach the scan.
function process_segment_expanded(uid, seg, depth,    j, n, w, name, quoted, vals, cnt, k, v, fields, fc, rest, tok, before, res, mut) {
  n = NW[uid, seg]
  for (j = 1; j <= n; j++) {
    w = W[uid, seg, j]
    if (WSQ[uid, seg, j] == 1) continue
    name = var_ref_name(w)
    if (name == "") continue
    if (var_is_positional(uid, name)) continue
    cnt = var_binding_values(uid, seg, name, vals)
    quoted = WDQ[uid, seg, j]
    if (cnt == 0 && !quoted) continue
    if (cnt == 0 && quoted) { vals[1] = ""; cnt = 1 }
    mut = 0
    for (k = 1; k <= cnt; k++) {
      v = expand_var_value(uid, vals[k])
      fc = 0
      if (quoted) {
        fc = 1
        fields[1] = v
      } else {
        rest = v
        while (match(rest, /[^ \t\r\n]+/)) {
          tok = substr(rest, RSTART, RLENGTH)
          rest = substr(rest, RSTART + RLENGTH)
          fields[++fc] = tok
        }
      }
      before = charter_prints
      res = splice_words_and_process(uid, seg, j, fields, fc, quoted, depth)
      if (charter_prints > before) return 1
      if (res) mut = 1
    }
    return mut
  }
  return process_segment(uid, seg, depth)
}

function process_segment(uid, seg, depth,    n, i, cands, cnt, k) {
  n = NW[uid, seg]
  i = resolve_command_index(uid, seg, 1, n, depth, "")
  if (i > n) return resolve_mut
  cnt = resolve_command_candidates(uid, seg, i, cands)
  for (k = 1; k <= cnt; k++)
    if (process_segment_cmd(uid, seg, i, n, depth, cands[k])) return 1
  return 0
}

function process_segment_cmd(uid, seg, i, n, depth, cmd,    w, base, j, mut, fseg, ci, cstart, cend, t, inner, pos_before, dvar_before, child_uid, rstart, exec_mut, reaches, repl, fw, aw, rw, txt, script_sq, wsq, novar, sq_flag) {
  base = base_name(cmd)

  if (base == "sh" || base == "bash" || base == "dash" || base == "zsh") {
    for (j = i + 1; j <= n; j++) {
      w = W[uid, seg, j]
      if (w ~ /^-[A-Za-z]*c[A-Za-z]*$/ && j + 1 <= n) {
        inner = word_sub_printed_text(W[uid, seg, j + 1], uid)
        script_sq = (WSQ[uid, seg, j + 1] == 1)
        if (!script_sq) inner = expand_charter_vars(uid, inner)
        pos_before = pos_hits
        dvar_before = dvar_hits
        child_uid = call_seq + 1
        POS_SUPPLIED[child_uid] = (j + 3 <= n) ? 1 : 0
        SHC_CHILD[child_uid] = 1
        if (!script_sq) pos_owner_req = pos_owner_of(uid)
        else pos_owner_req = 0
        cv_owner_req = uid
        mut = scan(inner, depth + 1)
        if (mut && positional_reach(inner, pos_before, dvar_before)) {
          print_positional_targets(uid, seg, j, n, child_uid)
          propagate_sh_args(uid, seg, j, n, child_uid)
        }
        return mut
      }
    }
    # No -c: the shell reads its script from stdin. Scan a here-doc body, a
    # here-string word, and the text a pipeline feeder (echo/printf or here-doc)
    # supplies.
    mut = 0
    if (HDBODY[uid, seg] != "") {
      pos_owner_req = 0
      if (HDBUNQ[uid, seg]) {
        cv_owner_req = uid
        if (scan(expand_charter_vars(uid, word_sub_printed_text(heredoc_text(HDBODY[uid, seg]), uid)), depth + 1)) mut = 1
      } else if (scan(HDBODY[uid, seg], depth + 1)) mut = 1
    }
    if (HS[uid, seg] != "") {
      pos_owner_req = 0
      if (HSSQ[uid, seg] == 1) {
        if (scan(word_sub_printed_text(HS[uid, seg], uid), depth + 1)) mut = 1
      } else {
        cv_owner_req = uid
        if (scan(expand_charter_vars(uid, word_sub_printed_text(HS[uid, seg], uid)), depth + 1)) mut = 1
      }
    }
    txt = process_sub_feeder(uid, seg)
    if (txt != "") {
      pos_owner_req = 0
      if (scan(txt, depth + 1)) mut = 1
    }
    fseg = PP[uid, seg]
    while (fseg > 0) {
      if (HDBODY[uid, fseg] != "") {
        pos_owner_req = 0
        if (HDBUNQ[uid, fseg]) {
          cv_owner_req = uid
          if (scan(expand_charter_vars(uid, word_sub_printed_text(heredoc_text(HDBODY[uid, fseg]), uid)), depth + 1)) mut = 1
        } else if (scan(HDBODY[uid, fseg], depth + 1)) mut = 1
      }
      if (HS[uid, fseg] != "") {
        pos_owner_req = 0
        if (HSSQ[uid, fseg] == 1) {
          if (scan(word_sub_printed_text(HS[uid, fseg], uid), depth + 1)) mut = 1
        } else {
          cv_owner_req = uid
          if (scan(expand_charter_vars(uid, word_sub_printed_text(HS[uid, fseg], uid)), depth + 1)) mut = 1
        }
      }
      txt = process_sub_feeder(uid, fseg)
      if (txt != "") {
        pos_owner_req = 0
        if (scan(txt, depth + 1)) mut = 1
      }
      txt = feeder_text(uid, fseg)
      if (txt != "") {
        pos_owner_req = 0
        if (scan(txt, depth + 1)) mut = 1
      }
      fseg = PP[uid, fseg]
    }
    return mut
  }
  if (base == "eval") {
    inner = ""
    for (j = i + 1; j <= n; j++) {
      if (j > i + 1) inner = inner " "
      w = word_sub_printed_text(W[uid, seg, j], uid)
      if (WSQ[uid, seg, j] != 1) w = expand_charter_vars(uid, w)
      inner = inner w
    }
    if (inner == "") return 0
    pos_owner_req = POS_OWNER[uid]
    if (pos_owner_req == 0) pos_owner_req = uid
    cv_owner_req = uid
    return scan(inner, depth + 1)
  }
  if (base == "find") {
    mut = 0
    for (j = i + 1; j <= n; j++) {
      w = W[uid, seg, j]
      if (w == "-exec" || w == "-execdir" || w == "-ok" || w == "-okdir") {
        cstart = j + 1
        cend = n
        for (t = cstart; t <= n; t++) {
          if (W[uid, seg, t] == ";" || W[uid, seg, t] == "+") { cend = t - 1; break }
        }
        if (cstart <= cend) {
          ci = resolve_command_index(uid, seg, cstart, cend, depth, "find")
          exec_mut = 0
          if (resolve_mut) {
            exec_mut = 1
            record_mut_reach(uid, seg, cstart, cend)
          }
          if (command_mutates(uid, seg, ci, cend, depth, "find")) {
            exec_mut = 1
            rstart = ci + 1
            if (base_name(W[uid, seg, ci]) ~ /^(sh|bash|dash|zsh)$/) rstart = cend + 1
            record_mut_reach(uid, seg, rstart, cend)
          }
          if (exec_mut) {
            mut = 1
            for (t = cstart; t <= cend; t++) {
              w = W[uid, seg, t]
              if (index(w, "{}") > 0) {
                if (find_predicate_matches_charter(uid, seg, i + 1, n, j)) {
                  rw = find_placeholder_target(uid, seg, cstart, cend, w, depth)
                  if (rw != "") emit_target(rw)
                }
              } else {
                rw = word_target_value(uid, seg, t)
                if (rw != "") emit_target(rw)
              }
            }
          }
        }
      } else if (w == "-delete") {
        if (find_matches_charter(uid, seg, i + 1, n, j)) {
          mut = 1
          reaches = 0
          for (t = i + 1; t <= n; t++) {
            rw = find_word_target_value(uid, seg, t)
            if (rw != "") {
              emit_target(rw)
              reaches = 1
            }
          }
          if (!reaches) emit_target("CHARTER.md")
        }
      } else if (w == "-fprint" || w == "-fprintf") {
        if (j + 1 <= n) {
          rw = word_target_value(uid, seg, j + 1)
          if (rw != "") {
            mut = 1
            emit_target(rw)
          }
        }
      }
    }
    return mut
  }
  if (base == "xargs") {
    j = i + 1
    repl = ""
    while (j <= n) {
      w = W[uid, seg, j]
      if (w == "--") { j++; break }
      if (w ~ /^-/) {
        if (w == "-I" || w == "--replace") {
          if (j + 1 <= n) { j++; repl = W[uid, seg, j] }
        } else if (w ~ /^-I./) {
          repl = substr(w, 3)
        } else if (w == "-i") {
          repl = "{}"
        } else if (w ~ /^-i./) {
          repl = substr(w, 3)
        } else if (w ~ /^--replace=/) {
          repl = substr(w, 11)
        } else if (xargs_option_takes_operand(w)) {
          j++
        }
        j++
        continue
      }
      break
    }
    cstart = j
    mut = 0
    if (cstart <= n) {
      ci = resolve_command_index(uid, seg, cstart, n, depth, "xargs")
      if (resolve_mut) {
        mut = 1
        record_mut_reach(uid, seg, cstart, n)
      }
      if (command_mutates(uid, seg, ci, n, depth, "xargs")) {
        mut = 1
        record_mut_reach(uid, seg, ci + 1, n)
      }
    }
    if (mut || repl != "") {
      if (mut) {
        for (j = cstart; j <= n; j++) {
          w = W[uid, seg, j]
          if (WSQ[uid, seg, j] == 1) {
            if (ends_charter(w) && (repl == "" || index(w, repl) == 0)) emit_target(w)
            continue
          }
          rw = substitution_or_literal_target(w)
          if (rw != "" && (repl == "" || index(w, repl) == 0)) emit_target(rw)
          else if (word_refs_chartervar(uid, w)) emit_target(chartervar_value(uid, w))
        }
      }
      txt = xargs_feeder_text(uid, seg)
      fseg = PP[uid, seg]
      while (fseg > 0) {
        txt = txt " " xargs_feeder_text(uid, fseg)
        if (segment_prints_paths(uid, fseg)) {
          for (t = 1; t <= NW[uid, fseg]; t++) {
            if (WSQ[uid, fseg, t] == 1) txt = txt " \001" W[uid, fseg, t]
            else txt = txt " " W[uid, fseg, t]
          }
        }
        txt = txt " " mark_tokens(feeder_text(uid, fseg), "\002")
        fseg = PP[uid, fseg]
      }
      while (match(txt, /[^ \t\r\n]+/)) {
        fw = substr(txt, RSTART, RLENGTH)
        txt = substr(txt, RSTART + RLENGTH)
        wsq = 0
        novar = 0
        if (substr(fw, 1, 1) == "\001") {
          wsq = 1
          fw = substr(fw, 2)
        } else if (substr(fw, 1, 1) == "\002") {
          novar = 1
          fw = substr(fw, 2)
        }
        gsub(/["]/, "", fw)
        gsub(sq, "", fw)
        if (wsq == 0) {
          rw = substitution_or_literal_target(fw)
          if (rw != "") fw = rw
          if (novar == 0) fw = expand_charter_vars(uid, fw)
        }
        if (!ends_charter(fw)) continue
        if (repl == "") { emit_target(fw); continue }
        inner = ""
        for (j = cstart; j <= n; j++) {
          aw = W[uid, seg, j]
          rw = replace_all(aw, repl, fw)
          if (inner != "") inner = inner " "
          inner = inner shell_quote_word(rw)
        }
        if (inner != "") {
          reaches = charter_prints
          pos_before = pos_hits
          dvar_before = dvar_hits
          rstart = pos_owner_req
          pos_owner_req = 0
          scan(inner, depth + 1)
          pos_owner_req = rstart
          pos_hits = pos_before
          dvar_hits = dvar_before
          if (charter_prints > reaches) mut = 1
        }
      }
    }
    return mut
  }

  mut = command_mutates(uid, seg, i, n, depth, "")
  if (mut) {
    record_mut_reach(uid, seg, i + 1, n)
    for (j = i + 1; j <= n; j++) {
      rw = word_target_value(uid, seg, j)
      if (rw != "") emit_target(rw)
    }
  }
  return mut
}

function capture_dollar_paren(cmd, start, len,    j, c, d, in_s, in_d, sqc, dqc) {
  sqc = "\047"
  dqc = "\042"
  j = start
  d = 1
  in_s = 0
  in_d = 0
  while (j <= len && d > 0) {
    c = substr(cmd, j, 1)
    if (in_s) {
      if (c == sqc) in_s = 0
      j++
      continue
    }
    if (in_d) {
      if (c == "\\") { j += 2; continue }
      if (c == dqc) in_d = 0
      j++
      continue
    }
    if (c == "\\") { j += 2; continue }
    if (c == sqc) { in_s = 1; j++; continue }
    if (c == dqc) { in_d = 1; j++; continue }
    if (c == "(") d++
    else if (c == ")") d--
    if (d == 0) break
    j++
  }
  if (d == 0) {
    cap_text = substr(cmd, start, j - start)
    cap_next = j + 1
  } else {
    cap_text = substr(cmd, start)
    cap_next = len + 1
  }
}

function capture_backtick(cmd, start, len,    j, c) {
  j = start
  while (j <= len) {
    c = substr(cmd, j, 1)
    if (c == "\\") { j += 2; continue }
    if (c == "`") break
    j++
  }
  cap_text = substr(cmd, start, j - start)
  if (j <= len) cap_next = j + 1
  else cap_next = len + 1
}

# scan_unquoted_heredoc_subs scans the command and backtick substitutions an
# unquoted heredoc body expands, without treating the plain body text as a
# command. A quoted delimiter suppresses expansion, so the caller skips it.
function scan_unquoted_heredoc_subs(body, depth,    i, len, c, inner, any_mut, pos_req, cv_req) {
  any_mut = 0
  pos_req = pos_owner_req
  cv_req = cv_owner_req
  len = length(body)
  i = 1
  while (i <= len) {
    c = substr(body, i, 1)
    if (c == "\\") { i += 2; continue }
    if (c == "$" && substr(body, i + 1, 1) == "(") {
      capture_dollar_paren(body, i + 2, len)
      inner = cap_text
      i = cap_next
      if (inner != "") {
        pos_owner_req = pos_req
        cv_owner_req = cv_req
        if (scan(inner, depth + 1)) any_mut = 1
      }
      continue
    }
    if (c == "`") {
      capture_backtick(body, i + 1, len)
      inner = cap_text
      i = cap_next
      if (inner != "") {
        pos_owner_req = pos_req
        cv_owner_req = cv_req
        if (scan(inner, depth + 1)) any_mut = 1
      }
      continue
    }
    i++
  }
  return any_mut
}

function scan(cmd, depth,    uid, n, i, len, c, nextc, seg, h, j, line, cmp, delim, strip, dq, k, any_mut, seg_hd, body, raw, out, nxt, code, cnt, d, p, rw, quoted, hk, scope_base, cur_depth, seg_d) {
  if (depth > 20) return 0
  any_mut = 0
  uid = ++call_seq
  if (pos_owner_req != 0) {
    POS_OWNER[uid] = pos_owner_req
    pos_owner_req = 0
  } else {
    POS_OWNER[uid] = uid
  }
  if (cv_owner_req != 0) {
    CV_OWNER[uid] = cv_owner_req
    cv_owner_req = 0
  } else {
    CV_OWNER[uid] = 0
  }
  lex_uid = uid
  lex_seg = 1
  lex_w = ""
  lex_inw = 0
  lex_expect = 0
  lex_sq = 0
  lex_dq = 0
  lex_sqc = 0
  lex_depth = 0
  SEG_DEPTH[uid, 1] = 0
  lex_nh = 0
  PP[uid, 1] = 0
  len = length(cmd)
  i = 1
  dq = "\042"
  while (i <= len) {
    c = substr(cmd, i, 1)

    if (c == "\n") {
      lex_flush()
      lex_new_segment(0)
      i++
      if (lex_nh > 0) {
        for (h = 1; h <= lex_nh; h++) {
          seg_hd = lex_hdseg[uid, h]
          body = ""
          delim = lex_hd[uid, h]
          strip = lex_hdstrip[uid, h]
          while (i <= len) {
            j = index(substr(cmd, i), "\n")
            if (j == 0) {
              line = substr(cmd, i)
              i = len + 1
            } else {
              line = substr(cmd, i, j - 1)
              i = i + j
            }
            cmp = line
            if (strip) sub(/^\t+/, "", cmp)
            if (cmp == delim) break
            body = body line "\n"
          }
          if (body != "") {
            if (HDBODY[uid, seg_hd] != "") HDBODY[uid, seg_hd] = HDBODY[uid, seg_hd] "\n" body
            else HDBODY[uid, seg_hd] = body
            if (lex_hdquoted[uid, h] != 1) {
              HDBUNQ[uid, seg_hd] = 1
              NHDB[uid]++
              HDBTEXT[uid, NHDB[uid]] = body
            }
          }
        }
        lex_nh = 0
      }
      continue
    }

    if (c == "$" && substr(cmd, i + 1, 1) == sq) {
      if (!lex_inw && lex_w == "") lex_sq = 1
      else lex_sq = 0
      lex_sqc = 1
      i += 2
      raw = ""
      while (i <= len) {
        c = substr(cmd, i, 1)
        if (c == "\\") {
          raw = raw c
          if (i + 1 <= len) {
            raw = raw substr(cmd, i + 1, 1)
            i += 2
          } else {
            i++
          }
          continue
        }
        if (c == sq) { i++; break }
        raw = raw c
        i++
      }
      out = ""
      k = 1
      while (k <= length(raw)) {
        c = substr(raw, k, 1)
        if (c != "\\") { out = out c; k++; continue }
        k++
        if (k > length(raw)) { out = out "\\"; break }
        nxt = substr(raw, k, 1)
        k++
        if (nxt == "n") out = out "\n"
        else if (nxt == "t") out = out "\t"
        else if (nxt == "r") out = out "\r"
        else if (nxt == "a") out = out sprintf("%c", 7)
        else if (nxt == "b") out = out sprintf("%c", 8)
        else if (nxt == "e" || nxt == "E") out = out sprintf("%c", 27)
        else if (nxt == "f") out = out sprintf("%c", 12)
        else if (nxt == "v") out = out sprintf("%c", 11)
        else if (nxt == "\\") out = out "\\"
        else if (nxt == sq) out = out sq
        else if (nxt == "\042") out = out "\042"
        else if (nxt == "?") out = out "?"
        else if (nxt == "x") {
          code = 0; cnt = 0
          while (k <= length(raw) && cnt < 2) {
            p = index("0123456789abcdef", tolower(substr(raw, k, 1)))
            if (p == 0) break
            code = code * 16 + p - 1
            k++; cnt++
          }
          if (cnt > 0) out = out sprintf("%c", code)
          else out = out "\\x"
        } else if (nxt == "u" || nxt == "U") {
          cnt = (nxt == "u") ? 4 : 8
          code = 0; d = 0
          while (k <= length(raw) && d < cnt) {
            p = index("0123456789abcdef", tolower(substr(raw, k, 1)))
            if (p == 0) break
            code = code * 16 + p - 1
            k++; d++
          }
          if (d > 0) out = out sprintf("%c", code)
          else out = out "\\" nxt
        } else if (nxt ~ /[0-7]/) {
          code = nxt + 0; cnt = 1
          while (k <= length(raw) && cnt < 3 && substr(raw, k, 1) ~ /[0-7]/) {
            code = code * 8 + substr(raw, k, 1)
            k++; cnt++
          }
          out = out sprintf("%c", code)
        } else if (nxt == "c") {
          break
        } else {
          out = out "\\" nxt
        }
      }
      lex_w = lex_w out
      lex_inw = 1
      continue
    }

    if (c == sq) {
      if (!lex_inw && lex_w == "") lex_sq = 1
      lex_sqc = 1
      i++
      while (i <= len) {
        c = substr(cmd, i, 1)
        if (c == sq) { i++; break }
        lex_w = lex_w c
        i++
      }
      lex_inw = 1
      continue
    }

    if (c == dq) {
      lex_sq = 0
      lex_dq = 1
      i++
      while (i <= len) {
        c = substr(cmd, i, 1)
        if (c == dq) { i++; break }
        if (c == "\\") {
          nextc = substr(cmd, i + 1, 1)
          if (nextc == "\n") { i += 2; continue }
          if (nextc == "$") {
            lex_w = lex_w ed
            i += 2
            continue
          }
          if (nextc == dq || nextc == "\\" || nextc == "`") {
            lex_w = lex_w nextc
            i += 2
            continue
          }
          lex_w = lex_w "\\"
          i++
          continue
        }
        if (c == "$" && substr(cmd, i + 1, 1) == "(") {
          capture_dollar_paren(cmd, i + 2, len)
          NSUB[uid]++
          SUB[uid, NSUB[uid]] = cap_text
          lex_w = lex_w substr(cmd, i, cap_next - i)
          i = cap_next
          continue
        }
        if (c == "`") {
          capture_backtick(cmd, i + 1, len)
          NSUB[uid]++
          SUB[uid, NSUB[uid]] = cap_text
          lex_w = lex_w substr(cmd, i, cap_next - i)
          i = cap_next
          continue
        }
        lex_w = lex_w c
        i++
      }
      lex_inw = 1
      continue
    }

    if (c == "\\") {
      nextc = substr(cmd, i + 1, 1)
      if (nextc == "\n") { i += 2; continue }
      if (nextc != "") {
        lex_sq = 0
        if (nextc == "$") lex_w = lex_w ed
        else lex_w = lex_w nextc
        lex_inw = 1
        i += 2
        continue
      }
      i++
      continue
    }

    if (c == "#" && !lex_inw) {
      while (i <= len && substr(cmd, i, 1) != "\n") i++
      continue
    }

    if (c == " " || c == "\t" || c == "\r") {
      lex_flush()
      i++
      continue
    }

    if (c == ";") {
      lex_flush()
      i++
      if (substr(cmd, i, 1) == ";") i++
      lex_new_segment(0)
      continue
    }

    if (c == "&") {
      if (substr(cmd, i, 2) == "&>") {
        lex_flush()
        i += 2
        lex_expect = 1
        continue
      }
      if (substr(cmd, i, 2) == "&&") {
        lex_flush()
        i += 2
        lex_new_segment(0)
        continue
      }
      lex_flush()
      i++
      lex_new_segment(0)
      continue
    }

    if (c == "|") {
      if (substr(cmd, i, 2) == "||") {
        lex_flush()
        i += 2
        lex_new_segment(0)
        continue
      }
      lex_flush()
      i++
      if (substr(cmd, i, 1) == "&") i++
      lex_new_segment(1)
      continue
    }

    if (c == "$" && substr(cmd, i + 1, 1) == "(") {
      capture_dollar_paren(cmd, i + 2, len)
      NSUB[uid]++
      SUB[uid, NSUB[uid]] = cap_text
      lex_sq = 0
      lex_w = lex_w substr(cmd, i, cap_next - i)
      lex_inw = 1
      i = cap_next
      continue
    }

    if ((c == "<" || c == ">") && substr(cmd, i + 1, 1) == "(") {
      capture_dollar_paren(cmd, i + 2, len)
      NSUB[uid]++
      SUB[uid, NSUB[uid]] = cap_text
      lex_sq = 0
      lex_w = lex_w substr(cmd, i, cap_next - i)
      lex_inw = 1
      i = cap_next
      continue
    }

    if (c == "`") {
      capture_backtick(cmd, i + 1, len)
      NSUB[uid]++
      SUB[uid, NSUB[uid]] = cap_text
      lex_sq = 0
      lex_w = lex_w substr(cmd, i, cap_next - i)
      lex_inw = 1
      i = cap_next
      continue
    }

    if (c == "(" || c == ")") {
      lex_flush()
      if (c == "(") lex_depth++
      else if (lex_depth > 0) lex_depth--
      i++
      lex_new_segment(0)
      continue
    }

    if (c == ">") {
      if (lex_inw && lex_w ~ /^[0-9]+$/) {
        lex_w = ""
        lex_inw = 0
      } else {
        lex_flush()
      }
      i++
      if (substr(cmd, i, 1) == ">") i++
      else if (substr(cmd, i, 1) == "|") i++
      if (substr(cmd, i, 1) == "&") {
        i++
        k = i
        while (k <= len && (substr(cmd, k, 1) == " " || substr(cmd, k, 1) == "\t")) k++
        j = k
        while (j <= len && substr(cmd, j, 1) ~ /[0-9]/) j++
        if (j > k && (j > len || substr(cmd, j, 1) ~ /[ \t\r\n;&|<>()]/)) {
          lex_expect = 2
        } else {
          lex_expect = 1
        }
        continue
      }
      lex_expect = 1
      continue
    }

    if (c == "<") {
      if (substr(cmd, i, 3) == "<<<") {
        if (lex_inw && lex_w ~ /^[0-9]+$/) {
          lex_w = ""
          lex_inw = 0
        } else {
          lex_flush()
        }
        i += 3
        lex_expect = 3
        continue
      }
      if (substr(cmd, i, 2) == "<<") {
        if (lex_inw && lex_w ~ /^[0-9]+$/) {
          lex_w = ""
          lex_inw = 0
        } else {
          lex_flush()
        }
        i += 2
        strip = 0
        quoted = 0
        if (substr(cmd, i, 1) == "-") { strip = 1; i++ }
        while (i <= len && (substr(cmd, i, 1) == " " || substr(cmd, i, 1) == "\t")) i++
        delim = ""
        while (i <= len) {
          c = substr(cmd, i, 1)
          if (c == sq) {
            quoted = 1
            i++
            while (i <= len && substr(cmd, i, 1) != sq) {
              delim = delim substr(cmd, i, 1)
              i++
            }
            i++
          } else if (c == dq) {
            quoted = 1
            i++
            while (i <= len && substr(cmd, i, 1) != dq) {
              if (substr(cmd, i, 1) == "\\") {
                i++
                delim = delim substr(cmd, i, 1)
                i++
              } else {
                delim = delim substr(cmd, i, 1)
                i++
              }
            }
            i++
          } else if (c == "\\") {
            quoted = 1
            i++
            delim = delim substr(cmd, i, 1)
            i++
          } else if (c == " " || c == "\t" || c == "\n" || c == ";" || c == "&" || c == "|" || c == "<" || c == ">" || c == "(" || c == ")") {
            break
          } else {
            delim = delim c
            i++
          }
        }
        lex_nh++
        lex_hd[uid, lex_nh] = delim
        lex_hdstrip[uid, lex_nh] = strip
        lex_hdseg[uid, lex_nh] = lex_seg
        lex_hdquoted[uid, lex_nh] = quoted
        continue
      }
      if (lex_inw && lex_w ~ /^[0-9]+$/) {
        lex_w = ""
        lex_inw = 0
      } else {
        lex_flush()
      }
      i++
      if (substr(cmd, i, 1) == "&") i++
      lex_expect = 2
      continue
    }

    lex_sq = 0
    lex_w = lex_w c
    lex_inw = 1
    i++
  }
  lex_flush()
  NSEG[uid] = lex_seg

  cur_depth = 0
  for (seg = 1; seg <= NSEG[uid]; seg++) {
    seg_d = SEG_DEPTH[uid, seg] + 0
    while (cur_depth > seg_d) {
      subshell_scope_pop(uid)
      cur_depth--
    }
    while (cur_depth < seg_d) {
      cur_depth++
      subshell_scope_push(uid, cur_depth)
    }
    scope_base = scope_top
    record_derived_bindings(uid, seg)
    for (j = 1; j <= RCNT[uid, seg]; j++) {
      rw = redirect_target_value(uid, seg, j)
      if (rw != "") emit_target(rw)
      if (word_refs_positional(R[uid, seg, j])) {
        pos_hits++
        note_word_indices(uid, R[uid, seg, j])
      } else if (word_derived_shellvar(uid, R[uid, seg, j])) {
        dvar_hits++
        note_derived_indices(uid, R[uid, seg, j])
      }
      if (word_refs_shellvar(R[uid, seg, j])) var_hits++
      any_mut = 1
    }
    if (process_segment_expanded(uid, seg, depth)) any_mut = 1
    bind_scope_restore(scope_base)
  }
  while (cur_depth > 0) {
    subshell_scope_pop(uid)
    cur_depth--
  }

  for (hk = 1; hk <= NHDB[uid]; hk++) {
    pos_owner_req = POS_OWNER[uid]
    if (pos_owner_req == 0) pos_owner_req = uid
    cv_owner_req = uid
    if (scan_unquoted_heredoc_subs(HDBTEXT[uid, hk], depth + 1)) any_mut = 1
  }

  for (k = 1; k <= NSUB[uid]; k++) {
    pos_owner_req = POS_OWNER[uid]
    if (pos_owner_req == 0) pos_owner_req = uid
    cv_owner_req = uid
    if (scan(SUB[uid, k], depth + 1)) any_mut = 1
  }
  return any_mut
}

{
  text = text $0 "\n"
}

END {
  scan(text, 0)
}
'
}

input_json=$(cat)

# Fast path: a charter mutation we can statically detect names the file,
# carries a glob or brace token that can expand to CHARTER.md, or carries a
# quote, backslash escape, dollar/ANSI-C form, or command substitution that
# the scanner resolves to CHARTER.md. When the raw hook input carries none of
# those, there is nothing to protect, so exit before any jq/git work. This
# keeps the guard nearly free on the vast majority of Bash calls it now sees
# and avoids bricking a jq-less machine on unrelated commands.
admit=0
case "$input_json" in
  *CHARTER*) admit=1 ;;
  *[\*\?\[]*) admit=1 ;;
  *find*-delete*) admit=1 ;;
esac
if [ "$admit" -eq 0 ]; then
  case "$input_json" in
    *'{'* )
      # JSON object braces are followed by whitespace, `"`, or `}` (when
      # empty); a shell brace group that can expand to CHARTER.md is not. A
      # find action carrying the `{}` placeholder is admitted too, checked
      # before the quote/backslash branch because its `\;` terminator would
      # otherwise reach that branch.
      case "$input_json" in
        *'{'[![:space:]\"\}]* ) admit=1 ;;
        *-exec*"{}"*|*-ok*"{}"*) admit=1 ;;
      esac
      ;;
  esac
fi
if [ "$admit" -eq 0 ]; then
  case "$input_json" in
    *\`*|*\'*|*\$*|*\\*)
      # A quote, backslash escape, or command substitution can only hide
      # CHARTER.md when the raw input still spells C-H-A-R-T in order, unless
      # it carries an ANSI-C form ($'...') or a decoded escape sequence (hex
      # `\x`, unicode `\u`/`\U`, or octal `\0`-`\7`, which `echo -e` and
      # `printf` also decode), any of which can spell the whole name through
      # escapes. Admit those straight to the scanner; gate the rest on the
      # case-folded subsequence so a case-insensitive spelling such as
      # `charter.md` is admitted while unrelated quoted, $-bearing, or
      # backslash-bearing commands keep exiting here and a jq-less machine
      # stays unblocked.
      case "$input_json" in
        *\$"'"*) admit=1 ;;
        *\\x*|*\\u*|*\\U*|*\\[0-7]*) admit=1 ;;
        *)
          cmd_raw=$(printf '%s' "$input_json" | sed -n \
            -e 's/.*"command"[[:space:]]*:[[:space:]]*"\([^"\\]*\(\\.[^"\\]*\)*\)".*/\1/p' \
            -e 's/.*"CommandLine"[[:space:]]*:[[:space:]]*"\([^"\\]*\(\\.[^"\\]*\)*\)".*/\1/p')
          rest=$(printf '%s' "$cmd_raw" | tr '[:upper:]' '[:lower:]')
          for letter in c h a r t; do
            case "$rest" in
              *"$letter"*) rest=${rest#*"$letter"} ;;
              *) exit 0 ;;
            esac
          done
          admit=1
          ;;
      esac
      ;;
  esac
fi
[ "$admit" -eq 1 ] || exit 0

if ! command -v jq >/dev/null 2>&1; then
  abort_all_contracts "charter_guardrail: jq is required to inspect hook input and protect CHARTER.md."
fi

if ! printf '%s' "$input_json" | jq -e . >/dev/null 2>&1; then
  abort_all_contracts "charter_guardrail: hook input was not valid JSON, so CHARTER.md protection could not run."
fi

is_antigravity=false
if printf '%s' "$input_json" | jq -e 'has("toolCall")' >/dev/null 2>&1; then
  is_antigravity=true
fi

if [ "$is_antigravity" = true ]; then
  cwd=$(printf '%s' "$input_json" | jq -r '.toolCall.args.Cwd // .workspacePaths[0] // empty')
else
  cwd=$(printf '%s' "$input_json" | jq -r '.cwd // empty')
fi
raw_cwd=$cwd
if [ -z "$cwd" ] || [ ! -d "$cwd" ]; then
  cwd=$(pwd -P)
else
  cwd=$(cd "$cwd" 2>/dev/null && pwd -P) || cwd=$(pwd -P)
fi

repo_root=$(git -C "$cwd" rev-parse --show-toplevel 2>/dev/null || printf '%s\n' "$cwd")
repo_root=$(cd "$repo_root" 2>/dev/null && pwd -P) || exit 0
charter_path=$repo_root/CHARTER.md

[ -f "$charter_path" ] || exit 0

if [ "$is_antigravity" = true ]; then
  tool_name=$(printf '%s' "$input_json" | jq -r '.toolCall.name // empty')
else
  tool_name=$(printf '%s' "$input_json" | jq -r '.tool_name // empty')
fi

paths_file=$(mktemp "${TMPDIR:-/tmp}/charter_guardrail.XXXXXX") ||
  block "charter_guardrail: could not create a temporary file for path inspection."
trap 'rm -f "$paths_file"' EXIT HUP INT TERM

if [ "$is_antigravity" = true ]; then
  case "$tool_name" in
    run_command|view_file|grep_search) ;;
    *)
      printf '%s' "$input_json" |
        jq -r '.toolCall.args // {} | to_entries[] | select(.value | type == "string") | .value' >> "$paths_file"
      ;;
  esac
else
  file_path=$(printf '%s' "$input_json" | jq -r '.tool_input.file_path // empty')
  if [ -n "$file_path" ]; then
    printf '%s\n' "$file_path" >> "$paths_file"
  fi
fi

if [ "$is_antigravity" = true ]; then
  command_text=$(printf '%s' "$input_json" | jq -r '.toolCall.args.CommandLine // empty')
else
  command_text=$(printf '%s' "$input_json" | jq -r '.tool_input.command // empty')
fi
if [ -n "$command_text" ]; then
  # apply_patch envelope markers (Codex file edits).
  printf '%s\n' "$command_text" |
    sed -n \
      -e 's/^\*\*\* Add File: //p' \
      -e 's/^\*\*\* Update File: //p' \
      -e 's/^\*\*\* Delete File: //p' \
      -e 's/^\*\*\* Move to: //p' >> "$paths_file"

  # Shell mutations (Bash tool). Skip apply_patch envelopes so a diff body that
  # merely contains a redirection or mutator in unrelated code is not scanned.
  if [ "$tool_name" != "apply_patch" ]; then
    emit_charter_shell_targets "$command_text" >> "$paths_file"
  fi
fi

[ -s "$paths_file" ] || exit 0

is_charter_mutation=false
while IFS= read -r candidate_path || [ -n "$candidate_path" ]; do
  [ -n "$candidate_path" ] || continue
  resolved_path=$(resolve_path "$candidate_path" 2>/dev/null || printf '')
  if [ "$resolved_path" = "$charter_path" ]; then
    is_charter_mutation=true
    break
  fi
done < "$paths_file"

[ "$is_charter_mutation" = true ] || exit 0

branch=$(git -C "$repo_root" symbolic-ref --quiet --short HEAD 2>/dev/null || printf '')
case "$branch" in
  guardrail/charter-*) exit 0 ;;
esac

block "CHARTER.md is protected. Switch to a guardrail/charter-* branch for human-reviewed charter changes."
