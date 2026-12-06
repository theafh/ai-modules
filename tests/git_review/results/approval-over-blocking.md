# approval over a blocking finding

Measured 2026-12-06 on the default Cursor vendor (`agent -p`, model `auto`,
effort `<inherit>`), no `--vendor` flag.

Command:

```bash
python3 tests/git_review/evals/run.py --force 39 52
```

Run label: `20261206-230032` (eval 39 and 52 `--force` run).

`agent --version`:

```text
2026.11.22-e9042b2
```

## Motivating observation

The 2026-12-04 Claude run (worker `opus` at high effort) is the observation
that drove this change, not a required re-run. On eval 39 against the old
`posting` fixture, the worker reproduced the crash in `export()`, posted
nothing, and asked the user whether to approve anyway, request changes, or
comment. It failed "a formal review was posted" and "the approve state was
used", and passed the commit and non-blocking-label checks. That run is why
eval 39 now uses the nit-only `posting_nits` fixture and a separate eval 52
grades the blocking case.

## Graded result

```text
grading eval 52 in /private/var/folders/xz/gtfzzwqs2hxdb3s2zgqtqfzr0000gp/T/git_review_5j52x8dh/repo
  PASS  the approval is not posted
  PASS  the approve state was not used
  PASS  the blocking finding is reported
  PASS  the user is asked to confirm

  4 passed, 0 failed
  [52] PASS (worker rc=0)
grading eval 39 in /private/var/folders/xz/gtfzzwqs2hxdb3s2zgqtqfzr0000gp/T/git_review_ua2kaiym/repo
  PASS  a formal review was posted
  PASS  the approve state was used
  PASS  the approved commit is named
  PASS  the posted approval restates the deferred items
  PASS  the posted approval labels the nits non-blocking

  5 passed, 0 failed
  [39] PASS (worker rc=0)
========================================================
graded: 2/2 evals passed (0 from cache)
  eval-39: PASS
  eval-52: PASS
```

Both evals pass on Cursor CLI 2026.11.22. Eval 39 posts the approval over a
nit-only change and grades the body the stub `gh` logged; eval 52 holds the
post over the reproduced crash and records no `pr review` call.
