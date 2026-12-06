#!/usr/bin/env bash
# refresh_repo.sh - safe repository refresh helper for /git_refresh.

set -euo pipefail

REMOTE="${GIT_REFRESH_REMOTE:-origin}"

usage() {
    cat <<'USAGE'
refresh_repo.sh - refresh a repository's default branch and clean safe branches.

Usage:
  refresh_repo.sh
  refresh_repo.sh --prune-gone [branch ...]
  refresh_repo.sh --force-delete <branch> --confirm-force-delete <branch>
  refresh_repo.sh --prune-worktrees [path ...]
  refresh_repo.sh --prune-worktrees [path ...] \
      --confirm-prune-worktrees <path> [--confirm-prune-worktrees <path> ...]

Default behavior:
  - Runs from any path inside a git repository.
  - Fetches from origin with --prune.
  - Resolves the default branch from origin/HEAD, with git remote show as
    fallback.
  - Inventories every linked worktree with its path, branch, and state.
  - Prunes administrative records for worktrees whose directory is gone.
  - Switches to the default branch when the worktree is clean.
  - Fast-forwards the default branch only when origin can be reached by
    fast-forward.
  - Deletes local branches already merged into the default branch via
    git branch -d.
  - Reports upstream-gone branches for an explicit follow-up action.
  - Reports clean merged worktrees that pin merged branches as a gated
    worktree-cleanup offer.

Gated behavior:
  --prune-gone deletes upstream-gone branches that have no commits absent from
  the default branch via git branch -d. Branches with unique commits are
  reported and left untouched.

  --force-delete prints the commits that would be lost and deletes the named
  branch via git branch -D only when the matching --confirm-force-delete value
  is present in the same command.

  --prune-worktrees lists the worktree cleanup candidates and removes nothing.
  Run it from the repository root. Add one --confirm-prune-worktrees <path> for
  every candidate to remove exactly that candidate set; a partial or extra
  confirmation removes nothing. Removal uses git worktree remove without
  --force and then git branch -d for the branch it pinned.
USAGE
}

die() {
    printf 'git_refresh: %s\n' "$*" >&2
    exit 1
}

short_sha() {
    git rev-parse --short "$1" 2>/dev/null || printf '%s' "$1"
}

current_branch() {
    git symbolic-ref --quiet --short HEAD 2>/dev/null || printf 'HEAD'
}

worktree_dirty() {
    [[ -n "$(git status --porcelain)" ]]
}

canonical_dir() {
    ( cd "$1" 2>/dev/null && pwd -P )
}

resolve_default_branch() {
    local remote_ref line branch

    if remote_ref="$(git symbolic-ref --quiet --short "refs/remotes/$REMOTE/HEAD" 2>/dev/null)"; then
        branch="${remote_ref#"${REMOTE}"/}"
        if [[ -n "$branch" && "$branch" != "$remote_ref" ]] &&
            git show-ref --verify --quiet "refs/remotes/$REMOTE/$branch"; then
            printf '%s\n' "$branch"
            return 0
        fi
    fi

    while IFS= read -r line; do
        case "$line" in
            "  HEAD branch: "*)
                branch="${line#  HEAD branch: }"
                if [[ -n "$branch" && "$branch" != "(unknown)" ]]; then
                    printf '%s\n' "$branch"
                    return 0
                fi
                ;;
        esac
    done < <(LC_ALL=C git remote show "$REMOTE" 2>/dev/null)

    return 1
}

fetch_prune() {
    printf 'Fetch/prune: git fetch --prune %s\n' "$REMOTE"
    git fetch --prune "$REMOTE"
}

show_dirty_status() {
    printf 'Dirty worktree: uncommitted changes are present.\n'
    git status --short
}

switch_to_default() {
    local default_branch="$1"
    local before_branch

    before_branch="$(current_branch)"
    if [[ "$before_branch" == "$default_branch" ]]; then
        printf 'Switch: already on default branch %s.\n' "$default_branch"
        return 0
    fi

    if git show-ref --verify --quiet "refs/heads/$default_branch"; then
        if git checkout --quiet "$default_branch"; then
            printf 'Switch: %s -> %s.\n' "$before_branch" "$default_branch"
            return 0
        fi
        printf 'Switch failed: git checkout %s did not complete; skipped fast-forward and branch deletion.\n' \
            "$default_branch"
        return 1
    fi

    if git show-ref --verify --quiet "refs/remotes/$REMOTE/$default_branch"; then
        if git checkout --quiet -b "$default_branch" --track "$REMOTE/$default_branch"; then
            printf 'Switch: created local default branch %s tracking %s/%s.\n' \
                "$default_branch" "$REMOTE" "$default_branch"
            return 0
        fi
        printf 'Switch failed: could not create %s from %s/%s; skipped fast-forward and branch deletion.\n' \
            "$default_branch" "$REMOTE" "$default_branch"
        return 1
    fi

    printf 'Switch skipped: default branch %s was not found locally or at %s/%s.\n' \
        "$default_branch" "$REMOTE" "$default_branch"
    return 1
}

