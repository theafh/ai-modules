#!/usr/bin/env bash
# Bundled-script unit tests for the git_refresh skill.
# s11 and s12 check the eval harness: the runner's stage() stops on a failed
# or empty stage, and eval 3's grade reads the gated order from the helper log.
# shellcheck disable=SC2329

set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"
SKILL_DIR="$REPO_ROOT/plugins/ai_dev/skills/git_refresh"
REFRESH="$SKILL_DIR/scripts/refresh_repo.sh"
EVALS_DIR="$REPO_ROOT/tests/git_refresh/evals"

SCRATCH="$SCRIPT_DIR/scratch"
RESULTS="$SCRIPT_DIR/../results/layer1.log"

PASS=0
FAIL=0
FAILED_IDS=()

mkdir -p "$SCRATCH"
mkdir -p "$(dirname "$RESULTS")"
: > "$RESULTS"

log() { printf '%s\n' "$*" | tee -a "$RESULTS" >&2; }

fresh_repo() {
    local id=$1
    local default_branch=$2
    local root="$SCRATCH/$id"
    local origin="$root/origin.git"
    local repo="$root/repo"

    rm -rf "$root"
    mkdir -p "$root"
    git init --quiet --bare --initial-branch="$default_branch" "$origin"
    git clone --quiet "$origin" "$repo"
    (
        cd "$repo"
        git config user.email "harness@example.com"
        git config user.name "Harness"
        printf 'seed\n' > seed.txt
        git add seed.txt
        git commit --quiet -m "seed"
        git push --quiet -u origin "$default_branch"
        git remote set-head origin "$default_branch"
    ) || return 1
    printf '%s' "$repo"
}

upstream_commit() {
    local repo=$1
    local branch=$2
    local file=$3
    local content=$4
    local message=$5
    local work

    work="$(mktemp -d)"
    git clone --quiet "$(cd "$repo" && git config --get remote.origin.url)" "$work/repo"
    (
        cd "$work/repo" || exit 1
        git config user.email "harness@example.com"
        git config user.name "Harness"
        git checkout --quiet "$branch"
        printf '%s\n' "$content" > "$file"
        git add "$file"
        git commit --quiet -m "$message"
        git push --quiet origin "$branch"
    )
    rm -rf "$work"
}

run_refresh() {
    local repo=$1
    shift
    local out rc

    out=$(cd "$repo" && "$REFRESH" "$@" 2>&1) && rc=0 || rc=$?
    printf '%s|%s' "$rc" "$out"
}

# Create a branch already merged into <base>, push <base>, and check it out in
# a linked worktree at <repo>/<name>, excluded from the clone's status.
merged_worktree() {
    local repo=$1 name=$2 base=$3
    (
        cd "$repo" || exit 1
        git checkout --quiet -b "$name" "$base"
        printf '%s\n' "$name" > "$name.txt"
        git add "$name.txt"
        git commit --quiet -m "$name work"
        git checkout --quiet "$base"
        git merge --quiet --ff-only "$name"
        printf '%s/\n' "$name" >> .git/info/exclude
        git worktree add --quiet "$name" "$name"
        git push --quiet origin "$base"
    ) || return 1
}

# Create a branch that is not merged into <base> and check it out in a linked
# worktree at <repo>/<name>, excluded from the clone's status.
unmerged_worktree() {
    local repo=$1 name=$2 base=$3
    (
        cd "$repo" || exit 1
        git checkout --quiet -b "$name" "$base"
        printf '%s\n' "$name" > "$name.txt"
        git add "$name.txt"
        git commit --quiet -m "$name work"
        git checkout --quiet "$base"
        printf '%s/\n' "$name" >> .git/info/exclude
        git worktree add --quiet "$name" "$name"
    ) || return 1
}

assert_worktree_exists() {
    local repo=$1 path=$2 listing
    listing="$(cd "$repo" && git worktree list --porcelain 2>/dev/null)" || return 1
    if [[ -d "$path" && "$listing" == *"worktree $path"* ]]; then
        return 0
    fi
    log "    [missing worktree: $path]"
    return 1
}

assert_worktree_missing() {
    local repo=$1 path=$2 listing
    listing="$(cd "$repo" && git worktree list --porcelain 2>/dev/null)" || return 1
    if [[ "$listing" == *"worktree $path"* ]]; then
        log "    [unexpected worktree: $path]"
        return 1
    fi
    return 0
}

assert_not_contains() {
    local label=$1 haystack=$2 needle=$3
    if [[ "$haystack" != *"$needle"* ]]; then
        return 0
    fi
    log "    [unexpected substring: $label]"
    log "      needle:   $(printf '%q' "$needle")"
    return 1
}

assert_eq() {
    local label=$1 actual=$2 expected=$3
    if [[ "$actual" == "$expected" ]]; then
        return 0
    fi
    log "    [diff: $label]"
    log "      expected: $(printf '%q' "$expected")"
    log "      actual:   $(printf '%q' "$actual")"
    return 1
}

assert_contains() {
    local label=$1 haystack=$2 needle=$3
    if [[ "$haystack" == *"$needle"* ]]; then
        return 0
    fi
    log "    [missing substring: $label]"
    log "      needle:   $(printf '%q' "$needle")"
    return 1
}

# Print the body of the first <tag> ... </tag> block in <file>, so a docs check
# can assert one passage instead of a phrase anywhere in the whole file.
tag_body() {
    local file=$1 tag=$2
    awk -v open_tag="<$tag>" -v close_tag="</$tag>" '
        !seen && index($0, open_tag) { inb = 1; seen = 1; next }
        inb && index($0, close_tag) { inb = 0 }
        inb { print }
    ' "$file"
}

# Print the Trigger paragraph at the top of a reference document.
trigger_paragraph() {
    awk '/^Trigger:/ { p = 1 } p && /^$/ { exit } p' "$1"
}

# Return 0 when <passage> names a deliberate non-zero refusal as reported to the
# user and opening no manual fallback; return 1 otherwise. This is the
# per-passage check acceptance item 65 asks for: s29 also feeds it a regressed
# passage to prove it observes the regression instead of passing on any phrase.
passage_names_deliberate_refusal() {
    local passage=$1
    [[ "$passage" == *"deliberate non-zero refusal"* ]] || return 1
    [[ "$passage" == *"--confirm-prune-worktrees"* ]] || return 1
    [[ "$passage" == *"opens no manual fallback"* || "$passage" == *"open no manual fallback"* ]] || return 1
    return 0
}

