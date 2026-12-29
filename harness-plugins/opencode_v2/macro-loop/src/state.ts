/**
 * The run state model and its on-disk paths. `state.json` is the single source
 * of truth; the ticker keeps no cursor of its own.
 */

import { appendFileSync, existsSync, readFileSync, unlinkSync } from "node:fs"
import { join, resolve } from "node:path"
import { countTokens, type BudgetCounters } from "./budget.js"
import { readJson, writeJsonAtomic, writeJsonAtomicCompact } from "./atomic.js"
import { parseDuration, type Budget, type MacroNode, type ParamValues, type Selector, type Verb } from "./language/ast.js"
import type { QuestionPayload } from "./inbox.js"
import type { FoldErrorClass } from "./lanes.js"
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

/**
 * One enclosing `foreach`, `do`, or `worktree` frame. A `foreach` or `do` frame
 * binds a variable name and work item; a `worktree` frame carries the block's
 * name, its `retain` flag, and the retention reason once the worktree is kept,
 * with no variable binding.
 */
export interface ForeachFrame {
  /** The AST node id of the declaring block, so a lane can name it. */
  readonly id: string
  /** Whether the frame is a `foreach` item, a `do` iteration, or a worktree block. */
  readonly kind: "foreach" | "do" | "worktree"
  readonly varName?: string
  readonly item?: WorkItem
  /** The worktree block's name, present on a `worktree` frame. */
  readonly name?: string
  /** Whether the worktree block carried `retain`. */
  readonly retain?: boolean
  /** The retention reason recorded when the worktree was retained. */
  readonly retainedReason?: string
}

/** One retained worktree's path, branch, and reason, keyed by worktree key. */
export interface RetainedWorktree {
  /** The worktree's lane key, e.g. `s2/wt-feature-a`. */
  readonly key: string
  /** The worktree directory under the run directory. */
  readonly path: string
  /** The worktree branch, `macro-worktree/<runId>/<sanitized name>`. */
  readonly branch: string
  /** Why the worktree survived: retain, dirty, abandoned, fold_failed, or skipped_fold. */
  readonly reason: string
}

/**
 * One enclosing declaring block, as the scheduler sees it. `instKey` names the
 * block instantiation (the node id plus the frames before its own item frame),
 * so a width caps every item of one block without touching a sibling block.
 * `frameDepth` is the number of `frames` entries up to and including the block's
 * own frame, so a prefix/extension test runs inside the instantiation.
 */