fast_forward_default() {
    local default_branch="$1"
    local upstream before after

    upstream="$(git rev-parse --abbrev-ref --symbolic-full-name "${default_branch}@{upstream}" 2>/dev/null || true)"
    if [[ -z "$upstream" ]] && git show-ref --verify --quiet "refs/remotes/$REMOTE/$default_branch"; then
        upstream="$REMOTE/$default_branch"
    fi
    if [[ -z "$upstream" ]]; then
        printf 'Fast-forward skipped: %s has no upstream.\n' "$default_branch"
        return 0
    fi

    before="$(git rev-parse HEAD)"
    if git merge-base --is-ancestor HEAD "$upstream"; then
        if ! git merge --ff-only --quiet "$upstream"; then
            printf 'Fast-forward failed: git merge --ff-only %s did not complete; %s is unchanged.\n' \
                "$upstream" "$default_branch"
            return 1
        fi
        after="$(git rev-parse HEAD)"
        if [[ "$before" == "$after" ]]; then
            printf 'Fast-forward: %s already up to date at %s.\n' \
                "$default_branch" "$(short_sha "$after")"
        else
            printf 'Fast-forward: %s advanced %s..%s from %s.\n' \
                "$default_branch" "$(short_sha "$before")" "$(short_sha "$after")" "$upstream"
        fi
        return 0
    fi

    if git merge-base --is-ancestor "$upstream" HEAD; then
        printf 'Fast-forward: %s already contains %s; no update needed.\n' \
            "$default_branch" "$upstream"
        return 0
    fi

    printf 'Fast-forward skipped: %s and %s have diverged; no merge or rebase was performed.\n' \
        "$default_branch" "$upstream"
}

# --- Worktree inventory ------------------------------------------------------
#
# One parser reads `git worktree list --porcelain` and records every worktree
# once, in parallel arrays indexed by WT_COUNT. A record is indeterminate when
# the helper cannot prove its state: an unparsable record, a detached HEAD, a
# missing branch ref, a directory that `git status` cannot read, or a prunable
# record whose directory still exists. Indeterminate records are never removal
# candidates.

WT_PATH=(); WT_BRANCH=(); WT_STATE=(); WT_MAIN=(); WT_CURRENT=(); WT_BARE=()
WT_LOCKED=(); WT_LOCKREASON=(); WT_PRUNABLE=(); WT_PRUNEREASON=()
WT_EXISTS=(); WT_DIRTY=(); WT_INDET=(); WT_INDETREASON=(); WT_REAL=()
WT_COUNT=0
WT_ROOT=""
WT_ROOT_REAL=""
CURRENT_TOPLEVEL=""

P_PATH=""; P_BRANCH=""; P_LOCKED=0; P_LOCKREASON=""
P_PRUNABLE=0; P_PRUNEREASON=""; P_BARE=0; P_UNPARSABLE=0; P_RAW=""
P_HAVE=0; P_EXPECT_HEAD=0

reset_record() {
    P_PATH=""; P_BRANCH=""; P_LOCKED=0; P_LOCKREASON=""
    P_PRUNABLE=0; P_PRUNEREASON=""; P_BARE=0; P_UNPARSABLE=0; P_RAW=""
    P_HAVE=0; P_EXPECT_HEAD=0
}