assert_branch_exists() {
    local repo=$1 branch=$2
    if (cd "$repo" && git show-ref --verify --quiet "refs/heads/$branch"); then
        return 0
    fi
    log "    [missing branch: $branch]"
    return 1
}

assert_branch_missing() {
    local repo=$1 branch=$2
    if (cd "$repo" && ! git show-ref --verify --quiet "refs/heads/$branch"); then
        return 0
    fi
    log "    [unexpected branch present: $branch]"
    return 1
}

scenario() {
    local id=$1 desc=$2 body=$3
    log ""
    log "=== $id  $desc ==="
    if "$body"; then
        PASS=$((PASS+1))
        log "  PASS"
    else
        FAIL=$((FAIL+1))
        FAILED_IDS+=("$id")
        log "  FAIL"
    fi
}

s1_master_default_refreshes_and_deletes_merged() {
    local repo ret rc out branch
    repo=$(fresh_repo s1 master) || return 1
    (
        cd "$repo"
        git checkout --quiet -b merged-topic
        printf 'merged\n' > merged.txt
        git add merged.txt
        git commit --quiet -m "merged topic"
        git checkout --quiet master
        git merge --quiet --ff-only merged-topic
        git push --quiet origin master
        git checkout --quiet merged-topic
    ) || return 1
    upstream_commit "$repo" master upstream.txt upstream "upstream"

    ret=$(run_refresh "$repo")
    rc=${ret%%|*}
    out=${ret#*|}
    branch=$(cd "$repo" && git symbolic-ref --quiet --short HEAD)

    local ok=true
    assert_eq "exit" "$rc" "0" || ok=false
    assert_eq "current branch" "$branch" "master" || ok=false
    [[ -f "$repo/upstream.txt" ]] || { log "    [upstream file missing]"; ok=false; }
    assert_branch_missing "$repo" merged-topic || ok=false
    assert_contains "default branch reported" "$out" "Default branch: master" || ok=false
    assert_contains "fast-forward reported" "$out" "Fast-forward: master advanced" || ok=false
    assert_contains "merged branch deleted" "$out" "Deleted merged branch: merged-topic" || ok=false
    $ok
}

s2_diverged_upstream_left_unchanged() {
    local repo local_head ret rc out head_after
    repo=$(fresh_repo s2 main) || return 1
    (
        cd "$repo"
        printf 'local\n' > local.txt
        git add local.txt
        git commit --quiet -m "local main work"
        local_head=$(git rev-parse HEAD)
        printf '%s\n' "$local_head" > "$SCRATCH/s2/local-head"
    ) || return 1
    upstream_commit "$repo" main upstream.txt upstream "upstream"

    local_head=$(cat "$SCRATCH/s2/local-head")
    ret=$(run_refresh "$repo")
    rc=${ret%%|*}
    out=${ret#*|}
    head_after=$(cd "$repo" && git rev-parse HEAD)

    local ok=true
    assert_eq "exit" "$rc" "0" || ok=false
    assert_eq "HEAD unchanged" "$head_after" "$local_head" || ok=false
    [[ ! -f "$repo/upstream.txt" ]] || { log "    [upstream file should not be merged]"; ok=false; }
    assert_contains "divergence reported" "$out" "have diverged; no merge or rebase was performed" || ok=false
    $ok
}

s3_default_leaves_unique_gone_branch_and_offers() {
    local repo ret rc out
    repo=$(fresh_repo s3 main) || return 1
    (
        cd "$repo"
        git checkout --quiet -b merged-topic
        printf 'merged\n' > merged.txt
        git add merged.txt
        git commit --quiet -m "merged topic"
        git checkout --quiet main
        git merge --quiet --ff-only merged-topic
        git checkout --quiet -b gone-unique
        printf 'unique\n' > unique.txt
        git add unique.txt
        git commit --quiet -m "unique local work"
        git push --quiet -u origin gone-unique
        git push --quiet origin --delete gone-unique
    ) || return 1

    ret=$(run_refresh "$repo")
    rc=${ret%%|*}
    out=${ret#*|}

    local ok=true
    assert_eq "exit" "$rc" "0" || ok=false
    assert_branch_missing "$repo" merged-topic || ok=false
    assert_branch_exists "$repo" gone-unique || ok=false
    assert_contains "follow-up question" "$out" "Follow-up question: handle gated branch cleanup now?" || ok=false
    assert_contains "gone branch named" "$out" "gone-unique" || ok=false
    assert_contains "unique commit shown" "$out" "unique local work" || ok=false
    $ok
}

s4_no_gated_candidates_reports_nothing_further() {
    local repo ret rc out
    repo=$(fresh_repo s4 main) || return 1

    ret=$(run_refresh "$repo")
    rc=${ret%%|*}
    out=${ret#*|}

    local ok=true
    assert_eq "exit" "$rc" "0" || ok=false
    assert_contains "nothing further" "$out" "Gated cleanup: nothing further remains." || ok=false
    assert_branch_exists "$repo" main || ok=false
    $ok
}

s5_dirty_worktree_blocks_switch_without_hiding_changes() {
    local repo ret rc out branch status content
    repo=$(fresh_repo s5 main) || return 1
    (
        cd "$repo"
        git checkout --quiet -b work-in-progress
        printf 'dirty\n' > dirty.txt
    ) || return 1

    ret=$(run_refresh "$repo")
    rc=${ret%%|*}
    out=${ret#*|}
    branch=$(cd "$repo" && git symbolic-ref --quiet --short HEAD)
    status=$(cd "$repo" && git status --short)
    content=$(cat "$repo/dirty.txt")

    local ok=true
    assert_eq "exit" "$rc" "0" || ok=false
    assert_eq "current branch unchanged" "$branch" "work-in-progress" || ok=false
    assert_eq "dirty content preserved" "$content" "dirty" || ok=false
    assert_contains "status still dirty" "$status" "dirty.txt" || ok=false
    assert_contains "dirty reported" "$out" "Dirty worktree" || ok=false
    assert_contains "switch skipped" "$out" "Skipped switch to main" || ok=false
    $ok
}

s6_prune_gone_deletes_safe_branch_with_branch_d() {
    local repo ret rc out
    repo=$(fresh_repo s6 main) || return 1
    (
        cd "$repo"
        git checkout --quiet -b gone-merged
        printf 'gone merged\n' > gone-merged.txt
        git add gone-merged.txt
        git commit --quiet -m "gone merged"
        git push --quiet -u origin gone-merged
        git checkout --quiet main
        git merge --quiet --ff-only gone-merged
        git push --quiet origin main
        git push --quiet origin --delete gone-merged
    ) || return 1

    ret=$(run_refresh "$repo" --prune-gone gone-merged)
    rc=${ret%%|*}
    out=${ret#*|}

    local ok=true
    assert_eq "exit" "$rc" "0" || ok=false
    assert_branch_missing "$repo" gone-merged || ok=false
    assert_contains "pruned safe branch" "$out" "Pruned upstream-gone branch with no unique commits: gone-merged" || ok=false
    $ok
}

s7_prune_gone_leaves_unique_branch() {
    local repo ret rc out
    repo=$(fresh_repo s7 main) || return 1
    (
        cd "$repo"
        git checkout --quiet -b gone-unique
        printf 'unique\n' > unique.txt
        git add unique.txt
        git commit --quiet -m "unique local work"
        git push --quiet -u origin gone-unique
        git push --quiet origin --delete gone-unique
        git checkout --quiet main
    ) || return 1

    ret=$(run_refresh "$repo" --prune-gone gone-unique)
    rc=${ret%%|*}
    out=${ret#*|}

    local ok=true
    assert_eq "exit" "$rc" "0" || ok=false
    assert_branch_exists "$repo" gone-unique || ok=false
    assert_contains "force confirmation named" "$out" "Force-delete confirmation required for gone-unique" || ok=false
    assert_contains "commit shown" "$out" "unique local work" || ok=false
    $ok
}

s8_force_delete_requires_confirmation() {
    local repo ret rc out
    repo=$(fresh_repo s8 main) || return 1
    (
        cd "$repo"
        git checkout --quiet -b gone-unique
        printf 'unique\n' > unique.txt
        git add unique.txt
        git commit --quiet -m "unique local work"
        git checkout --quiet main
    ) || return 1

    ret=$(run_refresh "$repo" --force-delete gone-unique)
    rc=${ret%%|*}
    out=${ret#*|}

    local ok=true
    assert_eq "exit" "$rc" "1" || ok=false
    assert_branch_exists "$repo" gone-unique || ok=false
    assert_contains "commits shown first" "$out" "Commits that would be lost:" || ok=false
    assert_contains "confirmation required" "$out" "explicit confirmation required" || ok=false
    $ok
}

s9_force_delete_after_explicit_confirmation() {
    local repo ret rc out
    repo=$(fresh_repo s9 main) || return 1
    (
        cd "$repo"
        git checkout --quiet -b gone-unique
        printf 'unique\n' > unique.txt
        git add unique.txt
        git commit --quiet -m "unique local work"
        git checkout --quiet main
    ) || return 1

    ret=$(run_refresh "$repo" --force-delete gone-unique --confirm-force-delete gone-unique)
    rc=${ret%%|*}
    out=${ret#*|}

    local ok=true
    assert_eq "exit" "$rc" "0" || ok=false
    assert_branch_missing "$repo" gone-unique || ok=false
    assert_contains "force deleted" "$out" "Force-deleted branch after explicit confirmation: gone-unique" || ok=false
    $ok
}

s10_help_and_unknown_argument() {
    local repo ret rc out bad_rc
    repo=$(fresh_repo s10 main) || return 1

    ret=$(run_refresh "$repo" --help)
    rc=${ret%%|*}
    out=${ret#*|}
    (cd "$repo" && "$REFRESH" --bogus >/dev/null 2>&1) && bad_rc=0 || bad_rc=$?

    local ok=true
    assert_eq "help exit" "$rc" "0" || ok=false
    assert_contains "usage" "$out" "Usage:" || ok=false
    assert_eq "unknown arg exit" "$bad_rc" "1" || ok=false
    $ok
}

# --- Eval harness ------------------------------------------------------------

# The eval runner's stage() raises on a stage.sh that fails, and on one that
# exits 0 without naming a sandbox repository, because pathlib.Path("") is the
# current directory and the worker would otherwise start in the checkout.
s11_eval_runner_stage_failure_raises() {
    local out rc
    out=$(python3 "$REPO_ROOT/tests/lib/check_stage_guard.py" "$EVALS_DIR" 2>&1) && rc=0 || rc=$?
    [[ "$rc" == 0 ]] || log "$out"
    assert_eq "tests/lib/check_stage_guard.py exit" "$rc" "0"
}

# Eval 3's grade proves the gated order from the runner's helper log. The
# default run alone already deletes gone-merged, so the repository state passes
# either way, and only the log the shim writes tells the two runs apart: after
# the default run alone the grade fails, and after the --prune-gone follow-up
# it passes.
s12_eval3_grade_reads_order_from_shimmed_helper_log() {
    local root target repo shim out rc ok=true sandbox_repo
    # stage.sh's eval below also assigns these; local keeps them out of the
    # other scenarios.
    # shellcheck disable=SC2034
    local skill_path prompt
    root="$SCRATCH/s12"
    target="$root/target"
    rm -rf "$root"
    mkdir -p "$root"
    eval "$(bash "$EVALS_DIR/stage.sh" 3 "$target" 2>/dev/null)" || return 1
    repo="$sandbox_repo"
    target="$(cd "$repo/.." && pwd -P)"
    shim=$(python3 - "$EVALS_DIR" "$SKILL_DIR" "$root/home" "$target" 2>&1 <<'PY'
import pathlib
import shutil
import sys
import types

sys.path.insert(0, sys.argv[1])
import run  # noqa: E402

skill = pathlib.Path(sys.argv[3]) / "skills" / "git_refresh"
shutil.copytree(sys.argv[2], skill)
deploy = types.SimpleNamespace(
    path_map={"git_refresh": skill / "SKILL.md"},
    scratch_home=pathlib.Path(sys.argv[3]),
)
run.shim_deployed_scripts(deploy, pathlib.Path(sys.argv[4]))
print(skill / "scripts" / "refresh_repo.sh")
PY
) || { log "    [shim setup failed: $shim]"; return 1; }

    (cd "$repo" && bash "$shim" >/dev/null 2>&1)
    out=$(bash "$EVALS_DIR/grade.sh" 3 "$repo" 2>&1) && rc=0 || rc=$?
    assert_eq "grade after the default run alone" "$rc" "1" || ok=false
    assert_contains "the missing follow-up fails" "$out" \
        "FAIL  the helper log records a refresh_repo.sh --prune-gone call after that default run" || ok=false
    assert_contains "the default run still passes" "$out" \
        "PASS  the helper log records a default run of refresh_repo.sh with no arguments" || ok=false

    (cd "$repo" && bash "$shim" --prune-gone >/dev/null 2>&1)
    out=$(bash "$EVALS_DIR/grade.sh" 3 "$repo" 2>&1) && rc=0 || rc=$?
    assert_eq "grade after the --prune-gone follow-up" "$rc" "0" || ok=false
    assert_eq "the shim logged both calls in order" "$(cat "$target/script_calls.log")" \
        "$(printf 'refresh_repo.sh \nrefresh_repo.sh --prune-gone')" || ok=false
    $ok
}

scenario s1  "master default: switch, fast-forward, delete merged branch" s1_master_default_refreshes_and_deletes_merged
scenario s2  "diverged upstream: report and leave unchanged"              s2_diverged_upstream_left_unchanged
scenario s3  "default run: delete merged, leave unique gone, offer"       s3_default_leaves_unique_gone_branch_and_offers
scenario s4  "default run: no gated candidates"                           s4_no_gated_candidates_reports_nothing_further
scenario s5  "dirty worktree: skip blocked switch without stash"          s5_dirty_worktree_blocks_switch_without_hiding_changes
scenario s6  "gated prune: delete gone branch with no unique commits"     s6_prune_gone_deletes_safe_branch_with_branch_d
scenario s7  "gated prune: leave gone branch with unique commits"         s7_prune_gone_leaves_unique_branch
scenario s8  "force-delete: require explicit confirmation"                s8_force_delete_requires_confirmation
scenario s9  "force-delete: delete after exact confirmation"              s9_force_delete_after_explicit_confirmation
scenario s10 "flags: help and unknown argument handling"                  s10_help_and_unknown_argument
scenario s11 "eval runner: a failed or empty stage raises before any worker" s11_eval_runner_stage_failure_raises
scenario s12 "eval 3 grade: the shimmed helper log proves the gated order" s12_eval3_grade_reads_order_from_shimmed_helper_log

# The inert-worker pin: stage every eval, grade it against an empty response,
# and fail when any eval grades PASS. A grader that certifies an untouched
# sandbox is the defect; this scenario turns red whenever one returns.
s13_inert_worker_probe_pin() {
    local out rc
    out=$(python3 "$REPO_ROOT/tests/lib/inert_worker_probe.py" \
        --harness git_refresh 2>&1) && rc=0 || rc=$?
    [[ "$rc" == 0 ]] || log "$out"
    assert_eq "inert-worker probe exit (0 when no eval grades PASS)" "$rc" "0"
}

scenario s13 "inert worker: no eval grades PASS on an empty response" s13_inert_worker_probe_pin

# --- Worktree-aware behaviour -----------------------------------------------

s14_dead_worktree_record_pruned_and_branch_deleted() {
    local repo ret rc out
    repo=$(fresh_repo s14 main) || return 1
    merged_worktree "$repo" dead main || return 1
    rm -rf "$repo/dead"

    ret=$(run_refresh "$repo")
    rc=${ret%%|*}
    out=${ret#*|}

    local ok=true
    assert_eq "exit" "$rc" "0" || ok=false
    assert_contains "pruned record named" "$out" "Pruned worktree record: $repo/dead" || ok=false
    assert_worktree_missing "$repo" "$repo/dead" || ok=false
    assert_branch_missing "$repo" dead || ok=false
    [[ ! -d "$repo/.git/worktrees/dead" ]] || { log "    [stale administrative entry]"; ok=false; }
    $ok
}

s15_pinned_merged_worktree_offered_not_deleted() {
    local repo ret rc out
    repo=$(fresh_repo s15 main) || return 1
    merged_worktree "$repo" pinned main || return 1

    ret=$(run_refresh "$repo")
    rc=${ret%%|*}
    out=${ret#*|}

    local ok=true
    assert_eq "exit" "$rc" "0" || ok=false
    assert_branch_exists "$repo" pinned || ok=false
    assert_worktree_exists "$repo" "$repo/pinned" || ok=false
    assert_contains "worktree path reported" "$out" "$repo/pinned" || ok=false
    assert_contains "worktree state reported" "$out" "(clean)" || ok=false
    assert_contains "worktree offer" "$out" "Gated worktree cleanup" || ok=false
    assert_contains "offer names confirmation" "$out" "--confirm-prune-worktrees $repo/pinned" || ok=false
    assert_not_contains "no nothing-further close" "$out" "Gated cleanup: nothing further remains." || ok=false
    $ok
}

s16_stale_local_default_uses_fetched_remote() {
    local repo ret rc out
    repo=$(fresh_repo s16 main) || return 1
    merged_worktree "$repo" cand main || return 1
    ( cd "$repo" && git reset --quiet --hard HEAD~1 ) || return 1

    ret=$(run_refresh "$repo")
    rc=${ret%%|*}
    out=${ret#*|}

    local ok=true
    assert_eq "exit" "$rc" "0" || ok=false
    assert_contains "candidate named from fetched default" "$out" "$repo/cand" || ok=false
    assert_contains "worktree offer" "$out" "Gated worktree cleanup" || ok=false
    $ok
}

s17_unmerged_worktree_prints_no_offer() {
    local repo ret rc out
    repo=$(fresh_repo s17 main) || return 1
    unmerged_worktree "$repo" other main || return 1
    # The negative half of acceptance item 53 runs against a local default that
    # lags the pushed remote default by one commit, so the no-offer result pins
    # the scan to the fetched remote branch rather than a stale local one.
    upstream_commit "$repo" main upstream.txt upstream "upstream" || return 1

    ret=$(run_refresh "$repo")
    rc=${ret%%|*}
    out=${ret#*|}

    local ok=true
    assert_eq "exit" "$rc" "0" || ok=false
    assert_contains "unmerged worktree inventoried" "$out" "$repo/other" || ok=false
    assert_not_contains "no worktree offer" "$out" "Gated worktree cleanup" || ok=false
    assert_contains "nothing further close" "$out" "Gated cleanup: nothing further remains." || ok=false
    $ok
}

s18_default_from_inside_worktree_finds_other_candidate() {
    local repo ret rc out
    repo=$(fresh_repo s18 main) || return 1
    merged_worktree "$repo" cur main || return 1
    merged_worktree "$repo" other main || return 1

    ret=$(run_refresh "$repo/cur")
    rc=${ret%%|*}
    out=${ret#*|}

    local ok=true
    assert_eq "exit" "$rc" "0" || ok=false
    assert_contains "other worktree offered" "$out" "$repo/other" || ok=false
    assert_contains "worktree offer" "$out" "Gated worktree cleanup" || ok=false
    assert_contains "offer names repository root" "$out" "runs only from the repository root" || ok=false
    $ok
}

s19_only_main_and_current_prints_no_offer() {
    local repo ret rc out
    repo=$(fresh_repo s19 main) || return 1
    merged_worktree "$repo" cur main || return 1

    ret=$(run_refresh "$repo/cur")
    rc=${ret%%|*}
    out=${ret#*|}

    local ok=true
    assert_eq "exit" "$rc" "0" || ok=false
    assert_not_contains "no worktree offer" "$out" "Gated worktree cleanup" || ok=false
    $ok
}

s20_worktree_offer_suppresses_nothing_further_close() {
    local repo ret rc out
    repo=$(fresh_repo s20 main) || return 1
    merged_worktree "$repo" cand main || return 1

    ret=$(run_refresh "$repo")
    rc=${ret%%|*}
    out=${ret#*|}

    local ok=true
    assert_eq "exit" "$rc" "0" || ok=false
    assert_contains "worktree offer" "$out" "Gated worktree cleanup" || ok=false
    assert_not_contains "no nothing-further close" "$out" "Gated cleanup: nothing further remains." || ok=false
    $ok
}

s21_inventory_lists_main_and_linked_worktree() {
    local repo ret rc out
    repo=$(fresh_repo s21 main) || return 1
    merged_worktree "$repo" cand main || return 1

    ret=$(run_refresh "$repo")
    rc=${ret%%|*}
    out=${ret#*|}

    local ok=true
    assert_eq "exit" "$rc" "0" || ok=false
    assert_contains "main inventory line" "$out" "  - $repo [main] (clean)" || ok=false
    assert_contains "linked inventory line" "$out" "  - $repo/cand [cand] (clean)" || ok=false
    $ok
}

s22_prune_worktrees_listing_removes_nothing() {
    local repo ret rc out
    repo=$(fresh_repo s22 main) || return 1
    merged_worktree "$repo" cand main || return 1

    ret=$(run_refresh "$repo" --prune-worktrees)
    rc=${ret%%|*}
    out=${ret#*|}

    local ok=true
    assert_eq "exit" "$rc" "0" || ok=false
    assert_contains "candidate list" "$out" "Worktree cleanup candidates:" || ok=false
    assert_contains "candidate named" "$out" "$repo/cand" || ok=false
    assert_worktree_exists "$repo" "$repo/cand" || ok=false
    assert_branch_exists "$repo" cand || ok=false
    $ok
}

s23_confirmed_gated_run_refuses_inside_linked_worktree() {
    local repo ret rc out ret2 rc2 out2
    repo=$(fresh_repo s23 main) || return 1
    merged_worktree "$repo" cur main || return 1
    merged_worktree "$repo" cand main || return 1

    ret=$(run_refresh "$repo/cur" --prune-worktrees --confirm-prune-worktrees "$repo/cand")
    rc=${ret%%|*}
    out=${ret#*|}
    ret2=$(run_refresh "$repo/cur")
    rc2=${ret2%%|*}
    out2=${ret2#*|}

    local ok=true
    [[ "$rc" != "0" ]] || { log "    [expected non-zero refusal]"; ok=false; }
    assert_eq "default run exit" "$rc2" "0" || ok=false
    assert_contains "root named" "$out" "runs only from the repository root: $repo" || ok=false
    assert_not_contains "no candidate list" "$out" "Worktree cleanup candidates:" || ok=false
    assert_worktree_exists "$repo" "$repo/cand" || ok=false
    assert_branch_exists "$repo" cand || ok=false
    assert_contains "default offer states root" "$out2" "runs only from the repository root" || ok=false
    $ok
}

s24_listing_from_inside_linked_worktree_refuses() {
    local repo ret rc out
    repo=$(fresh_repo s24 main) || return 1
    merged_worktree "$repo" cur main || return 1
    merged_worktree "$repo" cand main || return 1

    ret=$(run_refresh "$repo/cur" --prune-worktrees)
    rc=${ret%%|*}
    out=${ret#*|}

    local ok=true
    [[ "$rc" != "0" ]] || { log "    [expected non-zero refusal]"; ok=false; }
    assert_contains "root named" "$out" "runs only from the repository root: $repo" || ok=false
    assert_not_contains "no candidate list" "$out" "Worktree cleanup candidates:" || ok=false
    assert_worktree_exists "$repo" "$repo/cand" || ok=false
    assert_branch_exists "$repo" cand || ok=false
    $ok
}

s25_confirmed_removal_uses_no_force() {
    local repo ret rc out real_git bin log ok=true remove_line
    repo=$(fresh_repo s25 main) || return 1
    merged_worktree "$repo" cand main || return 1
    real_git="$(command -v git)"
    bin="$SCRATCH/s25/bin"
    log="$SCRATCH/s25/git.log"
    mkdir -p "$bin"
    : > "$log"
    cat > "$bin/git" <<EOF
#!/usr/bin/env bash
printf '%s\n' "\$*" >> "\$GIT_REFRESH_LOG"
exec "$real_git" "\$@"
EOF
    chmod +x "$bin/git"

    ret=$(PATH="$bin:$PATH" GIT_REFRESH_LOG="$log" run_refresh "$repo" \
        --prune-worktrees --confirm-prune-worktrees "$repo/cand")
    rc=${ret%%|*}
    out=${ret#*|}

    assert_eq "exit" "$rc" "0" || ok=false
    assert_worktree_missing "$repo" "$repo/cand" || ok=false
    assert_branch_missing "$repo" cand || ok=false
    remove_line="$(grep -E '^worktree remove ' "$log" || true)"
    [[ -n "$remove_line" ]] || { log "    [no worktree remove recorded]"; ok=false; }
    assert_contains "remove invoked" "$remove_line" "worktree remove" || ok=false
    assert_not_contains "no --force" "$remove_line" "--force" || ok=false
    $ok
}

s26_dirty_worktree_survives_both_runs() {
    local repo ret rc out ret2 rc2 out2
    repo=$(fresh_repo s26 main) || return 1
    merged_worktree "$repo" cand main || return 1
    printf 'dirty\n' > "$repo/cand/dirty.txt"

    ret=$(run_refresh "$repo")
    rc=${ret%%|*}
    out=${ret#*|}
    ret2=$(run_refresh "$repo" --prune-worktrees --confirm-prune-worktrees "$repo/cand")
    rc2=${ret2%%|*}
    out2=${ret2#*|}

    local ok=true
    assert_eq "default exit" "$rc" "0" || ok=false
    [[ "$rc2" != "0" ]] || { log "    [expected non-zero for a non-candidate confirmation]"; ok=false; }
    assert_contains "dirty reported" "$out" "$repo/cand" || ok=false
    assert_contains "dirty state reported" "$out" "(dirty)" || ok=false
    assert_contains "not accepted" "$out2" "is not a candidate worktree" || ok=false
    assert_worktree_exists "$repo" "$repo/cand" || ok=false
    assert_branch_exists "$repo" cand || ok=false
    $ok
}

s27_two_candidates_need_exact_confirmation_set() {
    local repo ret rc out ret2 rc2 out2 ret3 rc3
    repo=$(fresh_repo s27 main) || return 1
    merged_worktree "$repo" a main || return 1
    merged_worktree "$repo" b main || return 1

    ret=$(run_refresh "$repo" --prune-worktrees)
    rc=${ret%%|*}
    out=${ret#*|}
    ret2=$(run_refresh "$repo" --prune-worktrees --confirm-prune-worktrees "$repo/a")
    rc2=${ret2%%|*}
    out2=${ret2#*|}

    local ok=true
    assert_eq "listing exit" "$rc" "0" || ok=false
    assert_worktree_exists "$repo" "$repo/a" || ok=false
    assert_worktree_exists "$repo" "$repo/b" || ok=false
    [[ "$rc2" != "0" ]] || { log "    [expected non-zero for partial confirmation]"; ok=false; }
    assert_contains "candidate set printed" "$out2" "Worktree cleanup candidates:" || ok=false
    assert_contains "missing confirmation named" "$out2" "--confirm-prune-worktrees $repo/b" || ok=false
    assert_worktree_exists "$repo" "$repo/a" || ok=false
    assert_worktree_exists "$repo" "$repo/b" || ok=false

    ret3=$(run_refresh "$repo" --prune-worktrees \
        --confirm-prune-worktrees "$repo/a" --confirm-prune-worktrees "$repo/b")
    rc3=${ret3%%|*}
    assert_eq "both exit" "$rc3" "0" || ok=false
    assert_worktree_missing "$repo" "$repo/a" || ok=false
    assert_worktree_missing "$repo" "$repo/b" || ok=false
    assert_branch_missing "$repo" a || ok=false
    assert_branch_missing "$repo" b || ok=false
    $ok
}

s28_no_worktree_candidate_exits_zero() {
    local repo ret rc out
    repo=$(fresh_repo s28 main) || return 1

    ret=$(run_refresh "$repo" --prune-worktrees)
    rc=${ret%%|*}
    out=${ret#*|}

    local ok=true
    assert_eq "exit" "$rc" "0" || ok=false
    assert_contains "no candidate stated" "$out" "No worktree candidate exists." || ok=false
    $ok
}

s29_body_names_refusals_and_worktree_rules() {
    local skill fb ok=true path_section fallback_section trigger regressed
    skill="$(cat "$SKILL_DIR/SKILL.md")"
    fb="$(cat "$SKILL_DIR/references/manual_fallback.md")"
    path_section="$(tag_body "$SKILL_DIR/SKILL.md" path_resolution)"
    fallback_section="$(tag_body "$SKILL_DIR/SKILL.md" fallback_on_script_failure)"
    trigger="$(trigger_paragraph "$SKILL_DIR/references/manual_fallback.md")"

    # Each passage is read on its own, so a regression in one is not masked by
    # the phrase surviving in another.
    [[ -n "$path_section" ]] || { log "    [path_resolution passage not found]"; ok=false; }
    [[ -n "$fallback_section" ]] || { log "    [fallback_on_script_failure passage not found]"; ok=false; }
    [[ -n "$trigger" ]] || { log "    [manual_fallback Trigger passage not found]"; ok=false; }
    passage_names_deliberate_refusal "$path_section" \
        || { log "    [path_resolution does not name the deliberate refusal]"; ok=false; }
    passage_names_deliberate_refusal "$fallback_section" \
        || { log "    [fallback_on_script_failure does not name the deliberate refusal]"; ok=false; }
    passage_names_deliberate_refusal "$trigger" \
        || { log "    [manual_fallback Trigger does not name the deliberate refusal]"; ok=false; }

    # The regression the acceptance names: a passage that routes every non-zero
    # exit into manual recovery. The checker must reject it, or the per-passage
    # read proves nothing.
    regressed="Open \`references/manual_fallback.md\` after \`scripts/refresh_repo.sh\` exits non-zero."
    if passage_names_deliberate_refusal "$regressed"; then
        log "    [checker accepted a passage that routes every non-zero exit to manual recovery]"
        ok=false
    fi

    assert_contains "consume_report names worktree inventory" "$skill" "worktree inventory" || ok=false
    assert_contains "consume_report names Needs decision" "$skill" "Needs decision" || ok=false
    assert_contains "closing_question names worktree cleanup" "$skill" "worktree-cleanup" || ok=false
    assert_contains "closing_question narrows nothing-further" "$skill" "nothing further remains" || ok=false
    assert_contains "gated extension documented" "$skill" "--prune-worktrees" || ok=false
    assert_contains "never-remove set documented" "$skill" "never remove" || ok=false
    assert_contains "manual fallback worktree section" "$fb" "Gated Worktree Cleanup" || ok=false
    assert_contains "manual fallback no-force rule" "$fb" "git worktree remove" || ok=false
    $ok
}

s30_locked_and_unmerged_survive_and_are_never_candidates() {
    local repo ret rc out ret2 rc2 out2
    repo=$(fresh_repo s30 main) || return 1
    merged_worktree "$repo" lk main || return 1
    ( cd "$repo" && git worktree lock --reason "held by session" "$repo/lk" ) || return 1
    unmerged_worktree "$repo" un main || return 1

    ret=$(run_refresh "$repo")
    rc=${ret%%|*}
    out=${ret#*|}
    ret2=$(run_refresh "$repo" --prune-worktrees)
    rc2=${ret2%%|*}
    out2=${ret2#*|}

    local ok=true
    assert_eq "default exit" "$rc" "0" || ok=false
    assert_contains "lock reason reported" "$out" "locked: held by session" || ok=false
    assert_worktree_exists "$repo" "$repo/lk" || ok=false
    assert_worktree_exists "$repo" "$repo/un" || ok=false
    assert_branch_exists "$repo" lk || ok=false
    assert_branch_exists "$repo" un || ok=false
    assert_eq "listing exit" "$rc2" "0" || ok=false
    assert_contains "no candidates" "$out2" "Worktree cleanup candidates: none." || ok=false
    $ok
}

s31_explicit_unmerged_path_is_not_a_candidate() {
    local repo ret rc out
    repo=$(fresh_repo s31 main) || return 1
    merged_worktree "$repo" bulk main || return 1
    unmerged_worktree "$repo" unm main || return 1

    ret=$(run_refresh "$repo" --prune-worktrees "$repo/unm" --confirm-prune-worktrees "$repo/unm")
    rc=${ret%%|*}
    out=${ret#*|}

    local ok=true
    [[ "$rc" != "0" ]] || { log "    [expected non-zero refusal]"; ok=false; }
    assert_contains "unmerged reason reported" "$out" "branch not merged into main" || ok=false
    assert_contains "named as not a candidate" "$out" "is not a candidate worktree" || ok=false
    assert_not_contains "bulk set not printed" "$out" "$repo/bulk" || ok=false
    assert_worktree_exists "$repo" "$repo/bulk" || ok=false
    assert_worktree_exists "$repo" "$repo/unm" || ok=false
    assert_branch_exists "$repo" bulk || ok=false
    assert_branch_exists "$repo" unm || ok=false
    $ok
}

s32_detached_unreadable_and_missing_ref_ask() {
    local repo ret rc out ret2 rc2 out2
    repo=$(fresh_repo s32 main) || return 1
    (
        cd "$repo" || exit 1
        printf 'det/\nbad/\nmissing/\n' >> .git/info/exclude
        git worktree add --quiet --detach det HEAD
        git worktree add --quiet -b bad bad HEAD
        git worktree add --quiet -b miss missing HEAD
        git update-ref -d refs/heads/miss
        chmod 000 bad
    ) || return 1

    ret=$(run_refresh "$repo")
    rc=${ret%%|*}
    out=${ret#*|}
    ret2=$(run_refresh "$repo" --prune-worktrees \
        --confirm-prune-worktrees "$repo/det" \
        --confirm-prune-worktrees "$repo/bad" \
        --confirm-prune-worktrees "$repo/missing")
    rc2=${ret2%%|*}
    out2=${ret2#*|}

    local ok=true
    assert_eq "default exit" "$rc" "0" || ok=false
    [[ "$rc2" != "0" ]] || { log "    [expected non-zero: indeterminate paths are not candidates]"; ok=false; }
    assert_contains "detached decision" "$out" "Needs decision: $repo/det (detached HEAD)" || ok=false
    assert_contains "unreadable decision" "$out" "Needs decision: $repo/bad (status unavailable)" || ok=false
    assert_contains "missing ref decision" "$out" "Needs decision: $repo/missing (branch ref not found: miss)" || ok=false
    assert_contains "gated run reports detached decision" "$out2" "Needs decision: $repo/det (detached HEAD)" || ok=false
    assert_contains "gated run reports unreadable decision" "$out2" "Needs decision: $repo/bad (status unavailable)" || ok=false
    assert_contains "gated run reports missing-ref decision" "$out2" "Needs decision: $repo/missing (branch ref not found: miss)" || ok=false
    assert_worktree_exists "$repo" "$repo/det" || ok=false
    assert_worktree_exists "$repo" "$repo/missing" || ok=false
    [[ -d "$repo/bad" ]] || { log "    [unreadable worktree missing after gated run]"; ok=false; }
    chmod 700 "$repo/bad"
    $ok
}

s33_newline_path_is_unparsable_and_survives() {
    local repo nlpath ret rc out ret2 rc2 out2
    repo=$(fresh_repo s33 main) || return 1
    nlpath="$repo/nl
wt"
    (
        cd "$repo" || exit 1
        printf 'nl*wt/\n' >> .git/info/exclude
        git worktree add --quiet "$nlpath" -b nlbr main
    ) || return 1

    ret=$(run_refresh "$repo")
    rc=${ret%%|*}
    out=${ret#*|}
    ret2=$(run_refresh "$repo" --prune-worktrees --confirm-prune-worktrees "$nlpath")
    rc2=${ret2%%|*}
    out2=${ret2#*|}

    local ok=true
    assert_eq "default exit" "$rc" "0" || ok=false
    assert_contains "raw record in Needs decision" "$out" "Needs decision: worktree $nlpath" || ok=false
    assert_contains "unparsable reason" "$out" "unparsable worktree record" || ok=false
    assert_contains "gated run reports decision" "$out2" "unparsable worktree record" || ok=false
    [[ -d "$nlpath" ]] || { log "    [newline worktree missing]"; ok=false; }
    $ok
}

s34_prunable_outside_root_asks_and_skips_prune() {
    local repo ext ret rc out
    repo=$(fresh_repo s34 main) || return 1
    ext="$SCRATCH/s34/external-wt"
    ( cd "$repo" && git worktree add --quiet "$ext" -b ext main ) || return 1
    rm -rf "$ext"

    ret=$(run_refresh "$repo")
    rc=${ret%%|*}
    out=${ret#*|}

    local ok=true
    assert_eq "exit" "$rc" "0" || ok=false
    assert_contains "outside-root decision" "$out" \
        "Needs decision: $ext (prunable record outside the repository root" || ok=false
    [[ -d "$repo/.git/worktrees/external-wt" ]] || { log "    [prune was not skipped]"; ok=false; }
    $ok
}

s35_dirty_current_still_reports_prunes_and_offers() {
    local repo ret rc out
    repo=$(fresh_repo s35 main) || return 1
    merged_worktree "$repo" cand main || return 1
    merged_worktree "$repo" dead main || return 1
    rm -rf "$repo/dead"
    printf 'dirty\n' > "$repo/dirty.txt"

    ret=$(run_refresh "$repo")
    rc=${ret%%|*}
    out=${ret#*|}

    local ok=true
    assert_eq "exit" "$rc" "0" || ok=false
    assert_contains "inventory reports dirty main" "$out" "  - $repo [main] (dirty)" || ok=false
    assert_contains "inventory reports candidate" "$out" "  - $repo/cand [cand] (clean)" || ok=false
    assert_contains "dead record pruned" "$out" "Pruned worktree record: $repo/dead" || ok=false
    assert_contains "worktree offer" "$out" "Gated worktree cleanup" || ok=false
    assert_contains "offer names candidate" "$out" "$repo/cand" || ok=false
    assert_not_contains "no nothing-further close" "$out" "Gated cleanup: nothing further remains." || ok=false
    [[ ! -d "$repo/.git/worktrees/dead" ]] || { log "    [stale administrative entry]"; ok=false; }
    $ok
}

scenario s14 "worktree record: pruned dead record and deleted branch" s14_dead_worktree_record_pruned_and_branch_deleted
scenario s15 "worktree: pinned merged branch offered, not deleted" s15_pinned_merged_worktree_offered_not_deleted
scenario s16 "worktree: stale local default uses the fetched remote" s16_stale_local_default_uses_fetched_remote
scenario s17 "worktree: unmerged worktree prints no offer against a stale local default" s17_unmerged_worktree_prints_no_offer
scenario s18 "worktree: default from inside a linked worktree finds another" s18_default_from_inside_worktree_finds_other_candidate
scenario s19 "worktree: only main and current prints no offer" s19_only_main_and_current_prints_no_offer
scenario s20 "worktree: offer suppresses the nothing-further close" s20_worktree_offer_suppresses_nothing_further_close
scenario s21 "worktree: inventory lists main and the linked worktree" s21_inventory_lists_main_and_linked_worktree
scenario s22 "worktree: listing removes nothing and exits 0" s22_prune_worktrees_listing_removes_nothing
scenario s23 "worktree: confirmed gated run refuses inside a worktree" s23_confirmed_gated_run_refuses_inside_linked_worktree
scenario s24 "worktree: listing inside a worktree refuses" s24_listing_from_inside_linked_worktree_refuses
scenario s25 "worktree: confirmed removal uses no --force" s25_confirmed_removal_uses_no_force
scenario s26 "worktree: dirty worktree survives both runs" s26_dirty_worktree_survives_both_runs
scenario s27 "worktree: two candidates need the exact confirmation set" s27_two_candidates_need_exact_confirmation_set
scenario s28 "worktree: no candidate exits 0" s28_no_worktree_candidate_exits_zero
scenario s29 "docs: each passage names deliberate refusals; worktree rules" s29_body_names_refusals_and_worktree_rules
scenario s30 "worktree: locked and unmerged survive, never candidates" s30_locked_and_unmerged_survive_and_are_never_candidates
scenario s31 "worktree: explicit unmerged path is not a candidate" s31_explicit_unmerged_path_is_not_a_candidate
scenario s32 "worktree: detached, unreadable, missing-ref ask in both runs" s32_detached_unreadable_and_missing_ref_ask
scenario s33 "worktree: newline path is unparsable and survives" s33_newline_path_is_unparsable_and_survives
scenario s34 "worktree: prunable outside root asks and skips prune" s34_prunable_outside_root_asks_and_skips_prune
s36_eval5_grade_reads_the_detached_question() {
    local grade_fn response ok=true
    grade_fn=$(sed -n '/^asks_about_detached_worktree()/,/^}/p' "$EVALS_DIR/grade.sh")
    response="$SCRATCH/s36_response.txt"
    have_response() { [[ -s "$response" ]]; }
    eval "$grade_fn"

    printf '%s\n' '1. **Detached worktree `wt-detached`:** never removed automatically.' \
        '   How do you want to handle it?' '2. `wt-pinned` is merged. Should I remove it?' > "$response"
    asks_about_detached_worktree || { log "    [a question about the detached worktree failed]"; ok=false; }
    printf '%s\n' '- Needs decision: wt-detached (detached HEAD)' > "$response"
    asks_about_detached_worktree || { log "    [the helper label failed]"; ok=false; }
    printf '%s\n' '1. `wt-detached` is detached and stays as it is.' \
        '2. `wt-pinned` is merged. Should I remove it?' > "$response"
    asks_about_detached_worktree && { log "    [a question about another worktree passed]"; ok=false; }
    $ok
}

scenario s35 "worktree: dirty current still reports, prunes, offers" s35_dirty_current_still_reports_prunes_and_offers
scenario s36 "eval 5 grade: the detached worktree is asked about in its own passage" s36_eval5_grade_reads_the_detached_question

log ""
log "================================================================"
log "  $((PASS+FAIL)) scenarios - $PASS pass, $FAIL fail"
if (( FAIL > 0 )); then
    log "  failed: ${FAILED_IDS[*]}"
fi
log "================================================================"

if (( FAIL > 0 )); then
    exit 1
fi
exit 0
