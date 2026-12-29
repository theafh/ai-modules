#!/usr/bin/env bash
# run_gate_guard.sh - capture and compare a git_auto_review gate-window
# working-tree state.
#
# `--capture` writes the content-level working-tree state under
# `.git_auto_review/<stem>/`: `gate-pre.patch`, the tracked staged-and-unstaged
# patch (`git diff HEAD --binary --no-color --no-ext-diff`);
# `gate-pre.untracked.tar`, a copy of the untracked files; and
# `gate-pre.ignored.manifest`, the ignored file paths as NUL-delimited path
# records. All three enumerations leave out the permitted paths only when git
# ignores them: the run's `.git_auto_review/` relay directory, the `.git_review/`
# review record, the harness run-output trees this repository regenerates, and
# `__pycache__`/`.pyc` bytecode and `.macro-loop/` paths. A tracked or otherwise
# non-ignored path under any of those prefixes stays in the compared sets and is
# reported as divergence.
#
# `--compare` rebuilds the captured state from those three files and compares
# it with the working tree over the tracked, untracked, and ignored path sets.
# It prints each changed path on its own stdout line and exits 3 on any net
# divergence; on a clean comparison it prints the stem directory on its last
# stdout line and exits 0.
#
# Usage:
#   run_gate_guard.sh --capture [--stem <name>] [--root <dir>] [--cwd <dir>]
#   run_gate_guard.sh --compare [--stem <name>] [--root <dir>] [--cwd <dir>]
#
# Exit codes:
#   0  capture written, or comparison clean; the stem directory path is the
#      last stdout line
#   1  usage error
#   2  environment error (git or python3 missing, not in a repository, or a
#      read or write failed)
#   3  comparison found a net tree change; the changed paths are printed one
#      per line

set -uo pipefail

EXIT_USAGE=1
EXIT_ENV=2
EXIT_DIVERGED=3

STEM=""
ROOT=""
MODE=""
GATE_GUARD_IGNORED_LIST=""
IGNORED_SET_FILE=""

cleanup_ignored_set() {
    if [[ -n "$IGNORED_SET_FILE" ]]; then
        rm -f "$IGNORED_SET_FILE"
    fi
}
trap cleanup_ignored_set EXIT

usage() {
    cat <<'USAGE'
run_gate_guard.sh - capture and compare a git_auto_review gate-window state.

Usage:
  run_gate_guard.sh --capture [--stem <name>] [--root <dir>] [--cwd <dir>]
  run_gate_guard.sh --compare [--stem <name>] [--root <dir>] [--cwd <dir>]
  run_gate_guard.sh --help

Behavior:
  - Resolves the repository root with `git rev-parse --show-toplevel`, or uses
    --root when it is given. --cwd is an alias of --root.
  - Uses the run stem from --stem, or `default` when it is absent, and reads
    and writes under `.git_auto_review/<stem>/`.
  - --capture writes `gate-pre.patch`, `gate-pre.untracked.tar`, and
    `gate-pre.ignored.manifest` for the current working-tree state.
  - --compare rebuilds that captured state and compares it with the working
    tree over the tracked, untracked, and ignored path sets, printing each
    changed path on its own stdout line.
  - Both modes leave out the permitted paths only when git ignores them: the
    run's `.git_auto_review/` relay directory, the `.git_review/` review record,
    the harness run-output trees under `tests/`, and `__pycache__`/`.pyc` and
    `.macro-loop/` paths. A tracked or otherwise non-ignored path under any of
    those prefixes stays in the compared sets and is reported as divergence.
  - Prints the stem directory as its last stdout line on a clean run.

Exit codes:
  0  capture written, or comparison clean; the stem directory path is the
     last stdout line
  1  usage error
  2  environment error
  3  comparison found a net tree change; the changed paths are printed one
     per line
USAGE
}

die() {
    printf 'git_auto_review: %s\n' "$*" >&2
    exit "$EXIT_USAGE"
}

die_env() {
    printf 'git_auto_review: %s\n' "$*" >&2
    exit "$EXIT_ENV"
}

