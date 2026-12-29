/**
 * Run creation. `startRun` is the single owner of a run directory: it parses the
 * spec, materializes the work set and the step-instance sequence, writes
 * `spec.json` and `state.json`, and records the origin session for the inbox.
 */

import { execFileSync } from "node:child_process"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { randomBytes } from "node:crypto"
import { join, resolve, sep } from "node:path"
import type { RuntimeDeps } from "./deps.js"
import { emptyCounters } from "./budget.js"
import { expand, type Expansion } from "./expander.js"
import { entryOf, publishSafely } from "./registry.js"
import { isGitRepo, seedRepo } from "./lanes.js"
import { parse } from "./language/parser.js"
import { resolveSelector, type WorkItem } from "./language/selector.js"
import type { ParamValues, ParsedSpec } from "./language/ast.js"
import {
  appendLog,
  newStepRecord,
  runDirOf,
  runRootOf,
  specPath,
  specSnapshotKey,
  statePath,
  writeSpecSnapshot,
  writeState,
  STATE_VERSION,
  type RunState,
  type StepInstance,
  type StepRecord,
} from "./state.js"

export interface StartRunInput {
  readonly specPath: string
  readonly repo: string
  readonly agent: string
  readonly originSessionID: string | null
  readonly deps: RuntimeDeps
  /** The `--param key=value` values supplied at invocation. */
  readonly params?: ParamValues
  /** A deterministic run id, for tests. */
  readonly runId?: string
}

export interface StartedRun {
  readonly runId: string
  readonly runDir: string
  readonly spec: ParsedSpec
  readonly expansion: Expansion
  readonly paramValues: ParamValues
}

/**
 * Resolve every declared parameter against the supplied values and its default.
 * Refuses an omitted parameter with no default, and a supplied name the spec
 * never declared, both before any run directory exists.
 */
export function resolveParamValues(
  params: readonly { readonly name: string; readonly default?: string }[],
  supplied: ParamValues = {},
): ParamValues {
  const declared = new Set(params.map((param) => param.name))
  for (const name of Object.keys(supplied)) {
    if (!declared.has(name)) {
      throw new Error(`macro declares no parameter '${name}'`)
    }
  }
  // A null-prototype map keeps a parameter named `__proto__` an ordinary key
  // instead of resolving through `Object.prototype`.
  const values: Record<string, string> = Object.create(null)
  for (const param of params) {
    const value = supplied[param.name] ?? param.default
    if (value === undefined) {
      throw new Error(`missing required parameter '${param.name}' (pass --param ${param.name}=…)`)
    }
    values[param.name] = value
  }
  return values
}

/** The result of resolving a spec against a repo for a preview. */
export interface DryRunResult {
  readonly spec: ParsedSpec
  readonly expansion: Expansion
  readonly paramValues: ParamValues
  /** The work items the preview prints, in the order it prints them. */
  readonly items: WorkItem[]
}

/**
 * The work items a preview prints. The expanded `foreach` work set comes first;
 * each top-level `do` placeholder then contributes the set its selector resolves
 * to at preview time, because a `do` is never pre-expanded. A `picked()` loop is
 * left out: its item comes from a `pick` step's run state, and no pick has run.
 */
function previewItems(expansion: Expansion, repo: string): WorkItem[] {
  const items = [...expansion.workSet]
  const seen = new Set(items.map((item) => item.id))
  for (const instance of expansion.instances) {
    const frame = instance.do
    // Only a `do` at top level or directly inside a `worktree` block is
    // previewed: a `foreach`-nested `do` may reference the enclosing item, and
    // a `do` inside a `repeat` or another `do` is left to the outermost work
    // set the preview prints. A worktree frame (`wt-<name>`) does not loop, so
    // it stays previewable; any other enclosing frame suppresses the line.
    if (!frame) continue
    if (instance.frames.some((enclosing) => !enclosing.startsWith("wt-"))) continue
    if (frame.selector.kind === "picked") continue
    // A capped `do` drives at most `max_rounds` items, so the preview stops
    // there too; an uncapped `do` has no `maxRounds` and lists every item.
    const resolved = resolveSelector(frame.selector, repo)
    const driven = frame.maxRounds === undefined ? resolved : resolved.slice(0, frame.maxRounds)
    for (const item of driven) {
      if (seen.has(item.id)) continue
      seen.add(item.id)
      items.push(item)
    }
  }
  return items
}

