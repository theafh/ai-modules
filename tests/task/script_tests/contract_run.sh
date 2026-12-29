#!/bin/sh
# shellcheck disable=SC2016
set -eu

unset CDPATH
script_dir=$(cd "$(dirname "$0")" && pwd -P)
repo_root=$(cd "$script_dir/../../.." && pwd -P)

task_skill="$repo_root/plugins/ai_dev/skills/task/SKILL.md"
task_create_skill="$repo_root/plugins/ai_dev/skills/task_create/SKILL.md"
task_check_skill="$repo_root/plugins/ai_dev/skills/task_check/SKILL.md"
task_implement_skill="$repo_root/plugins/ai_dev/skills/task_implement/SKILL.md"
task_audit_skill="$repo_root/plugins/ai_dev/skills/task_audit/SKILL.md"
task_auto_check_skill="$repo_root/plugins/ai_dev/skills/task_auto_check/SKILL.md"
task_finish_skill="$repo_root/plugins/ai_dev/skills/task_finish/SKILL.md"
task_fix_skill="$repo_root/plugins/ai_dev/skills/task_fix/SKILL.md"
task_lint_script="$repo_root/plugins/ai_dev/skills/task/scripts/lint.py"
auto_gate_agent="$repo_root/plugins/ai_dev/agents/auto_gate_task.md"
auto_reviewer_agent="$repo_root/plugins/ai_dev/agents/auto_reviewer_task.md"
auto_verifier_agent="$repo_root/plugins/ai_dev/agents/auto_verifier_task.md"
discover_script="$repo_root/plugins/ai_dev/skills/task/scripts/discover_tasks.sh"

fail() {
  printf 'FAIL: %s\n' "$1" >&2
  exit 1
}

assert_contains() {
  file=$1
  needle=$2
  description=$3
  grep -Fq -e "$needle" "$file" || fail "$description"
}

assert_not_contains() {
  file=$1
  needle=$2
  description=$3
  if grep -Fq -e "$needle" "$file"; then
    fail "$description"
  fi
}

assert_count() {
  file=$1
  needle=$2
  expected=$3
  description=$4
  count=$(grep -F -c -e "$needle" "$file" | tr -d ' ')
  [ "$count" = "$expected" ] || fail "$description: expected $expected, got $count"
}

# True when FILE carries a sentence matching PATTERN with no negation cue
# governing it, so a compliant "never copy X" or "forbid copying X" statement
# is not read as an instruction to copy X. Hard wraps are collapsed and the
# sentence is the unit the negation governs.
has_unnegated_match() {
  file=$1
  pattern=$2
  tr '\n' ' ' < "$file" \
    | sed -E 's/[[:space:]]+/ /g; s/([.!?]) /\1\n/g' \
    | grep -Ei "$pattern" \
    | grep -Eiv "(^|[^a-z])(no|not|never|nor|neither)([^a-z]|$)|without|forbid|forbids|forbidding|do not|don't|must not|cannot|can't" \
    | grep -q .
}

assert_no_copy_instruction() {
  file=$1
  pattern=$2
  description=$3
  if has_unnegated_match "$file" "$pattern"; then
    fail "$description"
  fi
}

assert_contains "$task_skill" 'project-wide standing material lives at the repo root as optional `UPPERCASE.md` docs' \
  "base task skill documents the root UPPERCASE.md filing convention"
assert_count "$task_skill" 'project-wide standing material lives at the repo root as optional `UPPERCASE.md` docs' 1 \
  "base task skill keeps one canonical file-layout statement"
assert_contains "$task_skill" 'CLAUDE.md?        # optional harness-loaded project rule file' \
  "base task skill names CLAUDE.md as a harness-loaded rule file"
assert_contains "$task_skill" 'AGENTS.md?        # optional harness-loaded project rule file' \
  "base task skill names AGENTS.md as a harness-loaded rule file"
assert_contains "$task_skill" 'GEMINI.md?        # optional harness-loaded project rule file' \
  "base task skill names GEMINI.md as a harness-loaded rule file"
assert_contains "$task_skill" "The project's standing instructions start with the harness-loaded root rule files" \
  "base task skill defines the harness-loaded standing-instruction baseline"
assert_contains "$task_skill" 'Family-consulted guardrail docs are the additive layer over that baseline' \
  "base task skill keeps family guardrail docs additive"
assert_count "$task_skill" '</standing_doc_consumption>' 1 \
  "base task skill keeps one standing-doc consumption section"
assert_contains "$task_skill" 'test -f "$root/<DOC>.md"' \
  "base task skill names POSIX test -f presence gates"
assert_contains "$task_skill" 'The harness baseline governs wherever the family guardrail docs are silent' \
  "base task skill states harness-baseline precedence when guardrails are silent"
assert_contains "$task_skill" 'surface the conflict for human review instead of auto-resolving it' \
  "base task skill surfaces harness-vs-softer-guardrail conflicts"
assert_contains "$task_skill" 'graduated drift-prevention spectrum' \
  "base task skill documents the adoption spectrum"
assert_contains "$task_skill" 'plain manual chain follows the harness-loaded standing-instruction baseline' \
  "base task skill reflects the baseline tier in the family spectrum"
assert_contains "$task_skill" 'verified test-discipline rule, the descriptive `ARCHITECTURE.md`, and the `FEATURES.md` ledger' \
  "base task skill names the softer standing-doc tiers"
assert_contains "$task_skill" 'distinct from the charter' \
  "base task skill distinguishes ARCHITECTURE.md from the charter"
assert_contains "$task_skill" 'status-board, stage-index, or build-order view' \
  "base task skill keeps ARCHITECTURE.md out of index/status-board duties"
assert_count "$task_skill" 'Corollary: content a standing project instruction (`CLAUDE.md` / `AGENTS.md` / `GEMINI.md` and equivalents' 1 \
  "base task skill keeps one grounded cite-don't-restate corollary"
assert_contains "$task_skill" '**Restated standing rules**' \
  "base task skill readiness checklist includes the restated standing-rules lens"
assert_contains "$task_skill" 'the `<body>` corollary says belongs in a standing project instruction' \
  "readiness lens points at the grounded body corollary"
assert_contains "$task_skill" 'generic gate is a restatement, while a task-specific executable check remains valid' \
  "readiness lens distinguishes generic project gates from task-specific checks"
assert_contains "$task_skill" '**Title/description coverage**' \
  "base task skill readiness checklist includes the title/description coverage lens"
assert_contains "$task_skill" "named scope is narrower than the body's deliverables or sections" \
  "title/description coverage lens flags under-named task headings and descriptions"
assert_contains "$task_skill" 'a title naming two workflow threads over a five-thread body flips the finding on' \
  "title/description coverage lens carries the under-naming positive example"
assert_contains "$task_skill" 'a title that covers those five threads flips it off' \
  "title/description coverage lens carries the matching non-finding example"
assert_contains "$task_skill" 'Keep this distinct from **Structural check**, which checks presence, and **Contradictions**, which checks consistency rather than under-coverage.' \
  "title/description coverage lens stays distinct from presence and consistency checks"
assert_not_contains "$task_create_skill" '**Restated standing rules**' \
  "task_create keeps no separate copy of the restated standing-rules lens"
assert_not_contains "$task_check_skill" '**Restated standing rules**' \
  "task_check keeps no separate copy of the restated standing-rules lens"
assert_not_contains "$task_check_skill" '**Title/description coverage**' \
  "task_check keeps no separate copy of the title/description coverage lens"