export interface InstanceBlock {
  readonly nodeId: string
  readonly instKey: string
  readonly width: number
  readonly frameDepth: number
  /**
   * A synthesized frame, such as a `do` iteration, declares no width of its own,
   * so it never caps the instances beneath it and an inner `parallel` block keeps
   * its own width.
   */
  readonly nonCapping?: boolean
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

/** One expanded step instance. */
export interface StepInstance {
  readonly id: string
  readonly nodeId: string
  readonly verb: Verb | "ask" | "checkpoint" | "do" | "command"
  readonly skill: string | null
  readonly args: readonly string[]
  readonly onError: string
  readonly boundMs: number
  readonly frames: readonly string[]
  /** The hierarchical lane key: one item's ordered instances share it. */
  readonly lane: string
  /** Every enclosing declaring block, outermost first. */
  readonly blocks?: readonly InstanceBlock[]
  readonly workItem: WorkItem | null
  readonly foreachVar: string | null
  /** The AST node id of the innermost foreach the instance runs inside. */
  readonly foreachNodeId?: string | null
  /** Every enclosing foreach or `do` frame, outermost first. */
  readonly foreachs?: readonly ForeachFrame[]
  /** The question text an `ask` node carries. */
  readonly askText?: string
  /** The resolved shell a `command` instance selects. */
  readonly commandShell?: string
  /** The resolved relative working directory a `command` instance names, when set. */
  readonly commandCwd?: string
  /** The resolved command text a `command` instance runs. */
  readonly commandText?: string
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
  /**
   * The spec snapshot hash this instance was expanded against. When set, the
   * serialized state omits `args` and resolves them from that immutable snapshot
   * on read, so the same argument text is not copied per planned instance.
   */
  readonly argsSpecHash?: string
}

/**
 * A compact, capped child activity summary persisted on a dispatched step:
 * the latest readable activity instant, the last tool or shell observed, and a
 * bounded message excerpt. Never carries tool output or arguments.
 */
export interface ActivitySummary {
  /** The latest finite `time.created` in the child's history, or null. */
  readonly at: number | null
  /** The last tool name or `"shell"` in history order, or null. */
  readonly tool: string | null
  /** A whitespace-collapsed excerpt of the latest user/assistant text, at most 200 characters. */
  readonly excerpt: string
}

/** One step instance's persisted record. */
export interface StepRecord {
  id: string
  status: StepStatus
  attempts: number
  retries: number
  sessionID?: string
  dispatchedAt?: number
  /**
   * The milliseconds this dispatch has spent excluded from its bound: paused,
   * awaiting an operator answer, waiting on a child question, or a stretch in
   * which the runtime itself did not tick. Absent reads as zero, so a record
   * written before the field existed keeps its old bound.
   */
  boundPausedMs?: number
  /**
   * The instant the current excluded interval opened, or absent when none is
   * open. `boundElapsedMs` subtracts the open interval so the bound clock stops
   * while the run or its child waits on the operator, or while the ticker is
   * silent for longer than the registry's stale window.
   */
  boundPausedAt?: number
  /** The earliest time a pending backoff lets the step retry. */
  backoffUntil?: number
  returnPath: string
  /** Set once a parked step's answer has been consumed. */
  answered?: boolean
  summary?: string
  /**
   * The child's idle error text captured when a lost return failed the step.
   * Both `applyFailure` and `firstOwedBlockingIndex` classify a failed record
   * from this input, falling back to `summary` when no idle error text was
   * captured. Cleared wherever an attempt starts or the summary is replaced, so
   * a stale idle error never classifies a later failure.
   */
  classifierInput?: string
  /**
   * The gap list this return carried, when the child supplied one. A repeat's
   * next round receives it in its brief, so an audit's findings reach the step
   * that must fix them instead of living only in the audit child's transcript.
   */
  findings?: string
  /** The status the child's mailbox return carried. */
  returnStatus?: "ok" | "failed"
  /** The hash of the brief the current child was dispatched with. */
  promptHash?: string
  tokens?: number
  question?: QuestionPayload
  /** An answer to append to the next dispatch's brief. */
  pendingAnswer?: string
  /**
   * The terminal status an answered escalation writes. `done` ends a repeat or
   * `do` loop, `skipped` leaves a lane; absent means an ordinary parked step.
   */
  settleAs?: StepStatus
  /**
   * Whether the record's gated counter or `on_error` policy has already been
   * applied. A terminal record with this unset is revisited until its action
   * lands, so document-order effects are not dropped under a pool.
   */
  settledActionApplied?: boolean
  /** The ordered effect a settled record still owes: a streak reset or a failure. */
  owedAction?: "reset" | "failure"
  /** The run status a park interrupted, restored when the last answer lands. */
  preParkStatus?: RunStatus
  /** The next dispatch uses the compacted brief after a context-limit rejection. */
  recoverFresh?: boolean
  /** The last reminder time for a parked step. */
  lastReminderAt?: number
  /** The branch a fold into the run repository pushed, and its retry marker. */
  runBranch?: string
  pushFailures?: number
  pushed?: boolean
  /** The outcome of the fold this step's settle ran, when it was a folding step. */
  foldStatus?: "clean" | "folded" | "failed"
  /** The bounded error class of a failed fold, safe to publish in status. */
  foldErrorClass?: FoldErrorClass
  /**
   * The conflict resolver dispatched for a genuine fold conflict on this step,
   * kept after it settles so the run log and status can name its outcome.
   */
  foldResolver?: FoldResolverRecord
  /**
   * True while the child's own shells or subagents were still running at its
   * last idle. The tick persists it so a restart keeps holding a child whose
   * background work outlives the in-process hook's record.
   */
  background?: boolean
  /**
   * True while a step waits to retry after its child was failed as a lost
   * return. A canonical return or a misnamed file-fallback return that lands in
   * that window belongs to the failed attempt, so the retry dispatch adopts it
   * instead of renaming it aside.
   */
  lostReturn?: boolean
  /**
   * The compact, capped activity summary read from the child's history at the
   * reconcile liveness read, cleared wherever an attempt starts so a retried
   * step never shows the previous attempt's activity.
   */
  activity?: ActivitySummary
  /**
   * The instant the one nudge for this dispatch was sent. Absent means no nudge
   * has gone out yet, so the next grace window sends one; present makes the
   * record fall through to the ordinary `return_missing` failure, and a fresh
   * dispatch clears it so each attempt gets exactly one nudge.
   */
  nudgedAt?: number
  /**
   * Whether this dispatch has already sent its one `bound_warning` nudge. Set
   * once the bound clock reaches `BOUND_WARN_FRACTION`, whether the warning
   * prompt resolves or throws, so the warning fires once per attempt; a fresh
   * dispatch clears it. It never gates the bound kill, which stays the only
   * terminal action.
   */
  boundWarned?: boolean
  /**
   * The figures of a bound-killed attempt, handed to the retry it was
   * checkpointed for. `dispatch` renders the prior-attempt block only when
   * `forAttempt` equals the attempt it is dispatching, so a later
   * re-dispatch never receives a stale checkpoint path.
   */
  priorAttempt?: PriorAttempt
  /** The persisted result of the latest command attempt, when this is a command step. */
  command?: CommandResult
  /**
   * Run-relative path of the immutable per-attempt payload file carrying the
   * full return `summary`, when that text exceeded the inline limit. The
   * serialized `summary` then holds at most a short preview; a read resolves the
   * full text from the payload file.
   */
  summaryPayload?: string
  /** Run-relative path of the immutable per-attempt payload file for `findings`. */
  findingsPayload?: string
}

/** The captured result of one command attempt, kept on its step record. */
export interface CommandResult {
  readonly shell: string
  /** The relative working directory the command ran in, `.` for the execution root. */
  readonly cwd: string
  readonly attempt: number
  readonly exitCode: number | null
  readonly signal: string | null
  readonly durationMs: number
  readonly stdoutPath: string
  readonly stderrPath: string
  readonly stdoutBytes: number
  readonly stderrBytes: number
  readonly stdoutTruncated: boolean
  readonly stderrTruncated: boolean
}

/** The outcome of a fold-conflict resolver child. */
export type FoldResolverStatus = "pending" | "resolved" | "failed"

/**
 * One dedicated child session dispatched to resolve a genuine cherry-pick
 * conflict in a fold target. The folding step holds its settlement pending
 * while `status` is `pending`, and the tick polls the child's mailbox each tick.
 */
export interface FoldResolverRecord {
  status: FoldResolverStatus
  /** The folding step's own id. */
  step: string
  lane: string
  /** The resolver child's synthetic step id and mailbox name. */
  resolverStep: string
  /** The fold target worktree the resolver runs in. */
  target: string
  /** The target branch checked out when the conflict was captured. */
  branch: string
  /** The selected lane commits, oldest-first, that the pick was applying. */
  commits: string[]
  /** The conflicting paths captured from the unmerged index. */
  paths: string[]
  /** The target HEAD before the pick started, restored on failure. */
  preHead: string
  /** The git conflict message that started the resolution. */
  error: string
  sessionID?: string
  dispatchedAt?: number
  /** The folding step's bound in milliseconds. */
  boundMs: number
  boundPausedMs?: number
  boundPausedAt?: number
  tokens?: number
  summary?: string
  /** Run-relative path of the immutable per-attempt payload carrying `summary`. */
  summaryPayload?: string
  /** Why the resolver ended: resolved, failed, unresolved, bound_overrun, stopped, dispatch_failed. */
  outcome?: string
  finishedAt?: number
}

/** One bound-killed attempt's measured figures and the checkpoint it left. */
export interface PriorAttempt {
  readonly verb: string
  readonly durationMs: number
  readonly tokens: number
  /**
   * Where `tokens` came from. `unreadable` means the session usage could not be
   * read, so the retry brief renders the count as unknown rather than as zero.
   */
  readonly tokenSource: "measured" | "self_report" | "unreadable"
  /** The checkpoint file the overrunning attempt wrote under `<runDir>/checkpoint/`. */
  readonly checkpointPath: string
  /** The attempt number that will receive this block: `record.attempts + 1` at the kill. */
  readonly forAttempt: number
}

/** One child session a stop or bound overrun left behind, with its step. */
export interface AbandonedSession {
  readonly sessionID: string
  readonly step: string
}

/**
 * A completion fold's run-branch push. A lane with no `commit`/`finish` step
 * folds only when it completes, so its push needs a retry entry of its own for
 * `pendingPushes` and `completeRun` to treat it like a settle-time fold's push.
 */
export interface LanePush {
  /** The lane key whose completion fold pushed the run branch. */
  readonly lane: string
  /** The run branch the completion fold pushed. */
  runBranch: string
  /** Failed attempts so far, capped at three like a step record's. */
  pushFailures?: number
  /** Set once the push lands. */
  pushed?: boolean
}

/**
 * One lane's bounded completion-fold failure record: the consecutive attempt
 * count, the next retry instant while retrying, the terminal marker once the
 * cap is reached, the bounded error class, and the lane's folding step when it
 * has one. Optional on `RunState`, so an older state loads unchanged.
 */
export interface LaneFold {
  /** The lane key whose completion fold failed. */
  readonly lane: string
  /** The lane's folding step instance id, when the lane has one. */
  readonly step?: string
  /** Consecutive failed completion-fold attempts. */
  failures: number
  /** Epoch milliseconds before which the lane fold is skipped. */
  retryAt?: number
  /** Set once the three-attempt cap is reached. */
  terminal?: boolean
  /** The bounded error class of the latest failure. */
  errorClass: FoldErrorClass
  /**
   * The conflict resolver dispatched for a completion-fold conflict. A lane
   * with no `commit`/`finish` step has no folding `StepRecord` to carry one, so
   * the lane's own fold entry carries it instead.
   */
  resolver?: FoldResolverRecord
  /** Set on a terminal completion-fold failure so the lane's status is visible. */
  foldStatus?: "failed"
  /** The bounded error class of the terminal completion-fold failure. */
  foldErrorClass?: FoldErrorClass
  /** The summary of the terminal completion-fold failure. */
  summary?: string
}

/** The whole `state.json` document. */
export interface RunState {
  version: number
  run: {
    id: string
    status: RunStatus
    stopReason?: string
    /**
     * The budget dimension that paused the run, kept beside `stopReason: "budget"`
     * so a later in-flight return resetting its counter cannot hide why it paused.
     * Absent on a run paused before the field existed.
     */
    stopDimension?: string
    startedAt: string
    childAgent: string
    repo: string
    specPath: string
    /**
     * The source hash of the spec this run last applied. A later tick reloads the
     * spec file when its hash differs, so an operator can edit a running macro.
     * Absent on a run created before the field existed, where the `sourceHash`
     * stored in `spec.json` supplies the baseline.
     */
    appliedSpecHash?: string
    workSet: WorkItem[]
    workSets: Record<string, WorkItem[]>
    /** The resolved value of every declared parameter, fixed at start. */
    paramValues?: ParamValues
    result?: string
    /**
     * Whether the run repository is a git repository, probed once at start or
     * on the first resume of a state that predates the field.
     */
    isGit?: boolean
    /**
     * Set when the stored frames predate `kind` and `id`, so no lane can be
     * derived; the run stays clamped to width 1 with no worktree.
     */
    lanesDisabled?: boolean
    /**
     * The instant of the previous tick. A wait first observed on a child
     * question opens its excluded interval here rather than at the observing
     * tick, so the stretch between the two ticks is not charged to the bound.
     * Absent reads as the dispatch instant.
     */
    lastTickAt?: number
    /**
     * True while a tick is executing, persisted at tick entry so a crash or a
     * hung tick leaves the marker set. The next tick's stall-gap diagnostic
     * reads it to report `in-flight`: a prior tick began and never recorded
     * completion.
     */
    tickInFlight?: boolean
    /**
     * The duration in milliseconds of the most recent completed tick, measured
     * from tick entry to its final write. The next tick's stall-gap diagnostic
     * reads it to tell a slow tick (`slow`) from a runtime that did not tick
     * during the gap (`suspended`). Absent on a run whose last tick predates the
     * field, which reads as at or below the stale window.
     */
    lastTickDurationMs?: number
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
  /**
   * The legacy position cursor. A document written before the derived position
   * still carries it; `migrateState` reads it once to backfill records and
   * drops it, so no reader or writer keeps a stored position.
   */
  cursor?: number
  /** Repeat rounds already decided, so a pooled tick never re-decides one. */
  decidedRounds?: string[]
  /**
   * The repeat keys whose `on_unmet: stop` policy stopped the run at its round
   * cap. A repeat that exited by meeting its `until` never records one, so a
   * reload can tell an exhaustion apart from a met exit and re-open the rounds a
   * widened `max_rounds` materializes. Optional, so no version bump is needed.
   */
  exhaustedRepeats?: string[]
  /** The instance whose terminal transition stopped the run, for resume. */
  stopAt?: string
  instances: StepInstance[]
  steps: Record<string, StepRecord>
  /** Completion-fold pushes of the run branch, keyed by lane key. */
  lanePushes?: Record<string, LanePush>
  /** Completion-fold failures, keyed by lane key. */
  laneFolds?: Record<string, LaneFold>
  /**
   * Ordinary lanes that have already logged `lane_dirty` for their current
   * dirty episode, keyed by lane key. The entry clears when the lane is clean
   * or removed, so a later dirty episode logs once again. Optional, so a state
   * written before the field existed loads unchanged.
   */
  laneDirtyLogged?: Record<string, boolean>
  /**
   * Retained top-level worktree blocks, keyed by worktree key, carrying the
   * worktree's path, branch, and retention reason. Optional, so a state written
   * before worktree blocks existed loads unchanged.
   */
  retainedWorktrees?: Record<string, RetainedWorktree>
  /** Answer ids already rejected, so a repeated tick logs each rejection once. */
  rejectedAnswers?: string[]
  /**
   * Session ids whose usage has already been counted, so a mailbox that is
   * counted once and later moved aside never contributes twice. A persisted
   * string list survives the `state.json` round-trip, unlike a `Set`.
   */
  countedSessions?: string[]
  /**
   * Each counted session's last-counted usage, so a still-active session's
   * later reading contributes only the increase above its persisted baseline.
   * Optional, so a `state.json` written before the field existed loads
   * unchanged and seeds a listed session's baseline from its first re-read.
   */
  countedTokens?: Record<string, number>
  /**
   * Counted session ids the per-tick sweep has observed settled, so a later
   * tick stops re-reading a session that can no longer accrue usage. Optional,
   * so a `state.json` written before the field existed loads unchanged and
   * observes its counted sessions once more.
   */
  settledCountedSessions?: string[]
  /**
   * The child sessions a stop or a bound overrun left behind, each with the step
   * it was dispatched for. Optional, so a `state.json` written before the field
   * loads unchanged. A `prompt` hook reads this set to re-interrupt a session the
   * host resumes after its run stopped; it is cleared only at the bound-overrun
   * retry site, where the session is archived before the retry dispatches.
   */
  abandonedSessions?: AbandonedSession[]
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

/** The immutable spec snapshot store beside the run, keyed by snapshot hash. */
export function specSnapshotDir(runDir: string): string {
  return join(runDir, "specs")
}

/**
 * The short snapshot key pinned on each instance. A 64-bit prefix of the spec
 * source hash keeps the per-instance pin compact while staying collision-safe
 * for the handful of specs one run expands against.
 */
export function specSnapshotKey(sourceHash: string): string {
  return sourceHash.slice(0, 16)
}

/** The path of one hash-keyed immutable spec snapshot. */
export function specSnapshotPath(runDir: string, hash: string): string {
  return join(specSnapshotDir(runDir), `${hash}.json`)
}

/**
 * Write an expanded spec snapshot once. The snapshot is immutable: a later
 * write for the same hash keeps the existing bytes.
 */
export function writeSpecSnapshot(
  runDir: string,
  hash: string,
  document: Record<string, unknown>,
): void {
  const path = specSnapshotPath(runDir, hash)
  if (existsSync(path)) return
  writeJsonAtomic(path, document)
}

/** The run-relative directory holding immutable per-attempt return payloads. */
export function payloadDir(runDir: string): string {
  return join(runDir, "payloads")
}

/**
 * The run-relative path of one immutable per-attempt return payload file. A
 * free-name collision suffix is placed before `.json` when `collision` is
 * greater than zero.
 */
export function payloadRelativePath(stepId: string, attempt: number, collision = 0): string {
  const suffix = collision > 0 ? `-${collision}` : ""
  return join("payloads", `${stepId}.attempt-${attempt}${suffix}.json`)
}

/** The characters after which summary/findings text moves to a payload file. */
export const INLINE_TEXT_LIMIT = 1024

/** The preview characters kept inline beside a payload reference. */
export const INLINE_PREVIEW_CHARS = 256

/** The number of Unicode code points in a string. */
export function textCharCount(text: string): number {
  return Array.from(text).length
}

/** Keep at most `max` Unicode code points, never splitting a character. */
export function previewText(text: string, max = INLINE_PREVIEW_CHARS): string {
  const chars = Array.from(text)
  return chars.length <= max ? text : chars.slice(0, max).join("")
}

export function logPath(runDir: string): string {
  return join(runDir, "log.jsonl")
}

export function controlPath(runDir: string): string {
  return join(runDir, "control")
}

/**
 * The canonical mailbox path for a step. With an attempt it is the active
 * attempt's file `mailbox/<step>.attempt-<n>.json`; omitting the attempt keeps
 * the attemptless form `mailbox/<step>.json`, used by fold-resolver mailboxes
 * and legacy files from earlier runs.
 */
export function mailboxPath(runDir: string, stepId: string, attempt?: number): string {
  const name = attempt === undefined ? `${stepId}.json` : `${stepId}.attempt-${attempt}.json`
  return join(runDir, "mailbox", name)
}

/** The pointer naming a step's currently dispatched attempt. */
export function mailboxCurrentPath(runDir: string, stepId: string): string {
  return join(runDir, "mailbox", `${stepId}.current.json`)
}

/** Write the current-attempt pointer for one dispatched step. */
export function writeMailboxCurrent(runDir: string, stepId: string, attempt: number): void {
  writeJsonAtomic(mailboxCurrentPath(runDir, stepId), {
    attempt,
    path: join("mailbox", `${stepId}.attempt-${attempt}.json`),
  })
}

/** Remove a step's current-attempt pointer when it has no active attempt. */
export function clearMailboxCurrent(runDir: string, stepId: string): void {
  const path = mailboxCurrentPath(runDir, stepId)
  if (!existsSync(path)) return
  try {
    unlinkSync(path)
  } catch {
    // A pointer already gone is already cleared.
  }
}

/**
 * The aside path for a file written by `attempt`. A session-scoped aside adds
 * the `session-<session>` infix so a canonical and a session file moved in one
 * call never collide, and the `aside-` prefix keeps neither on an active
 * canonical path.
 */
export function mailboxAsidePath(
  runDir: string,
  stepId: string,
  attempt: number,
  sessionID?: string,
): string {
  const session = sessionID === undefined ? "" : `.session-${sessionID}`
  return join(runDir, "mailbox", `${stepId}.aside-attempt-${attempt}${session}.json`)
}

/**
 * The attemptless aside path for a stale fold-resolver mailbox. The resolver's
 * synthetic `${stepId}.fold-resolver` id has no attempt counter, so its aside
 * drops the suffix and carries the base step id.
 */
export function mailboxResolverAsidePath(runDir: string, resolverStep: string): string {
  const base = resolverStep.endsWith(".fold-resolver")
    ? resolverStep.slice(0, -".fold-resolver".length)
    : resolverStep
  return join(runDir, "mailbox", `${base}.aside-fold-resolver.json`)
}

/**
 * The session-scoped file-fallback path a child's brief names. With an attempt
 * it is attempt-scoped (`mailbox/<step>.attempt-<n>.session-<session>.json`);
 * omitting it keeps the legacy `mailbox/<step>.session-<session>.json` form.
 * The `session-` infix keeps a stale attempt's write outside the canonical path
 * and ignored by the read-side session check instead of being adopted.
 */
export function sessionMailboxPath(
  runDir: string,
  stepId: string,
  sessionID: string,
  attempt?: number,
): string {
  const middle = attempt === undefined ? "" : `.attempt-${attempt}`
  return join(runDir, "mailbox", `${stepId}${middle}.session-${sessionID}.json`)
}

export function checkpointPath(runDir: string, stepId: string): string {
  return join(runDir, "checkpoint", `${stepId}.json`)
}

/** The directory holding one command step's markers and captured output. */
export function commandDirPath(runDir: string, stepId: string): string {
  return join(runDir, "command", stepId)
}

export function commandMarkerPath(runDir: string, stepId: string, attempt: number): string {
  return join(commandDirPath(runDir, stepId), `attempt-${attempt}.marker.json`)
}

export function commandOutputPath(
  runDir: string,
  stepId: string,
  attempt: number,
  stream: "stdout" | "stderr",
): string {
  return join(commandDirPath(runDir, stepId), `attempt-${attempt}.${stream}`)
}

/** The statuses that mean an instance will never run again. */
const TERMINAL_STATUSES: ReadonlySet<StepStatus> = new Set([
  "done",
  "failed",
  "skipped",
  "abandoned",
])

/** Whether a record status is terminal, so the instance never runs again. */
export function isTerminalStatus(status: StepStatus): boolean {
  return TERMINAL_STATUSES.has(status)
}

/**
 * Whether a run is still active, the one definition every site uses. A running,
 * paused, or awaiting-operator run is active. A stopped run is not: the stop
 * tick settles every dispatched record by adopting its written return or
 * abandoning it, and a stopped run's pending records never reach a terminal set
 * on their own, so keeping it active would tick it forever. Resume takes
 * ownership again through the service, which writes the resume control and
 * ticks the run explicitly.
 */
export function isActiveRun(state: RunState): boolean {
  return (
    state.run.status === "running" ||
    state.run.status === "paused" ||
    state.run.status === "awaiting_operator"
  )
}

/**
 * The run's position, derived rather than stored: the lowest instance index
 * whose record is not terminal, or `instances.length` when every record is. A
 * missing record reads as `pending`, because a v1 document may not have
 * backfilled every instance.
 */
export function positionOf(state: RunState): number {
  for (let index = 0; index < state.instances.length; index += 1) {
    const record = state.steps[state.instances[index].id]
    if (record === undefined || !TERMINAL_STATUSES.has(record.status)) return index
  }
  return state.instances.length
}

/** Whether a `do` placeholder has begun an iteration, the liveness `tick.ts` reads. */
function hasLiveIteration(state: RunState, placeholderId: string): boolean {
  const loop = state.doLoops?.[placeholderId]
  return loop !== undefined && loop.iterations > 0
}

/** The lowest-index non-terminal instance one `do` placeholder's iterations spliced. */
function lowestNonTerminalIteration(state: RunState, placeholderId: string): number {
  for (let index = 0; index < state.instances.length; index += 1) {
    const instance = state.instances[index]
    if (instance.doIteration?.placeholderId !== placeholderId) continue
    const record = state.steps[instance.id]
    if (record === undefined || !TERMINAL_STATUSES.has(record.status)) return index
  }
  return -1
}

/** The contiguous instance range one loop iteration or round occupies. */
export interface LoopRange {
  /** Zero-based index of the range's first instance in `state.instances`. */
  readonly start: number
  /** The range's instance count. */
  readonly size: number
}

/** The instance index and loop position a display should name. */
export interface DisplayPosition {
  readonly index: number
  /**
   * The innermost enclosing loop index of the displayed instance: the `do`
   * iteration or the `repeat` round, so the label reads `iteration K · step
   * N/M` over `loopRange`. Absent outside a loop.
   */
  readonly loopIteration?: number
  /**
   * The instance range of the loop the label names, present exactly when
   * `loopIteration` is present so `N/M` is the position within that iteration
   * or round rather than over the growing flat total.
   */
  readonly loopRange?: LoopRange
}

/** The repeat frames an instance sits inside, outermost first. */
function repeatFramesOfInstance(instance: StepInstance): readonly EnclosingRepeat[] {
  if (instance.enclosing !== undefined && instance.enclosing.length > 0) return instance.enclosing
  if (instance.repeat === null) return []
  return [
    {
      repeat: instance.repeat,
      roundStartIndex: instance.roundStartIndex,
      roundEndIndex: instance.roundEndIndex,
      repeatEndIndex: instance.repeatEndIndex,
    },
  ]
}

/** The instance range of the `do` iteration a marker names, or null. */
function doIterationRangeOf(state: RunState, marker: DoIteration): LoopRange | null {
  const byId = new Map(state.instances.map((instance) => [instance.id, instance]))
  const belongs = (candidate: StepInstance): boolean => {
    const seen = new Set<string>()
    let current: StepInstance | undefined = candidate
    while (current !== undefined) {
      const spliced = current.doIteration
      if (
        spliced !== undefined &&
        spliced.placeholderId === marker.placeholderId &&
        spliced.iteration === marker.iteration
      ) {
        return true
      }
      const parentId = spliced?.placeholderId
      if (parentId === undefined || seen.has(parentId)) return false
      seen.add(parentId)
      current = byId.get(parentId)
    }
    return false
  }
  let start = -1
  let size = 0
  state.instances.forEach((candidate, index) => {
    if (!belongs(candidate)) return
    if (start < 0) start = index
    size += 1
  })
  return start < 0 ? null : { start, size }
}

/** The instance range of one repeat round, counted across nested blocks. */
function repeatRoundRangeOf(
  state: RunState,
  repeat: RepeatFrameInfo,
  round: number,
): LoopRange | null {
  let start = -1
  let size = 0
  state.instances.forEach((candidate, index) => {
    const inside = repeatFramesOfInstance(candidate).some(
      (frame) => frame.repeat.key === repeat.key && frame.repeat.round === round,
    )
    if (!inside) return
    if (start < 0) start = index
    size += 1
  })
  return start < 0 ? null : { start, size }
}

/** The loop label and its instance range for the displayed instance. */
function loopLabelOf(
  state: RunState,
  instance: StepInstance,
): { loopIteration: number; loopRange: LoopRange } | null {
  let kind: "do" | "repeat" | null = null
  let parsed = 0
  for (const frame of instance.frames) {
    const doMatch = /^w(\d+)$/.exec(frame)
    if (doMatch !== null) {
      kind = "do"
      parsed = Number(doMatch[1])
      continue
    }
    const repeatMatch = /^r(\d+)$/.exec(frame)
    if (repeatMatch !== null) {
      kind = "repeat"
      parsed = Number(repeatMatch[1])
    }
  }
  if (kind === "do") {
    const iteration = instance.doIteration?.iteration ?? parsed
    const marker = instance.doIteration
    const range = marker !== undefined ? doIterationRangeOf(state, marker) : null
    return range !== null ? { loopIteration: iteration, loopRange: range } : null
  }
  if (kind === "repeat") {
    const innermost = repeatFramesOfInstance(instance).at(-1)
    const repeat = instance.repeat ?? innermost?.repeat
    if (repeat === undefined) return null
    const round = repeat.round
    const range = repeatRoundRangeOf(state, repeat, round)
    return range !== null ? { loopIteration: round, loopRange: range } : null
  }
  return null
}

/**
 * The display position: the flat `positionOf` index, walked into a live `do`
 * iteration so the position names the step actually executing rather than the
 * pending placeholder, which stays non-terminal for the whole loop. A live
 * iteration is the reading `tick.ts` uses, `state.doLoops[placeholderId]` with
 * `iterations > 0`; the walk recurses past a nested `do` placeholder to the
 * innermost executing step, and a `foreach … parallel N` body reports its
 * lowest-index non-terminal instance, the same convention `positionOf` uses.
 * The displayed instance's later loop frame decides whether the label names a
 * `do` iteration or a `repeat` round (so a repeat nested inside a `do` labels
 * its round and a `do` nested inside a repeat labels its iteration), and the
 * walk publishes that index as `loopIteration` beside the range's instance
 * bounds as `loopRange` so the label reads `iteration K · step N/M` over the
 * range rather than over the growing flat total. `positionOf` itself still
 * drives scheduling; this is display only.
 */
export function displayStepOf(state: RunState): DisplayPosition {
  let index = positionOf(state)
  const visited = new Set<number>()
  while (index < state.instances.length && !visited.has(index)) {
    visited.add(index)
    const instance = state.instances[index]
    if (instance.verb !== "do" || !hasLiveIteration(state, instance.id)) break
    const inner = lowestNonTerminalIteration(state, instance.id)
    if (inner === -1) break
    index = inner
  }
  const displayed = state.instances[index]
  if (displayed === undefined) return { index }
  const label = loopLabelOf(state, displayed)
  return label !== null ? { index, loopIteration: label.loopIteration, loopRange: label.loopRange } : { index }
}

/** The display index alone, for a caller that needs no iteration label. */
export function displayPositionOf(state: RunState): number {
  return displayStepOf(state).index
}

/**
 * Bring a stored document up to `STATE_VERSION` in memory. Version 2 is the
 * first version that carries `do` loops, so a v1 document loads with no loop
 * records and no iteration frames; every version fills a missing
 * `run.paramValues` with an empty map, so a run created before parameters
 * existed resumes with none instead of an undefined map. The tick persists the
 * upgraded document on its next write. A document written before the token
 * total existed loads with `spentTokens: 0`, so an old run keeps reading.
 *
 * The derived position adds one slot to this reader: a document that still
 * carries a legacy `cursor` gets a record for every instance, so `reconcile`
 * and `completeRun` see the whole set. An instance below the cursor with no
 * record was passed by a jump, so it backfills `skipped`; the instance at the
 * cursor and above backfills `pending`. The legacy key is dropped, so the next
 * write carries no stored position.
 */
/** Find one node by id in a spec snapshot body, or null. */
function findSnapshotNode(node: unknown, nodeId: string): Record<string, unknown> | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findSnapshotNode(child, nodeId)
      if (found !== null) return found
    }
    return null
  }
  if (typeof node !== "object" || node === null) return null
  const record = node as { id?: unknown; body?: unknown }
  if (record.id === nodeId) return record as Record<string, unknown>
  if (Array.isArray(record.body)) return findSnapshotNode(record.body, nodeId)
  return null
}

