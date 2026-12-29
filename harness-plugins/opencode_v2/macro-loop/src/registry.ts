/**
 * The cross-repository run registry. Every tick publishes one small JSON file
 * per run into a directory outside any checkout, so a reader in any repository
 * can see every run, its repository, its worktree, its position, and a
 * heartbeat. The registry holds identifiers, paths, statuses, counts, and
 * timings only: never prompts, message text, question text, task descriptions,
 * or tool arguments.
 */

import { execFileSync } from "node:child_process"
import { existsSync, readdirSync, realpathSync, statSync, unlinkSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { readJson, writeJsonAtomic } from "./atomic.js"
import { classify } from "./error-policy.js"
import {
  boundText,
  elapsedText,
  lastFailedInstanceOf,
  positionLabel,
  searchedRepo,
  snapshotOf,
  type BudgetView,
  type LaneFoldView,
  type RunSnapshot,
} from "./snapshot.js"
import {
  boundElapsedMs,
  isActiveRun,
  readSpec,
  readState,
  runRootOf,
  statePath,
  type LoopRange,
  type RunState,
} from "./state.js"

/** The registry entry schema version; an unknown version is skipped. */
export const REGISTRY_VERSION = 1

/** A heartbeat older than this is a stalled run: four missed 30-second ticks. */
export const STALE_MS = 2 * 60_000

/** How long a terminal entry stays in the store before a prune removes it. */
export const RETENTION_MS = 7 * 24 * 60 * 60_000

/** The liveness label computed at read time. */
export type RegistryLiveness = "live" | "stalled" | "unregistered" | "terminal"

/** The status filter a query accepts. */
export type RegistryStatusFilter = "all" | "active" | "live" | "stalled" | "terminal"

/** One budget dimension, as a used count against a total that may be unbounded. */
export type RegistryBudget = BudgetView

/** The four budgets the report carries. */
export interface RegistryBudgets {
  readonly iterations: RegistryBudget
  readonly wallclock: RegistryBudget
  readonly tokens: RegistryBudget
  readonly consecutiveErrors: RegistryBudget
}

/** The current step as the registry records it, with no prompt or message text. */
export interface RegistryStep {
  readonly id: string
  readonly verb: string
  readonly attempts: number
  /** An ISO 8601 dispatch time, or null before the step dispatches. */
  readonly dispatchedAt: string | null
  readonly elapsedMs: number
  readonly boundMs: number
  /**
   * The innermost enclosing loop index the step runs in (the `do` iteration or
   * `repeat` round), absent outside a loop so the label reads `iteration K ·
   * step N/M` inside a loop and `step N/M` outside one.
   */
  readonly loopIteration?: number
  /** The child session id once the step dispatches. */
  readonly session?: string
  /** The record's persisted step status, absent on entries stored before it. */
  readonly status?: string
}

/**
 * One record in `dispatched` status as the registry publishes it. `currentStep`
 * is the display position, so a parallel-lane run can point at a sibling or a
 * pending step; this list carries every dispatched record's own identity so a
 * recovery hint names the step a step-scoped control accepts.
 */
export interface RegistryDispatchedStep {
  readonly id: string
  readonly verb: string
  readonly dispatchedAt: string | null
  readonly elapsedMs: number
  readonly boundMs: number
  readonly session?: string
}

/**
 * The registry's progress block: the snapshot's counts and current verb with
 * elapsed/bound, plus the last failure's bounded response class and failing
 * step id instead of message text.
 */
export interface RegistryProgress {
  readonly completed: number
  readonly skipped: number
  readonly failed: number
  readonly currentVerb: string | null
  readonly elapsedMs: number | null
  readonly boundMs: number | null
  readonly lastFailure: { readonly stepId: string; readonly errorClass: string } | null
}

/** One published run. */
export interface RegistryEntry {
  readonly version: number
  readonly runId: string
  readonly status: string
  readonly stopReason?: string
  /** The budget dimension that paused the run, when the state persisted one. */
  readonly stopDimension?: string
  /** The run's checkout, which may be a worktree. */
  readonly repo: string
  /** The main worktree of the run's repository. */
  readonly repoRoot: string
  /** Whether `repo` differs from `repoRoot`. */
  readonly worktree: boolean
  readonly runDir: string
  readonly specPath: string
  readonly specName: string
  readonly agent: string
  readonly startedAt: string
  /**
   * Milliseconds elapsed from `startedAt` to the snapshot's clock time,
   * optional so entries stored before the field existed still load.
   */
  readonly elapsedMs?: number
  /** The last publish time, or null for a disk-discovered run. */
  readonly heartbeatAt: string | null
  /** The publishing process id, or null for a disk-discovered run. */
  readonly pid: number | null
  readonly originSessionID: string | null
  /** Whether the run is still tickable. */
  readonly active: boolean
  /**
   * The displayed step's zero-based instance index: a live `do` iteration's
   * executing step rather than the pending placeholder.
   */
  readonly stepIndex: number
  readonly totalSteps: number
  /**
   * The innermost enclosing loop index at the displayed position (the `do`
   * iteration or `repeat` round), independent of `currentStep` so a paused or
   * stopped run keeps its `iteration K · step N/M` label while `currentStep` is
   * null. Absent outside a loop.
   */
  readonly loopIteration?: number
  /**
   * The instance range of the loop the label names, present exactly when
   * `loopIteration` is present in newly written entries so `N/M` is the position
   * within that iteration or round. Absent on entries written before it existed.
   */
  readonly loopRange?: LoopRange
  readonly currentStep: RegistryStep | null
  /**
   * Every record in `dispatched` status, optional so entries stored before the
   * field existed still load. Each carries its own id, verb, dispatch instant,
   * bound-excluded elapsed time, bound, and child session.
   */
  readonly dispatchedSteps?: readonly RegistryDispatchedStep[]
  /** The displayed step's work-item id, or null when the macro binds no work item. */
  readonly currentWorkItem: string | null
  /**
   * Counts over terminal step records, current verb with elapsed/bound, and the
   * last failure's bounded class. Optional only so entries stored before the
   * field existed still load.
   */
  readonly progress?: RegistryProgress
  readonly openQuestions: readonly string[]
  /** Failed or stuck lane folds, with bounded error classes only. */
  readonly folds?: readonly LaneFoldView[]
  readonly budgets: RegistryBudgets
  readonly spentTokens: number
  readonly source: "registry" | "disk"
}

/** One entry as a report lists it, with liveness computed at read time. */
export interface RegistryReportEntry extends RegistryEntry {
  readonly liveness: RegistryLiveness
}

/** The store: one JSON file per run, plus a prune of old terminal entries. */
export interface Registry {
  publish(entry: RegistryEntry): void
  read(): RegistryEntry[]
  prune(now: number): void
}

/** The filter a query applies. `repo` is a repository path, not a search term. */
export interface RegistryFilter {
  readonly repo?: string
  readonly search?: string
  readonly status?: RegistryStatusFilter
  readonly run?: string
}

/** The structured report both the formatter and `--json` render. */
export interface RegistryReport {
  readonly now: number
  readonly mode: "overview" | "detail"
  readonly total: number
  readonly active: number
  readonly stalled: number
  readonly entries: RegistryReportEntry[]
  readonly notice?: string
  readonly candidates?: readonly string[]
}

/** The default store: the local user's runtime directory, overridable for tests. */
export function defaultRegistryDir(): string {
  const override = process.env.MACRO_LOOP_REGISTRY_DIR
  if (override !== undefined && override.length > 0) return override
  return join(homedir(), ".local", "share", "opencode", "macro-loop", "registry")
}

/** The worktree paths git reports for a repository, cached per path. */
const worktreeCache = new Map<string, string[]>()

function worktreesOf(repo: string): string[] {
  const absolute = resolve(repo)
  const cached = worktreeCache.get(absolute)
  if (cached !== undefined) return cached
  let paths: string[] = []
  try {
    const out = execFileSync("git", ["-C", absolute, "worktree", "list", "--porcelain"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    })
    paths = out
      .split("\n")
      .filter((line) => line.startsWith("worktree "))
      .map((line) => line.slice("worktree ".length).trim())
      .filter((path) => path.length > 0)
  } catch {
    // Outside git the directory is its own repository root.
  }
  const answer = paths.length > 0 ? paths : [absolute]
  worktreeCache.set(absolute, answer)
  return answer
}

/** The first worktree path git reports, falling back to the absolute repo. */
export function repoRootOf(repo: string): string {
  return worktreesOf(repo)[0] ?? resolve(repo)
}

/**
 * One path with every symlinked component resolved, so a checkout reached
 * through `$TMPDIR`, `/tmp`, or a symlinked home matches the path git prints.
 * Falls back to `resolve` when the path cannot be read.
 */
function canonicalPath(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return resolve(path)
  }
}

