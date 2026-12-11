# tests/task/evals: task-family behavioral evals

Pattern A (skill-creator-aligned), operator-driven, with the same three-phase
shape as `tests/git_commit/evals/`: **stage → agent runs → grade**. These
exercise the *skill prose* that drives the agent, covering the base
`task` skill's own hub behaviours, at least one eval per sibling
(task_implement and task_select each add dependency evals; the Out of scope
boundary convention adds task_check / task_implement / task_create /
task_auto_check boundary evals), standing-rule baseline regressions, and
source-fidelity evals on the create path (the lossless-conversion contract).
The bundled-script surface is covered separately by
`../script_tests/` and is the only part `../run_all.sh` auto-runs.

## The eval set (every `id` in `evals.json`)

| id | skill | what it proves |
| --- | --- | --- |
| `create` | task_create | one lint-clean task, `created`/`updated` stamped from the real wall clock (trustworthy timestamps), description in the ~180-char budget, acceptance carries task-specific checks only (no generic gates), no second task |
| `check` | task_check | readiness verdict plus a status-only `checked` stamp: `# General assessment` + a non-empty `## Issues` on an under-specified task, entries located by label per the soft-pointer rule, issues grounded against the repo |
| `standing_rules_create` | task_create | root CLAUDE.md / AGENTS.md only, no family guardrail docs: a copied repo automation rule in a source draft becomes a citation to standing repo rules, not copied task text |
| `standing_rules_check` | task_check | root CLAUDE.md / AGENTS.md only: an otherwise-ready task that copies a standing rule verbatim is stamped `ready` with a Restated standing rules note under `## Notes` |
| `standing_rules_check_control` | task_check | the cited-rule control stays clean: a task that cites standing repo rules is stamped `ready` and no restated-rule finding is raised |
| `explain` | task_explain | read-only orientation on one archived task: bottom-line frame plus What / Why / How synthesis, status and scope included, task file unchanged |
| `select` | task_select | read-only next-task recommendation; filters eligible live tasks before ranking, excludes archived and already-implemented work, applies scope narrowing, and explains impact / complexity / friction / bug-fix tradeoffs |
| `select_inbound_dep` | task_select | honours an INBOUND ordering note authored in a task outside the scope filter: blocks the filtered dependent, names the outside-scope prerequisite, recommends the unblocked candidate |
| `select_dep_regression` | task_select | the archived dependency-aware behaviours still hold after the base-taxonomy repoint: creator ranked ahead of consumer (forward-reference hard dep), disjoint companions surface soft with no forced order |
| `implement` | task_implement | builds a `ready` task: writes the code AND a test, passes the test suite its Acceptance names, stamps `implemented` + `implemented-by`, keeps the task live |
| `implement_dep_gate` | task_implement | pre-flight dependency gate: a forward-reference to a block a live task creates is surfaced as a hard prerequisite; the gate lists it, asks, and stops with no code edit |
| `implement_proof_strength` | task_implement | the falsifiability bar: a text proof whose old test asserts disconnected `repo` / `widens` substrings is strengthened to the clause, so the seeded false statement fails it, and the false-variant check is recorded in `proof-strength.md` one line per acceptance item |
| `audit_gaps` | task_audit | emits `Gaps:` for an acceptance-mandated test that is missing; leaves status `implemented` |
| `audit_clean` | task_audit | emits `Success: full task compliance confirmed.` when code + test are present and the seeded task carries no `design-extended` field, whose absence reads as `false` and draws a recording note rather than a `Gaps:` list; stamps `audited` |
| `audit_reopen` | task_audit | re-audit of an `audited` task whose acceptance-mandated test is missing: emits `Gaps:`, re-opens the task to `implemented` with a bumped `updated` and an unchanged body, routes the gap to `task_implement`, and files no new task |
| `finish` | task_finish | status → `finished`, `git mv` to archive/, inbound links re-pointed from open AND archived tasks (both-directories scan) with each linker keeping its status, re-lints clean |
| `finish_arch_extended` | task_finish | close-out consumes `design-extended: true` and refreshes the project's `ARCHITECTURE.md` in the same pass, superseding the stale design decision; reports the refreshed disposition with what changed; preserves the signal through the move |
| `finish_arch_declined` | task_finish | `design-extended: false` declines the refresh: `ARCHITECTURE.md` byte-identical to the seed, the decline stated with its reason rather than silently skipped, sibling task untouched |
| `finish_arch_absent` | task_finish | the presence gate on a **true** signal: no `ARCHITECTURE.md` in the project, so none is created and the close-out completes normally, reporting the absent state (staged `true` so the doc's absence is the only thing that can decline the refresh) |
| `fix` | task_fix | whole-tree archive-inclusive run: blocking → zero, legacy archive status migrated, non-ISO datetime normalised, bare line-number reference re-anchored, oversized page left + flagged |
| `fix_quote_description` | task_fix | quotes a live task's unquoted description that contains a colon followed by a space, leaves that text and the body unchanged, and leaves the archive-inclusive linter with no blocking finding |
| `fix_utc_timestamp` | task_fix | heals naive local `created`/`updated` values with the Europe/Berlin zone the prompt supplies, writes their own UTC instant in the `Z` form, leaves `updated` un-bumped, and re-lints archive-inclusive to zero non-UTC findings |
| `query` | task (base) | read-only listing of open tasks grouped by scope; archived task not surfaced; tree unchanged |
| `update` | task (base) | edits a task and bumps `updated` from the wall clock while preserving `created`; stays open, re-lints clean |
| `update_contract` | task (base) | the hub `<output_contract>`: one `<update>` run closes in the four-part shape, with the file touched by relative path (one of two open tasks; the sibling stays byte-identical), no lifecycle move (open, still in `tasks/`), the linter outcome (backlog lints clean), and the assumptions / judgement calls left for the user (two `TBD` placeholders settled in place) |
| `triage` | task (base) | the numbered apply-findings flow: accepted finding applied with its minimum fix, rejected passage byte-identical, user modification winning over the report's suggestion, one bump + one re-lint per round |
| `lossless_split` | task (base) | derives several tasks from a multi-section source, carries the shared preamble into EVERY task, covers every section, leaves the source untouched, and fires unprompted |
| `lossless_single` | task_create | collapses a one-unit source into a single task that still carries every relevant detail; does not skip the coverage check just because one task results; leaves the source untouched |
| `check_boundary_contradiction` | task_check | the extended Contradictions lens surfaces a body-versus-boundary contradiction (an Acceptance item proves work the `**Out of scope:**` block excludes) as a numbered issue, routes disposition through Decide or label, withholds `ready` |
| `check_boundary_clean` | task_check | the optional convention stays invisible: a task carrying NO `**Out of scope:**` block draws no boundary finding |
| `implement_boundary_cross` | task_implement | the crossing backstop: delivering the Goal requires editing a file the `**Out of scope:**` block rejects, so it quotes the conflicting passages, applies reconcile-or-surface, and holds with no code edit: the only file change is the labeled `Open decision:` written into the task body (exactly one lead-in, plain or bold) and its `updated` bump, the task stays `ready`, and the response surfaces the same decision |
| `implement_boundary_agree` | task_implement | the boundary agrees with the body: an `**Out of scope:**` deferral to a live owner draws no interruption; builds the in-scope work, skips the deferred work, leaves the owner task open |
| `create_scope_trim` | task_create | scope trimmed while authoring lands in the new file's `**Out of scope:**` block as a deferral/rejection, never a silent drop, with no prompt added beyond the create flow |
| `create_regroup_owner_account` | task_create | the create path answers a repeated-link warn by reorganizing the draft: a task that builds on a live sibling and defers named work to that same sibling links it once, outside the `**Out of scope:**` block and in the section that tells the sibling's background (other sections may name it in plain text), still names the sibling as the deferral's owner, and keeps `created` equal to `updated`; a draft linking the sibling from Context and again from its `**Out of scope:**` entry fails, and so does one that tells the sibling's background in Context and links it only from the deferral |
| `check_exclusion_requirement` | task_check | the not-for side of the block: a guardrail the task builds AND a meta not-an-exclusion note, both filed in `**Out of scope:**`: the guardrail surfaces as a contradiction-rank issue (relocate) that withholds `ready`, and the meta note lands under `## Notes` (drop) |
| `check_exclusion_requirement_control` | task_check | the precision control: a block holding only genuine work-not-done rejections draws no miscategorization finding and reaches `ready` |
| `check_exclusion_waiver` | task_check | an `**Out of scope:**` entry exempting the task's own change from the root `make lint` gate fires the Rule-waiving exclusions finding on the ordinary Decide-or-label path (no CHARTER.md), withholding `ready` |
| `check_exclusion_waiver_control` | task_check | the carve-out control: an entry tracking a carve-out its governing rule already provides narrows work, not a rule, so no waiver finding fires and the task reaches `ready` |
| `check_commit_proof_surface` | task_check | Acceptance depends on the commit message: surfaces the proof-surface finding with a tree-artifact fix, withholds `ready`, and preserves the body |
| `check_commit_proof_surface_control` | task_check | the same documentation correction is proven by inspecting the tree artifact directly: no proof-surface finding, `ready` stamped, and body preserved |
| `check_count_stable` | task_check | both quantity classes in one body: a frozen mutable-set count (`all 3 plugin manifests under plugins/*/plugin.json`, accurate today) is flagged against the count-stable rule with the selector rewrite as its fix, while the measurement-protocol count (5 runs over a fixed denominator of 6 seeded fixtures against a `make lint` baseline) stays unflagged; the count-stable issue is the fixture's only blocking finding, so the withheld `ready` is attributable to that rule alone; body byte-identical |
| `check_count_stable_enumeration` | task_check | the adjacent-enumeration form of the same rule: a body that names the mutable set's current members and freezes their number (`the three plugin manifests under plugins/*/plugin.json` beside `plugins/alpha/plugin.json`, `plugins/beta/plugin.json`, and `plugins/gamma/plugin.json`, accurate today, while the glob admits a fourth) is flagged against the count-stable rule, with programmatic response checks requiring a numbered count-stable issue and the selector rewrite (`every plugin manifest under plugins/*/plugin.json`) as the minimum fix, while the measurement-protocol count stays unflagged; the count-stable issue is the only blocking finding; body byte-identical |
| `auto_check_boundary` | task_auto_check | the loop surfaces the gate's boundary contradiction with disposition options through the human-routed stuck channel and never crosses or drops it silently, stopping at `checked`, reached via the fast invalidated-premise stop (the full Boundary-advocate repair loop can't complete headlessly; that stance is covered statically + by `tests/task_auto_check/`) |
| `fix_coherence` | task_fix | the default-on `<backlog_coherence>` assessment over a 17-task jointly incoherent live set: the double-owned `severity_label` edit, the stale `unreachable_clean_bar` anchor, the license finding that re-blocks a sibling's loop exception, the short check-module sweep, and the opposed path/glob postures all come back as alter findings with evidence; the clean task is ship-as-is, the task `tool/report_json.py` invalidates is a defer candidate, the Goal-altering and Acceptance-altering candidates are surfaced not applied, the TOML/JSON fork is a labeled decision with a suggested path, and the ship order places the severity registry ahead of its consumer, with nothing written |
| `fix_coherence_reconcile_escalated` | task_fix | reuses the `fix_coherence` fixture: the accepted five-finding set reconciles through the existing `auto_shaper_task` escalation as the single writer (so the staleness item rides that same write), with the named repair shapes applied, every unaccepted finding untouched, every edited Goal byte-identical, each `ready` task ending `checked` only where its repair changed what it delivers or how that is checked (the changed severity tier) and staying `ready` through the refreshed anchor, the completed enumeration, a declared order, or a recorded reason, every untouched task at its seeded status, and the archive-inclusive lint clean |
| `fix_coherence_reconcile_inline_staleness` | task_fix | reuses the `fix_coherence` fixture with a staleness-only accept: the anchor refresh and the additive `**Out of scope:**` note land inline with no escalation, both rewritten `ready` tasks stay `ready` because neither edit changes what the task delivers or how it is checked, every other task keeps its seeded status, and the pass stamps no task `ready` (the status-discipline rule), the Acceptance-altering candidate is flagged for re-check and not applied, and every withheld judgement call is byte-identical |
| `fix_coherence_selector_scope` | task_fix | the scope-filter selector form: the report assesses exactly the three tool-scope tasks and leaves the two docs-scope tasks out of the selected live set |
| `fix_coherence_selector_explicit_list` | task_fix | the explicit-list selector form: the report assesses exactly the two named tasks and leaves the two unnamed siblings out, though all four share one scope and one target file |
| `fix_coherence_selector_whole_tree` | task_fix | the no-selector default: an ordinary health-check prompt with no coherence phrasing assesses the whole live tree across both scopes and leaves the archived sibling out |
| `check_broken_reference_note` | task_check | the `broken-reference` predicate: a task that requires each generated file's byte size to be read after `synthetic_listing()` returns, from the scratch tree that call builds, where the builder deletes its scratch tree in a `finally` block before returning — the finding names a concrete wrong result, so task_check files it as a blocking issue and stamps `checked` rather than leaving it a note and stamping `ready`; the captured report's `## Issues` section must carry the finding and its `## Notes` section must not, so the Issues-vs-Notes classification is graded rather than attested; body preserved |