/** The instance fields a pinned snapshot node supplies on read. */
interface SnapshotInstanceFields {
  readonly verb: StepInstance["verb"]
  readonly skill: string | null
  readonly args: readonly string[]
  readonly onError: string
  readonly boundMs: number
}

const DEFAULT_INSTANCE_BOUND_MS = 30 * 60 * 1000

function snapshotFieldsFor(snapshot: SpecDocument, nodeId: string): SnapshotInstanceFields | null {
  const node = findSnapshotNode(snapshot.body, nodeId)
  if (node === null) return null
  const kind = node.kind
  const boundMs =
    typeof node.bound === "string"
      ? (parseDuration(node.bound) ?? DEFAULT_INSTANCE_BOUND_MS)
      : DEFAULT_INSTANCE_BOUND_MS
  if (kind === "step") {
    if (typeof node.verb !== "string") return null
    const args = Array.isArray(node.args)
      ? node.args.filter((arg): arg is string => typeof arg === "string")
      : []
    return {
      verb: node.verb as StepInstance["verb"],
      skill: typeof node.skill === "string" ? node.skill : null,
      args,
      onError: typeof node.on_error === "string" ? node.on_error : "stop",
      boundMs,
    }
  }
  if (kind === "command" || kind === "ask" || kind === "checkpoint" || kind === "do") {
    return {
      verb: kind,
      skill: null,
      args: [],
      onError: typeof node.on_error === "string" ? node.on_error : "stop",
      boundMs,
    }
  }
  return null
}