/** Resolve a spec against a repo without creating any run directory. */
export function dryRun(
  specPath: string,
  repo: string,
  params: ParamValues = {},
): DryRunResult {
  const source = readFileSync(specPath, "utf8")
  const spec = parse(source)
  // The preview refuses the same incomplete parameter set a real run does, so
  // it never prints a silent zero-instance work set.
  const paramValues = resolveParamValues(spec.ast.params, params)
  const expansion = expand(spec.ast, repo, paramValues)
  return { spec, expansion, paramValues, items: previewItems(expansion, repo) }
}

/**
 * Render a previewed work set as the one text every dry-run surface prints: the
 * macro name and agent, the step count, then one line per work item id. The CLI,
 * the `/macro run` verb, and `macro_run` all call this, so a preview cannot drift
 * between a terminal and a session.
 */
export function formatDryRun(
  name: string,
  agent: string,
  expansion: Expansion,
  items: readonly WorkItem[],
): string {
  const lines = [`macro ${name} agent ${agent}`, `steps ${expansion.instances.length}`]
  for (const item of items) lines.push(`item ${item.id}`)
  return lines.join("\n")
}

/**
 * The repository a spec path is scoped to by its store location, or `null` when
 * the path is unrestricted. A path under `<X>/.opencode/macros/` is scoped to
 * `X`; every other path (the user store, the shipped `specs/`, or an explicit
 * path outside any store) runs anywhere. The path is normalized with
 * `path.resolve` semantics, so a symlink is scoped by the path string, not its
 * target.
 */
export function scopeOfSpecPath(specPath: string): string | null {
  const resolved = resolve(specPath)
  const marker = `${sep}.opencode${sep}macros${sep}`
  const index = resolved.indexOf(marker)
  if (index < 0) return null
  return resolved.slice(0, index) || sep
}

/**
 * A repository's identity: its absolute git common directory, so a worktree
 * counts as its main repository, or its absolute path when it is outside git.
 */