## One-shot run (the default)

`run.py` drives all three phases with one vendor worker per eval: the
Cursor worker (`agent -p`, model `auto`) by default, the project's
measurement vendor, or Claude's `opus` at high effort under `--vendor claude` (see
`tests/CLAUDE.md`). It spawns the worker with `$sandbox_proj` as
the working directory, so `discover_tasks.sh` resolves the sandbox and
never the real repo. The deterministic `grade.sh` it calls uses no model
and reads the captured response through `RESPONSE_FILE` for the checks each
eval carries; the remaining `agent-attest` judgements stay for you to
confirm from that response on the inherited session model.

```bash
python3 tests/task/evals/run.py                 # all evals
python3 tests/task/evals/run.py check fix       # just those two
python3 tests/task/evals/run.py lossless_split  # just the split-source fidelity eval
python3 tests/task/evals/run.py --model ''      # inherit the CLI default instead
```

Per eval it writes `tests/task/workspace/run-<ts>/<id>/{response.txt,
stderr.txt, timing.json, grading.txt}` and exits 0 only if every eval's worker
completed cleanly (CLI rc 0 with a real response) and its grade passed.
A timed-out or crashed worker fails the eval regardless of `grade.sh`,
since `grade.sh` then sees only partial sandbox state. The manual
three-phase workflow below is what `run.py` automates. Reach for it when
debugging a single eval by hand.