/** Derive an instance id from its node and frames, matching `expand`. */
function instanceIdOf(nodeId: string, frames: readonly string[]): string {
  return frames.length > 0 ? `${nodeId}@${frames.join(".")}` : nodeId
}

/** Compact one WorkItem for persistence: a path equal to id becomes a sentinel. */
function compactWorkItem(item: WorkItem): Record<string, unknown> {
  const out: Record<string, unknown> = { ...item }
  if (out.path === out.id) out.path = null
  if (out.meta !== undefined && Object.keys(out.meta as object).length === 0) delete out.meta
  return out
}

/** Restore a WorkItem from its compact persisted form. */
function hydrateWorkItem(raw: WorkItem | (Omit<WorkItem, "path"> & { path?: string | null })): WorkItem {
  if (raw.path === null) return { ...raw, path: raw.id }
  return raw as WorkItem
}

/** The innermost non-worktree foreach/do frame that binds an item. */
function innermostItemFrame(
  frames: readonly ForeachFrame[] | undefined,
): ForeachFrame | undefined {
  if (frames === undefined) return undefined
  for (let index = frames.length - 1; index >= 0; index -= 1) {
    const frame = frames[index]
    if (frame.kind !== "worktree" && frame.item !== undefined) return frame
  }
  return undefined
}