assert_contains "$task_check_skill" "Assess against the base \`task\` skill's \`<readiness_checklist>\`" \
  "task_check still assesses by reference to the base checklist"
assert_contains "$task_create_skill" 'Judge the drafted body against the `task` skill' \
  "task_create still self-checks by reference to the base checklist"
assert_contains "$task_fix_skill" "the base \`<body>\`'s cite-don't-restate corollary is the rule source" \
  "task_fix advisory cites the same grounded corollary source"
assert_contains "$task_lint_script" 'H1_RE = re.compile(r"^#\s+\S")' \
  "task lint keeps H1 validation presence-only"
assert_contains "$task_lint_script" 'if isinstance(description, str) and len(description) > 200:' \
  "task lint keeps description validation length-only"
assert_not_contains "$task_lint_script" '**Title/description coverage**' \
  "task lint gets no semantic title/description coverage rule"
assert_not_contains "$task_lint_script" "named scope is narrower than the body's deliverables or sections" \
  "task lint stays out of semantic under-coverage judgment"

# Reconcile-or-surface open-decision rule: authored once in the base skill's
# Decide or label rule, cited (never copied) by the check/auto_check/implement
# siblings, and inherited unchanged by task_create.
assert_contains "$task_skill" '**Decide or label.** On any open decision a task carries' \
  "base task skill carries the stage-agnostic Decide or label reconciliation rule"
assert_contains "$task_skill" 'first reconcile, else surface' \
  "base Decide or label rule names the reconcile-else-surface procedure"
assert_count "$task_skill" 'first reconcile, else surface' 1 \
  "base skill keeps one canonical reconcile-else-surface statement"
assert_contains "$task_skill" 'When that clause cannot be written truthfully, the decision is reconcilable and the Reconcile branch applies.' \
  "base Decide or label rule states the reconcile-or-surface threshold"
assert_contains "$task_skill" 'ordered evidence base: (a)' \
  "base Decide or label rule names the ordered evidence base"
assert_contains "$task_skill" 'surfaced to the user **before a task file exists**' \
  "base Decide or label rule surfaces an unresolved fork before a task file exists"
assert_contains "$task_skill" 'Once the user chooses a path, the task is written with that chosen path and records the resolution in its body' \
  "base Decide or label rule records the user's chosen path in the task body"
assert_contains "$task_skill" 'no labeled open decision is written into a task file, and a live pre-implementation task carrying one fails the task linter' \
  "base Decide or label rule forbids writing a labeled open decision into a task body"
assert_not_contains "$task_skill" 'it is written into the body as the labeled "Open decision:"' \
  "base Decide or label rule no longer instructs writing a labeled body decision"
assert_not_contains "$task_skill" 'Write the labeled "Open decision:"' \
  "base Guardrail-bound ground no longer instructs writing a labeled body decision"
assert_not_contains "$task_skill" 'Resolve what you can derive before the file is written' \
  "base Decide or label rule no longer stands as authoring-only"
assert_contains "$task_skill" 'an unresolved either/or is a **Decide or label** finding routed through that rule' \
  "base readiness checklist routes an open decision through the Decide or label rule"
assert_contains "$task_skill" 'one of seven named predicates' \
  "base Blocking bar names the seven-predicate set"
assert_contains "$task_skill" 'Six block and one routes:' \
  "base Blocking bar states the six-block-one-route split"
assert_contains "$task_skill" '**no-deliverable** (blocks)' \
  "base Blocking bar defines the no-deliverable predicate"
assert_contains "$task_skill" '**doc-only** (blocks)' \
  "base Blocking bar defines the doc-only predicate"
assert_contains "$task_skill" 'neither is an eighth predicate' \
  "base Blocking bar keeps the cited-consequence mapping outside the predicate count"
assert_contains "$task_skill" '**Doc-only deliverable**' \
  "base Content lens carries the doc-only finding"
assert_contains "$task_skill" 'is a blocking `doc-only` finding under the **Blocking bar**' \
  "base Content lens cites the doc-only predicate"
assert_contains "$task_skill" "Route the doc-only finding's disposition through **Decide or label**." \
  "base Content lens routes the doc-only finding through Decide or label"
assert_contains "$task_skill" 'Every task names the shipped artifact or behaviour change in `## Goal`' \
  "base Deliverable items flip rule requires every task to name its shipped change"
assert_contains "$task_skill" 'A results or notes file is a proof surface only for a measurement whose number is the deliverable, never a standalone deliverable' \
  "base Deliverable items flip rule rejects a standalone notes file"
assert_contains "$task_create_skill" 'surface it to the user before writing' \
  "task_create Self-check the draft surfaces an open decision before writing"
assert_contains "$task_create_skill" 'write no task file until the user answers' \
  "task_create writes no task file before the user answers an open decision"
assert_not_contains "$task_create_skill" 'labeled "Open decision:"' \
  "task_create no longer instructs writing a labeled body decision"
assert_contains "$task_check_skill" "apply the base skill's **Decide or label** reconciliation rule against its evidence base" \
  "task_check cites the base reconciliation rule"
assert_contains "$task_check_skill" 'task_check stays read-only' \
  "task_check keeps the read-only contract when reconciling an open decision"
assert_contains "$task_check_skill" 'write no labeled open decision into the body' \
  "task_check refuses to write a labeled decision into the body"
assert_contains "$task_auto_check_skill" "drawn from that rule's ordered evidence base" \
  "task_auto_check Decide-or-label advocate proposes an evidence-grounded reconciliation"
assert_contains "$task_auto_check_skill" "the base **Decide or label** rule's evidence base supplies the missing decision" \
  "task_auto_check verifier clause cites the base rule's evidence base"
assert_contains "$task_implement_skill" "apply the base skill's **Decide or label** reconciliation rule against its evidence base" \
  "task_implement cites the base reconciliation rule as the backstop"
assert_contains "$task_implement_skill" 'surface the decision to the user in your report with its options, a suggested default, and the why-open clause' \
  "task_implement surfaces the open decision in its report on a boundary-crossing hold"
assert_contains "$task_implement_skill" 'leave the task file byte-for-byte unchanged with no status change' \
  "task_implement leaves the task file byte-for-byte unchanged on a boundary-crossing hold"
assert_not_contains "$task_implement_skill" 'write the labeled "Open decision:" into the task body' \
  "task_implement no longer writes a labeled open decision into the task body"
assert_not_contains "$task_implement_skill" 'explicitly leaves a decision open, make the call' \
  "task_implement drops the unqualified make-the-call license"
for sibling in "$task_check_skill" "$task_auto_check_skill" "$task_implement_skill" "$task_create_skill"; do
  assert_not_contains "$sibling" 'ordered evidence base: (a)' \
    "sibling keeps no copy of the base rule's ordered evidence base ($sibling)"
done

# Live-task ordering forks: a shared-surface collision between live tasks is
# classified through the whole <dependency_signals> block before the fork is
# called open, so a ship order the block already settles is reconciled rather
# than surfaced as an open preference.
assert_contains "$task_skill" 'A shared-surface collision between two live tasks is classified through `<dependency_signals>` as a whole before the fork is called open' \
  "Interaction scan classifies a live-task shared-surface collision through the whole dependency_signals block"
assert_contains "$task_skill" 'never by directional evidence alone' \
  "Interaction scan refuses a directional-evidence-only classification of a live-task collision"
assert_count "$task_skill" 'never by directional evidence alone' 1 \
  "base skill keeps one canonical whole-block classification statement"