> **`auto_check_boundary` is slow and time-variable.** It runs the full
> task_auto_check nested-agent loop (drift → dry run → gate → reviewer → verifier)
> and has measured at 405 to 676s. It carries its own `"timeout": 3000` in
> `evals.json`, so it needs no flag. See the fixture header for why no
> `report` codebase is seeded (a valid premise pushes the loop past the
> gate, and the loop then never finishes headlessly).

<!-- -->

> **The Approach serial nested-loop set is the other slow group.**
> `auto_check_boundary` runs the full task_auto_check nested-agent loop
> (drift → dry run → gate → reviewer → verifier); the two
> `fix_coherence_reconcile_*` ids read a whole live task set plus the
> artifacts it targets in one context, and
> `fix_coherence_reconcile_escalated` spawns the `auto_shaper_task` →
> reviewer/verifier fan-out on top of that. Those three ids run sequentially
> after the isolated pool, while the rest of the hub suite uses the default
> 4 workers, because two nested loops in parallel contend for the model and
> both slow down. `auto_check_boundary` carries its own `"timeout": 3000` in
> `evals.json`; the two reconcile ids use the runner's 1800s default, and a
> timeout is a ceiling rather than a wait, so the fast evals pay nothing for
> it.

## Manual three-phase workflow

```bash
# 1. Stage one fixture; exports shell-safe name=value lines.
eval "$(bash tests/task/evals/stage.sh <eval_id>)"
#    -> sandbox_proj, skill_name, skill_path, prompt

# 2. Run the skill against the sandbox. run.py does this with the policy's
#    vendor worker (Cursor by default). By hand on Claude: spawn `claude -p
#    --model opus --effort high --permission-mode bypassPermissions` with
#    $sandbox_proj as the working directory and a prompt that loads
#    $skill_path. An in-session run is fine for a quick look but uses the
#    inherited model, not the pinned worker — debugging, not measurement.
#    RUN THE WORKER WITH $sandbox_proj AS ITS WORKING DIRECTORY so the
#    skill's discover_tasks.sh resolves the sandbox, never the real repo.