/** Every record in `dispatched` status, built from the same clock as the entry. */
function dispatchedStepsOf(state: RunState, now: number): RegistryDispatchedStep[] {
  const steps: RegistryDispatchedStep[] = []
  for (const instance of state.instances) {
    const record = state.steps[instance.id]
    if (record?.status !== "dispatched") continue
    steps.push({
      id: instance.id,
      verb: instance.verb,
      dispatchedAt:
        record.dispatchedAt !== undefined ? new Date(record.dispatchedAt).toISOString() : null,
      elapsedMs: boundElapsedMs(record, now),
      boundMs: instance.boundMs,
      ...(record.sessionID !== undefined ? { session: record.sessionID } : {}),
    })
  }
  return steps
}

/**
 * Build the registry progress block from the snapshot's counts and current
 * fields, replacing the snapshot's failure summary with the bounded response
 * class so no message text reaches the store.
 */
function registryProgressOf(state: RunState, snapshot: RunSnapshot): RegistryProgress {
  const progress = snapshot.progress
  let lastFailure: RegistryProgress["lastFailure"] = null
  if (progress.failed > 0) {
    const failed = lastFailedInstanceOf(state)
    if (failed !== undefined) {
      const record = state.steps[failed.id]
      lastFailure = {
        stepId: failed.id,
        errorClass: classify(record?.classifierInput ?? record?.summary ?? "").response,
      }
    }
  }
  return {
    completed: progress.completed,
    skipped: progress.skipped,
    failed: progress.failed,
    currentVerb: progress.currentVerb,
    elapsedMs: progress.elapsedMs,
    boundMs: progress.boundMs,
    lastFailure,
  }
}