/** The innermost non-worktree foreach/do frame carrying a variable binding. */
function innermostBindingFrame(
  frames: readonly ForeachFrame[] | undefined,
): ForeachFrame | undefined {
  if (frames === undefined) return undefined
  for (let index = frames.length - 1; index >= 0; index -= 1) {
    const frame = frames[index]
    if (frame.kind !== "worktree") return frame
  }
  return undefined
}

function sameJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right)
}

type SnapshotCache = Map<string, SpecDocument | null>

function loadSnapshot(runDir: string, hash: string, cache: SnapshotCache): SpecDocument | null {
  if (cache.has(hash)) return cache.get(hash) ?? null
  const snapshot = readJson<SpecDocument>(specSnapshotPath(runDir, hash))
  cache.set(hash, snapshot)
  return snapshot
}

/** Resolve one payload field from a run-relative payload file, or null. */
function readPayloadField(runDir: string, relativePath: string, field: string): string | null {
  const value = readJson<Record<string, unknown>>(resolve(runDir, relativePath))
  if (typeof value !== "object" || value === null) return null
  const text = value[field]
  return typeof text === "string" ? text : null
}

/** Restore a resolver's full summary from its payload file when referenced. */
function hydrateResolver(runDir: string, resolver: FoldResolverRecord): FoldResolverRecord {
  if (resolver.summaryPayload === undefined) return resolver
  const full = readPayloadField(runDir, resolver.summaryPayload, "summary")
  return full === null ? resolver : { ...resolver, summary: full }
}

