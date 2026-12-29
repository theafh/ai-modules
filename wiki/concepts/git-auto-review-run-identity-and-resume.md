---
title: git_auto_review run identity and resume
created: 2026-12-11
updated: 2026-12-11
type: concept
tags: [skill]
confidence: high
---

# git_auto_review run identity and resume

A `git_auto_review` run owns a relay directory under `.git_auto_review/` that
holds its ledger, gate returns, baselines, authored-file list, and report. The
directory's name is the run's identity: a fixed stem made two runs collide on one
directory and left a stopped run unable to continue, so identity is now a per-run
suffixed stem plus a `state.json` record that a `resume <stem>` input reads.

## Why a fixed stem was unsafe

The stem used to be the task file's basename, or `default` when no task file was
given, and initialise "cleared everything an earlier run left there". A survey of
the local session store at the time recorded 104 sessions referencing the
`default` stem and 17 pairs of distinct sessions initialising a relay in the same
repository within ten minutes of each other. Two runs could therefore target one
directory, and the second one's clear could land on the first one's live state.

The cost of having no resume was recorded in run briefs. One brief opened by
describing "a previous run of this same loop over the same subject stopped on the
concurrent-modification guard … This is a fresh run over the same subject." The
operator reconstructed the lost position by hand, writing a `RESUME.md` inside
the relay with the ledger line count, the landed round, the prior gate return
path, the next round number, and the excluded path.

## The stem derivation

[`scripts/run_relay.sh`](../../plugins/ai_dev/skills/git_auto_review/scripts/run_relay.sh)
resolves the stem in this order:

1. `--stem` when it is given.
2. The verbatim value of a `.git_auto_review/STEM` marker when one exists.
3. The task file's extension-stripped basename, or `default` when no task file is
   given, followed by `-<8 hex>`.

The suffix is eight lowercase hex digits read from four bytes of `/dev/urandom`
(`od -An -N4 -tx1 /dev/urandom | tr -d ' \n'`). It takes no new argument and needs
no clock or base-ref input, so two runs started in the same second still derive
distinct stems. The resolved base ref stays a `state.json` field rather than a
stem component, because it changes as the target branch advances while the stem
must stay fixed for the run's whole life. `--stem` belongs to the
[script-contract-parity surface](../../tasks/archive/git-auto-review_script-contract-parity.md),
not to this derivation.

The marker branch is a harness-only seam, and it is the only stem allowed to
repeat across runs. The test fixtures stage gate returns under fixed stems
(`default`, `demo_scale`) through `preseed_gate`, and `script_tests/run.sh`
asserts on those directory names. A suffixed stem would leave every staged pair
and every stem-directory assertion unread, so `preseed_gate` writes the marker
and the script tests rewrite it before each `run_relay.sh` call.

## The resume record

Initialise writes `state.json` beside the run with `status` plus six resume fields:

| Field | Init value | Role on resume |
| --- | --- | --- |
| `status` | `running` | `stopped` marks the record resumable; the resume branch rewrites it to `running` before the first resumed round |
| `base_ref` | the commit the base state resolves to at init | the resumed round reviews against it instead of resolving the current upstream |
| `next_round` | `1` | the round the resumed run opens at, and the completed-round count (`next_round - 1`) |
| `prior_gate_return` | `none` | the path the resumed round's gate prompt carries as its prior findings set |
| `ledger_lines` | `0` | checked against `ledger.txt`'s actual line count before the first resumed round |
| `exclusions` | the run's folder plus the harness run-output trees | the exclusion set the round diff and the concurrent-modification guard apply |
| `authored_path` | `.git_auto_review/<stem>/authored.txt` | the cumulative authored-file list the resumed round's Close reads and rewrites |

Every stop path after relay creation rewrites `status` to `stopped`,
`next_round` to the round the run resumes at, `prior_gate_return` to the last
completed round's gate return, and `ledger_lines` to the ledger's current count,
leaving `base_ref`, `exclusions`, and `authored_path` as init wrote them.

Resumability is decided by the presence of the round-1 artefacts, not by the
completed-round count. A run needs its stem directory, `ledger.txt`, the round-1
`baseline.patch`/`baseline.untracked.tar` pair, the cumulative `authored.txt`
round 1's Close wrote, and the relay `.gitignore`. A round-1 early close counts as
a completed gate cycle while it skips Snapshot and writes no `authored.txt` at
Close, so it leaves the baseline pair and `authored.txt` absent and its stem is
not resumable.

The cap is a per-stem ceiling that spans a resume rather than a fresh budget per
invocation: a resumed run starts with `next_round - 1` completed rounds and adds
each newly completed round, so a resume whose recorded `next_round` already
exceeds the cap stops under `round cap` before opening a round.

## Refusals and stop labels

A resume runs no initialise write: no relay creation, no task-path validation, no
stem clear, no empty ledger, no init `state.json`. The five required inputs are
treated as inputs it never re-derives, because round 1 wrote the baseline pair
once from the run's start state and the post-stop tree cannot reconstruct it.

Two validation stops keep the distinction between "this stem cannot be resumed"
and "this stem is live":

- `resume-state-unreadable` when the record is absent, lacks a field, records a
  `ledger_lines` value the ledger does not hold, or misses one of the five
  required inputs; the reason names the missing file or field.
- `resume-stem-running` when the record still carries `status running`, because a
  live run owns the stem.

Both stops reprint their reason with the `final-state block` and write nothing
into the named stem, so a refused resume leaves a live run's record and report
untouched. The same rule protects initialise: `run_relay.sh` refuses to clear a
stem whose `state.json` records `status running`, and it checks that record
before creating `.git_auto_review/` or writing its `.gitignore`, so a refusal
leaves the repository exactly as it found it. A `running` record whose run is
gone is recovered by deleting that `state.json`; no flag or override exists.

## Reading the position from the report

The final-state block gained a `resume <stem>@round <n|none>` field as its last
field, so a stop tells the next invocation where to continue. `@round none`
means the stem lacks the resume inputs; the pre-relay init failure, which has no
stem at all, reads `resume none@round none`. The per-round record gained
`continued-from <round n|none>` as its last field, so a resumed run's report
shows the round it continued from. Both fields sit last so the existing
field-order prefix assertions keep matching.

## Related

- [Verification surfaces for a shipped skill](verification-surfaces.md) describes
  the script tests and behavioral evals that pin this behaviour, including the
  `resumes_a_stopped_run` eval.
- [Macro-loop run ownership and restart](macro-loop-run-ownership.md) is the
  analogous resume question one layer up, where a run is a directory of state on
  disk and `resume` is the adoption verb.
- [Task lifecycle and status rules](task-lifecycle-and-status-rules.md) covers the
  lifecycle that closed the task delivering this design.

## Derived from

- `tasks/archive/git-auto-review_resume-and-run-id.md` — the task that specified
  the stem derivation, the resume record, and the validation stops.
- `plugins/ai_dev/skills/git_auto_review/` — the shipped skill and its scripts,
  read for the derivation order, the field set, and the stop labels.