/** Build one entry from a run state, naming each field's single source. */
export function entryOf(input: {
  readonly runDir: string
  readonly state: RunState
  readonly now: number
  readonly source: "registry" | "disk"
  readonly heartbeatAt: string | null
  readonly pid: number | null
}): RegistryEntry {
  const { runDir, state, now } = input
  const snapshot = snapshotOf(state, runDir, now)
  const instance = state.instances[snapshot.stepIndex] ?? null
  const record = instance ? state.steps[instance.id] : undefined
  const dispatchedSteps = dispatchedStepsOf(state, now)
  const repo = state.run.repo
  const repoRoot = repoRootOf(repo)
  const spec = readSpec(runDir)
  const currentStep: RegistryStep | null = snapshot.currentStep
    ? {
        id: snapshot.currentStep.id,
        verb: snapshot.currentStep.verb,
        attempts: snapshot.currentStep.attempts,
        dispatchedAt:
          record?.dispatchedAt !== undefined
            ? new Date(record.dispatchedAt).toISOString()
            : null,
        elapsedMs: snapshot.currentStep.elapsedMs,
        boundMs: snapshot.currentStep.boundMs,
        ...(snapshot.currentStep.loopIteration !== undefined
          ? { loopIteration: snapshot.currentStep.loopIteration }
          : {}),
        ...(record?.sessionID !== undefined ? { session: record.sessionID } : {}),
        ...(record !== undefined ? { status: record.status } : {}),
      }
    : null
  return {
    version: REGISTRY_VERSION,
    runId: state.run.id,
    status: state.run.status,
    ...(state.run.stopReason !== undefined ? { stopReason: state.run.stopReason } : {}),
    ...(state.run.stopDimension !== undefined ? { stopDimension: state.run.stopDimension } : {}),
    repo,
    repoRoot,
    worktree: canonicalPath(repo) !== canonicalPath(repoRoot),
    runDir,
    specPath: state.run.specPath,
    specName: spec?.name ?? "",
    agent: state.run.childAgent,
    startedAt: state.run.startedAt,
    elapsedMs: snapshot.elapsedMs,
    heartbeatAt: input.heartbeatAt,
    pid: input.pid,
    originSessionID: state.origin.sessionID,
    active: isActiveRun(state),
    stepIndex: snapshot.stepIndex,
    totalSteps: snapshot.totalSteps,
    ...(snapshot.loopIteration !== undefined ? { loopIteration: snapshot.loopIteration } : {}),
    ...(snapshot.loopRange !== undefined ? { loopRange: snapshot.loopRange } : {}),
    currentStep,
    ...(dispatchedSteps.length > 0 ? { dispatchedSteps } : {}),
    currentWorkItem: snapshot.currentWorkItem,
    progress: registryProgressOf(state, snapshot),
    openQuestions: snapshot.openQuestions,
    ...(snapshot.folds !== undefined ? { folds: snapshot.folds } : {}),
    budgets: {
      iterations: snapshot.iterations,
      wallclock: snapshot.wallclock,
      tokens: snapshot.tokens,
      consecutiveErrors: snapshot.consecutiveErrors,
    },
    spentTokens: state.spentTokens,
    source: input.source,
  }
}

/**
 * Overlay the fields `snapshotOf` derives from a freshly read state onto an
 * entry, keeping `pid`, `heartbeatAt`, `source`, and every identity field as
 * published. The result is built from named fields only, so no raw `RunState`
 * reaches a report, a printed line, or `--json` output.
 */