/** Restore a record's full summary/findings from its payload files when referenced. */
function hydrateRecord(runDir: string, record: StepRecord): StepRecord {
  let next = record
  if (next.attempts > 0) {
    const attemptPath = mailboxPath(runDir, next.id, next.attempts)
    if (next.returnPath !== attemptPath) next = { ...next, returnPath: attemptPath }
  }
  if (next.summaryPayload !== undefined) {
    const full = readPayloadField(runDir, next.summaryPayload, "summary")
    if (full !== null) next = { ...next, summary: full }
  }
  if (next.findingsPayload !== undefined) {
    const full = readPayloadField(runDir, next.findingsPayload, "findings")
    if (full !== null) next = { ...next, findings: full }
  }
  if (next.foldResolver !== undefined) {
    const hydrated = hydrateResolver(runDir, next.foldResolver)
    if (hydrated !== next.foldResolver) next = { ...next, foldResolver: hydrated }
  }
  return next
}

/** Restore the in-memory defaults a compact serialized instance omitted. */
function hydrateInstance(
  raw: StepInstance,
  runDir: string,
  cache: SnapshotCache,
  blockSets: readonly (readonly InstanceBlock[])[] | undefined,
): StepInstance {
  const record = raw as unknown as Record<string, unknown>
  const id = typeof record.id === "string" ? record.id : ""
  const at = id.indexOf("@")
  const derivedNodeId = at >= 0 ? id.slice(0, at) : id
  const derivedFrames = at >= 0 ? id.slice(at + 1).split(".") : []
  const nodeId = typeof record.nodeId === "string" ? record.nodeId : derivedNodeId
  let frames: readonly string[]
  if (Array.isArray(record.frames)) frames = record.frames as string[]
  else if (id === instanceIdOf(nodeId, derivedFrames)) frames = derivedFrames
  else frames = []
  const rawForeachVar = record.foreachVar as string | null | undefined
  const rawWorkItem = record.workItem as WorkItem | null | undefined
  const rawForeachNodeId = record.foreachNodeId as string | null | undefined
  const rawForeachs = record.foreachs as ForeachFrame[] | undefined
  const legacy = rawForeachs === undefined && rawForeachVar != null && rawWorkItem != null
  const foreachs: ForeachFrame[] =
    rawForeachs !== undefined
      ? rawForeachs.map((frame) =>
          frame.item === undefined ? frame : { ...frame, item: hydrateWorkItem(frame.item) },
        )
      : legacy
        ? [
            {
              id: rawForeachNodeId ?? "",
              kind: "foreach" as const,
              varName: rawForeachVar as string,
              item: hydrateWorkItem(rawWorkItem as WorkItem),
            },
          ]
        : []
  const bindingFrame = innermostBindingFrame(foreachs)
  const itemFrame = innermostItemFrame(foreachs)
  const workItem =
    rawWorkItem !== undefined
      ? rawWorkItem === null
        ? null
        : hydrateWorkItem(rawWorkItem)
      : (itemFrame?.item ?? null)
  const foreachVar =
    rawForeachVar !== undefined ? rawForeachVar : (bindingFrame?.varName ?? null)
  const foreachNodeId =
    rawForeachNodeId !== undefined ? rawForeachNodeId : (bindingFrame?.id ?? null)
  let snapshotFields: SnapshotInstanceFields | null = null
  let doFrame = record.do as (Omit<DoFrame, "body"> & { body?: readonly MacroNode[] }) | undefined
  if (typeof record.argsSpecHash === "string") {
    const snapshot = loadSnapshot(runDir, record.argsSpecHash, cache)
    if (snapshot !== null) {
      snapshotFields = snapshotFieldsFor(snapshot, nodeId)
      if (doFrame !== undefined && doFrame.body === undefined) {
        const body = findSnapshotNode(snapshot.body, nodeId)?.body
        doFrame = { ...doFrame, body: Array.isArray(body) ? (body as MacroNode[]) : [] }
      }
    }
  }
  const blocks =
    Array.isArray(record.blocks)
      ? (record.blocks as InstanceBlock[])
      : typeof record.blocksRef === "number" && blockSets !== undefined
        ? (blockSets[record.blocksRef] ?? [])
        : []
  const base: Record<string, unknown> = { ...record }
  delete base.blocksRef
  return {
    ...(base as unknown as StepInstance),
    id,
    nodeId,
    verb: snapshotFields?.verb ?? (record.verb as StepInstance["verb"]),
    skill: snapshotFields?.skill ?? (record.skill as string | null | undefined) ?? null,
    args: snapshotFields?.args ?? ((record.args as readonly string[] | undefined) ?? []),
    onError:
      snapshotFields?.onError ?? (typeof record.onError === "string" ? record.onError : "stop"),
    boundMs:
      typeof record.boundMs === "number"
        ? record.boundMs
        : (snapshotFields?.boundMs ?? DEFAULT_INSTANCE_BOUND_MS),
    frames,
    lane: typeof record.lane === "string" ? record.lane : "",
    blocks,
    workItem,
    foreachVar,
    foreachNodeId,
    foreachs,
    repeat: (record.repeat as RepeatFrameInfo | null | undefined) ?? null,
    roundStartIndex: (record.roundStartIndex as number | undefined) ?? -1,
    roundEndIndex: (record.roundEndIndex as number | undefined) ?? -1,
    repeatEndIndex: (record.repeatEndIndex as number | undefined) ?? -1,
    enclosing: (record.enclosing as readonly EnclosingRepeat[] | undefined) ?? [],
    ...(doFrame !== undefined ? { do: { ...doFrame, body: doFrame.body ?? [] } } : {}),
  }
}

/** Whether a pending record is the default fresh record, omitted when written. */
function isEmptyPendingRecord(record: StepRecord, runDir: string): boolean {
  if (record.status !== "pending" || record.attempts !== 0 || record.retries !== 0) return false
  if (record.returnPath !== mailboxPath(runDir, record.id)) return false
  for (const [key, value] of Object.entries(record)) {
    if (value === undefined) continue
    if (key === "id" || key === "status" || key === "attempts" || key === "retries" || key === "returnPath") {
      continue
    }
    return false
  }
  return true
}