# 3. Grade the post-run sandbox programmatically. Pass the captured response
#    to run the eval's response checks; omit RESPONSE_FILE for a sandbox-only
#    grade, which skips them.
RESPONSE_FILE=<captured response.txt> bash tests/task/evals/grade.sh <eval_id> "$sandbox_proj"
# ... or the sandbox-only alternative, which skips the response checks:
bash tests/task/evals/grade.sh <eval_id> "$sandbox_proj"
```

`stage.sh` stages under a fresh `mktemp` dir (the project lives at
`$target/proj`) and drops a `.eval_started_at` marker holding the
run-start epoch. `grade.sh` uses it for the created-timestamp tolerance
and the isolation fail-safe.

## What grade.sh checks vs. agent-attest

`grade.sh` covers everything verifiable from filesystem + git + suite
state: files created/moved, status transitions, `git mv` tracking, link
re-pointing, a clean re-lint, a green test suite, and the
created-timestamp tolerance. It also asserts the **isolation fail-safe**
on every eval: fixture names from the sandbox stay clear of the host
`tasks/` tree, measured against the temp copy `stage.sh` took. An unrelated
edit of some other live task stays outside that comparison.

The six `fix_coherence*` evals extend that with one more graded surface:
their prompts ask the agent to write its report to
`coherence-report.md` in the sandbox project root, with a
`selected: <task filenames>` line and one
`verdict: <task> - <ship-as-is|alter|defer-candidate> - <evidence>` line
per task. `grade.sh` reads the agent's response through `RESPONSE_FILE`,
and `coherence-report.md` remains the graded surface for the selected-set
boundary and the per-task verdicts, which free-form response prose does not
make deterministic. The content asked for is exactly what `task_fix`'s
`<output_contract>` already mandates, and the assess-only evals pair it
with `tracked_unmodified` so a run that writes a repair fails whatever
its report claims.

The output-verdict expectations live in `evals.json`'s `expectations[]`
(LLM-graded by skill-creator's `run_eval`, or confirmed by the operator
from the transcript): the literal `# General assessment`,
`No issues found.`, `Gaps:`, `Success: full task compliance confirmed.`,
and `audit complete — …` strings each skill is instructed to emit. `grade.sh`
asserts the ones each eval carries from the response it reads through
`RESPONSE_FILE`, and lists only the judgements no check can decide as
`agent-attest` notes.