export function overlaySnapshot(
  entry: RegistryEntry,
  state: RunState,
  now: number,
): RegistryEntry {
  const snapshot = snapshotOf(state, entry.runDir, now)
  const instance = state.instances[snapshot.stepIndex] ?? null
  const record = instance ? state.steps[instance.id] : undefined
  const dispatchedSteps = dispatchedStepsOf(state, now)
  const currentStep: RegistryStep | null = snapshot.currentStep
    ? {
        id: snapshot.currentStep.id,
        verb: snapshot.currentStep.verb,
        attempts: snapshot.currentStep.attempts,
        dispatchedAt:
          record?.dispatchedAt !== undefined
            ? new Date(record.dispatchedAt).toISOString()
            : null,
        elapsedMs: snapshot.currentStep.elapsedMs,
        boundMs: snapshot.currentStep.boundMs,
        ...(snapshot.currentStep.loopIteration !== undefined
          ? { loopIteration: snapshot.currentStep.loopIteration }
          : {}),
        ...(record?.sessionID !== undefined ? { session: record.sessionID } : {}),
        ...(record !== undefined ? { status: record.status } : {}),
      }
    : null
  const {
    stopReason: _priorStop,
    stopDimension: _priorDimension,
    folds: _priorFolds,
    loopIteration: _priorIteration,
    loopRange: _priorLoopRange,
    progress: _priorProgress,
    dispatchedSteps: _priorDispatched,
    ...base
  } = entry
  return {
    ...base,
    status: state.run.status,
    ...(state.run.stopReason !== undefined ? { stopReason: state.run.stopReason } : {}),
    ...(state.run.stopDimension !== undefined ? { stopDimension: state.run.stopDimension } : {}),
    startedAt: state.run.startedAt,
    elapsedMs: snapshot.elapsedMs,
    stepIndex: snapshot.stepIndex,
    totalSteps: snapshot.totalSteps,
    ...(snapshot.loopIteration !== undefined ? { loopIteration: snapshot.loopIteration } : {}),
    ...(snapshot.loopRange !== undefined ? { loopRange: snapshot.loopRange } : {}),
    currentStep,
    ...(dispatchedSteps.length > 0 ? { dispatchedSteps } : {}),
    currentWorkItem: snapshot.currentWorkItem,
    progress: registryProgressOf(state, snapshot),
    openQuestions: snapshot.openQuestions,
    ...(snapshot.folds !== undefined ? { folds: snapshot.folds } : {}),
    budgets: {
      iterations: snapshot.iterations,
      wallclock: snapshot.wallclock,
      tokens: snapshot.tokens,
      consecutiveErrors: snapshot.consecutiveErrors,
    },
    spentTokens: state.spentTokens,
  }
}

/** Whether a parsed value is a registry entry this version understands. */
function isEntry(value: unknown): value is RegistryEntry {
  if (typeof value !== "object" || value === null) return false
  const entry = value as Record<string, unknown>
  return (
    entry.version === REGISTRY_VERSION &&
    typeof entry.runId === "string" &&
    typeof entry.status === "string" &&
    typeof entry.repo === "string" &&
    typeof entry.runDir === "string"
  )
}

/** Create the store at `dir`. A missing directory reads as an empty list. */
export function createRegistry(dir: string): Registry {
  return {
    publish(entry) {
      writeJsonAtomic(join(dir, `${entry.runId}.json`), entry)
    },
    read() {
      let names: string[]
      try {
        names = readdirSync(dir)
      } catch {
        return []
      }
      const entries: RegistryEntry[] = []
      for (const name of names) {
        if (!name.endsWith(".json")) continue
        const path = join(dir, name)
        try {
          if (!statSync(path).isFile()) continue
        } catch {
          continue
        }
        const parsed = readJson<unknown>(path)
        if (isEntry(parsed)) {
          entries.push({ ...parsed, currentWorkItem: parsed.currentWorkItem ?? null })
        }
      }
      return entries
    },
    prune(now) {
      let names: string[]
      try {
        names = readdirSync(dir)
      } catch {
        return
      }
      for (const name of names) {
        if (!name.endsWith(".json")) continue
        const path = join(dir, name)
        const parsed = readJson<unknown>(path)
        if (!isEntry(parsed)) continue
        // An entry whose run directory is gone can never be addressed again: no
        // tick, resume, or stats call can reach it, so drop it whatever its
        // `active` flag says.
        if (!existsSync(parsed.runDir)) {
          try {
            unlinkSync(path)
          } catch {
            // A concurrent prune or a read-only store leaves the entry in place.
          }
          continue
        }
        // Read liveness the same way the report does, so a legacy entry whose
        // stored `active` flag predates the inert-stopped rule still counts as
        // terminal and becomes eligible after the retention window.
        if (livenessOf(parsed, now) !== "terminal") continue
        const stamp = parsed.heartbeatAt ?? parsed.startedAt
        const at = Date.parse(stamp)
        if (Number.isNaN(at)) continue
        if (now - at <= RETENTION_MS) continue
        try {
          unlinkSync(path)
        } catch {
          // A concurrent prune or a read-only store leaves the entry in place.
        }
      }
    },
  }
}