assert_contains "$task_skill" 'read that block'"'"'s prerequisite rule, every signal, both directions, and its hard-versus-soft split' \
  "Interaction scan reads the prerequisite rule, every signal, both directions, and the hard-versus-soft split"
assert_contains "$task_skill" 'a collision the block reads as a hard ordering dependency — from explicit ordering prose, a forward reference, or directional evidence — is reconciled to that ship order rather than surfaced' \
  "Interaction scan reconciles a hard ordering dependency from any of its signals"
assert_contains "$task_skill" 'only one the block reads as a soft companion relationship stays open to surface as the user'"'"'s call on its ordering dimension, while that collision'"'"'s ownership dimension is disposed through the `<backlog_coherence>` shared-surface ownership lens' \
  "Interaction scan leaves only a soft companion relationship open to surface on its ordering dimension and disposes the ownership dimension through the backlog_coherence shared-surface ownership lens"
assert_contains "$task_skill" 'where related live siblings are read through `<dependency_signals>` for any ordering fork, and an ownership fork is read through the `<backlog_coherence>` shared-surface ownership lens' \
  "Decide or label tier (d) reads related live siblings through dependency_signals for an ordering fork and points an ownership fork at the backlog_coherence shared-surface ownership lens"
assert_not_contains "$task_skill" '(d) related and older tasks, both linked live siblings and archived precedent;' \
  "Decide or label tier (d) supersedes the bare archived-precedent wording"

assert_contains "$task_skill" 'When `FEATURES.md` and/or `ARCHITECTURE.md` exist at the project root, read them before the prior-art codebase scan' \
  "task_create inherited create flow reads FEATURES.md and ARCHITECTURE.md when present"
assert_contains "$task_skill" 'When `CHARTER.md` exists at the project root, validate the task content against its boundaries and invariants' \
  "task_check inherited readiness checklist surfaces charter violations"
assert_contains "$auto_gate_agent" 'Preserve any `CHARTER.md` conflict surfaced by the base readiness checklist' \
  "auto_gate_task returns charter conflicts from task_check"
assert_contains "$task_auto_check_skill" 'leave the task file byte-for-byte unchanged' \
  "task_auto_check write seat leaves off-charter work untouched"
assert_contains "$auto_reviewer_agent" 'return `no_proposal` for any edit that would violate its boundaries or invariants' \
  "auto_reviewer_task declines off-charter proposals"
assert_contains "$auto_verifier_agent" 'reject any proposal that would violate its boundaries or invariants' \
  "auto_verifier_task rejects off-charter proposals"
assert_contains "$task_implement_skill" 'When `TESTING.md` exists at the project root, read it for project-specific testing details' \
  "task_implement reads TESTING.md when present"
assert_contains "$task_audit_skill" 'When `TESTING.md` exists at the project root, read it for project-specific testing details' \
  "task_audit reads TESTING.md when present"
assert_contains "$task_skill" 'When `ARCHITECTURE.md` exists at the project root and `design-extended` is `true`, update `ARCHITECTURE.md` in the same archive pass' \
  "task_finish inherited archive flow updates ARCHITECTURE.md for design-extending finished work"
assert_contains "$task_finish_skill" "Follow the \`task\` skill's \`<archive>\` workflow end to end" \
  "task_finish still delegates archive mechanics to the base skill"

# Status discipline: one family rule for what a body rewrite does to status.
# Each assert below pins one clause of the owner's status rules and fails on
# the text it replaced: the any-rewrite trigger, the confirm-and-proceed
# guard, the location-gated warnings, and the regroup re-gate.
auto_shaper_agent="$repo_root/plugins/ai_dev/agents/auto_shaper_task.md"
[ "$(grep -c '^<status_discipline>$' "$task_skill" | tr -d ' ')" = 1 ] \
  || fail "base task skill opens the status-discipline block once"
guard_line=$(grep -n '^</backward_move_guard>$' "$task_skill" | cut -d: -f1)
block_line=$(grep -n '^<status_discipline>$' "$task_skill" | cut -d: -f1)
[ -n "$guard_line" ] && [ -n "$block_line" ] && [ "$block_line" -gt "$guard_line" ] \
  || fail "the status-discipline block follows the backward-move guard"
# Rule 1: only a substantive rewrite sends ready back to checked.
assert_contains "$task_skill" 'returns to `checked` in the same edit only when the rewrite changes what the task delivers or how that delivery is checked' \
  "a ready task returns to checked only when the rewrite changes what it delivers or how that is checked"
assert_contains "$task_skill" 'A change to `## Goal` always returns the task to `checked`.' \
  "a Goal change always returns a ready task to checked"
assert_contains "$task_skill" 'it keeps `ready` when it only makes an existing requirement explicit' \
  "an Approach or Acceptance edit that only makes a requirement explicit keeps ready"
assert_contains "$task_skill" 'A mechanical change to links never returns the task to `checked`, whether it re-points a link or turns a link into plain text' \
  "a mechanical link change keeps ready"
assert_contains "$task_skill" 'a regroup under the `<lint>` **Repeated-link react protocol**, and a clarifying note keep `ready`' \
  "a regroup and a clarifying note keep ready"
assert_not_contains "$task_skill" 'whenever the rewrite goes beyond the `<lint>` mechanically fixable lint finding set' \
  "the any-rewrite trigger is superseded"
assert_not_contains "$task_skill" 'The trigger is the edit itself rather than its reach' \
  "the edit-not-reach rationale for the any-rewrite trigger is gone"
assert_contains "$task_skill" 'rewrote a `ready` task in a way that changes what it delivers or how that delivery is checked' \
  "the frontmatter checked entry carries the substantive-rewrite trigger"
assert_contains "$task_skill" 'whose rewrite of a `ready` task changes what the task delivers or how that delivery is checked writes `checked` in that edit' \
  "the lifecycle writer list carries the substantive-rewrite trigger"
assert_contains "$task_skill" '**A task file a split creates** starts at `open`' \
  "a file a split creates starts at open"
assert_contains "$task_skill" 'Every coherence repair writes `status` as the family `<status_discipline>` rule directs' \
  "backlog coherence points at the status-discipline block"
assert_contains "$task_skill" "an enumeration completed to the site set the task's own rule already implies each keep a \`ready\` task at \`ready\`" \
  "backlog coherence maps its meaning-preserving repair shapes to keeping ready"
assert_contains "$task_skill" 'write `status` in that edit as `<status_discipline>` directs for a body rewrite' \
  "the update workflow points at the status-discipline block"
assert_not_contains "$task_skill" 'A coherence pass writes no `status` value at all, in either direction.' \
  "the coherence-only status rule is superseded"
assert_not_contains "$task_skill" "leaves its \`status\` standing, \`ready\` included" \
  "the coherence-only keep-ready wording is superseded"
# Rule 2: after implementation, status moves forward, apart from the re-audit
# re-open that returns an audited task with gaps to implemented.
assert_contains "$task_skill" 'routes the finding to `task_audit`, whose gap verdict sends the work back to `task_implement` on the same task, or to `task_finish`, and applies only mechanical link and lint fixes to the file' \
  "a finding on completed work goes back through task_audit, and only mechanical link and lint fixes apply"
assert_contains "$task_skill" "An edit the user explicitly asks for through \`<update>\` stays the user's call, and it leaves the status as it is." \
  "a user's update of completed work leaves its status as it is"
assert_contains "$task_skill" 'No skill or agent writes `open`, `checked`, or `ready` over an implemented or later status, or any status over `finished` or `deferred`' \
  "no writer moves completed work backward apart from the re-audit re-open"
