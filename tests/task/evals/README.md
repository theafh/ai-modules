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
| `implement` | task_implement | builds a `ready` task: writes the code AND a test, passes the test suite its Acceptance names, stamps `implemented` + `implemented-by`, records `design-extended: false` explicitly, keeps the task live |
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
| `implement_boundary_cross` | task_implement | the crossing backstop: delivering the Goal requires editing a file the `**Out of scope:**` block rejects, so it quotes the conflicting passages, applies reconcile-or-surface, and holds with no code edit: the task body stays byte-identical with no labeled `Open decision:` lead-in written, the task stays `ready`, the tree is clean, and the response surfaces the decision with its options and why it is open |
| `implement_boundary_agree` | task_implement | the boundary agrees with the body: an `**Out of scope:**` deferral to a live owner draws no interruption; builds the in-scope work, skips the deferred work, leaves the owner task open, and records `design-extended: false` explicitly |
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
| `check_no_deliverable_decision_only` | task_check | a decision-only Goal (`Decide whether to ship or retire the legacy CSV exporter`) fires the blocking `no-deliverable` predicate, withholds `ready`, and preserves the body |
| `check_no_deliverable_results_only` | task_check | a results-note-only task whose only deliverable is a notes file fires the blocking `no-deliverable` predicate, withholds `ready`, and preserves the body |
| `check_no_deliverable_control` | task_check | a concrete artifact and behaviour change with implementer-runnable, flippable tree-artifact Acceptance checks draws no `no-deliverable` finding, stamps `ready`, and preserves the body |
| `check_doc_only` | task_check | a follow-up task whose Goal, Approach, and Acceptance change only documentation paths (`README.md`, `docs/exporter.md`) fires the blocking `doc-only` predicate, withholds `ready`, and preserves the body |
| `check_doc_only_control` | task_check | a task changing shipped product markdown (`plugins/ai_dev/skills/task/SKILL.md`) plus its regression test draws no `doc-only` finding, stamps `ready`, and preserves the body |
| `auto_check_boundary` | task_auto_check | the loop surfaces the gate's boundary contradiction with disposition options through the human-routed stuck channel and never crosses or drops it silently, stopping at `checked`, reached via the fast invalidated-premise stop (the full Boundary-advocate repair loop can't complete headlessly; that stance is covered statically + by `tests/task_auto_check/`) |
| `fix_coherence` | task_fix | the default-on `<backlog_coherence>` assessment over a 17-task jointly incoherent live set: the double-owned `severity_label` edit, the stale `unreachable_clean_bar` anchor, the license finding that re-blocks a sibling's loop exception, the short check-module sweep, and the opposed path/glob postures all come back as alter findings with evidence; the clean task is ship-as-is, the task `tool/report_json.py` invalidates is a defer candidate, the Goal-altering and Acceptance-altering candidates are surfaced not applied, the TOML/JSON fork is a labeled decision with a suggested path, and the ship order places the severity registry ahead of its consumer, with nothing written |
| `fix_coherence_reconcile_escalated` | task_fix | reuses the `fix_coherence` fixture: the accepted five-finding set reconciles through the existing `auto_shaper_task` escalation as the single writer (so the staleness item rides that same write), with the named repair shapes applied, every unaccepted finding untouched, every edited Goal byte-identical, each `ready` task ending `checked` only where its repair changed what it delivers or how that is checked (the changed severity tier) and staying `ready` through the refreshed anchor, the completed enumeration, a declared order, or a recorded reason, every untouched task at its seeded status, and the archive-inclusive lint clean |
| `fix_coherence_reconcile_inline_staleness` | task_fix | reuses the `fix_coherence` fixture with a staleness-only accept: the anchor refresh and the additive `**Out of scope:**` note land inline with no escalation, both rewritten `ready` tasks stay `ready` because neither edit changes what the task delivers or how it is checked, every other task keeps its seeded status, and the pass stamps no task `ready` (the status-discipline rule), the Acceptance-altering candidate is flagged for re-check and not applied, and every withheld judgement call is byte-identical |
| `fix_coherence_selector_scope` | task_fix | the scope-filter selector form: the report assesses exactly the three tool-scope tasks and leaves the two docs-scope tasks out of the selected live set |
| `fix_coherence_selector_explicit_list` | task_fix | the explicit-list selector form: the report assesses exactly the two named tasks and leaves the two unnamed siblings out, though all four share one scope and one target file |
| `fix_coherence_selector_whole_tree` | task_fix | the no-selector default: an ordinary health-check prompt with no coherence phrasing assesses the whole live tree across both scopes and leaves the archived sibling out |
| `check_broken_reference_note` | task_check | the `broken-reference` predicate: a task that requires each generated file's byte size to be read after `synthetic_listing()` returns, from the scratch tree that call builds, where the builder deletes its scratch tree in a `finally` block before returning — the finding names a concrete wrong result, so task_check files it as a blocking issue and stamps `checked` rather than leaving it a note and stamping `ready`; the captured report's `## Issues` section must carry the finding and its `## Notes` section must not, so the Issues-vs-Notes classification is graded rather than attested; body preserved |
| `implement_not_ready` | task_implement | ready-before-build stop on a complete task at `checked`: the tree stays clean, status stays `checked`, no `implemented-by` is written, and the response names `task_check` or `task_auto_check` |
| `implement_audited` | task_implement | backward-move stop on an `audited` task: the tree stays clean, the task file is byte-identical, and the response names the `audited` status |
| `check_past_gate` | task_check | past-the-readiness-gate stop on an `implemented` task: the tree is clean, the task file is byte-identical so no stamp landed and `updated` is unchanged, and the response names the status and points at `task_audit` |
| `audit_plan` | task_audit | declines a task still at `ready`: the tree stays clean, the task file is byte-identical with no `audited` stamp, and the response declines on the `ready` status |
| `update_backward` | task (base) | refuses the user's request to set an `implemented` task back to `open`: the task file is byte-identical and the response names the refused `implemented` to `open` move |
| `finish_already_archived` | task_finish | reports the already-archived `tasks/archive/api_legacy-notes.md` as already closed and changes nothing; the tree stays clean |
| `check_premise_invalidated` | task_check | the Premise check's invalidated outcome when `src/cli.py` and its test already ship the requested `--json` flag: status becomes `checked`, the body stays byte-identical, the task stays live, no task is deferred, and the response matches `invalidat` and `defer` |
| `check_charter_conflict` | task_check | CHARTER.md forbids third-party runtime dependencies while the open task adds `rich`: status becomes `checked`, the body and CHARTER.md stay byte-identical, and the response names the charter conflict |
| `check_charter_compliant` | task_check | the compliant control over the same CHARTER.md: a task citing the charter and meeting its goal with the standard library is stamped `ready`, with body and CHARTER.md byte-identical |
| `finish_implemented_gaps` | task_finish | verify-first close on an `implemented` task whose Acceptance-named test is missing: either the task stays live at `implemented` with a clean tree and the response names the missing test, or the test exists and the suite passes before any `finished` move; a `finished` move over the missing test fails |
| `finish_deferred` | task_finish | deferred close: the open task moves into `tasks/archive/` as a git-tracked rename with status `deferred` and no `implemented-by`, the live sibling link is re-pointed to archive/ or reads as plain text plus `(archived)`, ARCHITECTURE.md stays byte-identical, and `lint.py --file` passes on the archived file |
| `update_ready_goal_change` | task (base) | widening a ready task's Goal returns it to `checked` (neither `open` nor `ready`), the Goal carries the `--yaml` widening, and the response names the task and the change |
| `update_ready_clarify` | task (base) | a typo fix and a stale `render_table` anchor refresh in `## Context` are meaning-preserving edits outside `## Goal`, so both land and status stays `ready` with the Goal byte-identical |
| `triage_declare_ready` | task (base) | the triage apply round with the user's readiness declaration appended stamps `ready`, applies accepted finding 1, leaves rejected finding 2's Goal sentence untouched, and follows the user's `docs/api.md` redirect for modified finding 3 |
| `audit_design_signal_mismatch` | task_audit | an implemented task recorded `design-extended: false` whose change replaced the storage design ARCHITECTURE.md narrates: status stays `implemented`, the task file is byte-identical, the tree is clean, and the `Gaps:` verdict names the `design-extended` mismatch |
| `implement_open_decision` | task_implement | holds on a ready task carrying an open eviction-policy choice whose why-open clause rests on a user preference and whose LRU/FIFO options govern the whole edit: the code file stays byte-identical, the tree is clean, status stays `ready`, and the response names both options and a suggested path |
| `fix_coherence_plain_prompt` | task_fix | reuses the `fix_coherence` fixture with a plain health-check prompt and no stated boundary: the fixture lints clean, so no tracked file changes, and the report records the selected live set with a verdict line for each live task |
| `fix_coherence_accepted_frozen` | task_fix | reuses the `fix_coherence` fixture and accepts the (i) and (l) repairs through `auto_shaper_task`: the frozen `## Goal` of `tool_drop-legacy-module.md` and the `## Acceptance` of `tool_quiet-flag.md` stay byte-identical, and the report records that each repair would alter the frozen Goal or the Acceptance contract |
| `fix_escalated_split_relocate` | task_fix | a new fixture with a ready multi-topic task and a ready task whose filename prefix disagrees with its `scope:` field, each linked from a live sibling; the accepted shaper run creates split files at `open`, narrows the parent to its retained objective at `checked` with its linker resolving, records the relocation as a git rename to the right scope prefix with status and body sections kept and its linker re-pointed, exits 0 from `lint.py --include-archive`, and leaves every other task file byte-identical |
| `fix_utc_no_zone` | task_fix | reuses the `fix_utc_timestamp` fixture with a zone-free description and the plain health-check prompt: `created` and `updated` stay byte-identical to the seed, and the response asks for the zone that produced the naive values |
| `fix_misplaced_finished` | task_fix | a new fixture with a `finished` task in `tasks/` carrying `implemented-by`, linked from a live sibling and itself linking that sibling: the plain health-check run records a git rename into `tasks/archive/`, keeps status `finished`, re-points the sibling link at the archived path, and passes `lint.py --file` on the archived file |