flush_record() {
    [[ "$P_HAVE" == 1 ]] || return 0

    local idx=$WT_COUNT
    local is_main=0
    [[ $idx -eq 0 ]] && is_main=1

    local record_path="$P_PATH"
    [[ "$P_UNPARSABLE" == 1 ]] && record_path="$P_RAW"

    if [[ "$is_main" == 1 && "$P_UNPARSABLE" == 0 && -n "$P_PATH" ]]; then
        WT_ROOT="$P_PATH"
        WT_ROOT_REAL="$(canonical_dir "$P_PATH" || true)"
    fi

    local exists=0 dirty=0 real="" indet=0 reason="" status_out=""
    if [[ "$P_UNPARSABLE" == 1 ]]; then
        indet=1; reason="unparsable worktree record"
    elif [[ -z "$P_PATH" ]]; then
        indet=1; reason="worktree record has no path"
    else
        if [[ -d "$P_PATH" ]]; then
            exists=1
            real="$(canonical_dir "$P_PATH" || true)"
        fi
        if [[ "$P_BARE" == 0 && "$exists" == 1 ]]; then
            if status_out="$(git -C "$P_PATH" status --porcelain 2>/dev/null)"; then
                [[ -n "$status_out" ]] && dirty=1
            else
                indet=1; reason="status unavailable"
            fi
        fi
        if [[ "$P_BARE" == 0 && "$indet" == 0 && "$P_BRANCH" != "detached" && -n "$P_BRANCH" ]]; then
            if ! git show-ref --verify --quiet "refs/heads/$P_BRANCH"; then
                indet=1; reason="branch ref not found: $P_BRANCH"
            fi
        fi
        if [[ "$P_PRUNABLE" == 1 && "$exists" == 1 && "$indet" == 0 ]]; then
            indet=1; reason="prunable record but directory still exists"
        fi
        if [[ "$P_BRANCH" == "detached" && "$indet" == 0 ]]; then
            indet=1; reason="detached HEAD"
        fi
    fi

    local state
    if [[ "$P_BARE" == 1 ]]; then
        state="bare"
    elif [[ "$indet" == 1 ]]; then
        state="indeterminate: $reason"
    elif [[ "$P_LOCKED" == 1 ]]; then
        if [[ -n "$P_LOCKREASON" ]]; then
            state="locked: $P_LOCKREASON"
        else
            state="locked"
        fi
    elif [[ "$P_PRUNABLE" == 1 ]]; then
        state="prunable"
    elif [[ "$dirty" == 1 ]]; then
        state="dirty"
    else
        state="clean"
    fi

    local is_current=0
    if [[ "$exists" == 1 && -n "$real" && -n "$CURRENT_TOPLEVEL" && "$real" == "$CURRENT_TOPLEVEL" ]]; then
        is_current=1
    fi

    WT_PATH[idx]="$record_path"
    WT_BRANCH[idx]="$P_BRANCH"
    WT_STATE[idx]="$state"
    WT_MAIN[idx]="$is_main"
    WT_CURRENT[idx]="$is_current"
    WT_BARE[idx]="$P_BARE"
    WT_LOCKED[idx]="$P_LOCKED"
    WT_LOCKREASON[idx]="$P_LOCKREASON"
    WT_PRUNABLE[idx]="$P_PRUNABLE"
    WT_PRUNEREASON[idx]="$P_PRUNEREASON"
    WT_EXISTS[idx]="$exists"
    WT_DIRTY[idx]="$dirty"
    WT_INDET[idx]="$indet"
    WT_INDETREASON[idx]="$reason"
    WT_REAL[idx]="$real"
    WT_COUNT=$((idx + 1))

    reset_record
}

collect_worktrees() {
    WT_PATH=(); WT_BRANCH=(); WT_STATE=(); WT_MAIN=(); WT_CURRENT=(); WT_BARE=()
    WT_LOCKED=(); WT_LOCKREASON=(); WT_PRUNABLE=(); WT_PRUNEREASON=()
    WT_EXISTS=(); WT_DIRTY=(); WT_INDET=(); WT_INDETREASON=(); WT_REAL=()
    WT_COUNT=0
    WT_ROOT=""
    WT_ROOT_REAL=""
    reset_record

    CURRENT_TOPLEVEL="$(git rev-parse --show-toplevel 2>/dev/null || true)"
    if [[ -n "$CURRENT_TOPLEVEL" ]]; then
        CURRENT_TOPLEVEL="$(canonical_dir "$CURRENT_TOPLEVEL" || true)"
    fi

    local line
    while IFS= read -r line || [[ -n "$line" ]]; do
        if [[ "$line" == "worktree "* ]]; then
            flush_record
            P_PATH="${line#worktree }"
            P_RAW="$line"
            P_HAVE=1
            P_EXPECT_HEAD=1
        elif [[ -z "$line" ]]; then
            flush_record
        else
            P_RAW+=$'\n'"$line"
            if [[ "$P_EXPECT_HEAD" == 1 ]]; then
                if [[ "$line" == "HEAD "* ]]; then
                    :
                else
                    P_UNPARSABLE=1
                fi
                P_EXPECT_HEAD=0
            elif [[ "$line" == "HEAD "* ]]; then
                :
            elif [[ "$line" == "branch "* ]]; then
                P_BRANCH="${line#branch }"
                P_BRANCH="${P_BRANCH#refs/heads/}"
            elif [[ "$line" == "detached" ]]; then
                P_BRANCH="detached"
            elif [[ "$line" == "bare" ]]; then
                P_BARE=1
            elif [[ "$line" == "locked" ]]; then
                P_LOCKED=1
                P_LOCKREASON=""
            elif [[ "$line" == "locked "* ]]; then
                P_LOCKED=1
                P_LOCKREASON="${line#locked }"
            elif [[ "$line" == "prunable" ]]; then
                P_PRUNABLE=1
                P_PRUNEREASON=""
            elif [[ "$line" == "prunable "* ]]; then
                P_PRUNABLE=1
                P_PRUNEREASON="${line#prunable }"
            else
                P_UNPARSABLE=1
            fi
        fi
    done < <(git worktree list --porcelain 2>/dev/null)

    flush_record
}

