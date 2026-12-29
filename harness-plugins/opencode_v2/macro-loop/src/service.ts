/**
 * The one implementation behind both the `macro` RPC surface and the `macro`
 * CLI. The CLI renders this service's snapshots; the RPC returns them, so a
 * client and the terminal cannot drift.
 */

import { basename, join, resolve as resolvePath } from "node:path"
import { countVerified } from "./budget.js"
import type { RuntimeDeps } from "./deps.js"
import { grantDoResumeRound } from "./do-loop.js"
import { hasFreshAnswer, readQuestion, writeAnswer } from "./inbox.js"
import type { ParamValues } from "./language/ast.js"
import { startRun } from "./run.js"
import {
  isActiveRun,
  readLog,
  readState,
  resetStoppedRecord,
  runRootOf,
  writeState,
  type RunState,
  type StepRecord,
} from "./state.js"
import { latestRun, listRuns, resolveRun, searchedRepo, snapshotOf, type RunSnapshot } from "./snapshot.js"
import {
  discoverRepoRuns,
  livenessOf,
  overlaySnapshot,
  queryRegistry,
  recoveryHintOf,
  type RegistryEntry,
  type RegistryReport,
  type RegistryStatusFilter,
} from "./registry.js"
import { aggregateStats, formatStats, summaryLine } from "./stats.js"
import { stepsReport } from "./steps.js"
import {
  pendingControlVerb,
  validateBudgetPatch,
  writeControl,
  type BudgetPatch,
  type ControlVerb,
} from "./control.js"
import {
  findReturnTarget,
  messageTargetInState,
  sessionRecordInState,
} from "./targets.js"
import type { Supervision } from "./supervision.js"

export interface ServiceResult {
  readonly ok: boolean
  readonly error?: string
  readonly candidates?: string[]
}

export interface MacroService {
  run(input: {
    spec: string
    agent: string
    repo?: string
    originSessionID?: string | null
    /** The resolved `--param key=value` values supplied at invocation. */
    params?: ParamValues
  }): Promise<{ runId: string }>
  status(input: { run?: string; repo?: string }): RunSnapshot | { error: string }
  list(input?: { repo?: string }): RunSnapshot[]
  pause(input: { run: string; repo?: string }): ServiceResult
  /**
   * Write the stop control, optionally targeting one step id. A step-targeted
   * stop abandons only that dispatched record and keeps the run `running`; a
   * run-level stop abandons every dispatched record and stops the run.
   */
  stop(input: { run: string; step?: string; repo?: string }): ServiceResult
  resume(input: { run: string; repo?: string }): Promise<ServiceResult>
  /**
   * Reset one step record to `pending` through a step-scoped control the next
   * tick applies. Accepts `dispatched`, `failed`, `abandoned`, and `parked`
   * records; on a stopped or failed run, or an untracked paused or
   * awaiting-operator run, it adopts and ticks the run as `resume` does so the
   * written control is consumed.
   */
  requeue(input: { run: string; step: string; repo?: string }): Promise<ServiceResult>
  /**
   * Queue a budget top-up through a `budget` control the next tick applies. The
   * patch accepts any subset of the `Budget` fields, each replacing the stored
   * value absolutely; `params` and `agent` are immutable and refused. An
   * untracked paused run is adopted and ticked so the control is consumed.
   */
  budget(input: { run: string; budget: unknown; repo?: string }): Promise<ServiceResult>
  /**
   * Queue an on-demand message for one named live child session through a
   * `message` control the next tick applies. Accepts only a dispatched step
   * record or pending fold/lane-fold resolver in the named run; refuses an
   * unknown or foreign session and any other record status, and refuses while
   * another control is already pending, naming the pending verb.
   */
  message(input: { run: string; session: string; text: string; repo?: string }): ServiceResult
  answer(input: { run: string; step: string; text: string; repo?: string; by?: string }): ServiceResult
  /**
   * Record an operator answer through an in-process surface, then adopt a
   * tracked answered parked run and request its debounced wake. An untracked
   * run stays on the `macro resume` adoption recipe.
   */
  answerAndWake(input: {
    run: string
    step: string
    text: string
    repo?: string
    by?: string
  }): Promise<ServiceResult>
  logs(input: {
    run: string
    repo?: string
    tail?: number
    step?: string
    event?: string
  }): string[]
  /**
   * Per-step bounded diagnosis for one run, optionally narrowed to one step:
   * status, attempts/retries, summary, capped findings, child session, and the
   * parked question payload.
   */
  steps(input: { run: string; step?: string; repo?: string }): { text: string } | { error: string }
  /**
   * Per-verb step-duration statistics for one run: the full multi-line report,
   * its one-line summary for a narrow cell, or an error for an unknown run.
   */
  stats(input: { run: string; repo?: string }): { text: string; summary: string } | { error: string }
  /** Every run across every repository and worktree, with a disk fallback. */
  registry(input: {
    repo?: string
    search?: string
    status?: RegistryStatusFilter
    run?: string
  }): RegistryReport
  /** Every run directory this service has started or resumed, for the ticker. */
  runDirs(): string[]
  /**
   * Every tracked run directory without reading any state, for session lookup
   * candidate enumeration. Each run's session index decides whether its state
   * is read.
   */
  candidateRunDirs?(): string[]
  /**
   * Re-adopt a stranded run in supervise-only mode, called by `setup` after it
   * claims the run's lease. The run is tracked, so the ticker visits it, but the
   * tick never fails or re-dispatches a step whose child the host may have
   * resumed.
   */
  adoptSupervised?(runDir: string): void
}

