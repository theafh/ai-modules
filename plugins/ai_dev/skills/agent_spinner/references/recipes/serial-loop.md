# J9. Serial implement-then-audit loop

<serial_loop>

<trigger>
It runs under a dedicated serial-loop row and applies only after the selector matched that shape.

The ask runs one task's implementation and its audit as a serial two-agent loop: `task_implement` implements the task's named work, a read-only checker audits that work against the task's acceptance list, and the pair repeats until one audit stamps the task `audited`. The row is authoritative over the smallest-covering-shape fallback, because the ask combines the implement and audit rows on purpose rather than because no single row fits it. The family keeps the task's lifecycle: `task_implement` owns every content write and the `implemented` stamp, `task_audit` owns the `audited` stamp, and this recipe governs the helpers inside that run.
</trigger>

<ledger_steps>
Copy the task's acceptance list verbatim into a file in the run directory, and name that file by path in every checker brief. Register the ladder the roles use with `--severity` at `init` whenever it differs from the default, and render that ladder into every brief's invariant preamble. Each round opens with one implement row and one audit row; the audit row is a check row that reads the implement row's return, the task file, and the per-file diff.

After a clean audit, hand the `implemented` stamp to `task_implement`'s own gate and the `audited` stamp to `task_audit`'s own gate, in that order. Repeat the Implement and Audit pair until `task_audit` stamps `audited`. The orchestrator writes neither stamp. A round whose audit returns findings enters the Repair phase below; a round whose audit passes hands both stamps and ends the loop.
</ledger_steps>

<phases>
1. **Implement**: `task_implement`, the family writer, implements the task's named work on the task's path and returns its label, the paths it changed, and the acceptance items it believes it met. It reads no audit return.
2. **Audit**: a read-only checker audits that work against the task's acceptance list, reading the implement return, the task file, and the per-file diff, and returns a `checklist` entry per acceptance line with verdict `pass` or `fail` and its citing span. `task_audit` owns this phase's gate.
3. **Repair**: on audit findings, `task_implement`, the family writer, resolves exactly those findings and the Audit phase re-runs on the repaired diff. Every family-owned content write in this phase runs through `task_implement`, so the family writer stays the recipe's only writer.
</phases>

<width>
Implement gets one writer per round. Audit gets one checker per round at or above the writer's depth, and the checker covers every path the writer changed plus the acceptance list in full. The orchestrator's own writes, such as log appends and link repoints, get their own check rows (C1), and the verdict waits for a pass other than the orchestrator's.

A run whose context estimate crosses half the host's window spans sessions at wave ends (P1).
</width>

<roles_and_returns>
Writers write their return files.

The implement return carries its label and the paths it changed, the disposition applied per acceptance item, before-and-after pairs, brief corrections, incidents, and doubts. The audit return carries a `checklist` entry per acceptance line, each with verdict `pass` or `fail` and its citing span, plus unrequested changes, missing changes, narrowed wording, and anything beyond the checklist.

Each return carries every key `accept` validates: `label`, `brief`, `status`, `verdict`, `examined`, `checklist`, `findings`, `forks`, `objections`, `beyond_brief`, `incidents`, `own_authority`, `alternatives`, `brief_corrections`, `dropped_suspicions`, and `notes`, with its doubts as `notes`. Each finding carries `claim`, `severity`, `quote`, and `anchor`, with its severity drawn from the run's severity ladder, which `init --severity` sets when the recipe's classes differ from the default `blocker`/`major`/`minor`.

A role barred from file writes returns in its final message, which you relay verbatim to `accept --stdin`, never through a shell (P3).
</roles_and_returns>

<adversarial_checks>
The checklist copies the acceptance contract, one line per item, and the audit reads the acceptance file by path because a spawned helper receives only its prompt. Two standing lines come from the diff: unrequested changes and missing requested ones. The orchestrator's own writes get their own check rows (C1), and the verdict waits for a pass other than the orchestrator's. The audit opens from the position that the work is incomplete or wrong and concedes only after its checklist, citing the span that settled each line.
</adversarial_checks>