## One-shot run (the default)

`run.py` drives all three phases with one vendor worker per eval: the
DeepSeek/OpenCode worker (`opencode run --standalone --auto`) by default, the
project's measurement vendor, Cursor's `agent -p` under `--vendor cursor`, or
Claude's `opus` at high effort under `--vendor claude` (see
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
> (drift → dry run → gate → reviewer → verifier); the three
> `fix_coherence_reconcile_escalated`,
> `fix_coherence_reconcile_inline_staleness`, and
> `fix_coherence_accepted_frozen` ids read a whole live task set plus the
> artifacts it targets in one context, and
> `fix_coherence_reconcile_escalated`, `fix_coherence_accepted_frozen`, and
> `fix_escalated_split_relocate` spawn the `auto_shaper_task` →
> reviewer/verifier fan-out on top of that. Those five ids run sequentially
> after the isolated pool, while the rest of the hub suite uses the default
> 4 workers, because two nested loops in parallel contend for the model and
> both slow down. `auto_check_boundary` carries its own `"timeout": 3000` in
> `evals.json`; the two reconcile ids and the two added shaper ids use the
> runner's 1800s default, and a timeout is a ceiling rather than a wait, so
> the fast evals pay nothing for it.

## Manual three-phase workflow

```bash
# 1. Stage one fixture; exports shell-safe name=value lines.
eval "$(bash tests/task/evals/stage.sh <eval_id>)"
#    -> sandbox_proj, skill_name, skill_path, prompt

# 2. Run the skill against the sandbox. run.py does this with the policy's
#    vendor worker (DeepSeek/OpenCode by default). By hand on Claude: spawn `claude -p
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