/** The compact persisted form of one instance: default-valued fields omitted. */
function compactInstance(
  instance: StepInstance,
  blockRefs: Map<string, number>,
  blockSets: unknown[][],
  runDir: string,
  snapshotCache: SnapshotCache,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...instance }
  const derivedId = instanceIdOf(instance.nodeId, instance.frames)
  if (out.id === derivedId) {
    delete out.nodeId
    delete out.frames
  } else if (Array.isArray(out.frames) && out.frames.length === 0) {
    delete out.frames
  }
  if (instance.argsSpecHash !== undefined) {
    // The pinned snapshot supplies the node's verb, skill, args, and policy on
    // read, so none of them is copied per planned instance. `boundMs` stays
    // explicit because a bounds-only hot swap can override it on a carried
    // iteration whose pin still names the older snapshot.
    delete out.args
    delete out.verb
    delete out.skill
    delete out.onError
  } else {
    if (out.skill === null) delete out.skill
    if (Array.isArray(out.args) && out.args.length === 0) delete out.args
  }
  if (Array.isArray(out.blocks) && out.blocks.length > 0) {
    const key = JSON.stringify(instance.blocks)
    let index = blockRefs.get(key)
    if (index === undefined) {
      index = blockSets.length
      blockSets.push(instance.blocks as unknown[])
      blockRefs.set(key, index)
    }
    delete out.blocks
    out.blocksRef = index
  } else {
    delete out.blocks
  }
  if (Array.isArray(out.foreachs) && out.foreachs.length > 0) {
    out.foreachs = (instance.foreachs ?? []).map((frame) =>
      frame.item === undefined ? frame : { ...frame, item: compactWorkItem(frame.item) },
    )
  } else {
    delete out.foreachs
  }
  if (Array.isArray(out.enclosing) && out.enclosing.length === 0) delete out.enclosing
  const bindingFrame = innermostBindingFrame(instance.foreachs)
  const itemFrame = innermostItemFrame(instance.foreachs)
  if (instance.workItem === null) {
    if (itemFrame !== undefined) out.workItem = null
    else delete out.workItem
  } else if (itemFrame !== undefined && sameJson(itemFrame.item, instance.workItem)) delete out.workItem
  else out.workItem = compactWorkItem(instance.workItem)
  if (instance.foreachVar === null) {
    if (bindingFrame !== undefined) out.foreachVar = null
    else delete out.foreachVar
  } else if (instance.foreachVar === (bindingFrame?.varName ?? null)) delete out.foreachVar
  if (instance.foreachNodeId === null || instance.foreachNodeId === undefined) {
    if (bindingFrame !== undefined) out.foreachNodeId = null
    else delete out.foreachNodeId
  } else if (instance.foreachNodeId === (bindingFrame?.id ?? null)) {
    delete out.foreachNodeId
  }
  if (out.repeat === null) delete out.repeat
  if (out.roundStartIndex === -1) delete out.roundStartIndex
  if (out.roundEndIndex === -1) delete out.roundEndIndex
  if (out.repeatEndIndex === -1) delete out.repeatEndIndex
  if (instance.do !== undefined && instance.argsSpecHash !== undefined) {
    // The `do` body is spec text shared by every planned placeholder; the pinned
    // snapshot carries it once, so omit it per instance and hydrate on read.
    // A hot-swap can carry a new body on a frozen placeholder whose pin still
    // names the older snapshot, so keep the body inline whenever it differs.
    const snapshot = loadSnapshot(runDir, instance.argsSpecHash, snapshotCache)
    const snapshotBody =
      snapshot === null ? undefined : findSnapshotNode(snapshot.body, instance.nodeId)?.body
    if (Array.isArray(snapshotBody) && sameJson(snapshotBody, instance.do.body)) {
      const frame: Record<string, unknown> = { ...instance.do }
      delete frame.body
      out.do = frame
    }
  }
  return out
}

/** Replace referenced long text with its short inline preview in a resolver. */
function compactResolver(resolver: FoldResolverRecord): FoldResolverRecord {
  if (resolver.summaryPayload === undefined || typeof resolver.summary !== "string") return resolver
  return { ...resolver, summary: previewText(resolver.summary) }
}

/** The compact persisted form of one step record. */
function compactRecord(record: StepRecord): StepRecord {
  let next: StepRecord = record
  if (next.summaryPayload !== undefined && typeof next.summary === "string") {
    next = { ...next, summary: previewText(next.summary) }
  }
  if (next.findingsPayload !== undefined && typeof next.findings === "string") {
    next = { ...next, findings: previewText(next.findings) }
  }
  if (next.foldResolver !== undefined) {
    const compact = compactResolver(next.foldResolver)
    if (compact !== next.foldResolver) next = { ...next, foldResolver: compact }
  }
  return next
}

/** Compact the run work set and per-foreach work sets, sharing repeated items. */
function compactRunWorkSets(run: RunState["run"]): RunState["run"] {
  const workSetCompact = run.workSet.map(compactWorkItem)
  const indexByKey = new Map<string, number>()
  run.workSet.forEach((item, index) => {
    const key = JSON.stringify(item)
    if (!indexByKey.has(key)) indexByKey.set(key, index)
  })
  const workSets: Record<string, unknown> = {}
  for (const [id, items] of Object.entries(run.workSets)) {
    const indices = items.map((item) => indexByKey.get(JSON.stringify(item)))
    if (indices.every((index) => index !== undefined)) workSets[id] = indices
    else workSets[id] = items.map(compactWorkItem)
  }
  return {
    ...run,
    workSet: workSetCompact as unknown as WorkItem[],
    workSets: workSets as unknown as RunState["run"]["workSets"],
  }
}

/** The compact persisted document written to `state.json`. */
function compactState(runDir: string, state: RunState): Record<string, unknown> {
  const steps: Record<string, StepRecord> = {}
  for (const [id, record] of Object.entries(state.steps)) {
    if (isEmptyPendingRecord(record, runDir)) continue
    steps[id] = compactRecord(record)
  }
  let laneFolds = state.laneFolds
  if (laneFolds !== undefined) {
    const compacted: Record<string, LaneFold> = {}
    for (const [key, fold] of Object.entries(laneFolds)) {
      const resolver = fold.resolver
      if (resolver === undefined) {
        compacted[key] = fold
        continue
      }
      const compact = compactResolver(resolver)
      compacted[key] = compact === resolver ? fold : { ...fold, resolver: compact }
    }
    laneFolds = compacted
  }
  const blockRefs = new Map<string, number>()
  const blockSets: unknown[][] = []
  const snapshotCache: SnapshotCache = new Map()
  const instances = state.instances.map((instance) =>
    compactInstance(instance, blockRefs, blockSets, runDir, snapshotCache),
  )
  return {
    ...state,
    run: compactRunWorkSets(state.run),
    ...(laneFolds !== undefined ? { laneFolds } : {}),
    ...(blockSets.length > 0 ? { blockSets } : {}),
    instances,
    steps,
  }
}

function migrateState(state: RunState, runDir: string): RunState {
  const cache: SnapshotCache = new Map()
  const rawState = state as RunState & { blockSets?: InstanceBlock[][] }
  const blockSets = rawState.blockSets
  // A frame written before `kind` and `id` carried only `foreachVar`/`workItem`,
  // so no lane can be derived from it. Record the fact so eligibility clamps the
  // run to width 1 instead of colliding two lanes on one path.
  const legacyFrames = state.instances.some((instance) =>
    (instance.foreachs ?? []).some(
      (frame) =>
        frame.id === undefined ||
        frame.id === "" ||
        (frame.kind !== "foreach" && frame.kind !== "do" && frame.kind !== "worktree"),
    ),
  )
  const workSet = (state.run.workSet ?? []).map((item) =>
    hydrateWorkItem(item as Parameters<typeof hydrateWorkItem>[0]),
  )
  const workSets: Record<string, WorkItem[]> = {}
  for (const [id, items] of Object.entries(state.run.workSets ?? {})) {
    const rawItems = items as unknown[]
    if (rawItems.every((entry) => typeof entry === "number")) {
      workSets[id] = (rawItems as number[]).map((index) => workSet[index]).filter((item): item is WorkItem => item !== undefined)
    } else {
      workSets[id] = (items as unknown[]).map((item) =>
        hydrateWorkItem(item as Parameters<typeof hydrateWorkItem>[0]),
      )
    }
  }
  const run = {
    ...state.run,
    workSet,
    workSets,
    paramValues: state.run.paramValues ?? {},
    ...(legacyFrames ? { lanesDisabled: true } : {}),
  }
  // A document written before `foreachs` existed records only the innermost
  // binding, so rebuild the frame list from `foreachVar` and `workItem` and
  // `resolveArgs` resolves the variable instead of refusing it as undeclared.
  const instances = state.instances.map((instance) =>
    hydrateInstance(instance, runDir, cache, blockSets),
  )
  const legacyCursor = state.cursor
  const steps: Record<string, StepRecord> = {}
  for (const [id, record] of Object.entries(state.steps)) {
    steps[id] = hydrateRecord(runDir, record)
  }
  if (state.laneFolds !== undefined) {
    const laneFolds: Record<string, LaneFold> = {}
    for (const [key, fold] of Object.entries(state.laneFolds)) {
      laneFolds[key] =
        fold.resolver === undefined
          ? fold
          : { ...fold, resolver: hydrateResolver(runDir, fold.resolver) }
    }
    state = { ...state, laneFolds }
  }
  instances.forEach((instance, index) => {
    if (steps[instance.id] !== undefined) return
    const record = newStepRecord(runDir, instance.id)
    if (legacyCursor !== undefined && index < legacyCursor) record.status = "skipped"
    steps[instance.id] = record
  })
  const upgraded: RunState = {
    ...state,
    version: STATE_VERSION,
    run,
    instances,
    steps,
    spentTokens: state.spentTokens ?? 0,
    doLoops: state.doLoops ?? {},
    decidedRounds: state.decidedRounds ?? [],
  }
  delete upgraded.cursor
  delete (upgraded as RunState & { blockSets?: unknown }).blockSets
  return upgraded
}