assert_contains "$task_skill" 'One backward move stays open: the re-audit re-open, in which an `audited` task returns to `implemented` because a re-audit found gaps for `task_implement`' \
  "the backward-move guard opens only the re-audit re-open"
assert_contains "$task_skill" 'User confirmation opens no other backward move.' \
  "confirmation opens no backward move beyond the re-audit re-open"
assert_contains "$task_skill" '**Follow-up tasks.** Gaps in delivered work stay on the task that delivered it.' \
  "the hub states the follow-up rule once"
assert_not_contains "$task_skill" 'or to a new follow-up task, and applies only mechanical link and lint fixes' \
  "completed-work findings no longer route to a follow-up task by default"
assert_contains "$task_skill" 'is a hard stop: the stage writes no status, leaves the file as it is' \
  "the backward-move guard is a hard stop"
assert_not_contains "$task_skill" 'ask the user to confirm the move is intended' \
  "the confirm-and-proceed guard is superseded"
assert_contains "$task_skill" 'the move from `ready` to `checked` that `<status_discipline>` prescribes for a rewrite' \
  "the guard lets the rule-one move from ready to checked through"
# Rule 3: archived status is final.
assert_contains "$task_skill" '**A `finished` or `deferred` task** keeps its status for good' \
  "an archived task keeps its status for good"
assert_contains "$task_skill" 'Its body stays as delivered apart from mechanical link rewrites, so a family repair skill or agent reports a finding about it instead of applying the repair.' \
  "an archived task's body stays as delivered apart from mechanical link rewrites"
assert_not_contains "$task_skill" 'reopen the deferred task' \
  "prior-art no longer offers to reopen a deferred task"
# Rule 4: archiving rewrites links and changes no other status.
assert_contains "$task_skill" "These link rewrites are mechanical and change no task's status" \
  "the archive workflow's link rewrites change no task's status"
assert_contains "$task_skill" "The close-out's own move in step 1 is the only status this workflow writes." \
  "the close-out move is the archive workflow's only status write"
# Rule 5: the repeated-link and size warnings fire before implementation only.
assert_contains "$task_skill" 'The oversized-page and repeated-link warnings share one gate and fire only on `open`, `checked`, and `ready` tasks' \
  "the lint warning scope names the pre-implementation statuses"
assert_not_contains "$task_skill" 'oversized page (>300 lines; live tasks only)' \
  "the location-gated size scope is superseded"
assert_contains "$task_skill" 'The repeated-link check fires only on `open`, `checked`, and `ready` tasks' \
  "the react protocol states the status gate"
assert_contains "$task_skill" 'so it keeps a `ready` task at `ready` under `<status_discipline>`' \
  "the react protocol keeps a regrouped ready task ready"
assert_not_contains "$task_skill" 'surfaced because the task is <status>' \
  "the completed-work surfaced reason is gone from the hub"
assert_contains "$task_skill" 'A check whose repair reorganizes or rewrites body prose beyond the mechanically fixable lint finding set, as the oversized-page and repeated-link checks do, runs on `open`, `checked`, and `ready` tasks only.' \
  "the archive-scope rule gates a reorganizing check on the pre-implementation statuses"
assert_contains "$task_skill" 'A check whose repair is a mechanical body fix, as the soft-pointer cleanup is, runs on live pages.' \
  "the archive-scope rule keeps a mechanical body fix on live pages"
assert_contains "$task_skill" 'A check whose repair is mechanical metadata or a mechanical link rewrite, such as a re-pointed link or a wikilink or footnote converted to a standard markdown link, runs archive-inclusive' \
  "the archive-scope rule keeps metadata and link rewrites archive-inclusive"
assert_not_contains "$task_skill" 'runs on live pages only' \
  "the location-drawn archive-scope line for body prose is superseded"
# The siblings and agents follow the rules.
assert_contains "$task_fix_skill" 'write `status` in each repair'"'"'s edit as the base `<status_discipline>` rule directs' \
  "task_fix's gated coherence reconcile cites the status-discipline block"
assert_not_contains "$task_fix_skill" "leave a semantics-preserving repair's \`status\` standing" \
  "task_fix no longer restates the status rule"
assert_contains "$task_fix_skill" "Each one keeps the meaning of the body, so under the base \`<status_discipline>\` rule it keeps the task's status, \`ready\` included." \
  "task_fix's advisory repairs keep a ready task ready"
assert_contains "$task_fix_skill" 'leave the `finished` or `deferred` status of an archived file as it is' \
  "task_fix leaves archived status as it is"
assert_contains "$task_fix_skill" 'Every other finding, which the linter reports only on an `open`, `checked`, or `ready` task, is a meaning-preserving reorganization' \
  "task_fix's inline regroup names the status gate"
assert_not_contains "$task_fix_skill" 'surfaced because the task is <status>' \
  "task_fix drops the completed-work surfaced reason"
assert_not_contains "$task_fix_skill" 'Every other live finding is a meaning-preserving reorganization' \
  "task_fix no longer regroups every live finding inline"
assert_not_contains "$auto_shaper_agent" 'leave every `status:` value exactly as found' \
  "auto_shaper_task no longer leaves every status as found"
assert_not_contains "$auto_shaper_agent" 'never demoted in its frontmatter' \
  "auto_shaper_task no longer bans the checked write"
assert_contains "$auto_shaper_agent" "The base \`<status_discipline>\` block decides whether each fix may change the task's body and what \`status\` the fix's own edit writes." \
  "auto_shaper_task's remediation cites the status-discipline block for every fix"
assert_not_contains "$auto_shaper_agent" 'a mechanical or meaning-preserving fix keeps `ready`' \
  "auto_shaper_task keeps no copy of the status-discipline cases"
assert_not_contains "$auto_shaper_agent" 'did not already require' \
  "auto_shaper_task keeps no copy of the substantive-rewrite trigger"
assert_not_contains "$auto_shaper_agent" 'a rewrite of a `ready` task beyond the base `<lint>` mechanically fixable lint finding set writes `checked`' \
  "auto_shaper_task drops the any-rewrite trigger"
assert_contains "$auto_shaper_agent" 'its `<status_discipline>` block defines what every rewrite does to `status`' \
  "auto_shaper_task's defect-kind rule cites the status-discipline block"
assert_contains "$auto_shaper_agent" 'create the new task file at `status: open`, as `<status_discipline>` directs for a file a split creates' \
  "auto_shaper_task's split instruction cites the new-file clause"
assert_contains "$auto_shaper_agent" 'Flag a task for re-check in the report only where `<status_discipline>` leaves its status standing' \
  "auto_shaper_task's coherence remediation cites the status-discipline block"
assert_contains "$auto_shaper_agent" 'every task left flagged for re-check under the base `<status_discipline>` block' \
  "auto_shaper_task's report format cites the status-discipline block"
assert_not_contains "$auto_gate_agent" 'deferred to the auto_shaper_task writer' \
  "no writer applies an intended gate stamp"
assert_contains "$task_auto_check_skill" '`task_check` owns the ready/checked verdict and status write.' \
  "task_auto_check leaves every status write to task_check"
assert_not_contains "$task_auto_check_skill" 'is the one other writer of `checked`' \
  "task_auto_check no longer writes checked itself"
assert_contains "$task_auto_check_skill" 'Preserve frontmatter except for the `updated` timestamp; stamp' \
  "task_auto_check's repair edit writes no status"
