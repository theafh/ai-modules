/**
 * The run state model and its on-disk paths. `state.json` is the single source
 * of truth; the ticker keeps no cursor of its own.
 */

import { appendFileSync, readFileSync } from "node:fs"
import { join } from "node:path"
import type { BudgetCounters } from "./budget.js"
import { readJson, writeJsonAtomic } from "./atomic.js"
import type { Budget, MacroNode, ParamValues, Selector, Verb } from "./language/ast.js"
import type { QuestionPayload } from "./inbox.js"
import type { WorkItem } from "./language/selector.js"

export const STATE_VERSION = 2

export type RunStatus = "running" | "paused" | "awaiting_operator" | "stopped" | "failed" | "done"

export type StepStatus =
  | "pending"
  | "dispatched"
  | "returned"
  | "verified"
  | "done"
  | "failed"
  | "skipped"
  | "abandoned"
  | "parked"

/** The repeat frame an instance runs inside, with its round bounds. */
export interface RepeatFrameInfo {
  readonly id: string
  readonly key: string
  readonly round: number
  readonly maxRounds: number
  readonly until: string
  readonly onUnmet: string
}

/** One enclosing repeat's frame for an instance, with the round it sits in. */
export interface EnclosingRepeat {
  readonly repeat: RepeatFrameInfo
  readonly roundStartIndex: number
  readonly roundEndIndex: number
  readonly repeatEndIndex: number
}

/** One enclosing `foreach` frame: the variable name and the item it binds. */
export interface ForeachFrame {
  readonly varName: string
  readonly item: WorkItem
}

/**
 * The `do` frame a placeholder carries: the selector it re-resolves and the
 * body it materializes one iteration at a time.
 */
export interface DoFrame {
  readonly selector: Selector
  readonly varName: string
  /** Omitted leaves the loop uncapped. */
  readonly maxRounds?: number
  readonly onUnmet: string
  readonly until: string
  readonly body: readonly MacroNode[]
}

/** The iteration one spliced instance belongs to. */
export interface DoIteration {
  readonly placeholderId: string
  readonly nodeId: string
  readonly iteration: number
}

/** The persisted live work set of one `do` loop. */
export interface DoLoopRecord {
  readonly nodeId: string
  /** Completed iterations, one per selected item. */
  iterations: number
  /** Dedupe keys (`path ?? id`) of every item selected so far. */
  handled: string[]
  /** Each iteration's resolved key set, appended before its first dispatch. */
  resolved: string[][]
  /** Each iteration's selected key, appended before its first dispatch. */
  selected: string[]
  /**
   * Extra rounds a `resume` granted after the loop reached its cap. The cap
   * comparison adds it to `maxRounds`, so a granted round is spent once and the
   * loop re-evaluates the cap after it. Absent on a record written before it
   * existed.
   */
  resumeAllowance?: number
}

/** One expanded step instance: the unit the cursor advances over. */
export interface StepInstance {
  readonly id: string
  readonly nodeId: string
  readonly verb: Verb | "ask" | "checkpoint" | "do"
  readonly skill: string | null
  readonly args: readonly string[]
  readonly onError: string
  readonly boundMs: number
  readonly frames: readonly string[]
  readonly workItem: WorkItem | null
  readonly foreachVar: string | null
  /** The AST node id of the innermost foreach the instance runs inside. */
  readonly foreachNodeId?: string | null
  /** Every enclosing foreach frame, outermost first. */
  readonly foreachs?: readonly ForeachFrame[]
  /** The question text an `ask` node carries. */
  readonly askText?: string
  readonly repeat: RepeatFrameInfo | null
  readonly roundStartIndex: number
  readonly roundEndIndex: number
  readonly repeatEndIndex: number
  /** Every enclosing repeat frame, outermost first; the innermost equals `repeat`. */
  readonly enclosing?: readonly EnclosingRepeat[]
  /** The `do` frame a placeholder carries, so the runtime can resolve it. */
  readonly do?: DoFrame
  /** The `do` iteration a spliced instance belongs to. */
  readonly doIteration?: DoIteration
}