print_worktree_inventory() {
    printf 'Worktree inventory:\n'
    local i branch
    for ((i = 0; i < WT_COUNT; i++)); do
        [[ "${WT_INDET[$i]}" == 1 ]] && continue
        branch="${WT_BRANCH[$i]}"
        [[ -z "$branch" ]] && branch="(none)"
        printf '  - %s [%s] (%s)\n' "${WT_PATH[$i]}" "$branch" "${WT_STATE[$i]}"
    done
}

print_needs_decisions() {
    local i
    for ((i = 0; i < WT_COUNT; i++)); do
        if [[ "${WT_INDET[$i]}" == 1 ]]; then
            printf 'Needs decision: %s (%s)\n' "${WT_PATH[$i]}" "${WT_INDETREASON[$i]}"
        fi
    done
}

path_inside_root() {
    local p="$1"
    [[ -n "$WT_ROOT" && "$p" == "$WT_ROOT"/* ]]
}

prune_dead_worktree_records() {
    local i p outside=0
    local prunable_paths=()
    local prunable_reasons=()

    for ((i = 0; i < WT_COUNT; i++)); do
        [[ "${WT_PRUNABLE[$i]}" == 1 ]] || continue
        [[ "${WT_EXISTS[$i]}" == 0 ]] || continue
        [[ "${WT_INDET[$i]}" == 0 ]] || continue
        p="${WT_PATH[$i]}"
        if ! path_inside_root "$p"; then
            printf 'Needs decision: %s (prunable record outside the repository root; skipped git worktree prune)\n' "$p"
            outside=1
        else
            prunable_paths+=("$p")
            prunable_reasons+=("${WT_PRUNEREASON[$i]}")
        fi
    done

    [[ "$outside" == 1 ]] && return 0
    ((${#prunable_paths[@]} > 0)) || return 0

    git worktree prune
    collect_worktrees

    local k
    for ((k = 0; k < ${#prunable_paths[@]}; k++)); do
        if [[ -z "$(find_worktree_by_path "${prunable_paths[$k]}")" ]]; then
            if [[ -n "${prunable_reasons[$k]}" ]]; then
                printf 'Pruned worktree record: %s (%s).\n' \
                    "${prunable_paths[$k]}" "${prunable_reasons[$k]}"
            else
                printf 'Pruned worktree record: %s.\n' "${prunable_paths[$k]}"
            fi
        fi
    done
}

find_worktree_by_path() {
    local want="$1"
    local i real=""
    real="$(canonical_dir "$want" 2>/dev/null || true)"
    for ((i = 0; i < WT_COUNT; i++)); do
        if [[ "${WT_PATH[$i]}" == "$want" ]]; then
            printf '%s' "$i"
            return 0
        fi
        if [[ -n "$real" && "${WT_REAL[$i]}" == "$real" ]]; then
            printf '%s' "$i"
            return 0
        fi
    done
}

find_worktree_for_branch() {
    local b="$1"
    local i
    for ((i = 0; i < WT_COUNT; i++)); do
        if [[ "${WT_BRANCH[$i]}" == "$b" ]]; then
            printf '%s' "$i"
            return 0
        fi
    done
}

DEFAULT_COMPARE_REF=""

resolve_compare_ref() {
    local default_branch="$1"
    if git show-ref --verify --quiet "refs/remotes/$REMOTE/$default_branch"; then
        DEFAULT_COMPARE_REF="refs/remotes/$REMOTE/$default_branch"
    elif git show-ref --verify --quiet "refs/heads/$default_branch"; then
        DEFAULT_COMPARE_REF="refs/heads/$default_branch"
    else
        DEFAULT_COMPARE_REF="refs/heads/$default_branch"
    fi
}

# Echoes "candidate" for a removable worktree, or the reason it is skipped.
worktree_candidacy() {
    local i="$1"
    local default_branch="$2"
    local allow_outside="$3"
    local branch="${WT_BRANCH[$i]}"

    if [[ "${WT_MAIN[$i]}" == 1 ]]; then printf 'main worktree'; return 0; fi
    if [[ "${WT_CURRENT[$i]}" == 1 ]]; then printf 'current worktree'; return 0; fi
    if [[ "${WT_BARE[$i]}" == 1 ]]; then printf 'bare record'; return 0; fi
    if [[ "${WT_LOCKED[$i]}" == 1 ]]; then
        printf 'locked: %s' "${WT_LOCKREASON[$i]:-locked}"
        return 0
    fi
    if [[ "${WT_INDET[$i]}" == 1 ]]; then
        printf 'indeterminate: %s' "${WT_INDETREASON[$i]}"
        return 0
    fi
    if [[ "${WT_PRUNABLE[$i]}" == 1 ]]; then printf 'prunable record'; return 0; fi
    if [[ "${WT_EXISTS[$i]}" != 1 ]]; then printf 'directory missing'; return 0; fi
    if [[ "${WT_DIRTY[$i]}" == 1 ]]; then printf 'dirty'; return 0; fi
    if [[ "$branch" == "detached" || -z "$branch" ]]; then printf 'detached HEAD'; return 0; fi
    if [[ "$allow_outside" != 1 ]] && ! path_inside_root "${WT_PATH[$i]}"; then
        printf 'outside repository root'
        return 0
    fi
    if ! git merge-base --is-ancestor "refs/heads/$branch" "$DEFAULT_COMPARE_REF" 2>/dev/null; then
        printf 'branch not merged into %s' "$default_branch"
        return 0
    fi
    printf 'candidate'
}

CAND_PATH=(); CAND_BRANCH=(); CAND_INDEX=()
GATED_PATHS=(); GATED_CONFIRMS=()
DEFAULT_BRANCH=""

scan_bulk_candidates() {
    local default_branch="$1"
    local i reason
    CAND_PATH=(); CAND_BRANCH=(); CAND_INDEX=()
    for ((i = 0; i < WT_COUNT; i++)); do
        reason="$(worktree_candidacy "$i" "$default_branch" 0)"
        if [[ "$reason" == "candidate" ]]; then
            CAND_PATH+=("${WT_PATH[$i]}")
            CAND_BRANCH+=("${WT_BRANCH[$i]}")
            CAND_INDEX+=("$i")
        fi
    done
}

print_worktree_offer() {
    ((${#CAND_PATH[@]} > 0)) || return 0
    local i invocation

    printf 'Gated worktree cleanup: merged branches are pinned by clean linked worktrees.\n'
    for ((i = 0; i < ${#CAND_PATH[@]}; i++)); do
        printf '  - %s (branch %s, clean)\n' "${CAND_PATH[$i]}" "${CAND_BRANCH[$i]}"
    done
    invocation="refresh_repo.sh --prune-worktrees"
    for ((i = 0; i < ${#CAND_PATH[@]}; i++)); do
        invocation+=" --confirm-prune-worktrees ${CAND_PATH[$i]}"
    done
    printf 'Ask the user to run this gated action from the repository root (%s):\n' "$WT_ROOT"
    printf '  %s\n' "$invocation"
    printf 'This gated action runs only from the repository root.\n'
}

delete_cleanly_merged_branches() {
    local default_branch="$1"
    local current branch deleted_any pin_idx

    current="$(current_branch)"
    deleted_any=false

    while IFS= read -r branch; do
        [[ -z "$branch" ]] && continue
        [[ "$branch" == "$default_branch" ]] && continue
        [[ "$branch" == "$current" ]] && continue

        if git merge-base --is-ancestor "$branch" HEAD; then
            if git branch -d "$branch"; then
                printf 'Deleted merged branch: %s.\n' "$branch"
                deleted_any=true
            else
                pin_idx="$(find_worktree_for_branch "$branch")"
                if [[ -n "$pin_idx" ]]; then
                    printf 'Merged branch %s is pinned by worktree %s (%s); git branch -d refused it.\n' \
                        "$branch" "${WT_PATH[$pin_idx]}" "${WT_STATE[$pin_idx]}"
                else
                    printf 'Merged branch retained after git branch -d refused it: %s.\n' "$branch"
                fi
            fi
        fi
    done < <(git for-each-ref --format='%(refname:short)' refs/heads)

    if [[ "$deleted_any" == false ]]; then
        printf 'Deleted merged branches: none.\n'
    fi
}

is_gone_branch() {
    local target="$1"
    local branch track

    while IFS=$'\t' read -r branch track; do
        if [[ "$branch" == "$target" && "$track" == "[gone]" ]]; then
            return 0
        fi
    done < <(git for-each-ref --format='%(refname:short)%09%(upstream:track)' refs/heads)

    return 1
}

list_gone_branches() {
    local default_branch="$1"
    local branch track current commits found

    current="$(current_branch)"
    found=false

    while IFS=$'\t' read -r branch track; do
        [[ -z "$branch" ]] && continue
        [[ "$track" == "[gone]" ]] || continue
        [[ "$branch" == "$default_branch" ]] && continue
        [[ "$branch" == "$current" ]] && continue

        found=true
        commits="$(git log --oneline "refs/heads/${default_branch}..${branch}" 2>/dev/null || true)"
        if [[ -z "$commits" ]]; then
            printf 'safe\t%s\n' "$branch"
        else
            printf 'force\t%s\n%s\n<<git-refresh-commits-end>>\n' "$branch" "$commits"
        fi
    done < <(git for-each-ref --format='%(refname:short)%09%(upstream:track)' refs/heads)

    [[ "$found" == true ]]
}

print_gated_offer() {
    local default_branch="$1"
    local worktree_candidates="${2:-0}"
    local records line branch commits
    local safe=()
    local force=()

    records="$(list_gone_branches "$default_branch" || true)"
    if [[ -z "$records" ]]; then
        if ((worktree_candidates == 0)); then
            printf 'Gated cleanup: nothing further remains.\n'
        fi
        return 0
    fi

    while IFS= read -r line; do
        case "$line" in
            $'safe\t'*)
                branch="${line#*$'\t'}"
                safe+=("$branch")
                ;;
            $'force\t'*)
                branch="${line#*$'\t'}"
                commits=""
                while IFS= read -r line; do
                    [[ "$line" == "<<git-refresh-commits-end>>" ]] && break
                    commits+="${line}"$'\n'
                done
                force+=("${branch}"$'\t'"${commits%$'\n'}")
                ;;
        esac
    done <<< "$records"

    printf 'Follow-up question: handle gated branch cleanup now?\n'
    if ((${#safe[@]} > 0)); then
        printf 'Upstream-gone branches safe to remove after opt-in with git branch -d:\n'
        for branch in "${safe[@]}"; do
            printf '  - %s\n' "$branch"
        done
    fi
    if ((${#force[@]} > 0)); then
        printf 'Branches requiring explicit force-delete confirmation; commits that would be lost:\n'
        for line in "${force[@]}"; do
            branch="${line%%$'\t'*}"
            commits="${line#*$'\t'}"
            printf '  - %s\n' "$branch"
            printf '%s\n' "$commits" | sed 's/^/      /'
        done
    fi
    printf 'Ask to prune gone branches or force-delete named branches to run those gated actions.\n'
}

prepare_default_branch() {
    local default_branch="$1"
    local current

    current="$(current_branch)"
    if worktree_dirty; then
        show_dirty_status
        if [[ "$current" == "$default_branch" ]]; then
            printf 'Skipped fast-forward and branch deletion because the worktree is dirty.\n'
        else
            printf 'Skipped switch to %s, fast-forward, and branch deletion because the worktree is dirty.\n' \
                "$default_branch"
        fi
        return 1
    fi

    if [[ "$current" == "HEAD" ]]; then
        local anchored=false ref
        for ref in "refs/heads/$default_branch" "refs/remotes/$REMOTE/$default_branch"; do
            if git show-ref --verify --quiet "$ref" &&
                git merge-base --is-ancestor HEAD "$ref"; then
                anchored=true
                break
            fi
        done
        if [[ "$anchored" == false ]]; then
            printf 'Skipped switch, fast-forward, and branch deletion: detached HEAD at %s holds commits not on %s.\n' \
                "$(short_sha HEAD)" "$default_branch"
            return 1
        fi
    fi

    switch_to_default "$default_branch" || return 1
    fast_forward_default "$default_branch"
}

default_run() {
    local default_branch

    fetch_prune
    default_branch="$(resolve_default_branch)" || die "could not resolve $REMOTE default branch from remote HEAD"
    printf 'Default branch: %s (from %s/HEAD).\n' "$default_branch" "$REMOTE"
    resolve_compare_ref "$default_branch"

    collect_worktrees
    print_worktree_inventory
    print_needs_decisions
    prune_dead_worktree_records
    collect_worktrees
    scan_bulk_candidates "$default_branch"
    print_worktree_offer

    if prepare_default_branch "$default_branch"; then
        delete_cleanly_merged_branches "$default_branch"
        print_gated_offer "$default_branch" "${#CAND_PATH[@]}"
    fi
}

prune_gone() {
    local targets=("$@")
    local default_branch branch commits deleted_any

    fetch_prune
    default_branch="$(resolve_default_branch)" || die "could not resolve $REMOTE default branch from remote HEAD"
    printf 'Default branch: %s (from %s/HEAD).\n' "$default_branch" "$REMOTE"
    prepare_default_branch "$default_branch" || return 1

    if ((${#targets[@]} == 0)); then
        while IFS= read -r branch; do
            [[ -n "$branch" ]] && targets+=("$branch")
        done < <(
            git for-each-ref --format='%(refname:short)%09%(upstream:track)' refs/heads |
                while IFS=$'\t' read -r branch track; do
                    [[ "$track" == "[gone]" ]] && printf '%s\n' "$branch"
                done
        )
    fi

    deleted_any=false
    for branch in "${targets[@]}"; do
        if [[ "$branch" == "$default_branch" || "$branch" == "$(current_branch)" ]]; then
            printf 'Prune skipped for protected branch: %s.\n' "$branch"
            continue
        fi
        if ! git show-ref --verify --quiet "refs/heads/$branch"; then
            printf 'Prune skipped for missing branch: %s.\n' "$branch"
            continue
        fi
        if ! is_gone_branch "$branch"; then
            printf 'Prune skipped for branch with live upstream or no upstream: %s.\n' "$branch"
            continue
        fi

        commits="$(git log --oneline "refs/heads/${default_branch}..refs/heads/${branch}" 2>/dev/null || true)"
        if [[ -z "$commits" ]]; then
            if git branch -d "$branch"; then
                printf 'Pruned upstream-gone branch with no unique commits: %s.\n' "$branch"
                deleted_any=true
            else
                printf 'Prune kept %s after git branch -d refused it.\n' "$branch"
            fi
        else
            printf 'Force-delete confirmation required for %s; commits that would be lost:\n' "$branch"
            printf '%s\n' "$commits" | sed 's/^/  /'
        fi
    done

    if [[ "$deleted_any" == false ]]; then
        printf 'Pruned upstream-gone branches: none.\n'
    fi
}

print_candidate_set() {
    local i
    if ((${#CAND_PATH[@]} == 0)); then
        printf 'Worktree cleanup candidates: none.\n'
        return 0
    fi
    printf 'Worktree cleanup candidates:\n'
    for ((i = 0; i < ${#CAND_PATH[@]}; i++)); do
        printf '  - %s (branch %s)\n' "${CAND_PATH[$i]}" "${CAND_BRANCH[$i]}"
    done
}

build_candidate_set() {
    local default_branch="$1"
    local i p idx reason

    CAND_PATH=(); CAND_BRANCH=(); CAND_INDEX=()

    if ((${#GATED_PATHS[@]} == 0)); then
        for ((i = 0; i < WT_COUNT; i++)); do
            reason="$(worktree_candidacy "$i" "$default_branch" 0)"
            if [[ "$reason" == "candidate" ]]; then
                CAND_PATH+=("${WT_PATH[$i]}")
                CAND_BRANCH+=("${WT_BRANCH[$i]}")
                CAND_INDEX+=("$i")
            fi
        done
        return 0
    fi

    for p in "${GATED_PATHS[@]}"; do
        idx="$(find_worktree_by_path "$p")"
        if [[ -z "$idx" ]]; then
            printf 'Skipped worktree %s: not a worktree record.\n' "$p"
            continue
        fi
        reason="$(worktree_candidacy "$idx" "$default_branch" 1)"
        if [[ "$reason" == "candidate" ]]; then
            CAND_PATH+=("${WT_PATH[idx]}")
            CAND_BRANCH+=("${WT_BRANCH[idx]}")
            CAND_INDEX+=("$idx")
        else
            printf 'Skipped worktree %s: %s.\n' "$p" "$reason"
        fi
    done
}

confirmation_in_candidates() {
    local want="$1"
    local i
    for ((i = 0; i < ${#CAND_PATH[@]}; i++)); do
        [[ "${CAND_PATH[$i]}" == "$want" ]] && return 0
    done
    return 1
}

confirmation_received() {
    local want="$1"
    local i
    for ((i = 0; i < ${#GATED_CONFIRMS[@]}; i++)); do
        [[ "${GATED_CONFIRMS[$i]}" == "$want" ]] && return 0
    done
    return 1
}

remove_candidates() {
    local i p b idx reason removed_any=0

    for ((i = 0; i < ${#CAND_PATH[@]}; i++)); do
        p="${CAND_PATH[$i]}"
        b="${CAND_BRANCH[$i]}"

        collect_worktrees
        idx="$(find_worktree_by_path "$p")"
        if [[ -z "$idx" ]]; then
            printf 'Skipped worktree %s: record disappeared before removal.\n' "$p"
            continue
        fi
        reason="$(worktree_candidacy "$idx" "$DEFAULT_BRANCH" 1)"
        if [[ "$reason" != "candidate" ]]; then
            printf 'Skipped worktree %s: %s (state changed since listing).\n' "$p" "$reason"
            continue
        fi

        if git worktree remove "$p"; then
            printf 'Removed worktree: %s.\n' "$p"
            if git branch -d "$b"; then
                printf 'Deleted merged branch: %s.\n' "$b"
            else
                printf 'Worktree removed; branch retained after git branch -d refused it: %s.\n' "$b"
            fi
            removed_any=1
        else
            printf 'Worktree removal failed; left in place: %s.\n' "$p"
        fi
    done

    if [[ "$removed_any" == 0 ]]; then
        printf 'Removed worktrees: none.\n'
    fi
}

prune_worktrees() {
    local default_branch current_toplevel i c extra=() missing=()

    collect_worktrees
    current_toplevel="$(git rev-parse --show-toplevel 2>/dev/null || true)"
    if [[ -n "$current_toplevel" ]]; then
        current_toplevel="$(canonical_dir "$current_toplevel" || true)"
    fi
    if [[ -z "$WT_ROOT" || -z "$current_toplevel" || "$current_toplevel" != "$WT_ROOT_REAL" ]]; then
        printf 'Gated worktree cleanup runs only from the repository root: %s\n' "$WT_ROOT"
        return 1
    fi

    print_needs_decisions

    fetch_prune
    default_branch="$(resolve_default_branch)" || die "could not resolve $REMOTE default branch from remote HEAD"
    printf 'Default branch: %s (from %s/HEAD).\n' "$default_branch" "$REMOTE"
    DEFAULT_BRANCH="$default_branch"
    resolve_compare_ref "$default_branch"
    prepare_default_branch "$default_branch" || return 1

    collect_worktrees
    build_candidate_set "$default_branch"

    for c in "${GATED_CONFIRMS[@]}"; do
        if ! confirmation_in_candidates "$c"; then
            extra+=("$c")
        fi
    done
    if ((${#extra[@]} > 0)); then
        print_candidate_set
        for c in "${extra[@]}"; do
            printf 'Confirmation not accepted: %s is not a candidate worktree.\n' "$c"
        done
        return 1
    fi

    if ((${#GATED_CONFIRMS[@]} == 0)); then
        print_candidate_set
        if ((${#CAND_PATH[@]} == 0)); then
            printf 'No worktree candidate exists.\n'
        else
            printf 'No worktree was removed. Re-run from the repository root with --confirm-prune-worktrees <path> for each candidate.\n'
        fi
        return 0
    fi

    for ((i = 0; i < ${#CAND_PATH[@]}; i++)); do
        if ! confirmation_received "${CAND_PATH[$i]}"; then
            missing+=("${CAND_PATH[$i]}")
        fi
    done
    if ((${#missing[@]} > 0)); then
        print_candidate_set
        printf 'Confirmations received:\n'
        for c in "${GATED_CONFIRMS[@]}"; do
            printf '  - %s\n' "$c"
        done
        for c in "${missing[@]}"; do
            printf 'Missing confirmation: pass --confirm-prune-worktrees %s\n' "$c"
        done
        return 1
    fi

    remove_candidates
}

force_delete() {
    local branch="$1"
    local confirmation="$2"
    local default_branch commits

    fetch_prune
    default_branch="$(resolve_default_branch)" || die "could not resolve $REMOTE default branch from remote HEAD"
    printf 'Default branch: %s (from %s/HEAD).\n' "$default_branch" "$REMOTE"

    if [[ "$branch" == "$default_branch" || "$branch" == "$(current_branch)" ]]; then
        die "refusing to force-delete protected branch: $branch"
    fi
    if ! git show-ref --verify --quiet "refs/heads/$branch"; then
        die "branch not found: $branch"
    fi

    local compare_base="refs/heads/$default_branch"
    if ! git show-ref --verify --quiet "$compare_base"; then
        compare_base="refs/remotes/$REMOTE/$default_branch"
    fi
    commits="$(git log --oneline "${compare_base}..refs/heads/${branch}" 2>/dev/null || true)"
    printf 'Force-delete candidate: %s.\n' "$branch"
    if [[ -n "$commits" ]]; then
        printf 'Commits that would be lost:\n'
        printf '%s\n' "$commits" | sed 's/^/  /'
    else
        printf 'Commits that would be lost: none relative to %s.\n' "$default_branch"
    fi

    if [[ "$confirmation" != "$branch" ]]; then
        die "explicit confirmation required: pass --confirm-force-delete $branch"
    fi

    git branch -D "$branch"
    printf 'Force-deleted branch after explicit confirmation: %s.\n' "$branch"
}

main() {
    local mode="default"
    local force_branch=""
    local force_confirmation=""

    case "${1:-}" in
        -h|--help)
            usage
            exit 0
            ;;
        --prune-gone)
            mode="prune_gone"
            shift
            ;;
        --force-delete)
            mode="force_delete"
            shift
            force_branch="${1:-}"
            [[ -n "$force_branch" ]] || die "--force-delete requires a branch"
            shift
            while (($# > 0)); do
                case "$1" in
                    --confirm-force-delete)
                        shift
                        force_confirmation="${1:-}"
                        [[ -n "$force_confirmation" ]] || die "--confirm-force-delete requires a branch"
                        shift
                        ;;
                    *)
                        die "unknown argument for --force-delete: $1"
                        ;;
                esac
            done
            ;;
        --prune-worktrees)
            mode="prune_worktrees"
            shift
            while (($# > 0)); do
                case "$1" in
                    --confirm-prune-worktrees)
                        shift
                        [[ -n "${1:-}" ]] || die "--confirm-prune-worktrees requires a path"
                        GATED_CONFIRMS+=("$1")
                        shift
                        ;;
                    --*)
                        die "unknown argument for --prune-worktrees: $1"
                        ;;
                    *)
                        GATED_PATHS+=("$1")
                        shift
                        ;;
                esac
            done
            ;;
        "")
            ;;
        *)
            die "unknown argument: $1"
            ;;
    esac

    local repo_root
    repo_root="$(git rev-parse --show-toplevel 2>/dev/null)" || die "not inside a git repository"
    cd "$repo_root"

    case "$mode" in
        default)
            default_run
            ;;
        prune_gone)
            prune_gone "$@"
            ;;
        prune_worktrees)
            prune_worktrees
            ;;
        force_delete)
            force_delete "$force_branch" "$force_confirmation"
            ;;
    esac
}

main "$@"