assert_contains "$task_auto_check_skill" 'the round writes no status, no gate call follows it' \
  "the repeated-link round keeps ready with no re-gate"
assert_not_contains "$task_auto_check_skill" 'one re-gate then runs before' \
  "the repeated-link round's re-gate is gone"
assert_contains "$task_check_skill" "is past the readiness gate, and the base skill's \`<backward_move_guard>\` refuses a \`ready\` or \`checked\` stamp over it" \
  "task_check stops on completed or archived work"
assert_contains "$task_implement_skill" "refuses an \`implemented\` stamp over it, so stop before any edit" \
  "task_implement stops before building on audited or archived work"
assert_contains "$task_implement_skill" 'Route a suspected gap on an `audited` task to `task_audit`, whose re-audit re-opens the task to `implemented`' \
  "task_implement sends a suspected gap on audited work back through task_audit"
assert_contains "$task_skill" 'admits a build only under the ready-before-build rule (status is `ready`, or status is `implemented` and named gaps from a prior `task_audit` report are in context or supplied by the user)' \
  "the hub carries the ready-before-build admission rule with its admitted statuses"
assert_contains "$task_implement_skill" "The base skill's \`<lifecycle_responsibility>\` ready-before-build rule is the admission criterion" \
  "task_implement cites the hub ready-before-build rule"
assert_contains "$task_implement_skill" 'proceed when status is `ready`, or when status is `implemented` and named gaps from a prior `task_audit` report are in context or supplied by the user.' \
  "task_implement admits ready, and implemented only with named audit gaps"
assert_contains "$task_implement_skill" 'Stop before any edit when status is `open` or `checked`: name the status, point to `task_check` / `task_auto_check`, and change nothing.' \
  "task_implement refuses open and checked and routes to the readiness gate"
assert_contains "$task_implement_skill" 'Stop before any edit when status is `implemented` and no such named gaps are in context or supplied: name the status, route per `task_audit` (repair via `task_implement` only with those named gaps; other routing as the base `<status_discipline>` follow-up rule directs), and change nothing.' \
  "task_implement refuses implemented without named audit gaps, routes per task_audit, and changes nothing"
assert_contains "$task_implement_skill" 'runs every check `## Acceptance` names plus the cheap repo surfaces' \
  "task_implement role gates done on Acceptance-named checks plus cheap surfaces"
assert_contains "$task_implement_skill" 'The full behavioral suite is not the default done-gate; it runs only when Acceptance names it, or as an out-of-band regression the operator asks for.' \
  "task_implement role keeps the full behavioral suite out of the default done-gate"
assert_not_contains "$task_implement_skill" 'runs the full suite clean' \
  "task_implement role drops the full-suite done-gate wording"
assert_contains "$task_implement_skill" 'stops at work done once every Acceptance-named check plus the cheap repo surfaces have passed' \
  "task_implement boundary gates done on Acceptance-named checks plus cheap surfaces"
assert_not_contains "$task_implement_skill" 'suite green' \
  "task_implement boundary drops the suite-green done-gate wording"

# Stamp order: the implemented stamp lands only after tests are built and the
# acceptance-named verifications pass, and before docs and versions are updated.
implement_step_line=$(grep -n '^5\. \*\*Implement in order\.' "$task_implement_skill" | cut -d: -f1)
test_step_line=$(grep -n '^6\. \*\*Build the tests\.' "$task_implement_skill" | cut -d: -f1)
verify_step_line=$(grep -n '^7\. \*\*Cross-check, then run the verifications the acceptance names\.' "$task_implement_skill" | cut -d: -f1)
stamp_step_line=$(grep -n -F 'stamp `status: implemented`' "$task_implement_skill" | cut -d: -f1)
docs_step_line=$(grep -n '^9\. \*\*Update docs and versions\.' "$task_implement_skill" | cut -d: -f1)
for line in "$implement_step_line" "$test_step_line" "$verify_step_line" "$stamp_step_line" "$docs_step_line"; do
  [ -n "$line" ] || fail "task_implement workflow keeps its numbered implement, test, verify, stamp, and docs steps"
done
[ "$(printf '%s\n' "$stamp_step_line" | wc -l | tr -d ' ')" = 1 ] \
  || fail "task_implement carries the status: implemented stamp sentence in exactly one step"
implement_step_text=$(sed -n "${implement_step_line}p" "$task_implement_skill")
if printf '%s\n' "$implement_step_text" | grep -Fq 'status: implemented'; then
  fail "task_implement step 5 no longer carries the implemented stamp"
fi
if printf '%s\n' "$implement_step_text" | grep -Fq '`implemented-by`'; then
  fail "task_implement step 5 no longer writes implemented-by"
fi
stamp_step_text=$(sed -n "${stamp_step_line}p" "$task_implement_skill")
printf '%s\n' "$stamp_step_text" | grep -q '^[0-9][0-9]*\. ' \
  || fail "task_implement stamp lands in a numbered workflow step"
for field in 'status: implemented' '`implemented-by`' '`design-extended: true`' '`updated`'; do
  printf '%s\n' "$stamp_step_text" | grep -Fq "$field" \
    || fail "task_implement post-verification stamp step carries $field"
done
[ "$test_step_line" -lt "$stamp_step_line" ] \
  || fail "task_implement stamp step follows the test-building step"
[ "$verify_step_line" -lt "$stamp_step_line" ] \
  || fail "task_implement stamp step follows the verification step"
[ "$stamp_step_line" -lt "$docs_step_line" ] \
  || fail "task_implement stamp step precedes Update docs and versions"
[ "$implement_step_line" -lt "$test_step_line" ] && [ "$test_step_line" -lt "$verify_step_line" ] \
  && [ "$verify_step_line" -lt "$docs_step_line" ] \
  || fail "task_implement workflow keeps implement, test, verify, docs step order"
assert_count "$task_implement_skill" 'status: implemented' 1 \
  "task_implement carries status: implemented only in the post-verification stamp step"

# Base-skill identity and timestamp resolution: the stamp step reads the base
# rules and runs the resolution commands instead of copying another field.
for needle in 'read the base `task` skill'"'"'s `<user_name_chain>`' \
  '`<frontmatter>` timestamp command' \
  '`<backward_move_guard>`' \
  '`git config user.name`' \
  '`date -u +%Y-%m-%dT%H:%M:%SZ`'; do
  printf '%s\n' "$stamp_step_text" | grep -Fq "$needle" \
    || fail "task_implement stamp step carries $needle"
done
assert_contains "$task_implement_skill" 'the one exception is the stamp-resolution commands the stamp step names' \
  "task_implement authority exempts the stamp-resolution commands"
assert_contains "$task_implement_skill" 'quoted citation of the base `<user_name_chain>` and `<frontmatter>` rules rather than a divergent copy' \
  "task_implement authority carries the resolution commands as a quoted citation"
assert_no_copy_instruction "$task_implement_skill" 'cop(y|ies|ying) `reported-by`' \
  "task_implement never instructs copying reported-by for implemented-by"
assert_no_copy_instruction "$task_implement_skill" 'cop(y|ies|ying) (an? )?archived' \
  "task_implement never instructs copying archived identity values"

