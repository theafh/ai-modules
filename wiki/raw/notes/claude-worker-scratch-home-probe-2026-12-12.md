---
ingested: 2026-12-12
sha256: 4432d18b9e2fe286f28b375030a9ccf9c195f3d07261a546d1b95e58b3099d95
---

# Claude worker under a scratch HOME, 2026-12-12

This note records one probe run on 2026-12-12 that asked whether a Claude print-mode eval worker still authenticates and finds its tools when its `HOME` is the micro-deployment's scratch home instead of the real one. The record is the probe's own output, excerpted below as the authoritative copy. No machine path, scratch path, or session id from the probe is given.

## Setup

A throwaway Python script outside the repository built a Claude micro-deployment with `micro_deploy.micro_deploy("claude", [], <temporary sandbox>, preflight=False)` from `tests/lib/micro_deploy.py`. It then called `_link_keychains` and `_write_login_profiles` on the scratch home, set the worker environment's `HOME` to the scratch home, and set `MICRO_DEPLOY_PATH` to the launch `PATH`. The environment kept `CLAUDE_CONFIG_DIR` at the scratch home's `.claude` directory and `CLAUDE_SECURESTORAGE_CONFIG_DIR` at the empty string. One `run_worker` call ran `claude -p` on the `opus` model at the CLI's default effort, with a prompt asking the worker to report seven shell outputs and close with `AUTH_OK`.

## Outcomes

- **Authentication works.** The worker exited 0 and closed with `AUTH_OK`, so the stored keychain OAuth login is reachable with `CLAUDE_SECURESTORAGE_CONFIG_DIR=""` under a scratch `HOME` whose `Library/Keychains` links the real one.
- **`~/.claude` is the scratch configuration directory.** `echo $HOME` printed the scratch home, and `echo ~/.claude` printed the same directory as `echo $CLAUDE_CONFIG_DIR`.
- **The shell keeps the launch `PATH`.** `$SHELL` was `/bin/zsh`, and `command -v bash` resolved to a package-manager bash reporting GNU bash 5.3 rather than the stock 3.2, so the login profiles restored the launch `PATH`.
- **Git has no global identity.** `git config user.email` printed nothing and exited 1, because the scratch home carries no git configuration. Cursor workers already run under the same condition.
- **No out-of-set reads.** The run's `out_of_set_paths` list was empty.