<orchestrator_gates>
These orchestrator steps run in this order, and the announcement lists them as checks. Its first step runs the gate-scope check from run-protocol.md's run-directory section before dispatch. A report step builds the report from the ledger after a clean `close` (P6).

1. **Orient and baseline**, before Implement: read `task_implement` and `task_audit`, run the dependency gate, record the baseline, and run every named gate at the baseline with full output (P1, C4).
2. **Implement**, the Implement phase: `task_implement` writes the task's named work and returns its implement record.
3. **Audit**, the Audit phase: a read-only checker reads the implement return, the task file, and the per-file diff, and returns a checklist verdict per acceptance line. `task_audit` owns the gate that reads it.
4. **Repair round**, after Audit, the Repair phase: the repair rows the ledger steps create run as one writer per finding record, and the run holds any repair the user has not approved.
5. **Verdict and hand-off**: after a clean audit, hand `implemented` to `task_implement`'s gate and `audited` to `task_audit`'s gate, and repeat the Implement and Audit pair until `task_audit` stamps `audited`. The orchestrator writes neither stamp.
6. **Report**: the report step that the shared lines describe.

The one repair round (C5) re-enters the write phase and the checking phase that reads the repaired diff, as `<phases>` names them, for the failing rows. The in-run repair is the single remediation round `<remediation>` allows, one repair and one re-check, and it never loops to pass inside one round. The outer repeat is separate: a round that ends failed after repair is reported and the next round starts a new Implement and Audit pair, so the outer repeat never re-enters `<remediation>` inside the same round.
</orchestrator_gates>

<failure_handling>
A checker still out keeps the verdict pending. End the turn only with the interim report. It names each open row with its bound deadline, and it marks that checker's rows producer-checked with refutation pending, meaning only the writer has checked them so far. After re-entry, merge, re-derive, and repair before issuing the verdict (P4).

At a turn end with rows out, send the interim report. Any later turn runs `status`, then `attach` when a run is open, and accepts every pending return before it continues (P4).
</failure_handling>

<stop_and_ask>
Ask about scope and the estimate before the first Implement dispatch, with the estimate beside any size guideline the host or user states, and ask before any widening past the enumerated list. A request answers a fork only where it decides that fork in so many words; a request asking for the decision to come back leaves the fork for the user. On a host with no later turn, an unanswered gate ends the run with its decision packet (P1). Create the stop file with `stop` the moment a pause request arrives, before any question (P4).
</stop_and_ask>

<report>
The report carries an acceptance table in which each row cites its checker or gate row, with rows marked pending while checkers are out. It carries each linter's baseline, final, and delta counts, and it names the two stamp gates, `task_implement` and `task_audit`, as the stamp writers. It closes with the three buckets and yield. The three buckets are what the run established, what a helper found beyond its brief, and what a helper decided on its own authority.

Report each repaired item as re-checked once, recall-limited, and unverified end to end, or as failed after repair (C5).
</report>

<cost_profile>
Keep these whatever else is cut: coverage by construction, a review of every landed write, and baseline-differential gates. Offer each cut only as a narrowing the user chooses, with the checks it drops. Estimate the cost as rows per round, times the per-row cost the pilot measured, plus the checking share.

The only cut is the repair round, offered as a narrowing the user chooses, with the failing rows it would leave unrepaired named beside it.
</cost_profile>

<tier_notes>
Inline floor: implement and audit run back to back from their snapshot copies, and the report labels the audit recall-limited. Batch delivery: the implement writer goes out, then the audit checker. Notice delivery: the verdict waits for the audit row, and the orchestrator holds its writes or collects them as a delta with its own check. Poll the final audit wave inside the turn with `accept <label> --wait` (P4).
</tier_notes>

<post_run_checks>
Writers equal the implement rows, and each stamp hand-off follows a clean `close`. Every acceptance row cites a row, and every linter has baseline, final, and delta lines. The tree guard shows no stash, reset, or bulk staging during the run, and the run wrote no ref or object into the repository.

Each repaired item has exactly one re-check row, at no lower depth than its first check.
</post_run_checks>

</serial_loop>