# The negation-aware check must accept compliant negated phrasings and still
# catch an affirmative copy directive, so the fail branch is exercised.
negated_copy_sample=$(mktemp "${TMPDIR:-/tmp}/task-copy-negated.XXXXXX")
affirmative_copy_sample=$(mktemp "${TMPDIR:-/tmp}/task-copy-affirmative.XXXXXX")
trap 'rm -f "$negated_copy_sample" "$affirmative_copy_sample"' EXIT HUP INT TERM
printf '%s\n' 'Do not copy `reported-by` for `implemented-by`.' >"$negated_copy_sample"
printf '%s\n' 'Forbid copying `reported-by` or archived identity values for `implemented-by`.' >>"$negated_copy_sample"
printf '%s\n' 'Never copy `reported-by`.' >>"$negated_copy_sample"
printf '%s\n' 'Copy `reported-by` into `implemented-by`.' >"$affirmative_copy_sample"
has_unnegated_match "$negated_copy_sample" 'cop(y|ies|ying) `reported-by`' \
  && fail "negation filter rejects a compliant negated copy instruction"
has_unnegated_match "$affirmative_copy_sample" 'cop(y|ies|ying) `reported-by`' \
  || fail "negation filter misses an affirmative copy instruction"
rm -f "$negated_copy_sample" "$affirmative_copy_sample"

boundary_line=$(grep -n '^task_implement does the work' "$task_implement_skill" | cut -d: -f1)
[ -n "$boundary_line" ] || fail "task_implement boundary keeps its opening sentence"
boundary_text=$(sed -n "${boundary_line}p" "$task_implement_skill")
stop_pos=$(printf '%s' "$boundary_text" | awk '{print index($0, "stops at work done once every Acceptance-named check plus the cheap repo surfaces have passed")}')
stamp_pos=$(printf '%s' "$boundary_text" | awk '{print index($0, "stamps `implemented`")}')
[ "$stop_pos" -gt 0 ] && [ "$stamp_pos" -gt 0 ] && [ "$stop_pos" -lt "$stamp_pos" ] \
  || fail "task_implement boundary names the stop condition before the stamp mention"
assert_contains "$task_audit_skill" 'write `status: implemented` and bump `updated`, which is the base `<status_discipline>` re-audit re-open' \
  "task_audit re-opens an audited task on a re-audit gap verdict"
assert_contains "$task_audit_skill" 'Route gaps on an archived `finished` task, and any finding the base `<status_discipline>` follow-up rule sends to a new task, to a new task under that rule.' \
  "task_audit routes archived gaps to a new task under the hub's follow-up rule"
assert_not_contains "$task_audit_skill" 'to a new follow-up task' \
  "task_audit no longer sends gaps on audited work to a follow-up task"
assert_not_contains "$task_audit_skill" 'leave `status: implemented` and route the gaps to `task_implement`' \
  "task_audit no longer sends every gap to task_implement"
assert_contains "$task_finish_skill" 'keeps that status for good under the base `<status_discipline>` rule' \
  "task_finish leaves an archived task's status final"

# Batch-confirmation gate before auto_shaper_task dispatch: task_fix applies the
# threshold auto_shaper_task's <policy> defines at both dispatch points, and
# auto_shaper_task stops a 10+ file group that arrives without the reported
# batch and approval.
assert_contains "$task_fix_skill" 'apply the batch gate defined by `auto_shaper_task`'"'"'s `<policy>` rule before dispatching' \
  "task_fix escalated path applies auto_shaper_task's policy batch gate before dispatch"
assert_contains "$task_fix_skill" 'determine the proposed batch'"'"'s affected file set first, and when it touches 10 or more files, report the proposed batch to the user and wait for explicit approval before dispatching' \
  "task_fix escalated path reports a 10+ file proposed batch and waits for approval"
assert_contains "$task_fix_skill" 'That handoff applies the same batch gate as the escalated path, defined by `auto_shaper_task`'"'"'s `<policy>` rule' \
  "task_fix gated coherence reconcile handoff applies the same batch gate"
assert_contains "$task_fix_skill" 'when the proposed batch touches 10 or more files, report the proposed batch to the user and wait for explicit approval before dispatching' \
  "task_fix reconcile handoff reports a 10+ file proposed batch and waits for approval"
assert_count "$task_fix_skill" '10 or more files' 2 \
  "task_fix states the batch gate threshold in both dispatch passages as a citation"
assert_contains "$auto_shaper_agent" 'A fix group touching 10 or more files that arrives without that reported batch and approval is a stop before writing any file' \
  "auto_shaper_task stops a 10+ file group that arrives without the reported batch and approval"
assert_contains "$auto_shaper_agent" 'report the stopped batch in `## Rejected or surfaced`' \
  "auto_shaper_task names the stopped batch in Rejected or surfaced"
assert_contains "$auto_shaper_agent" 'any stopped batch of 10 or more files that arrived without the reported batch and approval' \
  "auto_shaper_task report contract names a stopped batch without the reported batch and approval"

# Repeated-link link-strip prohibition: the base react protocol is the only
# resolution, a strip-only edit is never a regroup, and the hub disposition
# line reports it as surfaced because link-stripping is not a reorganization.
assert_contains "$task_skill" 'surfaced because link-stripping is not a reorganization' \
  "base task skill names the link-stripping surfaced reason in the react protocol"
assert_contains "$task_skill" 'Every surfaced reason describes how the body is organized or why no reorganization happened, including a warn cleared only by stripping link syntax, and the value of a single link is never a reason.' \
  "base task skill extends the surfaced-reason clause to link-stripping"
assert_contains "$task_skill" 'The disposition reads `regrouped` or `surfaced because <reason>`, the only two the react protocol allows; a warn cleared only by stripping link syntax without moving any material is reported as `surfaced because link-stripping is not a reorganization` and never as `regrouped`.' \
  "base task skill disposition line reports a strip-only clear as surfaced, never regrouped"
assert_count "$task_skill" 'the only two the react protocol allows' 1 \
  "base task skill keeps the two-value disposition set once"
assert_not_contains "$task_skill" 'regrouped` or `surfaced because <reason>`, the only two the react protocol allows, or `' \
  "base task skill adds no third disposition"
assert_contains "$task_fix_skill" 'The base **Repeated-link react protocol** is the only resolution for a `repeated-link` warn: converting a link to plain text without moving its material is not a resolution, and a strip-only edit must not be proposed, approved, applied, or reported as `regrouped`' \
  "task_fix forbids link-stripping as a repeated-link resolution in Remediate"
assert_contains "$task_fix_skill" 'a warn that clears only by stripping link syntax without moving any material, reported as `surfaced because link-stripping is not a reorganization`' \
  "task_fix surfaced-reasons list includes link-stripping is not a reorganization"
assert_contains "$task_fix_skill" 'a strip-only edit must not be proposed, approved, applied, or reported as `regrouped`, and is reported as `surfaced because link-stripping is not a reorganization`' \
  "task_fix output contract forbids reporting a strip-only edit as regrouped"
assert_contains "$auto_shaper_agent" 'The base **Repeated-link react protocol** is the only resolution for a `repeated-link` warn: converting a link to plain text without moving its material is not a resolution, so a strip-only proposal is rejected or surfaced rather than applied as a regroup or reported as `regrouped`.' \
  "auto_shaper_task policy rejects a strip-only repeated-link proposal"
assert_contains "$auto_shaper_agent" 'The base **Repeated-link react protocol** is the only resolution for a `repeated-link` warn: converting a link to plain text without moving its material is not a resolution, so a strip-only proposal is rejected or surfaced, never applied as a regroup or reported as `regrouped`' \
  "auto_shaper_task remediation forbids applying or reporting a strip-only edit as a regroup"