/** One step instance's persisted record. */
export interface StepRecord {
  id: string
  status: StepStatus
  attempts: number
  retries: number
  sessionID?: string
  dispatchedAt?: number
  /** The earliest time a pending backoff lets the step retry. */
  backoffUntil?: number
  returnPath: string
  /** Set once a parked step's answer has been consumed. */
  answered?: boolean
  summary?: string
  /** The status the child's mailbox return carried. */
  returnStatus?: "ok" | "failed"
  /** The hash of the brief the current child was dispatched with. */
  promptHash?: string
  tokens?: number
  question?: QuestionPayload
  /** An answer to append to the next dispatch's brief. */
  pendingAnswer?: string
  /** The cursor to jump to when this parked escalation is answered. */
  nextCursor?: number
  /** The next dispatch uses the compacted brief after a context-limit rejection. */
  recoverFresh?: boolean
  /** The last reminder time for a parked step. */
  lastReminderAt?: number
}

/** The whole `state.json` document. */
export interface RunState {
  version: number
  run: {
    id: string
    status: RunStatus
    stopReason?: string
    startedAt: string
    childAgent: string
    repo: string
    specPath: string
    workSet: WorkItem[]
    workSets: Record<string, WorkItem[]>
    /** The resolved value of every declared parameter, fixed at start. */
    paramValues?: ParamValues
    result?: string
  }
  origin: { sessionID: string | null }
  budget: Budget
  budgetOrigin: number
  consumed: BudgetCounters
  /**
   * The run's monotonic token total: every counted attempt's usage, never reset
   * by a resume. Distinct from `consumed.tokens`, the budget window
   * `exceedsBudget` reads and `applyControl` clears on a budget-stop resume.
   */
  spentTokens: number
  providerBackoffCount: number
  cursor: number
  instances: StepInstance[]
  steps: Record<string, StepRecord>
  /** Answer ids already rejected, so a repeated tick logs each rejection once. */
  rejectedAnswers?: string[]
  /**
   * Session ids whose usage has already been counted, so a mailbox that is
   * counted once and later moved aside never contributes twice. A persisted
   * string list survives the `state.json` round-trip, unlike a `Set`.
   */
  countedSessions?: string[]
  /** The live work set of every `do` loop, keyed by its placeholder id. */
  doLoops?: Record<string, DoLoopRecord>
  /**
   * The task a `pick` step chose for the next `do picked()` iteration. `null`
   * means the pick found no eligible task; absent means no pick has run yet.
   */
  picked?: WorkItem | null
}

/** The parsed spec stored beside the state. */
export interface SpecDocument {
  name: string
  params?: readonly { readonly name: string; readonly default?: string }[]
  budget: Budget
  body: unknown
  sourceHash: string
  /** The resolved parameter map this run started with; a record only. */
  paramValues?: ParamValues
}

export function runRootOf(repo: string): string {
  return join(repo, ".macro-loop")
}

export function runDirOf(repo: string, runId: string): string {
  return join(runRootOf(repo), runId)
}

export function statePath(runDir: string): string {
  return join(runDir, "state.json")
}

export function specPath(runDir: string): string {
  return join(runDir, "spec.json")
}

export function logPath(runDir: string): string {
  return join(runDir, "log.jsonl")
}

export function controlPath(runDir: string): string {
  return join(runDir, "control")
}

export function mailboxPath(runDir: string, stepId: string): string {
  return join(runDir, "mailbox", `${stepId}.json`)
}

export function mailboxAsidePath(runDir: string, stepId: string, n: number): string {
  return join(runDir, "mailbox", `${stepId}.${n}.json`)
}

export function checkpointPath(runDir: string, stepId: string): string {
  return join(runDir, "checkpoint", `${stepId}.json`)
}

/**
 * Bring a stored document up to `STATE_VERSION` in memory. Version 2 is the
 * first version that carries `do` loops, so a v1 document loads with no loop
 * records and no iteration frames; every version fills a missing
 * `run.paramValues` with an empty map, so a run created before parameters
 * existed resumes with none instead of an undefined map. The tick persists the
 * upgraded document on its next write. A document written before the token
 * total existed loads with `spentTokens: 0`, so an old run keeps reading.
 */