function resolve(
  repo: string,
  query: string,
  now: number,
): { ok: true; runDir: string; runId: string } | { ok: false; error: string; candidates?: string[] } {
  return resolveRun(repo, query, now)
}

/** A run status that no longer advances, so the ticker can forget its directory. */
function isTerminal(state: import("./state.js").RunState): boolean {
  return !isActiveRun(state)
}

/**
 * Apply the answered-parked-run adoption shared by `resume` and the in-process
 * answer wrapper: clear each parked record's `preParkStatus` and undo the
 * operator-stop reset when the stop adopted a question-bearing return. Returns
 * false when no parked record carries a fresh answer, so the caller leaves the
 * run untouched.
 */
function adoptAnsweredParkedRun(
  state: RunState,
  runDir: string,
  parked: readonly StepRecord[],
  deps: RuntimeDeps,
): boolean {
  if (!parked.some((step) => hasFreshAnswer(runDir, step.id))) return false
  // An operator stop that adopted a question-bearing return parks the record
  // with `preParkStatus: "stopped"`, so the answered resume must undo the rest
  // of the stop exactly as the resume control path does.
  const operatorStop =
    state.run.stopReason === "operator" && parked.some((step) => step.preParkStatus === "stopped")
  // The park recorded the status it interrupted. Clearing it makes the adoption
  // tick restore `running`, so that same tick re-dispatches the answered step
  // instead of stopping at a restored `paused`.
  for (const step of parked) step.preParkStatus = undefined
  if (operatorStop) {
    delete state.run.stopReason
    delete state.run.stopDimension
    for (const step of Object.values(state.steps)) {
      if (step.status === "abandoned") resetStoppedRecord(step)
    }
    // A stopped resume clears the consecutive-error streak so the answered tick
    // does not re-pause at the budget gate.
    state.consumed = countVerified(state.consumed)
    // A `do` loop already at its `max_rounds` gets one more round on the
    // stopped resume path too, so the answered tick dispatches it.
    for (const instance of state.instances) {
      if (instance.verb !== "do") continue
      if (state.steps[instance.id]?.status === "pending") {
        grantDoResumeRound(state, runDir, instance, deps.clock.now())
      }
    }
  }
  return true
}

/**
 * Build the service over a default repository, the runtime dependencies, and the
 * per-run gated tick. Every `run` and `resume` goes through `tickOne` rather than
 * calling `tick` directly, so no service entry point ticks outside the gate.
 */