/** Publish one entry, swallowing every error so a store fault never stops a run. */
export function publishSafely(registry: Registry | undefined, entry: RegistryEntry): void {
  if (registry === undefined) return
  try {
    registry.publish(entry)
  } catch {
    // A read-only or full registry never changes a run's control flow.
  }
}

/** Prune old terminal entries, swallowing every error so a ticker cycle survives. */
export function pruneSafely(registry: Registry | undefined, now: number): void {
  if (registry === undefined) return
  try {
    registry.prune(now)
  } catch {
    // A failing store never rejects the ticker cycle.
  }
}

/** Every run on disk under a repository and each of its worktrees. */
export function discoverRepoRuns(repo: string, now: number): RegistryEntry[] {
  const absolute = resolve(repo)
  const roots = new Set<string>([runRootOf(absolute)])
  for (const worktree of worktreesOf(absolute)) roots.add(runRootOf(worktree))
  const byId = new Map<string, RegistryEntry>()
  for (const root of roots) {
    let names: string[]
    try {
      names = readdirSync(root)
    } catch {
      continue
    }
    for (const name of names) {
      const runDir = join(root, name)
      try {
        if (!statSync(runDir).isDirectory()) continue
      } catch {
        continue
      }
      const state = readState(runDir)
      if (!state) continue
      if (byId.has(state.run.id)) continue
      byId.set(
        state.run.id,
        entryOf({ runDir, state, now, source: "disk", heartbeatAt: null, pid: null }),
      )
    }
  }
  return [...byId.values()]
}

/**
 * Whether a process id still runs. `process.kill(pid, 0)` sends no signal: a
 * normal return or an `EPERM` throw means the process exists, while an `ESRCH`
 * throw means it does not.
 */
export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM"
  }
}

/**
 * The liveness label for one entry at read time. Terminality is derived from
 * the entry's status as well as its stored flag: a `stopped` run is terminal
 * even when a legacy entry still carries `active: true`, matching `isActiveRun`
 * and the inert-stopped rule. That keeps a stopped entry from reading `stalled`
 * forever and lets the prune retire it after the retention window.
 */
export function livenessOf(entry: RegistryEntry, now: number): RegistryLiveness {
  if (!entry.active || entry.status === "stopped") return "terminal"
  if (entry.source === "disk") return "unregistered"
  if (entry.heartbeatAt === null) return "stalled"
  const at = Date.parse(entry.heartbeatAt)
  if (Number.isNaN(at)) return "stalled"
  return now - at <= STALE_MS ? "live" : "stalled"
}

/**
 * `surface` picks the vocabulary of the one surface that will show the hint.
 * `cli` (the default) words the recipe as shell commands (`macro resume …`), so
 * `macro status`, `macro registry`, and `macro_status` keep their existing text.
 * `tool` words it as the calls a desktop user can make (`run macro_resume …`,
 * `macro_answer …`), because no `macro` binary sits on that user's `PATH`.
 */
export type HintSurface = "cli" | "tool"

/** Whether one published dispatched record is past its bound. */
function isStaleDispatchedStep(step: RegistryDispatchedStep): boolean {
  return step.dispatchedAt !== null && step.elapsedMs > step.boundMs
}

/**
 * The operator-facing recovery recipe for one entry, or null. The hint keys
 * only on the entry's own published fields and whether its pid still runs, never
 * on the rendering process, so `macro status` and `macro registry` in the shell
 * print the same hint as the server-side `macro_status` for one entry.
 *
 * A stale dispatched step — a published `dispatchedSteps` record with a
 * non-null `dispatchedAt` and `elapsedMs > boundMs` — names a step-scoped
 * `requeue` recipe for that record's own id, which is the id `macro requeue`
 * accepts; a fresh dispatch within its bound carries no such hint. A legacy
 * entry with no `dispatchedSteps` list (stored before `currentStep.status` was
 * published, so its dispatch state is unrecorded) falls back to run-level
 * wording with no step id when its `currentStep` reads stale, while an entry
 * whose `currentStep` publishes any other status than `dispatched` carries no
 * such fallback, because `currentStep` is the display position and may name a
 * parked or returned sibling. The stale-step recipe rides beside
 * the existing stalled-entry recipes: a live pid gets the resume-first recipe,
 * because `resume` refuses a run this process tracks and adopts one it does
 * not; a dead or absent pid gets the adopt recipe. A stalled
 * `awaiting_operator` entry gets the two-step recipe instead: `answer` records
 * the answer and `resume` adopts the answered run, so a parked run whose owner
 * died advances. The step comes from the entry's first open question alone,
 * because `openQuestions` is the only set of step ids the entry publishes that
 * `macro answer` is guaranteed to accept: `answer` takes any parked record's
 * id, while `currentStep` may name a sibling step still in flight. When no open
 * question is readable the hint drops the answer clause and keeps the resume
 * clause, rather than naming a step no answer will settle. A non-stalled entry
 * carries only the stale-step recipe, and no hint at all when no dispatched
 * record is past its bound.
 */