# Write the current git-ignored path set to $dest as NUL-delimited records.
write_ignored_set() {
    local repo_root=$1 dest=$2
    (cd "$repo_root" && git ls-files --others --ignored --exclude-standard -z) \
        > "$dest"
}

# Report success when the path is in the current git-ignored path set.
is_git_ignored_path() {
    local path=$1
    [[ -n "${GATE_GUARD_IGNORED_LIST:-}" ]] || return 1
    grep -Fzqx -- "$path" "$GATE_GUARD_IGNORED_LIST"
}

# Report success when the repository-root-relative path lies under the run's
# own `.git_auto_review/` folder or under a harness run-output tree this
# repository regenerates, and git ignores it. The round diff and Restore apply
# this same ignore-gated exclusion.
is_run_owned_path() {
    local path=$1 rest
    case "$path" in
        .git_auto_review/*)
            is_git_ignored_path "$path"
            return $?
            ;;
        tests/*) ;;
        *) return 1 ;;
    esac
    rest="/${path#tests/}/"
    case "$rest" in
        */workspace/*|*/scratch/*|*/.eval_cache/*|*/results/*|*/.vendor_probe/*)
            is_git_ignored_path "$path"
            return $?
            ;;
    esac
    case "$path" in
        tests/wiki/layer2/AS-*|tests/wiki/layer2/L2-*|tests/wiki/layer2/WI-*|tests/wiki/layer2/WU-*|tests/wiki/layer2/MP-*)
            is_git_ignored_path "$path"
            return $?
            ;;
    esac
    return 1
}

# Report success when the path is permitted during the gate window only because
# git ignores it: the run's `.git_auto_review/` relay directory and the harness
# run-output trees, plus the `.git_review/` record that `git_review` writes on
# branch runs and `__pycache__`/`.pyc` bytecode and `.macro-loop/` paths.
is_gate_allowed_path() {
    local path=$1
    case "$path" in
        .git_review/*|.macro-loop/*)
            is_git_ignored_path "$path"
            return $?
            ;;
        __pycache__|__pycache__/*|*/__pycache__|*/__pycache__/*)
            is_git_ignored_path "$path"
            return $?
            ;;
        *.pyc)
            is_git_ignored_path "$path"
            return $?
            ;;
    esac
    is_run_owned_path "$path"
}

# Print one untracked path per NUL-delimited record, leaving out permitted
# paths and never a path git considers ignored.
list_untracked() {
    local repo_root=$1 record path
    (cd "$repo_root" && git status --porcelain -z --untracked-files=all) \
        | while IFS= read -r -d '' record; do
            case "$record" in
                "?? "*)
                    path="${record#\?\? }"
                    is_gate_allowed_path "$path" && continue
                    printf '%s\0' "$path"
                    ;;
            esac
        done
}

# Print one ignored path per NUL-delimited record, leaving out permitted
# paths.
list_ignored() {
    local repo_root=$1 path
    (cd "$repo_root" && git ls-files --others --ignored --exclude-standard -z) \
        | while IFS= read -r -d '' path; do
            is_gate_allowed_path "$path" && continue
            printf '%s\0' "$path"
        done
}

write_ignored_manifest() {
    local repo_root=$1 dest=$2 path
    : > "$dest" || return 1
    # Re-enumerate the ignored path set now that the capture's own files,
    # including $dest, exist, so they are recognized as ignored and left out
    # of the manifest.
    if [[ -n "${GATE_GUARD_IGNORED_LIST:-}" ]]; then
        write_ignored_set "$repo_root" "$GATE_GUARD_IGNORED_LIST" || return 1
    fi
    while IFS= read -r -d '' path; do
        printf '%s\0' "$path" >> "$dest" || return 1
    done < <(list_ignored "$repo_root")
    return 0
}

# Write a tar of the listed untracked paths, one NUL-delimited path per record
# on stdin, with paths stored relative to the repository root.
write_untracked_tar() {
    local repo_root=$1 dest=$2 list
    list="$(mktemp "${TMPDIR:-/tmp}/git_auto_review.XXXXXX")"
    cat > "$list"
    tar --null -cf "$dest" -C "$repo_root" -T "$list" || {
        rm -f "$list"
        return 1
    }
    rm -f "$list"
    return 0
}

write_tracked_patch() {
    local repo_root=$1 dest=$2
    (cd "$repo_root" && git diff HEAD --binary --no-color --no-ext-diff \
        --src-prefix=a/ --dst-prefix=b/) \
        > "$dest"
}

capture_state() {
    local repo_root=$1 stem_dir=$2 ignored_list
    mkdir -p "$stem_dir" || die_env "cannot create $stem_dir"

    ignored_list="$(mktemp "${TMPDIR:-/tmp}/git_auto_review.XXXXXX")" \
        || die_env "cannot create a scratch file for the ignored path set"
    IGNORED_SET_FILE="$ignored_list"
    GATE_GUARD_IGNORED_LIST="$ignored_list"
    write_ignored_set "$repo_root" "$ignored_list" \
        || die_env "cannot enumerate ignored paths"

    write_tracked_patch "$repo_root" "$stem_dir/gate-pre.patch" \
        || die_env "cannot write gate-pre.patch"
    list_untracked "$repo_root" \
        | write_untracked_tar "$repo_root" "$stem_dir/gate-pre.untracked.tar" \
        || die_env "cannot write gate-pre.untracked.tar"
    write_ignored_manifest "$repo_root" \
        "$stem_dir/gate-pre.ignored.manifest" \
        || die_env "cannot write gate-pre.ignored.manifest"

    rm -f "$ignored_list"
    IGNORED_SET_FILE=""
    GATE_GUARD_IGNORED_LIST=""
    printf 'Gate guard captured under %s\n' "$stem_dir"
    printf '%s\n' "$stem_dir"
}

compare_state() {
    local repo_root=$1 stem_dir=$2
    local patch="$stem_dir/gate-pre.patch"
    local untracked_tar="$stem_dir/gate-pre.untracked.tar"
    local ignored_manifest="$stem_dir/gate-pre.ignored.manifest"
    [[ -f "$patch" ]] || die_env "gate-pre.patch not found: $patch"
    [[ -f "$untracked_tar" ]] \
        || die_env "gate-pre.untracked.tar not found: $untracked_tar"
    [[ -f "$ignored_manifest" ]] \
        || die_env "gate-pre.ignored.manifest not found: $ignored_manifest"

    local work
    work="$(mktemp -d "${TMPDIR:-/tmp}/git_auto_review.XXXXXX")" \
        || die_env "cannot create a scratch directory"
    local pre="$work/pre"
    local probe="$work/untracked_probe"
    local lists="$work/lists"
    mkdir -p "$pre" "$probe" "$lists" \
        || { rm -rf "$work"; die_env "cannot create $work"; }

    local ls_tree_nul="$lists/ls_tree.nul"
    local gitlinks_nul="$lists/gitlinks.nul"
    (cd "$repo_root" && git ls-tree -r -z HEAD) > "$ls_tree_nul" \
        || { rm -rf "$work"; die_env "cannot read HEAD tree"; }
    : > "$gitlinks_nul" \
        || { rm -rf "$work"; die_env "cannot write $gitlinks_nul"; }

    # Rebuild the pre-gate tracked tree from the HEAD tree entries and each
    # blob's content, so a path marked export-ignore (which `git archive HEAD`
    # omits) still exists when gate-pre.patch is applied.
    local record meta path mode oid target
    while IFS= read -r -d '' record; do
        meta="${record%%$'\t'*}"
        path="${record#*$'\t'}"
        [[ "$meta" != "$record" ]] || continue
        mode="${meta%% *}"
        oid="${meta##* }"
        case "$mode" in
            120000)
                target="$(cd "$repo_root" && git cat-file blob "$oid")" \
                    || { rm -rf "$work"; die_env "cannot rebuild the pre-gate state"; }
                mkdir -p -- "$pre/$(dirname "$path")" \
                    || { rm -rf "$work"; die_env "cannot rebuild the pre-gate state"; }
                ln -s -- "$target" "$pre/$path" \
                    || { rm -rf "$work"; die_env "cannot rebuild the pre-gate state"; }
                ;;
            100644|100755)
                mkdir -p -- "$pre/$(dirname "$path")" \
                    || { rm -rf "$work"; die_env "cannot rebuild the pre-gate state"; }
                (cd "$repo_root" && git cat-file blob "$oid") > "$pre/$path" \
                    || { rm -rf "$work"; die_env "cannot rebuild the pre-gate state"; }
                if [[ "$mode" == 100755 ]]; then
                    chmod +x "$pre/$path" \
                        || { rm -rf "$work"; die_env "cannot rebuild the pre-gate state"; }
                fi
                ;;
            160000)
                printf '%s\0' "$path" >> "$gitlinks_nul" \
                    || { rm -rf "$work"; die_env "cannot rebuild the pre-gate state"; }
                mkdir -p -- "$pre/$path" \
                    || { rm -rf "$work"; die_env "cannot rebuild the pre-gate state"; }
                ;;
        esac
    done < "$ls_tree_nul"
    if [[ -s "$patch" ]]; then
        (cd "$pre" && git apply --binary -- "$patch") \
            || { rm -rf "$work"; die_env "cannot apply gate-pre.patch"; }
    fi
    (cd "$pre" && tar -xf "$untracked_tar") \
        || { rm -rf "$work"; die_env "cannot extract gate-pre.untracked.tar"; }
    (cd "$probe" && tar -xf "$untracked_tar") \
        || { rm -rf "$work"; die_env "cannot extract gate-pre.untracked.tar"; }

    local status_nul="$lists/status.nul"
    local all_ignored_nul="$lists/all_ignored.nul"
    local cur_ignored_nul="$lists/cur_ignored.nul"
    local pre_ignored_nul="$lists/pre_ignored.nul"
    local pre_untracked_nul="$lists/pre_untracked.nul"
    local pre_patch_nul="$lists/pre_patch.nul"
    write_ignored_set "$repo_root" "$all_ignored_nul" \
        || { rm -rf "$work"; die_env "cannot enumerate ignored paths"; }
    GATE_GUARD_IGNORED_LIST="$all_ignored_nul"
    : > "$status_nul" || { rm -rf "$work"; die_env "cannot write $status_nul"; }
    : > "$cur_ignored_nul" || { rm -rf "$work"; die_env "cannot write $cur_ignored_nul"; }
    : > "$pre_ignored_nul" || { rm -rf "$work"; die_env "cannot write $pre_ignored_nul"; }
    : > "$pre_untracked_nul" || { rm -rf "$work"; die_env "cannot write $pre_untracked_nul"; }

    local record status path expect_original=0
    while IFS= read -r -d '' record; do
        if ((expect_original)); then
            is_gate_allowed_path "$record" \
                || printf '%s\0' "$record" >> "$status_nul"
            expect_original=0
            continue
        fi
        status="${record:0:2}"
        path="${record:3}"
        is_gate_allowed_path "$path" \
            || printf '%s\0' "$path" >> "$status_nul"
        case "$status" in
            *R*|*C*) expect_original=1 ;;
        esac
    done < <(cd "$repo_root" && git status --porcelain -z --untracked-files=all)

    while IFS= read -r -d '' path; do
        is_gate_allowed_path "$path" && continue
        printf '%s\0' "$path" >> "$cur_ignored_nul"
    done < <(cd "$repo_root" && git ls-files --others --ignored --exclude-standard -z)

    while IFS= read -r -d '' path; do
        is_gate_allowed_path "$path" && continue
        printf '%s\0' "$path" >> "$pre_ignored_nul"
    done < "$ignored_manifest"

    local member
    while IFS= read -r -d '' member; do
        path="${member#./}"
        is_gate_allowed_path "$path" && continue
        printf '%s\0' "$path" >> "$pre_untracked_nul"
    done < <(cd "$probe" && find . \( -type f -o -type l \) -print0)

    if [[ -s "$patch" ]]; then
        (cd "$work" && git apply --numstat -z < "$patch") > "$pre_patch_nul" \
            || { rm -rf "$work"; die_env "cannot read gate-pre.patch"; }
    else
        : > "$pre_patch_nul" \
            || { rm -rf "$work"; die_env "cannot write $pre_patch_nul"; }
    fi

    python3 - "$pre" "$repo_root" "$lists" "$patch" "$untracked_tar" <<'PY'
import os
import sys
import tarfile

pre, repo, lists, patch, untracked_tar = sys.argv[1:6]


def read_nul(path):
    with open(path, "rb") as handle:
        return {item for item in handle.read().split(b"\0") if item}


status = read_nul(os.path.join(lists, "status.nul"))
all_ignored = read_nul(os.path.join(lists, "all_ignored.nul"))
cur_ignored = read_nul(os.path.join(lists, "cur_ignored.nul"))
pre_ignored = read_nul(os.path.join(lists, "pre_ignored.nul"))
pre_untracked = read_nul(os.path.join(lists, "pre_untracked.nul"))
gitlinks = read_nul(os.path.join(lists, "gitlinks.nul"))

pre_patch = set()
numstat_path = os.path.join(lists, "pre_patch.nul")
if os.path.exists(numstat_path):
    with open(numstat_path, "rb") as handle:
        data = handle.read()
    for record in data.split(b"\0"):
        if not record:
            continue
        fields = record.split(b"\t")
        if len(fields) >= 3 and fields[2]:
            pre_patch.add(fields[2])
try:
    with open(patch, "rb") as handle:
        for line in handle.read().splitlines():
            for prefix in (b"rename from ", b"copy from "):
                if line.startswith(prefix):
                    pre_patch.add(line[len(prefix):])
except OSError:
    pass


def allowed(path):
    if path not in all_ignored:
        return False
    if (
        path.startswith(b".git_auto_review/")
        or path.startswith(b".git_review/")
        or path.startswith(b".macro-loop/")
    ):
        return True
    if b"__pycache__" in path.split(b"/") or path.endswith(b".pyc"):
        return True
    if not path.startswith(b"tests/"):
        return False
    rest = b"/" + path[len(b"tests/"):] + b"/"
    for segment in (
        b"/workspace/",
        b"/scratch/",
        b"/.eval_cache/",
        b"/results/",
        b"/.vendor_probe/",
    ):
        if segment in rest:
            return True
    return path.startswith(
        (
            b"tests/wiki/layer2/AS-",
            b"tests/wiki/layer2/L2-",
            b"tests/wiki/layer2/WI-",
            b"tests/wiki/layer2/WU-",
            b"tests/wiki/layer2/MP-",
        )
    )


pre_patch = {item for item in pre_patch if not allowed(item)}
ignored = pre_ignored | cur_ignored
changed = set(pre_ignored ^ cur_ignored)
union = status | cur_ignored | pre_ignored | pre_untracked | pre_patch

pre_root = os.fsencode(pre)
repo_root = os.fsencode(repo)

# pre_exec maps a repository-root-relative path to whether the pre-gate state
# carried an executable bit. The rebuilt `pre` tree cannot be trusted for the
# mode: it carries HEAD's mode and `git apply` does not always restore a
# pre-gate mode change, so the mode comes from `git ls-tree HEAD`
# for tracked paths, the captured patch's mode lines where they override HEAD,
# and the untracked tar's member modes for untracked paths.
pre_exec = {}


def unquote_git_path(raw):
    if not (raw.startswith(b'"') and raw.endswith(b'"') and len(raw) >= 2):
        return raw
    body = raw[1:-1]
    out = bytearray()
    i = 0
    simple = {
        b"n": b"\n",
        b"t": b"\t",
        b"r": b"\r",
        b"a": b"\a",
        b"b": b"\b",
        b"f": b"\f",
        b"v": b"\v",
        b'"': b'"',
        b"\\": b"\\",
    }
    while i < len(body):
        ch = body[i : i + 1]
        if ch == b"\\" and i + 1 < len(body):
            nxt = body[i + 1 : i + 2]
            if nxt in simple:
                out.extend(simple[nxt])
                i += 2
                continue
            if nxt in b"01234567":
                j = i + 1
                digits = b""
                while (
                    j < len(body)
                    and len(digits) < 3
                    and body[j : j + 1] in b"01234567"
                ):
                    digits += body[j : j + 1]
                    j += 1
                out.append(int(digits, 8) & 0xFF)
                i = j
                continue
            out.extend(nxt)
            i += 2
            continue
        out.extend(ch)
        i += 1
    return bytes(out)


ls_tree_path = os.path.join(lists, "ls_tree.nul")
try:
    with open(ls_tree_path, "rb") as handle:
        for record in handle.read().split(b"\0"):
            if not record:
                continue
            meta, sep, path = record.partition(b"\t")
            if not sep or not path:
                continue
            fields = meta.split()
            if len(fields) < 3:
                continue
            try:
                mode = int(fields[0], 8)
            except ValueError:
                continue
            pre_exec[path] = bool(mode & 0o111)
except OSError:
    pass


def diff_block_path(lines, header):
    path = None
    for line in lines:
        if line.startswith(b"rename to ") or line.startswith(b"copy to "):
            path = unquote_git_path(line.split(b" ", 2)[2])
        elif line.startswith(b"+++ "):
            raw = line[4:].rstrip(b"\t")
            if raw.startswith(b'"'):
                raw = unquote_git_path(raw)
            if raw.startswith(b"b/"):
                path = raw[2:]
    if path is not None:
        return path
    rest = header[len(b"diff --git ") :]
    if rest.startswith(b'"'):
        # Two quoted paths: parse the first, then the second, and use them
        # only when they name the same path.
        def take_quoted(data, pos):
            start = pos
            pos += 1
            while pos < len(data):
                if data[pos : pos + 1] == b"\\":
                    pos += 2
                    continue
                if data[pos : pos + 1] == b'"':
                    return data[start : pos + 1], pos + 1
                pos += 1
            return data[start:], len(data)

        first, pos = take_quoted(rest, 0)
        second = rest[pos:].lstrip(b" ")
        if second.startswith(b'"'):
            second, _ = take_quoted(second, 0)
        a = unquote_git_path(first)
        b = unquote_git_path(second)
        if a.startswith(b"a/") and b.startswith(b"b/") and a[2:] == b[2:]:
            return a[2:]
        return None
    if rest.startswith(b"a/") and len(rest) >= 5 and (len(rest) - 5) % 2 == 0:
        plen = (len(rest) - 5) // 2
        left = rest[2 : 2 + plen]
        if rest[2 + plen : 2 + plen + 3] == b" b/" and left == rest[2 + plen + 3 :]:
            return left
    return None


try:
    with open(patch, "rb") as handle:
        patch_lines = handle.read().splitlines()
except OSError:
    patch_lines = []

block_header = None
block_lines = []


def flush_mode_block(header, lines):
    if header is None:
        return
    mode = None
    for line in lines:
        if line.startswith(b"new mode "):
            mode = line[len(b"new mode ") :].strip()
        elif line.startswith(b"new file mode ") and mode is None:
            mode = line[len(b"new file mode ") :].strip()
    if mode is None:
        return
    try:
        mode_int = int(mode, 8)
    except ValueError:
        return
    path = diff_block_path(lines, header)
    if path is not None:
        pre_exec[path] = bool(mode_int & 0o111)


for line in patch_lines:
    if line.startswith(b"diff --git "):
        flush_mode_block(block_header, block_lines)
        block_header = line
        block_lines = []
    elif block_header is not None:
        block_lines.append(line)
flush_mode_block(block_header, block_lines)

try:
    with tarfile.open(untracked_tar, "r:*") as archive:
        for member in archive.getmembers():
            if not member.isfile():
                continue
            name = member.name
            if name.startswith("./"):
                name = name[2:]
            pre_exec[os.fsencode(name)] = bool(member.mode & 0o111)
except (OSError, tarfile.TarError):
    pass


def differs(pre_path, work_path, pre_mode_exec):
    pre_exists = os.path.lexists(pre_path)
    work_exists = os.path.lexists(work_path)
    if pre_exists != work_exists:
        return True
    if not pre_exists:
        return False
    pre_link = os.path.islink(pre_path)
    work_link = os.path.islink(work_path)
    if pre_link or work_link:
        if pre_link != work_link:
            return True
        return os.readlink(pre_path) != os.readlink(work_path)
    if not os.path.isfile(pre_path) or not os.path.isfile(work_path):
        return True
    try:
        if os.path.getsize(pre_path) != os.path.getsize(work_path):
            return True
        with open(pre_path, "rb") as left, open(work_path, "rb") as right:
            while True:
                left_chunk = left.read(65536)
                right_chunk = right.read(65536)
                if left_chunk != right_chunk:
                    return True
                if not left_chunk:
                    break
        if pre_mode_exec is not None:
            work_exec = bool(os.stat(work_path).st_mode & 0o111)
            if work_exec != pre_mode_exec:
                return True
        return False
    except OSError:
        return True


for item in union:
    if item in ignored or item in gitlinks:
        continue
    pre_path = os.path.join(pre_root, item)
    work_path = os.path.join(repo_root, item)
    if differs(pre_path, work_path, pre_exec.get(item)):
        changed.add(item)

if changed:
    out = sys.stdout.buffer
    for item in sorted(changed):
        out.write(item + b"\n")
    sys.exit(3)
sys.exit(0)
PY
    local rc=$?
    rm -rf "$work"
    if (( rc == EXIT_DIVERGED )); then
        exit "$EXIT_DIVERGED"
    fi
    if (( rc != 0 )); then
        die_env "cannot compare the gate-window state"
    fi
    printf 'Gate guard clean under %s\n' "$stem_dir"
    printf '%s\n' "$stem_dir"
}

main() {
    while (($# > 0)); do
        case "$1" in
            -h|--help) usage; exit 0 ;;
            --stem) STEM="${2:?--stem needs a name}"; shift 2 ;;
            --root) ROOT="${2:?--root needs a directory}"; shift 2 ;;
            --cwd) ROOT="${2:?--cwd needs a directory}"; shift 2 ;;
            --capture)
                if [[ -n "$MODE" && "$MODE" != capture ]]; then
                    die "--capture and --compare are mutually exclusive"
                fi
                MODE=capture
                shift
                ;;
            --compare)
                if [[ -n "$MODE" && "$MODE" != compare ]]; then
                    die "--capture and --compare are mutually exclusive"
                fi
                MODE=compare
                shift
                ;;
            *) die "unknown argument: $1" ;;
        esac
    done

    [[ -n "$MODE" ]] || die "one of --capture or --compare is required"

    local repo_root
    if [[ -n "$ROOT" ]]; then
        [[ -d "$ROOT" ]] || die_env "root is not a directory: $ROOT"
        repo_root="$(cd "$ROOT" && pwd)"
    else
        command -v git >/dev/null 2>&1 || die_env "git was not found on PATH"
        repo_root="$(git rev-parse --show-toplevel 2>/dev/null)" \
            || die_env "not inside a git repository"
    fi
    command -v git >/dev/null 2>&1 || die_env "git was not found on PATH"
    STEM="${STEM:-default}"

    local stem_dir="$repo_root/.git_auto_review/$STEM"
    if [[ "$MODE" == capture ]]; then
        capture_state "$repo_root" "$stem_dir"
    else
        command -v python3 >/dev/null 2>&1 \
            || die_env "python3 was not found on PATH"
        compare_state "$repo_root" "$stem_dir"
    fi
}

main "$@"