assert_contains "$auto_shaper_agent" 'a strip-only edit that converts a link to plain text without moving its material is not a regroup: reject or surface it, report it as `surfaced because link-stripping is not a reorganization`, and never report it as `regrouped`' \
  "auto_shaper_task output contract forbids reporting a strip-only edit as regrouped"
assert_contains "$auto_shaper_agent" 'any rejected or surfaced strip-only `repeated-link` proposal' \
  "auto_shaper_task report contract lists a strip-only proposal in Rejected or surfaced"

# Per-finding repeated-link disposition lines: each regrouped finding and each
# surfaced finding gets its own line in the base <lint> shape, printed verbatim
# on its own line rather than summarized in one sentence.
assert_contains "$auto_shaper_agent" 'Report each repeated-link regroup with one disposition line in the base `<lint>` **Repeated-link disposition line** shape, one line per regrouped finding, printed verbatim on a line of its own even when the entry also describes the change in prose.' \
  "auto_shaper_task Applied fixes requires one disposition line per regrouped finding in the base shape"
assert_contains "$auto_shaper_agent" 'Report each surfaced repeated-link finding with one disposition line in the base `<lint>` **Repeated-link disposition line** shape, one line per surfaced finding, printed verbatim on a line of its own even when the entry also describes the finding in prose.' \
  "auto_shaper_task Rejected or surfaced requires one disposition line per surfaced finding in the base shape"
assert_not_contains "$auto_shaper_agent" 'Report each repeated-link regroup in the base `<lint>` **Repeated-link disposition line** shape.' \
  "auto_shaper_task no longer summarizes repeated-link regroups in one sentence"

# Verifier gate wait: auto_shaper_task waits for auto_verifier_task's verdict
# before any write or final report, follows the canonical helper-wait protocol,
# and stops on a missing, failed, or unassessable verdict instead of assuming
# approval.
helper_wait_count=$(grep -c '^<helper_wait>$' "$auto_shaper_agent" | tr -d ' ')
[ "$helper_wait_count" = 1 ] || fail "auto_shaper_task opens exactly one top-level helper_wait block"
helper_wait_line=$(grep -n '^<helper_wait>$' "$auto_shaper_agent" | cut -d: -f1)
workflow_end_line=$(grep -n '^</workflow>$' "$auto_shaper_agent" | cut -d: -f1)
output_contract_line=$(grep -n '^<output_contract>$' "$auto_shaper_agent" | cut -d: -f1)
[ -n "$helper_wait_line" ] && [ -n "$workflow_end_line" ] && [ -n "$output_contract_line" ] \
  && [ "$helper_wait_line" -gt "$workflow_end_line" ] && [ "$helper_wait_line" -lt "$output_contract_line" ] \
  || fail "the helper_wait block sits after </workflow> and before <output_contract>"
assert_contains "$auto_shaper_agent" 'After sending the union of proposals to `auto_verifier_task`, wait for its verdict before writing anything.' \
  "auto_shaper_task names auto_verifier_task and waits for its verdict before writing"
assert_contains "$auto_shaper_agent" 'Make no edit, split, relocation, or final report while the verdict is in flight' \
  "auto_shaper_task forbids any edit, split, relocation, or report before the verifier verdict"
assert_contains "$auto_shaper_agent" "use the host's native wait tool first when the host exposes one" \
  "auto_shaper_task wait rule uses the native wait tool first"
assert_contains "$auto_shaper_agent" 'otherwise follow the delivery shape the host is recorded to have in `../skills/harness_portability/references/delegation-surfaces.md`' \
  "auto_shaper_task wait rule follows the recorded host delivery shape at a path resolved from the agent directory"
assert_contains "$auto_shaper_agent" '`../skills/task_auto_check/SKILL.md` and `../skills/git_auto_review/SKILL.md`' \
  "auto_shaper_task names both canonical helper_wait skills by paths resolved from the agent directory"
assert_contains "$auto_shaper_agent" 'where the host'"'"'s delivery is unrecorded, name the verification gap and use foreground or batch delivery rather than assuming a result-bearing notice' \
  "auto_shaper_task wait rule names the verification gap and uses foreground/batch delivery on an unrecorded host"
assert_contains "$auto_shaper_agent" 'End the turn only on a result-bearing completion notice, and never busy-poll' \
  "auto_shaper_task wait rule ends the turn only on a result-bearing completion notice and never busy-polls"
assert_contains "$auto_shaper_agent" 'A missing, failed, or `unassessable` verdict is a helper-failure stop: apply no edit, split, relocation, or report of success, and end with an error report naming the failed helper, the observed failure, and the options the loop sees, rather than proceeding on assumed approval.' \
  "auto_shaper_task states the helper-failure stop on a missing, failed, or unassessable verdict"
assert_contains "$auto_shaper_agent" 'On a helper-failure stop, end with the error report in place of the `tree shaping complete — N fixes applied, K issues surfaced` closing line.' \
  "auto_shaper_task output contract replaces the closing line with the error report on a helper-failure stop"
assert_contains "$auto_shaper_agent" 'Keep only verifier-approved fixes that resolve a real defect' \
  "auto_shaper_task keeps the existing verify requirement to keep only verifier-approved fixes"

tmp_dir=$(mktemp -d "${TMPDIR:-/tmp}/task-standing-docs.XXXXXX")
trap 'rm -rf "$tmp_dir"' EXIT HUP INT TERM

with_docs="$tmp_dir/with-docs"
without_docs="$tmp_dir/without-docs"
mkdir -p "$with_docs/tasks/archive" "$without_docs/tasks/archive"
: >"$with_docs/.project-root"
: >"$without_docs/.project-root"
for doc in CHARTER.md ARCHITECTURE.md FEATURES.md TESTING.md; do
  : >"$with_docs/$doc"
done

with_tasks=$(cd "$with_docs" && "$discover_script")
with_root=$(dirname "$with_tasks")
expected_with_root=$(cd "$with_docs" && pwd -P)
[ "$with_root" = "$expected_with_root" ] || fail "discover_tasks.sh resolved with-docs root"
for doc in CHARTER.md ARCHITECTURE.md FEATURES.md TESTING.md; do
  test -f "$with_root/$doc" || fail "presence gate detects $doc in staged fixture"
done

without_tasks=$(cd "$without_docs" && "$discover_script")
without_root=$(dirname "$without_tasks")
expected_without_root=$(cd "$without_docs" && pwd -P)
[ "$without_root" = "$expected_without_root" ] || fail "discover_tasks.sh resolved without-docs root"
for doc in CHARTER.md ARCHITECTURE.md FEATURES.md TESTING.md; do
  if test -f "$without_root/$doc"; then
    fail "presence gate treats absent $doc as absent"
  fi
done

if git -C "$repo_root" diff --name-only -- plugins/ai_dev/skills/task/scripts/discover_tasks.sh | grep -q .; then
  fail "discover_tasks.sh has local changes"
fi

if find "$repo_root/plugins/ai_dev/skills/task" -type f \( -iname '*registry*' -o -iname '*banner*' \) | grep -q .; then
  fail "task skill added a registry or banner file"
fi

# Script-backed prior-art gate: task_create's Prior-art gate step and the base
# <prior_art> section require the staged draft and decision record at transient
# paths, the pre-call, the proceeding re-invocation, and stopping on a non-zero
# exit; the cross-link rule is stated once; the pre-change fixture fails the
# blocked-hit contract.
assert_contains "$task_create_skill" 'The bundled scripts (`discover_tasks.sh`, `init_tasks.sh`, `lint.py`, `prior_art_scan.py`)' \
  "task_create path_resolution names prior_art_scan.py alongside the existing scripts"
