#!/usr/bin/env bash
# run_ledger.sh - run one git_auto_review regression ledger.
#
# Each ledger line is the reproduction's path, a tab, then the command that
# runs it. The script runs each line's command field in order and reports the
# line's 1-based number with its pass or fail. An empty ledger, one carrying
# zero reproduction lines, exits 0.
#
# Every ledger command runs with bytecode writing off: `main` exports
# `PYTHONDONTWRITEBYTECODE=1` before its line loop, so a Python reproduction
# that imports the repository module it exercises leaves no `__pycache__`
# behind for the round diff to report.
#
# The ledger path resolves as `<root>/.git_auto_review/<stem>/ledger.txt` when
# --stem is given and no explicit --ledger is, and as --ledger when that is
# given. --root is also the directory each ledger command runs from, and --cwd
# is its alias.
#
# Usage:
#   run_ledger.sh [--stem <name>] [--root <dir>] [--cwd <dir>] [--ledger <path>]
#
# Exit codes:
#   0  every line passed, or the ledger carried no line
#   1  usage error, or at least one line failed (the message names the 1-based
#      number of the first failing entry)

set -uo pipefail

EXIT_USAGE=1

STEM=""
ROOT=""
LEDGER=""

usage() {
    cat <<'USAGE'
run_ledger.sh - run one git_auto_review regression ledger.

Usage:
  run_ledger.sh [--stem <name>] [--root <dir>] [--cwd <dir>] [--ledger <path>]
  run_ledger.sh --help

Behavior:
  - Resolves the ledger as --ledger when that path is given, otherwise as
    `<root>/.git_auto_review/<stem>/ledger.txt` when --stem is given, and
    otherwise as `ledger.txt` under --root. A relative --ledger resolves
    against --root.
  - Uses the current directory as --root when --root is absent.
  - Runs each command from --root, with `PYTHONDONTWRITEBYTECODE=1` exported so
    a Python reproduction leaves no compiled bytecode behind. --cwd is an
    alias of --root, so it sets the same root and working directory.
  - Reads each line's leading tab-separated path field and runs the command
    field after it, in order.
  - Reports each line's 1-based number with its pass or fail.
  - Exits 0 on an all-passing ledger and on an empty ledger, zero
    reproduction lines included, and otherwise exits 1 naming the 1-based
    number of the first failing entry.
  - Prints the resolved relay directory, the ledger's parent directory, as its
    last stdout line on success.

Exit codes:
  0  all lines passed, or the ledger was empty
  1  usage error, or a line failed
USAGE
}

die() {
    printf 'git_auto_review: %s\n' "$*" >&2
    exit "$EXIT_USAGE"
}

main() {
    while (($# > 0)); do
        case "$1" in
            -h|--help) usage; exit 0 ;;
            --stem) STEM="${2:?--stem needs a name}"; shift 2 ;;
            --root) ROOT="${2:?--root needs a directory}"; shift 2 ;;
            --cwd) ROOT="${2:?--cwd needs a directory}"; shift 2 ;;
            --ledger) LEDGER="${2:?--ledger needs a path}"; shift 2 ;;
            *) die "unknown argument: $1" ;;
        esac
    done

    local base
    if [[ -n "$ROOT" ]]; then
        [[ -d "$ROOT" ]] || die "root is not a directory: $ROOT"
        base="$(cd "$ROOT" && pwd)"
    else
        base="$PWD"
    fi

    local ledger_path
    if [[ -n "$LEDGER" ]]; then
        if [[ "$LEDGER" = /* ]]; then
            ledger_path="$LEDGER"
        else
            ledger_path="$base/$LEDGER"
        fi
    elif [[ -n "$STEM" ]]; then
        ledger_path="$base/.git_auto_review/$STEM/ledger.txt"
    else
        ledger_path="$base/ledger.txt"
    fi
    [[ -f "$ledger_path" ]] || die "ledger not found: $ledger_path"

    CWD="$base"

    # Each line's `bash -c` inherits this export, so a reproduction that runs a
    # Python interpreter writes no bytecode into the tree the round diff reads.
    export PYTHONDONTWRITEBYTECODE=1

    local number=0 path command first_fail=""
    while IFS= read -r line || [[ -n "$line" ]]; do
        number=$((number + 1))
        # A blank line carries no reproduction entry.
        if [[ -z "$line" ]]; then
            continue
        fi
        # The path field is everything up to the first tab; the command field
        # is everything after it.
        if [[ "$line" != *$'\t'* ]]; then
            printf 'line %s: FAIL\t%s\n' "$number" "$line"
            if [[ -z "$first_fail" ]]; then first_fail="$number"; fi
            continue
        fi
        path="${line%%$'\t'*}"
        command="${line#*$'\t'}"
        if (cd "$CWD" && bash -c "$command") >/dev/null 2>&1; then
            printf 'line %s: PASS\t%s\n' "$number" "$path"
        else
            printf 'line %s: FAIL\t%s\n' "$number" "$path"
            if [[ -z "$first_fail" ]]; then first_fail="$number"; fi
        fi
    done < "$ledger_path"

    if [[ -n "$first_fail" ]]; then
        printf 'git_auto_review: ledger line %s failed\n' "$first_fail" >&2
        exit 1
    fi
    local relay_dir
    relay_dir="$(cd "$(dirname "$ledger_path")" && pwd)"
    printf 'git_auto_review: ledger clean (%s line(s))\n' "$number"
    printf '%s\n' "$relay_dir"
    exit 0
}

main "$@"
