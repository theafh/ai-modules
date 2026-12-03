---
ingested: 2026-12-03
sha256: d214b50d349f7e50bfdbf916a247e62b8b2c5e19c8e7c129f13d2f97d232d754
---

# Cursor print-mode trust probes, 2026-12-03

This note records print-mode probes run on 2026-12-03 against the `agent` CLI
build `2026.11.22-e9042b2` on one workstation. They asked what `--trust` does
in a headless run, and whether a print-mode invocation still fails when the
workspace has never been trusted. The record is a local capture outside the
repository, and its content is excerpted below as the authoritative copy. No
machine path or session id from the probes is given.

Every probe ran the same command shape, with and without `--trust`, and
`--output-format text`, `--force`, and `--sandbox disabled`, against a prompt
asking for the literal reply `PROBE_OK`. The authentication state was read with
`agent status`. The CLI's own help was read for the flag descriptions.

## Facts

- **Flag meaning.** The help text reads `--trust` as "Trust the current
  workspace without prompting". `--force` reads "Force allow commands unless
  explicitly denied", and `--sandbox enabled|disabled` overrides the
  configuration. The reference documentation read the same day describes
  `--trust` as trust for the workspace without prompting, headless only.
- **Authentication state.** `agent status` reported an authenticated account.
  An earlier print-mode call, made before the operator logged in, failed with
  `Authentication required`, so an auth failure and a trust failure are
  distinct causes with distinct messages.
- **First invocation in the repository.** The first probe of the session,
  launched in the repository without `--trust`, printed
  `Workspace Trust Required` and stopped. That observation was not reproduced
  later: after one `--trust` invocation, the same repository ran without the
  flag.
- **Fresh plain directory.** A newly created temporary directory that had never
  been used as a workspace ran to `PROBE_OK` without `--trust`.
- **Fresh git repository.** A newly created `git init` repository, committed
  once and never used as a workspace, ran to `PROBE_OK` without `--trust`.
- **Repository, later invocation.** The repository that had prompted on the
  first invocation ran to `PROBE_OK` without `--trust`.
- **With `--trust`.** Every probe that carried the flag ran to `PROBE_OK`,
  including the repository on its first invocation.

## Consequence

The hard block recorded for build `2026.10.01` on 4 October 2026 — a
print-mode run without `--trust` exiting 1 with `Workspace Trust Required`
before writing any record — did not hold on build `2026.11.22-e9042b2` for
workspaces that had never been used. The prompt can still appear: it did once,
on the first invocation of the session, and that one observation is not
explained by the later probes. What remains stable across builds is the flag's
purpose, so a headless caller that cannot answer a prompt pins `--trust` to
keep its behaviour independent of whatever trust state a machine happens to
carry.
