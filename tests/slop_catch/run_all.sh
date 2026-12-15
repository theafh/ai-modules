#!/usr/bin/env bash
# Top-level slop_catch regression entrypoint for the deterministic surface.
#
# Runs the static contract and detector unit tests (script_tests/run.sh) and
# the grader unit tests (evals/test_grade.py). The behavioral evals under
# evals/ are intentionally not run from here; see RUNBOOK.md.

set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

for arg in "$@"; do
    case "$arg" in
        --help|-h)
            cat <<USAGE
Usage: $0

Runs the static contract and detector unit tests (script_tests/run.sh) and
the grader unit tests (evals/test_grade.py).

For the behavioral evals, see tests/slop_catch/RUNBOOK.md.
USAGE
            exit 0
            ;;
    esac
done

echo "================================================================"
echo "  slop_catch regression: static contract and detector tests"
echo "================================================================"
"$SCRIPT_DIR/script_tests/run.sh"
RC_STATIC=$?

echo
echo "================================================================"
echo "  slop_catch regression: grader unit tests"
echo "================================================================"
python3 "$SCRIPT_DIR/evals/test_grade.py"
RC_GRADE=$?

cat <<'NOTE'

================================================================
  Behavioral evals
================================================================
Three scenarios over a fixed five-pass denominator live under
tests/slop_catch/evals/. They are NOT run from this entrypoint,
because they spawn workers and consume tokens. See RUNBOOK.md.
NOTE

if ((RC_STATIC != 0 || RC_GRADE != 0)); then
    exit 1
fi
exit 0