export function recoveryHintOf(entry: RegistryEntry, now: number, surface: HintSurface = "cli"): string | null {
  // The recipe's command differs per surface, and the CLI quotes it as a shell
  // command while the tool surface states it as an instruction to run a tool.
  const resumeRecipe =
    surface === "tool" ? `macro_resume ${entry.runId} --repo ${entry.repo}` : `macro resume ${entry.runId} --repo ${entry.repo}`
  const ref = (recipe: string): string => (surface === "tool" ? `run ${recipe}` : `run '${recipe}'`)
  const resume = ref(resumeRecipe)
  const requeueVerb = surface === "tool" ? "macro_requeue" : "macro requeue"
  const staleSteps = (entry.dispatchedSteps ?? []).filter(isStaleDispatchedStep)
  const staleCurrent =
    entry.dispatchedSteps === undefined &&
    entry.currentStep !== null &&
    (entry.currentStep.status === undefined || entry.currentStep.status === "dispatched") &&
    entry.currentStep.dispatchedAt !== null &&
    entry.currentStep.elapsedMs > entry.currentStep.boundMs
  const stuck = staleSteps[0]
  const requeueHint =
    stuck !== undefined
      ? `${ref(`${requeueVerb} ${entry.runId} ${stuck.id} --repo ${entry.repo}`)} to reset the stuck dispatched step ${stuck.id} to pending and interrupt only its child`
      : staleCurrent
        ? `a dispatched step is past its bound; ${ref(`${requeueVerb} ${entry.runId} <step> --repo ${entry.repo}`)} to reset the stuck step to pending and interrupt only its child`
        : null
  if (livenessOf(entry, now) !== "stalled") return requeueHint
  const stalledHint = (): string | null => {
    if (entry.status === "awaiting_operator") {
      const question = entry.openQuestions[0]
      if (question === undefined) {
        return `run is awaiting an operator answer but no open question is readable; ${resume} to adopt once the answer is recorded`
      }
      const answerVerb = surface === "tool" ? "macro_answer" : "macro answer"
      const answer = ref(`${answerVerb} ${entry.runId} ${question} "<answer>" --repo ${entry.repo}`)
      // The CLI already quotes its second recipe in the original wording, so keep
      // `then 'macro resume …'` while the tool surface repeats the full call.
      const thenResume = surface === "tool" ? resume : `'${resumeRecipe}'`
      return `run is awaiting an operator answer; ${answer}, then ${thenResume} to adopt`
    }
    if (entry.status !== "running" && entry.status !== "paused") return null
    if (entry.pid === null || !processAlive(entry.pid)) {
      return `no live owner; ${resume} to adopt`
    }
    const retry = surface === "tool" ? "macro_resume" : "resume"
    return `${resume} first; if it refuses with "run is running", reload the plugin, then ${retry}`
  }
  const base = stalledHint()
  if (base === null) return requeueHint
  return requeueHint === null ? base : `${base}; ${requeueHint}`
}

/** The sort rank: live first, then stalled, unregistered, and terminal. */
const LIVENESS_RANK: Record<RegistryLiveness, number> = {
  live: 0,
  stalled: 1,
  unregistered: 2,
  terminal: 3,
}

/** Whether a search term appears in one of the entry's searchable fields. */
function matchesSearch(entry: RegistryEntry, term: string): boolean {
  const haystack = [
    entry.repoRoot,
    entry.repo,
    entry.specPath,
    entry.specName,
    entry.runId,
    entry.agent,
    entry.status,
    entry.stopReason ?? "",
    entry.currentWorkItem ?? "",
  ]
    .join("\n")
    .toLowerCase()
  return haystack.includes(term)
}