function migrateState(state: RunState): RunState {
  const run = { ...state.run, paramValues: state.run.paramValues ?? {} }
  // A document written before `foreachs` existed records only the innermost
  // binding, so rebuild the frame list from `foreachVar` and `workItem` and
  // `resolveArgs` resolves the variable instead of refusing it as undeclared.
  const instances = state.instances.map((instance) =>
    instance.foreachs === undefined && instance.foreachVar != null && instance.workItem != null
      ? { ...instance, foreachs: [{ varName: instance.foreachVar, item: instance.workItem }] }
      : instance,
  )
  if (state.version >= STATE_VERSION) {
    return {
      ...state,
      run,
      instances,
      spentTokens: state.spentTokens ?? 0,
      doLoops: state.doLoops ?? {},
    }
  }
  return {
    ...state,
    version: STATE_VERSION,
    run,
    instances,
    spentTokens: state.spentTokens ?? 0,
    doLoops: {},
  }
}

/** Read the run state, or null when there is none. */
export function readState(runDir: string): RunState | null {
  const state = readJson<RunState>(statePath(runDir))
  return state === null ? null : migrateState(state)
}

/** Write the run state atomically. */
export function writeState(runDir: string, state: RunState): void {
  writeJsonAtomic(statePath(runDir), state)
}

/** Read the spec document, or null when there is none. */
export function readSpec(runDir: string): SpecDocument | null {
  return readJson<SpecDocument>(specPath(runDir))
}

/**
 * Append one event record to `log.jsonl`. The writer stamps `at` from `now`
 * unless the record already carries one, so every line is timestamped by the
 * run's injected clock and no caller has to remember the field.
 */
export function appendLog(runDir: string, record: Record<string, unknown>, now: number): void {
  const stamped = record.at === undefined ? { ...record, at: new Date(now).toISOString() } : record
  appendFileSync(logPath(runDir), `${JSON.stringify(stamped)}\n`)
}

/** Read `log.jsonl` lines, or an empty list when there is no log yet. */
export function readLog(runDir: string, tail = 50): string[] {
  try {
    const lines = readFileSync(logPath(runDir), "utf8").split("\n").filter((line) => line.length > 0)
    return tail > 0 ? lines.slice(-tail) : lines
  } catch {
    return []
  }
}

/** A fresh step record. */
export function newStepRecord(runDir: string, id: string): StepRecord {
  return {
    id,
    status: "pending",
    attempts: 0,
    retries: 0,
    returnPath: mailboxPath(runDir, id),
  }
}

/**
 * The `picked` loop frame a `pick` step feeds, or undefined when none does. A
 * pick inside a loop body names its loop through `doIteration`, whose
 * placeholder carries that loop's `do` frame; a seeding pick runs before the
 * loop it seeds, so the frame is the next `picked` placeholder after it in
 * document order, the loop that reads `state.picked`.
 */
function pickedLoopFrame(state: RunState, instance: StepInstance): DoFrame | undefined {
  if (instance.doIteration !== undefined) {
    const placeholderId = instance.doIteration.placeholderId
    const placeholder = state.instances.find((candidate) => candidate.id === placeholderId)
    const frame = placeholder?.do
    return frame !== undefined && frame.selector.kind === "picked" ? frame : undefined
  }
  const ownIndex = state.instances.findIndex((candidate) => candidate.id === instance.id)
  for (let index = ownIndex < 0 ? 0 : ownIndex + 1; index < state.instances.length; index += 1) {
    const frame = state.instances[index].do
    if (frame !== undefined && frame.selector.kind === "picked") return frame
  }
  return undefined
}

/**
 * The status list the `picked(status=…)` loop one pick step feeds accepts, or
 * null when that loop accepts every status. The filter is read from the `do`
 * frame of the loop the pick belongs to, not from the first picked loop in
 * `state.instances`, so a macro with several picked loops validates each pick
 * against its own loop's boundary.
 */
export function pickedStatusFilter(state: RunState, instance: StepInstance): string[] | null {
  const frame = pickedLoopFrame(state, instance)
  if (frame === undefined) return null
  const status = frame.selector.args.status
  if (status === undefined) return null
  return status
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
}