/** Read the run state, or null when there is none. */
export function readState(runDir: string): RunState | null {
  const state = readJson<RunState>(statePath(runDir))
  return state === null ? null : migrateState(state, runDir)
}

/**
 * Write the run state atomically in its compact form, then keep each step's
 * current-attempt pointer in step with it: a dispatched child step names its
 * active attempt, and every other status removes the pointer.
 */
export function writeState(runDir: string, state: RunState): void {
  writeJsonAtomicCompact(statePath(runDir), compactState(runDir, state))
  const commandSteps = new Set(
    (state.instances ?? []).filter((instance) => instance.verb === "command").map((instance) => instance.id),
  )
  for (const record of Object.values(state.steps)) {
    if (record.status === "dispatched" && record.attempts > 0 && !commandSteps.has(record.id)) {
      writeMailboxCurrent(runDir, record.id, record.attempts)
    } else {
      clearMailboxCurrent(runDir, record.id)
    }
  }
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

/**
 * Add one attempt's tokens to the budget window and the monotonic run total,
 * counting each session once. A session's first reading is counted whole and
 * recorded as its baseline in `countedTokens`. A later measured reading of an
 * already-counted session adds only the increase above that baseline and raises
 * it only when the reading exceeds it, so post-return usage lands once and a
 * lower reading neither subtracts nor lowers the baseline. A self-reported
 * reading of an already-counted session adds nothing, so a late mailbox never
 * inflates a measured session. A listed session with no persisted baseline (an
 * older `state.json`) seeds its baseline from its first measured reading and
 * adds nothing on that sweep.
 */
export function countSessionTokens(
  state: RunState,
  sessionID: string | undefined,
  tokens: number,
  source: "measured" | "self_report" = "measured",
): void {
  if (sessionID !== undefined) {
    state.countedSessions ??= []
    state.countedTokens ??= {}
    if (!state.countedSessions.includes(sessionID)) {
      state.countedSessions.push(sessionID)
      state.countedTokens[sessionID] = tokens
      state.spentTokens += tokens
      state.consumed = countTokens(state.consumed, tokens)
      return
    }
    const baseline = state.countedTokens[sessionID]
    if (baseline === undefined) {
      if (source === "measured") state.countedTokens[sessionID] = tokens
      return
    }
    if (source === "measured" && tokens > baseline) {
      const delta = tokens - baseline
      state.countedTokens[sessionID] = tokens
      state.spentTokens += delta
      state.consumed = countTokens(state.consumed, delta)
    }
    return
  }
  state.spentTokens += tokens
  state.consumed = countTokens(state.consumed, tokens)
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
 * Clear a stopped record back to pending with its retry state reset, so a
 * resume re-dispatches it as a fresh attempt. Shared by the resume control path
 * and the answered-parked resume path so the two cannot drift.
 */
export function resetStoppedRecord(record: StepRecord): void {
  record.status = "pending"
  record.retries = 0
  record.backoffUntil = undefined
  record.dispatchedAt = undefined
  record.summary = undefined
  record.summaryPayload = undefined
  record.findingsPayload = undefined
  record.classifierInput = undefined
  record.returnStatus = undefined
  record.command = undefined
  record.settledActionApplied = false
  record.settleAs = undefined
  record.owedAction = undefined
  record.foldStatus = undefined
  record.foldErrorClass = undefined
  record.foldResolver = undefined
  record.activity = undefined
}

/**
 * The milliseconds a step has spent in flight, excluding every stretch its
 * bound clock was paused: operator pauses, an awaiting-operator run, a child
 * waiting on a question, and a stretch in which the runtime itself did not tick
 * for longer than the registry's stale window. An absent record, an undispatched
 * record, and a record with no excluded time all read as the plain
 * dispatch-to-`now` age, so a record written before the pause fields existed
 * keeps its old bound.
 *
 * A pending retry `StepRecord` keeps its previous attempt's `dispatchedAt` for
 * the supervise-only spawn gate, so that stale instant is excluded here: while
 * the retry waits to be re-dispatched its bound reads zero, and once it
 * re-dispatches the fresh `dispatchedAt` measures from the next dispatch. A
 * pending `FoldResolverRecord` is not a retry and keeps its current clock.
 */
export function boundElapsedMs(
  record: StepRecord | FoldResolverRecord | undefined,
  now: number,
): number {
  const pendingRetry =
    record !== undefined && "returnPath" in record && record.status === "pending"
  const dispatchedAt = pendingRetry ? now : (record?.dispatchedAt ?? now)
  const accumulated = record?.boundPausedMs ?? 0
  const open =
    record?.boundPausedAt === undefined ? 0 : Math.max(0, now - record.boundPausedAt)
  return Math.max(0, now - dispatchedAt - accumulated - open)
}

/**
 * Open a record's excluded interval at `at`, or leave the open one in place. The
 * transition sites and the per-tick wait check share this one interval, so an
 * operator pause that overlaps a pending question is excluded once.
 */
export function openBoundPause(
  record: { boundPausedAt?: number },
  at: number,
): void {
  if (record.boundPausedAt === undefined) record.boundPausedAt = at
}

/**
 * Close a record's excluded interval at `now`, banking the open stretch into
 * `boundPausedMs`. A record with no open interval is unchanged.
 */
export function closeBoundPause(
  record: { boundPausedAt?: number; boundPausedMs?: number },
  now: number,
): void {
  if (record.boundPausedAt === undefined) return
  record.boundPausedMs = (record.boundPausedMs ?? 0) + Math.max(0, now - record.boundPausedAt)
  delete record.boundPausedAt
}

/**
 * Set or clear the background flag on the dispatched record for one session.
 * The tick calls it from the state it already loaded, so its own final
 * `writeState` persists the flag; a restart then keeps holding a child whose
 * background work the hook has not reported yet.
 */
export function setBackgroundFlag(state: RunState, sessionID: string, background: boolean): void {
  for (const record of Object.values(state.steps)) {
    if (record.status !== "dispatched" || record.sessionID !== sessionID) continue
    if (background) record.background = true
    else delete record.background
  }
}

/**
 * Record a child session as abandoned, together with the step it was dispatched
 * for. A session already in the set is left alone, so a terminal site that runs
 * twice never duplicates its guard.
 */
export function recordAbandonedSession(state: RunState, sessionID: string, step: string): void {
  const sessions = state.abandonedSessions ?? []
  if (!sessions.some((entry) => entry.sessionID === sessionID)) {
    sessions.push({ sessionID, step })
  }
  state.abandonedSessions = sessions
}

/**
 * Drop one abandoned session from the guard set. The bound-overrun retry is the
 * one clear site: it archives the session before re-dispatching the step, so the
 * old session needs no guard. Every other site leaves the id in place, because a
 * `resume` re-dispatch assigns a new session while the abandoned one may still
 * receive the host's restart notices.
 */
export function clearAbandonedSession(state: RunState, sessionID: string): void {
  if (state.abandonedSessions === undefined) return
  state.abandonedSessions = state.abandonedSessions.filter((entry) => entry.sessionID !== sessionID)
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