/** Filter and sort the entries into a report with read-time liveness. */
export function queryRegistry(
  entries: readonly RegistryEntry[],
  filter: RegistryFilter,
  now: number,
): RegistryReport {
  const mode: RegistryReport["mode"] =
    filter.repo !== undefined || filter.search !== undefined || filter.run !== undefined
      ? "detail"
      : "overview"
  let selected = entries.map(
    (entry): RegistryReportEntry => ({ ...entry, liveness: livenessOf(entry, now) }),
  )

  const status = filter.status ?? "all"
  if (status !== "all") {
    selected = selected.filter((entry) =>
      status === "active" ? entry.liveness !== "terminal" : entry.liveness === status,
    )
  }

  if (filter.search !== undefined && filter.search.length > 0) {
    const term = filter.search.toLowerCase()
    selected = selected.filter((entry) => matchesSearch(entry, term))
  }

  if (filter.repo !== undefined) {
    const root = repoRootOf(filter.repo)
    selected = selected.filter((entry) => resolve(entry.repoRoot) === resolve(root))
  }

  let notice: string | undefined
  let candidates: string[] | undefined
  if (filter.run !== undefined) {
    const query = filter.run
    const exact = selected.find((entry) => entry.runId === query)
    if (exact !== undefined) {
      selected = [exact]
    } else {
      const matches = selected.filter((entry) => entry.runId.startsWith(query))
      if (matches.length === 1) {
        selected = [matches[0]]
      } else if (matches.length === 0) {
        selected = []
        // A `status` or `search` filter narrowed the selection before this
        // lookup, so a miss names the filter that emptied it rather than
        // claiming the queried run is absent from the whole repository. The
        // notice echoes the term as supplied; only the search filter itself
        // lowercases it.
        const term =
          filter.search !== undefined && filter.search.length > 0 ? filter.search : undefined
        if (term !== undefined && status !== "all") {
          notice = `no run matches '${query}' with status '${status}' matching '${term}'`
        } else if (term !== undefined) {
          notice = `no run matches '${query}' matching '${term}'`
        } else if (status !== "all") {
          notice = `no run matches '${query}' with status '${status}'`
        } else {
          notice = `no run matches '${query}'`
        }
      } else {
        selected = []
        notice = `'${query}' is ambiguous`
        candidates = matches.map((entry) => entry.runId)
      }
    }
  }

  // A repository-scoped empty answer names the repository it searched and the
  // finder that spans repositories, so it never reads as a true negative for a
  // run that lives in another checkout or worktree. A `search` or `status`
  // filter narrowed the selection before this point, so the notice names that
  // filter instead of claiming the repository holds no runs at all.
  if (selected.length === 0 && filter.repo !== undefined) {
    const disclosure = searchedRepo(filter.repo)
    const term =
      filter.search !== undefined && filter.search.length > 0 ? filter.search : undefined
    if (notice !== undefined) {
      notice = `${notice} ${disclosure}`
    } else if (term !== undefined && status !== "all") {
      notice = `no runs match '${term}' with status '${status}' ${disclosure}`
    } else if (term !== undefined) {
      notice = `no runs match '${term}' ${disclosure}`
    } else if (status !== "all") {
      notice = `no runs have status '${status}' ${disclosure}`
    } else {
      notice = `no runs ${disclosure}`
    }
  }

  selected.sort((a, b) => {
    const rank = LIVENESS_RANK[a.liveness] - LIVENESS_RANK[b.liveness]
    if (rank !== 0) return rank
    const started = a.startedAt.localeCompare(b.startedAt)
    return started !== 0 ? started : a.runId.localeCompare(b.runId)
  })

  const report: RegistryReport = {
    now,
    mode,
    total: selected.length,
    active: selected.filter((entry) => entry.liveness !== "terminal").length,
    stalled: selected.filter((entry) => entry.liveness === "stalled").length,
    entries: selected,
    ...(notice !== undefined ? { notice } : {}),
    ...(candidates !== undefined ? { candidates } : {}),
  }
  return report
}

/** One duration as `1m 30s`, `0s` under a minute, or `2h 5m` from an hour up. */
function heartbeatAge(entry: RegistryEntry, now: number): string {
  if (entry.heartbeatAt === null) return "none"
  const at = Date.parse(entry.heartbeatAt)
  if (Number.isNaN(at)) return "unknown"
  return elapsedText(Math.max(0, now - at))
}

/** Whether the current step has run past its bound. */
function overBound(step: RegistryStep): boolean {
  return step.elapsedMs > step.boundMs
}

/** One overview line: id, liveness, repository, position, verb, and heartbeat. */
function overviewLine(entry: RegistryReportEntry, now: number): string {
  const where = entry.worktree ? `${entry.repoRoot} (worktree ${entry.repo})` : entry.repoRoot
  const iteration = entry.loopIteration ?? entry.currentStep?.loopIteration
  const position = positionLabel(entry.stepIndex, entry.totalSteps, iteration, entry.loopRange)
  const step = entry.currentStep
    ? `${position} ${entry.currentStep.verb} ${elapsedText(
        entry.currentStep.elapsedMs,
      )}/${boundText(entry.currentStep.boundMs)}${overBound(entry.currentStep) ? " over bound" : ""}`
    : `${position} none`
  const hint = recoveryHintOf(entry, now)
  const folds = (entry.folds ?? [])
    .map(
      (fold) =>
        `fold ${fold.lane}${fold.step !== undefined ? ` ${fold.step}` : ""} ${fold.errorClass} retries ${
          fold.failures
        }${fold.terminal === true ? " terminal" : ""}`,
    )
    .join("; ")
  return `${entry.runId} ${entry.liveness} ${where} ${step} heartbeat ${heartbeatAge(entry, now)}${
    hint !== null ? `; ${hint}` : ""
  }${folds.length > 0 ? `; ${folds}` : ""}`
}