export function repoIdentity(repo: string): string {
  const absolute = resolve(repo)
  try {
    const common = execFileSync(
      "git",
      ["-C", absolute, "rev-parse", "--path-format=absolute", "--git-common-dir"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim()
    if (common) return common
  } catch {
    // Older git has no `--path-format`; fall back to resolving the plain output.
  }
  try {
    const common = execFileSync("git", ["-C", absolute, "rev-parse", "--git-common-dir"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim()
    if (common) return resolve(absolute, common)
  } catch {
    // Outside git: identity is the absolute path.
  }
  return absolute
}

/** Throw the one actionable refusal when a repo-scoped macro targets another repo. */
export function assertRunScope(specPath: string, repo: string, name: string): void {
  const scope = scopeOfSpecPath(specPath)
  if (scope === null) return
  const requested = resolve(repo)
  if (repoIdentity(scope) === repoIdentity(requested)) return
  throw new Error(
    `macro '${name}' at ${resolve(specPath)} is stored for the repository ${scope} and cannot run against ${requested}`,
  )
}

function newRunId(now: number): string {
  const stamp = new Date(now).toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)
  return `run-${stamp}-${randomBytes(3).toString("hex")}`
}

/** Create a run directory and its initial state, and return its id. */
export async function startRun(input: StartRunInput): Promise<StartedRun> {
  const source = readFileSync(input.specPath, "utf8")
  const spec = parse(source)
  // Scope is settled from the parsed name and the spec path before `expand`
  // reads the target repo or any run directory exists.
  assertRunScope(input.specPath, input.repo, spec.ast.name)
  // Parameter completeness is refused here, before `mkdirSync` creates a run
  // directory, so a missing required parameter leaves no trace on disk.
  const paramValues = resolveParamValues(spec.ast.params, input.params)
  // An agent the host does not know is refused on the same terms: before the
  // run directory and the seed commit exist, so a typo fails in the caller's
  // turn instead of at the first tick. The dependency is optional because the
  // local CLI runs without a host, and the tick-time check stays as the guard
  // for a run resumed after the agent list changed.
  if (input.deps.agentExists && !(await input.deps.agentExists(input.agent))) {
    throw new Error(`unknown agent '${input.agent}' (pass --agent with a configured agent name)`)
  }
  const expansion = expand(spec.ast, input.repo, paramValues)

  const now = input.deps.clock.now()
  const runId = input.runId ?? newRunId(now)
  const runDir = runDirOf(input.repo, runId)
  const root = runRootOf(input.repo)
  mkdirSync(runDir, { recursive: true })

  // Keep the whole run root out of git, so run state never enters a commit step.
  writeFileSync(join(root, ".gitignore"), "*\n")

  // Probe git once and record the answer, so the tick never re-probes. A
  // non-git repository has no worktree to isolate, so every block is clamped to
  // width 1 before it is written; concurrent children would share one tree.
  const isGit = isGitRepo(input.repo)
  const instances = isGit
    ? expansion.instances
    : expansion.instances.map((instance) => ({
        ...instance,
        blocks: (instance.blocks ?? []).map((block) => ({ ...block, width: 1 })),
      }))
  const expansionWithWidth: Expansion = { ...expansion, instances }

  // The seed commit lands after the run root's `.gitignore`, so a run started on
  // a dirty tree branches every lane from a clean tree that carries the
  // operator's uncommitted work.
  const seed = seedRepo(input.repo)
  if (seed.status === "seeded") {
    appendLog(runDir, { event: "seed", commit: seed.sha ?? null }, now)
  } else if (seed.status === "skipped") {
    appendLog(runDir, { event: "seed_skipped" }, now)
  }

  const specDocument = { ...spec.ast, sourceHash: spec.sourceHash, paramValues }
  writeFileSync(specPath(runDir), `${JSON.stringify(specDocument, null, 2)}\n`)
  const snapshotKey = specSnapshotKey(spec.sourceHash)
  writeSpecSnapshot(runDir, snapshotKey, specDocument)

  // Each instance pins the immutable spec snapshot it was expanded against, so
  // the serialized state references prompt args by hash instead of copying them.
  const pinnedInstances: StepInstance[] = expansionWithWidth.instances.map((instance) => ({
    ...instance,
    argsSpecHash: snapshotKey,
  }))
  const pinnedExpansion: Expansion = { ...expansionWithWidth, instances: pinnedInstances }

  // Every instance gets a record at start, so the derived position and
  // `completeRun` see the whole work set instead of only a visited prefix. A
  // default pending record is omitted from the serialized document and
  // rematerialized on read.
  const steps: Record<string, StepRecord> = {}
  for (const instance of pinnedInstances) {
    steps[instance.id] = newStepRecord(runDir, instance.id)
  }

  const state: RunState = {
    version: STATE_VERSION,
    run: {
      id: runId,
      status: "running",
      startedAt: new Date(now).toISOString(),
      childAgent: input.agent,
      repo: input.repo,
      specPath: input.specPath,
      appliedSpecHash: spec.sourceHash,
      workSet: expansion.workSet,
      workSets: expansion.workSets,
      paramValues,
      isGit,
    },
    origin: { sessionID: input.originSessionID },
    budget: spec.ast.budget,
    budgetOrigin: now,
    consumed: emptyCounters(),
    spentTokens: 0,
    providerBackoffCount: 0,
    decidedRounds: [],
    instances: pinnedInstances,
    steps,
  }

  writeState(runDir, state)
  appendLog(
    runDir,
    {
      event: "run_start",
      run: runId,
      agent: input.agent,
      steps: pinnedInstances.length,
      work_items: expansion.workSet.length,
    },
    now,
  )
  // Publish after `state.json` and the `run_start` line, so the entry never
  // names a run a reader cannot yet find on disk.
  if (input.deps.registry !== undefined) {
    publishSafely(
      input.deps.registry,
      entryOf({
        runDir,
        state,
        now,
        source: "registry",
        heartbeatAt: new Date(now).toISOString(),
        pid: process.pid,
      }),
    )
  }
  return { runId, runDir, spec, expansion: pinnedExpansion, paramValues }
}

/** The path of a run's `state.json`, for a caller that holds only its id. */
export function statePathOf(repo: string, runId: string): string {
  return statePath(runDirOf(repo, runId))
}