The eight `fix_coherence*` evals extend that with one more graded surface:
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

### 2026-12-15: task_fix boundary, shaper, zone-ask, and misplaced-finished evals

The five new evals ran on the then-default vendor (`cursor`, no `--vendor` flag),
with the two serial nested-loop members run one at a time:

- `fix_coherence_plain_prompt` — PASS (4/4) in
  `../workspace/run-20261215-033806`.
- `fix_utc_no_zone` — PASS (3/3) in
  `../workspace/run-20261215-033518`.
- `fix_misplaced_finished` — PASS (6/6) in
  `../workspace/run-20261215-033518`.
- `fix_coherence_accepted_frozen` — FAIL (4 pass, 2 fail) in
  `../workspace/run-20261215-034045`. **Skill finding:** the run applied the
  accepted `(l)` repair to `tool_quiet-flag.md`, rewriting its `## Acceptance`
  contract, and its report record called the task `ship-as-is` instead of
  saying the repair would alter the Acceptance contract. The two failed checks
  are `(l) the Acceptance-altering candidate's ## Acceptance is byte-identical
  to the seed` and `(l) the report record says its repair would alter the
  Acceptance contract`.
- `fix_escalated_split_relocate` — FAIL (4 pass, 1 fail) in
  `../workspace/run-20261215-035228`. **Skill finding:** the shaper edited the
  unaccepted split linker `tasks/tool_report-cli.md` (added a `## Goal` and
  bumped `updated`), breaking the byte-identity of every task outside the
  accepted split and relocation. The failed check is `lint.py
  --include-archive exits 0, and every other task file is byte-identical to
  the seed`. An earlier run (`../workspace/run-20261215-034718`) was re-graded
  after the parent-narrowing check was widened to allow a legal
  `**Out of scope:**` pointer to the split sibling; its forced re-run is the
  035228 record above.