export function createService(
  deps: RuntimeDeps,
  defaultRepo: string,
  tickOne: (runDir: string) => Promise<boolean>,
  options: {
    readonly supervision?: Supervision
    readonly wake?: (runDir: string) => void
  } = {},
): MacroService {
  const repoOf = (repo?: string) => repo ?? defaultRepo
  const trackedRunDirs = new Set<string>()

  const answerRun = (input: {
    run: string
    step: string
    text: string
    repo?: string
    by?: string
  }): ServiceResult => {
    const found = resolve(repoOf(input.repo), input.run, deps.clock.now())
    if (!found.ok) return { ok: false, error: found.error }
    const state = readState(found.runDir)
    if (!state) return { ok: false, error: "run state is unreadable" }
    // Accept an answer for any parked record, so an operator can answer a
    // later lane's question before whichever parked record comes first.
    const parked = Object.values(state.steps).find(
      (step) => step.status === "parked" && step.id === input.step,
    )
    if (!parked) {
      return { ok: false, error: `no open question '${input.step}'` }
    }
    // A stored question carrying options constrains the answer to one of them;
    // a question without options accepts free text. `default` stays a
    // suggestion only and is never applied here.
    const question = readQuestion(found.runDir, input.step)
    const storedOptions = question?.options ?? parked.question?.options
    const options = Array.isArray(storedOptions)
      ? storedOptions.filter((option): option is string => typeof option === "string")
      : []
    if (options.length > 0 && !options.includes(input.text)) {
      return {
        ok: false,
        error: `answer '${input.text}' is not one of the stored options: ${options.join(", ")}`,
      }
    }
    writeAnswer(found.runDir, {
      id: input.step,
      answer: input.text,
      by: input.by ?? "operator",
      at: new Date(deps.clock.now()).toISOString(),
    })
    return { ok: true }
  }

  // Attach the registry's read-time label and recovery hint to a snapshot. A
  // service with no registry, or one holding no entry for the run, returns the
  // snapshot unchanged, so the line renders exactly as it did before.
  const withLiveness = (snapshot: RunSnapshot, now: number): RunSnapshot => {
    const entry = deps.registry?.read().find((candidate) => candidate.runId === snapshot.id)
    if (entry === undefined) return snapshot
    const hint = recoveryHintOf(entry, now)
    return {
      ...snapshot,
      liveness: livenessOf(entry, now),
      ...(hint !== null ? { recoveryHint: hint } : {}),
    }
  }

  const service: MacroService = {
    async run(input) {
      const repo = repoOf(input.repo)
      const started = await startRun({
        specPath: input.spec,
        repo,
        agent: input.agent,
        originSessionID: input.originSessionID ?? null,
        deps,
        ...(input.params !== undefined ? { params: input.params } : {}),
      })
      trackedRunDirs.add(started.runDir)
      await tickOne(started.runDir)
      return { runId: started.runId }
    },

    status(input) {
      const repo = repoOf(input.repo)
      const now = deps.clock.now()
      if (input.run === undefined) {
        const latest = latestRun(repo, now)
        return latest !== null ? withLiveness(latest, now) : { error: `no runs found ${searchedRepo(repo)}` }
      }
      const found = resolve(repo, input.run, now)
      if (!found.ok) return { error: found.error }
      const state = readState(found.runDir)
      return state
        ? withLiveness(snapshotOf(state, found.runDir, now), now)
        : { error: "run state is unreadable" }
    },

    list(input) {
      return listRuns(repoOf(input?.repo), deps.clock.now())
    },

    pause(input) {
      const found = resolve(repoOf(input.repo), input.run, deps.clock.now())
      if (!found.ok) return { ok: false, error: found.error }
      const state = readState(found.runDir)
      if (!state) return { ok: false, error: "run state is unreadable" }
      if (state.run.status !== "running") {
        return { ok: false, error: `run is ${state.run.status}, not running` }
      }
      writeControl(found.runDir, "pause", deps.clock.now())
      return { ok: true }
    },

    stop(input) {
      const found = resolve(repoOf(input.repo), input.run, deps.clock.now())
      if (!found.ok) return { ok: false, error: found.error }
      writeControl(found.runDir, "stop", deps.clock.now(), input.step)
      return { ok: true }
    },

    async resume(input) {
      const found = resolve(repoOf(input.repo), input.run, deps.clock.now())
      if (!found.ok) return { ok: false, error: found.error }
      const state = readState(found.runDir)
      if (!state) return { ok: false, error: "run state is unreadable" }
      if (state.run.status === "awaiting_operator") {
        const parked = Object.values(state.steps).filter((step) => step.status === "parked")
        // An answered parked run is adopted here: `answer` records the answer but
        // never ticks, so a run whose owner died would otherwise hold an answer
        // no tick reads. Adoption looks at every parked record because `answer`
        // accepts a question for any of them, and it tests answer freshness
        // rather than the record's `answered` flag, which a re-park resets while
        // the consumed answer file stays on disk.
        if (adoptAnsweredParkedRun(state, found.runDir, parked, deps)) {
          writeState(found.runDir, state)
          trackedRunDirs.add(found.runDir)
          await tickOne(found.runDir)
          return { ok: true }
        }
        const open = parked[0]
        return {
          ok: false,
          error: `run is awaiting an operator answer${
            open ? ` (open question ${open.id})` : ""
          }; use 'macro answer'`,
        }
      }
      // A run left `running` by a server that died is adopted here and only
      // here: nothing else in this process ticks a run it did not start, so a
      // restart never re-dispatches a crashed run's children on its own.
      if (state.run.status === "running") {
        if (trackedRunDirs.has(found.runDir)) {
          // A supervised run is the operator's explicit takeover: clear the mode
          // and tick normally, so the next tick may fail a lost child or
          // dispatch fresh work.
          if (options.supervision?.isSuperviseOnly(found.runDir) === true) {
            options.supervision.leave(found.runDir)
            await tickOne(found.runDir)
            return { ok: true }
          }
          // A tracked run this process already owns is not a stranded one. The
          // message names the state and the next step: a wedged tick means a
          // host call never finished, so the plugin must be reloaded before the
          // resume can advance the run. Keep `run is running` greppable.
          return {
            ok: false,
            error:
              'run is running: this process already owns it; if it is not advancing, the ticker is wedged by an unfinished host call, so reload the plugin, then resume',
          }
        }
        trackedRunDirs.add(found.runDir)
        await tickOne(found.runDir)
        return { ok: true }
      }
      if (
        state.run.status !== "paused" &&
        state.run.status !== "stopped" &&
        state.run.status !== "failed"
      ) {
        return { ok: false, error: `run is ${state.run.status}, not paused, stopped, or failed` }
      }
      writeControl(found.runDir, "resume", deps.clock.now())
      trackedRunDirs.add(found.runDir)
      await tickOne(found.runDir)
      return { ok: true }
    },

    async requeue(input) {
      const now = deps.clock.now()
      const found = resolve(repoOf(input.repo), input.run, now)
      if (!found.ok) return { ok: false, error: found.error }
      const state = readState(found.runDir)
      if (!state) return { ok: false, error: "run state is unreadable" }
      const record = state.steps[input.step]
      if (record === undefined) {
        return { ok: false, error: `no step '${input.step}'` }
      }
      if (
        record.status !== "dispatched" &&
        record.status !== "failed" &&
        record.status !== "abandoned" &&
        record.status !== "parked"
      ) {
        return {
          ok: false,
          error: `step '${input.step}' is ${record.status}, not dispatched, failed, abandoned, or parked`,
        }
      }
      writeControl(found.runDir, "requeue", now, input.step)
      const status = state.run.status
      const untracked = !trackedRunDirs.has(found.runDir)
      // A stopped or failed run is inert, and an untracked paused or
      // awaiting-operator run has no owner to visit it, so requeue adopts it
      // the way `resume` does. A tracked run is already visited by its ticker.
      if (
        status === "stopped" ||
        status === "failed" ||
        (untracked && (status === "paused" || status === "awaiting_operator"))
      ) {
        trackedRunDirs.add(found.runDir)
        await tickOne(found.runDir)
      }
      return { ok: true }
    },

    async budget(input) {
      const now = deps.clock.now()
      const found = resolve(repoOf(input.repo), input.run, now)
      if (!found.ok) return { ok: false, error: found.error }
      const state = readState(found.runDir)
      if (!state) return { ok: false, error: "run state is unreadable" }
      const validated = validateBudgetPatch(input.budget)
      if (!validated.ok) return { ok: false, error: validated.error.message }
      writeControl(found.runDir, "budget", now, undefined, undefined, validated.patch as BudgetPatch)
      // An untracked paused run has no owner to visit it, so adopt and tick it
      // the way requeue does; a tracked paused run's ticker consumes the control.
      if (state.run.status === "paused" && !trackedRunDirs.has(found.runDir)) {
        trackedRunDirs.add(found.runDir)
        await tickOne(found.runDir)
      }
      return { ok: true }
    },

    message(input) {
      const repo = repoOf(input.repo)
      const now = deps.clock.now()
      const found = resolve(repo, input.run, now)
      if (!found.ok) return { ok: false, error: found.error }
      const state = readState(found.runDir)
      if (!state) return { ok: false, error: "run state is unreadable" }
      if (input.text.length === 0) {
        return { ok: false, error: "message text is required" }
      }
      const target = messageTargetInState(state, input.session)
      if (target === null) {
        const recorded = sessionRecordInState(state, input.session)
        if (recorded !== null) {
          return {
            ok: false,
            error: `session '${input.session}' is on ${recorded.kind} '${recorded.step}' with status '${recorded.status}', not dispatched`,
          }
        }
        const owning = findReturnTarget(repo, service, input.session)
        if (owning !== null && resolvePath(owning.runDir) !== resolvePath(found.runDir)) {
          const owner = readState(owning.runDir)?.run.id ?? basename(owning.runDir)
          return {
            ok: false,
            error: `session '${input.session}' belongs to run '${owner}', not '${state.run.id}'`,
          }
        }
        return { ok: false, error: `unknown session '${input.session}' in run '${state.run.id}'` }
      }
      const pending = pendingControlVerb(found.runDir)
      if (pending !== null) {
        return {
          ok: false,
          error: `control '${pending}' is already pending; wait for the next tick`,
        }
      }
      writeControl(found.runDir, "message", now, undefined, {
        session: input.session,
        text: input.text,
      })
      return { ok: true }
    },

    answer(input) {
      return answerRun(input)
    },

    async answerAndWake(input) {
      const result = answerRun(input)
      if (!result.ok) return result
      const found = resolve(repoOf(input.repo), input.run, deps.clock.now())
      if (!found.ok) return result
      // An untracked run has no ticker ownership here, so it stays on the
      // explicit `macro resume` adoption recipe.
      if (!trackedRunDirs.has(found.runDir)) return result
      const state = readState(found.runDir)
      if (state !== null && state.run.status === "awaiting_operator") {
        const parked = Object.values(state.steps).filter((step) => step.status === "parked")
        if (adoptAnsweredParkedRun(state, found.runDir, parked, deps)) {
          writeState(found.runDir, state)
        }
      }
      options.wake?.(found.runDir)
      return result
    },

    logs(input) {
      const found = resolve(repoOf(input.repo), input.run, deps.clock.now())
      if (!found.ok) return []
      const tail = input.tail ?? 50
      if (input.step === undefined && input.event === undefined) {
        return readLog(found.runDir, tail)
      }
      // A filter runs over the whole log file before the tail applies, so a
      // matching line older than the last 50 raw lines is still returned.
      const matched = readLog(found.runDir, 0).filter((line) => {
        let parsed: unknown
        try {
          parsed = JSON.parse(line)
        } catch {
          return false
        }
        if (typeof parsed !== "object" || parsed === null) return false
        const entry = parsed as { step?: unknown; event?: unknown }
        if (input.step !== undefined && entry.step !== input.step) return false
        if (input.event !== undefined && entry.event !== input.event) return false
        return true
      })
      return tail > 0 ? matched.slice(-tail) : matched
    },

    steps(input) {
      const found = resolve(repoOf(input.repo), input.run, deps.clock.now())
      if (!found.ok) return { error: found.error }
      return stepsReport(found.runId, found.runDir, input.step)
    },

    stats(input) {
      const found = resolve(repoOf(input.repo), input.run, deps.clock.now())
      if (!found.ok) return { error: found.error }
      // The whole log, not the 50-line tail: a percentile over a long run must
      // read every completed step.
      const rows = aggregateStats(readLog(found.runDir, 0))
      return { text: formatStats(found.runId, rows), summary: summaryLine(rows) }
    },

    registry(input) {
      const now = deps.clock.now()
      // `repoOf` resolves an absent repo to the server default, which the disk
      // fallback scans; the path filter applies only when the caller gave one.
      const requested = repoOf(input.repo)
      const byId = new Map<string, RegistryEntry>()
      // The disk fallback is unregistered work; a published entry always wins.
      for (const entry of discoverRepoRuns(requested, now)) byId.set(entry.runId, entry)
      for (const entry of deps.registry?.read() ?? []) byId.set(entry.runId, entry)
      const report = queryRegistry(
        [...byId.values()],
        {
          ...(input.repo !== undefined ? { repo: requested } : {}),
          ...(input.search !== undefined ? { search: input.search } : {}),
          ...(input.status !== undefined ? { status: input.status } : {}),
          ...(input.run !== undefined ? { run: input.run } : {}),
        },
        now,
      )
      if (report.mode !== "detail") return report
      // Detail reads each matching run's state and overlays only the fields the
      // snapshot derives; a missing state leaves the published entry as it is.
      return {
        ...report,
        entries: report.entries.map((entry) => {
          const state = readState(entry.runDir)
          return state ? { ...overlaySnapshot(entry, state, now), liveness: entry.liveness } : entry
        }),
      }
    },

    runDirs() {
      const live: string[] = []
      for (const runDir of trackedRunDirs) {
        const state = readState(runDir)
        if (!state || isTerminal(state)) {
          trackedRunDirs.delete(runDir)
          continue
        }
        live.push(runDir)
      }
      return live
    },

    candidateRunDirs() {
      return [...trackedRunDirs]
    },

    adoptSupervised(runDir) {
      trackedRunDirs.add(runDir)
    },
  }
  return service
}

/** The `.macro-loop` root a repo owns. */
export function rootOf(repo: string): string {
  return runRootOf(repo)
}

/** Join a repo and a run id into its directory. */
export function runDirFor(repo: string, runId: string): string {
  return join(runRootOf(repo), runId)
}

export type { ControlVerb }