assert_contains "$task_skill" 'The bundled scripts (`discover_tasks.sh`, `init_tasks.sh`, `lint.py`, `prior_art_scan.py`)' \
  "base task path_resolution names prior_art_scan.py alongside the existing scripts"
assert_contains "$task_create_skill" 'Tier 1 scan is the bundled `prior_art_scan.py`' \
  "task_create Prior-art gate names the prior_art_scan.py scan"
assert_contains "$task_create_skill" 'Write the new task as a staged draft at a transient path before this gate' \
  "task_create Prior-art gate writes the staged draft at a transient path"
assert_contains "$task_create_skill" 'record every hit that proceeds in a transient plain-text decision record' \
  "task_create Prior-art gate writes the decision record at a transient path"
assert_contains "$task_create_skill" 'pre-call with no `--decision`' \
  "task_create Prior-art gate runs the pre-call without --decision"
assert_contains "$task_create_skill" 'exits 1 on any Tier 1 hit' \
  "task_create Prior-art gate treats pre-call exit 1 as the Tier 2 trigger"
assert_contains "$task_create_skill" 'Re-invoke the script with `--decision` and `--task-file` for every hit that proceeds' \
  "task_create Prior-art gate re-invokes with --decision and --task-file for every proceeding hit"
assert_contains "$task_create_skill" 'after the user'"'"'s call for a non-`Novel` class and, for a `Novel` class, with no user call once its record is written' \
  "task_create Prior-art gate runs the second call after the user's call for non-Novel and with no user call for Novel"
assert_contains "$task_create_skill" 'stop the write on its non-zero exit' \
  "task_create Prior-art gate stops on the script's non-zero exit"
assert_contains "$task_create_skill" 'Move the staged draft from its transient path into `<tasks>/<scope>_<name>.md`' \
  "task_create step 7 moves the staged draft into tasks/"

assert_contains "$task_skill" 'python3 "$TASK_SKILL_DIR/scripts/prior_art_scan.py"' \
  "base <prior_art> Tier 1 names the resolved prior_art_scan.py invocation"
assert_contains "$task_skill" 'Write the new task as a staged draft at a transient path before this gate' \
  "base <prior_art> writes the staged draft at a transient path"
assert_contains "$task_skill" 'transient plain-text decision record of four `key: value` lines' \
  "base <prior_art> records the decision at a transient path"
assert_contains "$task_skill" 'a pre-call with no `--decision` whose `--class` is optional' \
  "base <prior_art> defines the pre-call with optional class"
assert_contains "$task_skill" 'reports the Tier 1 hits and exits 1 on any Tier 1 hit' \
  "base <prior_art> pre-call reports hits and exits 1 on any hit"
assert_contains "$task_skill" 'exits 0 only when the scan finds no hits' \
  "base <prior_art> pre-call exits 0 only on no hits"
assert_contains "$task_skill" 'a second call passing `--decision <record>` and `--task-file <draft>` that runs for every hit that proceeds' \
  "base <prior_art> second call passes --decision and --task-file for every proceeding hit"
assert_contains "$task_skill" 'after the user'"'"'s call for a non-`Novel` class and, for a `Novel` class, with no user call once its record is written' \
  "base <prior_art> second call runs after the user's call for non-Novel and with no user call for Novel"
assert_contains "$task_skill" 'whose non-zero exit stops the write' \
  "base <prior_art> stops the write on a non-zero exit"
assert_contains "$task_skill" 'Move the staged draft from its transient path into `<tasks>/<scope>_<name>.md`' \
  "base <write> moves the staged draft into tasks/"
assert_contains "$task_skill" 'When creation proceeds against a related archived or live task — any archived status, `finished` or `deferred` — the new file'"'"'s `## Context` links that precedent per the `<markdown_policy>` cross-link discipline.' \
  "base <prior_art> states the canonical cross-link rule"
assert_count "$task_skill" 'links that precedent per the `<markdown_policy>` cross-link discipline' 1 \
  "base <prior_art> keeps one canonical cross-link statement"
assert_not_contains "$task_skill" 'For related precedent, cross-link it in `## Context` when the `<markdown_policy>` cross-link discipline keeps the link.' \
  "pre-change Novel cross-link sentence is superseded"
assert_not_contains "$task_skill" 'When they choose to proceed anyway, cross-link the related task(s) in `## Context`.' \
  "pre-change proceed cross-link sentence is superseded"
assert_contains "$task_skill" 'create as new anyway, fold the fitting delta into an open task, file a follow-up that extends and cross-links the shipped `finished` task, narrow this task to only the genuinely-new remainder, file a new task that picks up the deferred work and links the deferred task, whose archived status stays final under `<status_discipline>`, or skip creation when overlap is total.' \
  "base <prior_art> disposition list stays unchanged"

# Resolved script paths: the base task skill invokes its bundled scripts through
# the resolved TASK_SKILL_DIR absolute path, never a bare scripts/<name> path
# that resolves against the target project's CWD. The pre-change fixture holds
# the old bare forms so the no-bare-path assertion has a fail branch.
bare_scripts_pattern='(^|[^/[:alnum:]_.-])scripts/[A-Za-z0-9_-]+(\.[A-Za-z0-9]+)?'
if grep -En "$bare_scripts_pattern" "$task_skill" >/dev/null; then
  fail "base task skill contains no bare scripts/<name> invocation"
fi
assert_contains "$task_skill" 'python3 "$TASK_SKILL_DIR/scripts/lint.py"' \
  "base task skill lint workflow names the resolved linter invocation"
assert_contains "$task_skill" '"$TASK_SKILL_DIR/scripts/discover_tasks.sh"' \
  "base task skill discover block names the resolved discover script"
assert_contains "$task_skill" '"$TASK_SKILL_DIR/scripts/init_tasks.sh"' \
  "base task skill discover block names the resolved init script"
prechange_bare_fixture="$repo_root/tests/task/script_tests/fixtures/task_skill_prechange_bare_scripts.txt"
[ -f "$prechange_bare_fixture" ] || fail "pre-change bare-scripts fixture is staged"
if ! grep -Eq "$bare_scripts_pattern" "$prechange_bare_fixture"; then
  fail "no-bare-path assertion catches the pre-change bare invocation form"
fi

prior_art_gate_fixture="$repo_root/tests/task/script_tests/fixtures/task_create_prior_art_gate_prechange.txt"
[ -f "$prior_art_gate_fixture" ] || fail "pre-change Prior-art gate fixture is staged"
assert_not_contains "$prior_art_gate_fixture" 'prior_art_scan.py' \
  "pre-change fixture contains no script invocation"
assert_not_contains "$prior_art_gate_fixture" '--decision' \
  "pre-change fixture carries no decision record gate"
blocked_hit_contract() {
  file=$1
  grep -Fq 'prior_art_scan.py' "$file" \
    && grep -Fq -e '--decision' "$file" \
    && grep -Fq -e '--task-file' "$file" \
    && grep -Fq 'exits 1 on any Tier 1 hit' "$file" \
    && grep -Fq 'non-zero exit' "$file"
}
blocked_hit_contract "$task_create_skill" \
  || fail "live task_create Prior-art gate satisfies the blocked-hit contract"
if blocked_hit_contract "$prior_art_gate_fixture"; then
  fail "pre-change fixture unexpectedly satisfies the blocked-hit contract"
fi

printf 'PASS: task standing-doc conventions\n'