/** One full detail block for a run, including its budgets and open questions. */
export function formatRegistryDetail(entry: RegistryReportEntry, now: number): string {
  const where = entry.worktree ? `${entry.repoRoot} (worktree ${entry.repo})` : entry.repoRoot
  const hint = recoveryHintOf(entry, now)
  const stopDetail =
    entry.stopReason !== undefined && entry.stopDimension !== undefined
      ? ` (${entry.stopReason}: ${entry.stopDimension})`
      : ""
  const lines = [
    `run ${entry.runId} status ${entry.status}${stopDetail} ${entry.liveness}${hint !== null ? `; ${hint}` : ""}`,
    `repo ${where}`,
    `spec ${entry.specName.length > 0 ? entry.specName : "-"} ${entry.specPath}`,
    `agent ${entry.agent}`,
    `started ${entry.startedAt} heartbeat ${heartbeatAge(entry, now)} pid ${
      entry.pid === null ? "none" : entry.pid
    }`,
  ]
  const iteration = entry.loopIteration ?? entry.currentStep?.loopIteration
  const position = positionLabel(entry.stepIndex, entry.totalSteps, iteration, entry.loopRange)
  if (entry.currentStep !== null) {
    const step = entry.currentStep
    lines.push(
      `${position} ${step.id} ${step.verb}${
        step.status !== undefined ? ` status ${step.status}` : ""
      } attempts ${step.attempts} elapsed ${elapsedText(step.elapsedMs)} bound ${boundText(
        step.boundMs,
      )}${overBound(step) ? " over bound" : ""}`,
    )
    lines.push(`child session ${step.session ?? "none"}`)
  } else {
    lines.push(`${position} none`)
  }
  for (const step of entry.dispatchedSteps ?? []) {
    lines.push(
      `dispatched ${step.id} ${step.verb} elapsed ${elapsedText(step.elapsedMs)} bound ${boundText(step.boundMs)}${
        step.dispatchedAt !== null ? ` dispatchedAt ${step.dispatchedAt}` : ""
      } session ${step.session ?? "none"}`,
    )
  }
  lines.push(`work item ${entry.currentWorkItem ?? "none"}`)
  if (entry.progress !== undefined) {
    lines.push(
      `progress completed ${entry.progress.completed} skipped ${entry.progress.skipped} failed ${entry.progress.failed}`,
    )
    if (entry.progress.lastFailure !== null) {
      lines.push(
        `last failure ${entry.progress.lastFailure.stepId} ${entry.progress.lastFailure.errorClass}`,
      )
    }
  }
  for (const fold of entry.folds ?? []) {
    lines.push(
      `fold ${fold.lane}${fold.step !== undefined ? ` ${fold.step}` : ""} ${fold.errorClass} retries ${
        fold.failures
      }${fold.terminal === true ? " terminal" : ""}`,
    )
  }
  const budget = (label: string, used: number, total: number | null) =>
    `${label} ${used}/${total === null ? "unbounded" : total}`
  const b = entry.budgets
  lines.push(
    `budget ${budget("iterations", b.iterations.used, b.iterations.total)} wallclock ${elapsedText(
      b.wallclock.used,
    )}/${b.wallclock.total === null ? "unbounded" : boundText(b.wallclock.total)} ${budget(
      "tokens",
      b.tokens.used,
      b.tokens.total,
    )} ${budget(
      "consecutive_errors",
      b.consecutiveErrors.used,
      b.consecutiveErrors.total,
    )}`,
  )
  lines.push(`spent tokens ${entry.spentTokens}`)
  for (const question of entry.openQuestions) lines.push(`question ${question}`)
  if (!existsSync(statePath(entry.runDir))) lines.push("state unreadable")
  return lines.join("\n")
}

/** Render a report: one overview line per run, or a detail block per match. */
export function formatRegistryReport(report: RegistryReport): string {
  if (report.mode === "overview") {
    if (report.entries.length === 0) return report.notice ?? "no runs"
    return report.entries.map((entry) => overviewLine(entry, report.now)).join("\n")
  }
  if (report.entries.length === 0) return report.notice ?? "no runs"
  const blocks = report.entries.map((entry) => formatRegistryDetail(entry, report.now))
  if (report.notice !== undefined) blocks.unshift(report.notice)
  return blocks.join("\n\n")
}