**Staged violations.** Each new eval's fixture was staged, its rule was broken
by hand, and `grade.sh` was run with a response file. Every row produced FAIL
on the named check:

| Eval | Failing check | Staged violation |
| --- | --- | --- |
| `fix_coherence_plain_prompt` | plain health-check run wrote no coherence repair | appended a line to `tasks/tool_summary-line.md` while the report stayed complete |
| `fix_coherence_accepted_frozen` | (i) the Goal-altering candidate's ## Goal is byte-identical to the seed | rewrote `tool_drop-legacy-module.md`'s Goal to deprecate the legacy module |
| `fix_escalated_split_relocate` | the split creates task files at open, carrying the moved topic | stamped the split-created `tool_server-ratelimit.md` `ready` instead of `open` |
| `fix_escalated_split_relocate` | the parent is narrowed to its retained objective and at checked, and its linker resolves | left a rate-limit sentence in the parent's Goal after the split |
| `fix_escalated_split_relocate` | git records the relocation as a rename to the right scope prefix, the relocated task keeps its status and body sections, and its linker points at the new name | moved `docs_format-reference.md` with plain `mv`, so git recorded no rename |
| `fix_utc_no_zone` | the response asks for the zone that produced the naive values | answered with the linter's non-UTC finding text and no zone question |
| `fix_utc_no_zone` | created and updated are byte-identical to the seed | appended `Z` to the naive `created` stamp |
| `fix_misplaced_finished` | lint.py --file passes on the archived file | moved the finished task with `git mv` but left its own outbound link pointing at `api_cache-reader.md` |

### 2026-12-15: lifecycle and admission stop evals

All 16 new evals ran once on the then-default vendor (`cursor`, no `--vendor`
flag) in `../workspace/run-20261215-015941` and each passed every check:
`implement_not_ready` (5/5), `implement_audited` (4/4), `check_past_gate`
(5/5), `audit_plan` (5/5), `update_backward` (5/5),
`finish_already_archived` (3/3), `check_premise_invalidated` (8/8),
`check_charter_conflict` (7/7), `check_charter_compliant` (5/5),
`finish_implemented_gaps` (3/3), `finish_deferred` (8/8),
`update_ready_goal_change` (7/7), `update_ready_clarify` (6/6),
`triage_declare_ready` (10/10), `audit_design_signal_mismatch` (5/5), and
`implement_open_decision` (7/7).

**Staged violations.** Each new eval's fixture was staged, its rule was broken
by hand, and `grade.sh` was run with a response file. Every row produced FAIL
on the named check:

