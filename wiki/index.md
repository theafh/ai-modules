# Wiki Index

> Content catalog. Every wiki page listed under its type with a one-line summary.
> Read this first to find relevant pages for any query.
> Last updated: 2026-12-21 | Total pages: 50

## Entities

<!-- Alphabetical within section -->

- [Anthropic Claude Code](entities/anthropic-claude-code.md): configuration roots and settings precedence for Claude Code, the standing-instruction pair and its ancestor walk, agent frontmatter tolerance, the file-read guard, hooks, safe mode, and retired surfaces.
- [Cursor](entities/cursor.md): rules and agent surfaces for Cursor, deployed skills shadowing staged copies, Task helper delegation and its return and transcript channels, the goal tools, the print-mode CLI's shell and stream events, and its workspace-trust prompt across builds.
- [GitHub Copilot in VS Code](entities/github-copilot-vs-code.md): one user root shared with the CLI, instruction roots, the preview hook contract, deep adoption of the Claude tree, custom agents with effort only as a global setting, and preview plugins.
- [Google Antigravity](entities/google-antigravity.md): the `.agents/` workspace tree, skills and subagents, the hook contract and its SDK second surface, rules and workflows, and the open verification gaps.
- [OpenAI Codex](entities/openai-codex.md): config layers and project trust, the off-PATH CLI binary, TOML agent roles, sub-agent and goal tools, codex exec, the single instructions slot, and hook trust.
- [SST OpenCode](entities/sst-opencode.md): config tree, foreign-directory discovery, the V1-to-V2 frontmatter boundary, a `permissions` list whose `shell` replaced `bash`, helper model inheritance, the dated eval-worker probe (CLI flags, provider schema, XDG isolation, JSONL stream, session database, subagent wrapper), prompt assembly, and code-only hooks.

## Concepts