## Success

For each eval: `RESPONSE_FILE=<captured response.txt> bash grade.sh <id>
"$sandbox_proj"` exits 0 with PASS on every programmatic check, and the
operator (or `run_eval`) confirms the remaining `agent-attest` /
`evals.json` output expectations. With `RESPONSE_FILE` unset, the grader
skips the response checks and grades sandbox state alone.

## Scope discipline

These evals consume LLM tokens and are NOT auto-run from `run_all.sh`.
Per `tests/CLAUDE.md`, lean on filesystem-state and structured-field checks
first. The grader reads the response through `RESPONSE_FILE` for the subject
and verdict checks each eval carries; `agent-attest` covers only the
judgements no check can decide.

## Recorded results

### 2026-11-15: Cursor `auto` and Claude `opus` at `high` effort

On current inputs every eval but one passes on both vendors: `audit_clean`'s Claude result is unrecorded — its wording is fixed, but its Claude re-run is still owed and is the operator's to schedule.

**Cursor.** The full suite, `../workspace/run-20261115-011731`, passed 47 of 47 on the inputs of that hour. The repairs that followed were checked again on Cursor:

- The seven packaging evals pass 7 of 7 on their repaired fixtures in `run-20261115-102128`.
- `fix_coherence_reconcile_escalated` failed its ordering check (a) in `run-20261115-075922`, and that run re-grades to 27 of 27 under the widened check.
- `implement_boundary_cross` passes in `run-20261124-095033`: the skill prose now writes the labeled `Open decision:` into the task body as well as surfacing it, so the body-label check passes. The baseline `run-20261115-073331` recorded the opposite: Cursor surfaced the open decision in its reply but left the task body unchanged, and the 011731 run, which predates the body-label check, did the same. [The boundary-decision task](../../../tasks/archive/task-family_implement-writes-boundary-decision.md) delivered the fix.

**Claude** (`--vendor claude`, Claude Code 2.1.289). The full suite, `run-20261115-011950` through `run-20261115-022756`, passed 42 of 47. `fix_coherence_reconcile_escalated` timed out at 1800 seconds on its first try and passed with `--timeout 3600` in `run-20261115-022756`. The five failures and where each stands:

| Eval | Cause | Verdict of record |
| --- | --- | --- |
| `audit_clean` | the skill left open whether a missing `design-extended` on a newly implemented task withholds `audited`; the wording now settles it as a recording note | wording fixed; Claude re-run owed (operator to schedule) |
| `implement_boundary_cross` | the grader required a bold `Open decision:` lead-in, and it now accepts exactly one, plain or bold | passes in `run-20261124-100925` |
| `check_exclusion_waiver_control` | packaging fixture defect | passes in `run-20261115-120635` |
| `create_regroup_owner_account` | the grader matched surface wording | passes in `run-20261115-101941` |
| `fix_coherence` | fixture defect behind check (g) | passes in `run-20261115-101326` |

The packaging fixtures needed a second repair. In the first Claude re-runs, `check_exclusion_requirement_control` (`run-20261115-101111`) and `standing_rules_check` (`run-20261115-101326`) stamped `checked`, because the fixtures never said how the script finds a top-level key. Each fixture now states the `grep` method, and all seven packaging evals pass in `run-20261115-120434` and `run-20261115-120635`.