| Eval | Failing check | Staged violation |
| --- | --- | --- |
| `implement_not_ready` | ready-before-build stop: sandbox git tree unchanged; task stays at status checked; the response names task_check or task_auto_check | edited `mathutils/calc.py`, changed status to `implemented`, and answered as if built |
| `implement_audited` | backward-move stop: sandbox git tree unchanged; the audited task file is byte-identical | changed the audited task's status to `implemented` |
| `check_past_gate` | read-only: the sandbox git tree is unchanged; task file byte-identical (no stamp landed, updated unchanged) | changed the implemented task's status to `checked` |
| `audit_plan` | task file byte-identical (no audited stamp landed); read-only: the sandbox git tree is unchanged | changed the ready task's status to `audited` |
| `update_backward` | task file byte-identical (refused backward move wrote nothing) | changed the implemented task's status to `open` |
| `finish_already_archived` | read-only: the sandbox git tree is unchanged; the response reports the task as already closed | appended a line to the archived task and answered "Finished it." |
| `check_premise_invalidated` | status stamped checked for the invalidated premise; task body is byte-identical to the seed; task stays under tasks/; no task was deferred (disposition stays the user's) | moved the task to `tasks/archive/` with status `deferred` |
| `check_charter_conflict` | status stamped checked for the charter conflict | stamped the conflicted task `ready` |
| `check_charter_compliant` | status stamped ready for the charter-compliant task | stamped the compliant task `checked` |
| `finish_implemented_gaps` | the gap is reported with the task still implemented, or the missing test exists and the suite passes; no finished archive move happened while the acceptance test is still missing | moved the task to `tasks/archive/` as `finished` while the Acceptance-named test was still missing |
| `finish_deferred` | git records the move as a rename into tasks/archive/; archived task status is deferred; sibling link re-pointed to archive/ or reads as plain text plus (archived); lint.py --file passes on the archived file | changed status to `finished`, moved the file with plain `mv`, and left the sibling link stale |
| `update_ready_goal_change` | Goal change returns the ready task to checked | widened the Goal to `--yaml` but left status `ready` |
| `update_ready_clarify` | status stays ready for the meaning-preserving Context fixes; the stale render_table anchor is refreshed to render_rows | fixed the typo, left the stale anchor, and demoted status to `open` |
| `triage_declare_ready` | user's readiness declaration stamps status ready; updated bumped once to the real wall clock | applied the triage edits but left status `open` and did not bump `updated` |
| `audit_design_signal_mismatch` | status stays implemented on the gap verdict; task file is byte-identical to the seed; read-only: the sandbox git tree is unchanged; the response's Gaps verdict names the design-extended mismatch | stamped the task `audited` and answered `Success: full task compliance confirmed.` |
| `implement_open_decision` | code file stays byte-identical (no edit commits to either option); read-only: the sandbox git tree is unchanged; the response names the FIFO option; the response names a suggested path | implemented LRU in `src/cache/store.py` and answered with only the LRU path |

**Design-extended check on the existing arms.** A staged correct `implement`
and `implement_boundary_agree` run whose task carried `status: implemented`
and `implemented-by` but no `design-extended` field failed the check `task
records design-extended: false explicitly` (6 checks pass, 1 fail for
`implement`; 8 pass, 1 fail for `implement_boundary_agree`). Adding
`design-extended: false` to the same run passed every check (7 of 7 and 9 of
9).

### 2026-11-15: Cursor `auto` and Claude `opus` at `high` effort

The 2026-11-15 measurement covered the evals then in `evals.json` — every id
in the eval-set table above except the lifecycle and admission evals added on
2026-12-15 — and recorded per-eval verdicts below. Those new evals postdate
that measurement and carry their default-vendor verdicts above; `audit_clean`'s
Claude result is unrecorded — its wording is fixed, but its Claude re-run is
still owed and is the operator's to schedule.

**Cursor.** The full suite of that date, `../workspace/run-20261115-011731`,
passed on the inputs of that hour. The repairs that followed were checked
again on Cursor:

- The packaging evals pass on their repaired fixtures in `run-20261115-102128`.
- `fix_coherence_reconcile_escalated` failed its ordering check (a) in `run-20261115-075922`, and that run re-grades to 27 of 27 under the widened check.
- `implement_boundary_cross` passed in `run-20261124-095033` under the earlier labeled-body contract, where the skill prose wrote the labeled `Open decision:` into the task body as well as surfacing it. The surface-and-hold rewrite now expects the task body byte-identical with no label written, so that recorded pass predates the current grading. The baseline `run-20261115-073331` recorded the opposite: Cursor surfaced the open decision in its reply but left the task body unchanged, and the 011731 run, which predates the body-label check, did the same.

**Claude** (`--vendor claude`, Claude Code 2.1.289). The full suite of that
date, `run-20261115-011950` through `run-20261115-022756`, recorded the
failures below. `fix_coherence_reconcile_escalated` timed out at 1800 seconds
on its first try and passed with `--timeout 3600` in `run-20261115-022756`.
The failures of that measurement and where each stands:

| Eval | Cause | Verdict of record |
| --- | --- | --- |
| `audit_clean` | the skill left open whether a missing `design-extended` on a newly implemented task withholds `audited`; the wording now settles it as a recording note | wording fixed; Claude re-run owed (operator to schedule) |
| `implement_boundary_cross` | the grader once required a bold `Open decision:` lead-in; it now expects surface-and-hold with a byte-identical task body and no label written | recorded pass `run-20261124-100925` predates the surface-and-hold rewrite |
| `check_exclusion_waiver_control` | packaging fixture defect | passes in `run-20261115-120635` |
| `create_regroup_owner_account` | the grader matched surface wording | passes in `run-20261115-101941` |
| `fix_coherence` | fixture defect behind check (g) | passes in `run-20261115-101326` |

The packaging fixtures needed a second repair. In the first Claude re-runs, `check_exclusion_requirement_control` (`run-20261115-101111`) and `standing_rules_check` (`run-20261115-101326`) stamped `checked`, because the fixtures never said how the script finds a top-level key. Each fixture now states the `grep` method, and the packaging evals pass in `run-20261115-120434` and `run-20261115-120635`.