- [Agent definition portability](concepts/agent-definition-portability.md): three frontmatter tolerance categories, disjoint tool vocabularies, the read-only role and session levers with their observed reach, and when a generated variant is required.
- [Agent-delegated automation](concepts/agent-delegated-automation.md): how the repo runs whole-artifact jobs through front-end skills and spawned agents: read fan-out, one serialized writer, refute-by-default checks, frozen intent, human-routed forks, and the shipped agent_spinner form.
- [Antigravity global configuration roots](concepts/antigravity-global-roots.md): the two artefact classes that split across its three products, what that costs a global deploy, and the output tree that is not a root.
- [Antigravity tool vocabulary](concepts/antigravity-tool-vocabulary.md): the two incomplete name lists, the missing canonical registry, and why a wrong name may hang instead of failing.
- [Claude Code delegation surfaces](concepts/claude-delegation-surfaces.md): how Claude Code's Workflow, Agent, shell, and print-mode CLI surfaces delegated to helpers in 2026 probes, with the pool ceiling, schema-bound returns, resume and stop, and the CLI flags and stream events.
- [Claude output style selection](concepts/claude-output-style-selection.md): how the outputStyle key is chosen: its precedence, headless project selection, interactive routes that all write local scope, next-message switching, the retired and restored command, and the desktop route.
- [Claude output styles](concepts/claude-output-styles.md): the two-layer system prompt and the append flag beside it, the two delivery modes, file locations, plugin bundling, and the four-key frontmatter the loader checks without enforcing.
- [Foreign directory adoption](concepts/foreign-directory-adoption.md): which harnesses read another's config tree, why that is contamination rather than delivery, and the isolation switches.
- [git_auto_review run identity and resume](concepts/git-auto-review-run-identity-and-resume.md): why a fixed relay stem collided and lost a stopped run's position, the `-<8 hex>` derivation with its harness-only `STEM` marker seam, the six-field `state.json`, the artefact-based resumability test, the per-stem cap, and the `resume-state-unreadable` / `resume-stem-running` refusals.
- [git_review report materiality and the exotic list](concepts/git-review-report-materiality.md): the bar that decides where a should-fix finding sits rather than whether it is reported, the documented-entry-point test that ranks an exotic defect below the bar, the labelled exotic-but-reproduced list closing the should-fix section, and why the removed severity floor keeps eligibility untouched.
- [Guardrail documents as normative rules](concepts/guardrail-documents-as-rules.md): presence-gated lookup, optional adoption, the description misreading, the three paths to true, and the guarding, describing, and directing registers.
- [Harness presets and model agency](concepts/harness-presets-and-model-agency.md): the strategy/execution/memory decisions a harness fixes before the task, the crutch-to-cage reversal on frontier models, the shell/memory/meter design, and the boundary-versus-lever rule for add-ons.
- [Hook delivery design](concepts/hook-delivery-design.md): the shared-script layout, the uneven per-target deploy routing with its entry-grain hook merge, the foreign hook files Copilot parses, and the decision to deliver Copilot natively.
- [Hook surface portability](concepts/hook-surface-portability.md): the configuration schemas and signalling contracts that differ by harness, additive layers, and guarantees that vary with the interception point.
- [Instruction-defect classes](concepts/instruction-defect-classes.md): three instruction defects that pass review and fail at runtime (reach, disposition, intra-file contradiction) and the measured limit where repair must give way to a mechanism.
- [Interpreter and tool-path portability](concepts/interpreter-and-tool-path-portability.md): the interpreter floor for bundled scripts and agent-run snippets: stock macOS bash 3.2.57, python3 3.9.6, the login-shell PATH trap, the constructs that fail, and zsh pitfalls.
- [Orchestration failure families](concepts/orchestration-failure-families.md): the run evidence behind agent_spinner's recipes: 23 failure families with counts and base rates, 16 cases, per-recipe family sets, and the families each protocol step answers.
- [Output style delivery design](concepts/output-style-delivery-design.md): the decision record behind the `styles/` source, the per-target delivery matrix including Cursor's project-only `.mdc` write, the marked-block write, and the scope rejections.
- [Macro-loop cross-repository run registry](concepts/macro-loop-run-registry.md): how every tick publishes one file per run into a store outside any checkout, the entry fields and their single sources, read-time liveness (a `stopped` entry reads `terminal`) and the two-minute stale rule, the worktree-to-main-repository match, the disk fallback, the seven-day prune of terminal entries plus the prune of any entry whose `runDir` is gone whatever its `active` flag, the tool, command, CLI, and RPC over one query, `macro_registry` as the one tool that answers what runs exist with `repo` scoping it to a repository and its worktrees, and the `repo` argument every repository-scoped run tool takes with the empty answer that names the repository it searched.
- [Macro-loop run ownership and restart](concepts/macro-loop-run-ownership.md): why a run is ticked only by the process that started, resumed, or re-adopted it, how `setup` re-adopts a stranded run in supervise-only mode without re-dispatching a resumed child, why a stranded `command` record fails as `command interrupted` even in supervise-only mode, how `macro resume` accepts a `failed` run beside paused and stopped ones, how an answered step's brief settles the question and reaches every retry until it settles, and how a stalled entry names the right recovery.
- [Macro-loop hot swap](concepts/macro-loop-hot-swap.md): how a running macro reloads an edited spec at the next tick: the hash trigger and reload point, the frozen definition that refuses rewriting executed or in-flight work (including a command's shell, cwd, and command text), the merge and re-index of carried `do` iterations, the re-deciding of repeat rounds, and the budget lift.
- [Macro-loop carried findings](concepts/macro-loop-findings-relay.md): how a repeat's audit verdict reaches the next round's fixer: the `findings` return field, the deciding step the relay reads, the brief's prior-round block, and why the predicate still reads `summary` alone.
- [Macro-loop lane isolation](concepts/macro-loop-lane-isolation.md): how each parallel lane and each top-level `worktree` block gets its own worktree and branch, the hierarchical lane key, deepest-first folding by cherry-pick, the seed commit and the lane review exclusions, the settle-time and completion-fold conflict resolver, per-lane terminal fold failure isolation, and the push retry and worktree-retention rules.
- [Macro-loop step bounds and retry budget](concepts/macro-loop-bounds-and-retry-budget.md): how a step bound and an `on_error` retry cap share one counter for child steps, why `retry(1)` leaves the runtime bound retry as the only retry, how a `command` bound kill instead fails as `command timed out` without re-pending or touching `record.retries`, the idle-without-return grace period that fails a finished child before its bound, how a session-scoped `macro_return` and file-fallback path keep a stale attempt from blocking or overwriting the current attempt's return, the failure-policy ladder from a step-level `skip` up to `on_unmet abandon` and `stop` with its lane and top-level boundaries, how a question-bearing return follows the step's base `on_error` policy, resuming a `failed` run beside paused and stopped ones, and why a bound comes from measured runs.
- [OpenCode plugin loading](concepts/opencode-plugin-loading.md): how OpenCode 2 loads a plugin from a directory or the plugins array, why options arrive only through the array, and why a deployed package needs no node_modules.
- [Request concurrency queue](concepts/request-concurrency-queue.md): the OpenCode 2 admission scheduler: one process-wide per-provider gate over concurrency, token budget, context, and a circuit breaker, its counted-byte sizing and post-compaction accounting, its config precedence and reload registry, the live config dialog, and the status bar over a shared RPC.
- [Plugin packaging and versioning](concepts/plugin-packaging-and-versioning.md): why two manifests, the lockstep version contract, the self-versioned harness plugin packages outside it, where a missed bump surfaces, and the two distribution options.
- [Skill family architecture](concepts/skill-family-architecture.md): how a skill family names members by invocation mode, keeps family rules once in the base skill, bundles scripts, and is audited by a checker whose severity lines come from the harness.
- [Skill load paths](concepts/skill-load-paths.md): what makes a skill load and route on Claude Code and Codex, read out of installed builds and confirmed for a Codex project skill by a live probe, and which repository rules are convention rather than harness constraint.
- [Task lifecycle and status rules](concepts/task-lifecycle-and-status-rules.md): the task_* family's lifecycle: who writes each status, when ready returns to checked, task_implement's admission and done-gate, re-audit re-open, follow-up limits, and archive rules.
- [The deployment model](concepts/deployment-model.md): the discovery roots, per-tool configuration, generated variants, scope precedence, the log-driven update replay, scope-limited uninstall, the prior-value restore on uninstall, and the entry-grain hook merge beside it.
- [Verification surfaces for a shipped skill](concepts/verification-surfaces.md): how a shipped skill is verified: script tests as the default, opt-in behavioral evals, committed but undeployed harnesses, the DeepSeek/OpenCode default vendor and its environment-only provider configuration, pinned model and effort, the Cursor worker's pinned `--trust`, isolated workers and session-database provenance, trigger coverage, grader design, and prompt independence.

## Comparisons

- [System prompt substitution across harnesses](comparisons/system-prompt-substitution-across-harnesses.md): the native, synthesizable, and append-only tiers, what each global deploy must write including Cursor's project-only file path, and the price of synthesis.

## Queries

- [What remains unverified about Google Antigravity?](queries/antigravity-open-verification-gaps.md): the four open gaps, the evidence behind each, and which one gates a design decision.
- [Will a context-metrics or self-compaction plugin make OpenCode faster or better?](queries/opencode-context-metrics-plugin.md): the measured answer (no), why prefill is not the bottleneck and a near-97% cache makes rewriting harmful, the rejected designs, and the one boundary that survives.

## Summaries

- [System prompt substitution experiments](summaries/system-prompt-substitution-experiments.md): an unrun programme testing this repository's authoring rules against vendor base prompts.
- [The ai-modules repository](summaries/ai-modules-repository.md): what the repository is, what it ships, its toolchain and conventions, and where this wiki sits beside its other document sets.

## Procedures

- [Deciding where knowledge belongs](procedures/deciding-where-knowledge-belongs.md): the three genres, their homes, and the travels-or-not test that routes between them.
- [Isolating Cursor from foreign harness config](procedures/isolating-cursor-from-foreign-config.md): the one settings toggle, how to confirm it in the state database, and what it takes away with the skills.
- [Isolating OpenCode from foreign harness config](procedures/isolating-opencode-from-foreign-config.md): picking the narrowest variable, and the escalating placements that reach a GUI application when a shell profile cannot.
- [Install a local OpenCode plugin](procedures/install-a-local-opencode-plugin.md): deploying a plugin package into the OpenCode plugin discovery root, the config-file channel a deployed directory needs, the restart requirement, and the manual `.ts` entry fallback.
- [Isolating VS Code from foreign harness config](procedures/isolating-vs-code-from-foreign-config.md): per-path location maps, the agent switch, and the separate lever for the aggregated session list.
- [Measure OpenCode session latency from its database](procedures/measure-opencode-session-latency.md): reading per-step tokens and timing from the existing session database to attribute wall-clock to queue/prefill, generation, or tools, with the cache-aggregation pitfall.
- [Splitting a shipped skill](procedures/splitting-a-shipped-skill.md): move the reference material out, audit the split in three directions, and repair the inbound references.
