/**
 * The tick engine. One tick reconciles the run directory from disk, applies a
 * control verb, consumes answers and reminders, settles every returned record,
 * and dispatches every eligible instance up to each block's declared width.
 *
 * The run keeps no stored position: the position is the lowest instance whose
 * record is non-terminal, so a pool can settle records out of index order while
 * the run still reports a coherent `step N/M`. Every transition is a
 * deterministic function of the run directory and `now`, so a repeated tick, a
 * process restart, or a plugin restart produces the same next transition for
 * equal inputs. The ticker stays single-flight per run directory, because a
 * pool multiplies the damage of two concurrent ticks reading one state.
 */

import {
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { interruptChild } from "./abandoned.js"
import { readJson, readText, writeJsonAtomic } from "./atomic.js"
import { clearBackgroundMarker, processIdentity } from "./background.js"
import {
  COMMAND_OUTPUT_LIMIT_BYTES,
  TailBuffer,
  commandShellPath,
  processStartTime,
  spawnShellCommand,
  type CommandChild,
  type CommandExit,
} from "./command-capture.js"
import {
  countDispatch,
  countFailure,
  countVerified,
  emptyCounters,
  exceedsBudget,
} from "./budget.js"
import { writeCheckpoint } from "./checkpoint.js"
import { doItems, grantDoResumeRound, itemKey, lanesActive, repoOf } from "./do-loop.js"
import { classify, isRetryable, jitteredBackoff, nextBackoff } from "./error-policy.js"
import type { ChildState, RuntimeDeps } from "./deps.js"
import { expandDoIteration, withPlaceholderFrames } from "./expander.js"
import { hotSwap, liftBudgetPause } from "./hot-swap.js"
import {
  abortFold,
  completeResolvedFold,
  currentBranch,
  enclosingLaneKey,
  ensureLaneWorktree,
  foldLane,
  inLaneSubtree,
  isGitRepo,
  laneBranch,
  laneDirty,
  laneIntegrated,
  laneKeysOf,
  laneWorktreePath,
  ownLaneKey,
  pushBranch,
  removeLaneWorktree,
  worktreeNameOf,
  type FoldConflict,
  type FoldErrorClass,
} from "./lanes.js"
import { taskItemAt } from "./language/selector.js"
import { isRunningSession } from "./liveness.js"
import {
  answerPath,
  makeQuestionRecord,
  questionPath,
  readQuestion,
  reminderDue,
  routeText,
  writeQuestion,
  type QuestionPayload,
} from "./inbox.js"
import { promptHash, renderPrompt } from "./prompt.js"
import { entryOf, publishSafely, STALE_MS } from "./registry.js"
import { syncSessionIndex } from "./sessions.js"
import {
  appendLog,
  boundElapsedMs,
  checkpointPath,
  clearAbandonedSession,
  clearMailboxCurrent,
  closeBoundPause,
  commandMarkerPath,
  commandOutputPath,
  controlPath,
  countSessionTokens as countAttempt,
  INLINE_TEXT_LIMIT,
  isTerminalStatus,
  mailboxAsidePath,
  mailboxPath,
  payloadRelativePath,
  sessionMailboxPath,
  newStepRecord,
  openBoundPause,
  pickedStatusFilter,
  positionOf,
  previewText,
  readLog,
  readState,
  recordAbandonedSession,
  resetStoppedRecord,
  textCharCount,
  writeState,
  setBackgroundFlag,
  type DoFrame,
  type DoIteration,
  type DoLoopRecord,
  type EnclosingRepeat,
  type FoldResolverRecord,
  type ForeachFrame,
  type LaneFold,
  type LanePush,
  type CommandResult,
  type RepeatFrameInfo,
  type RunState,
  type RunStatus,
  type StepInstance,
  type StepRecord,
  type StepStatus,
} from "./state.js"
import { validateBudgetPatch } from "./control.js"
import { messageTargetInState, sessionRecordInState } from "./targets.js"

/**
 * How long a dispatched child may sit idle with no return before its step is
 * failed. A child that finished its turn at 07:00 is a lost return, not work
 * still in progress, so the step must not wait for an hours-long bound.
 */
const RETURN_GRACE_MS = 60_000

/**
 * The fraction of a dispatched step's bound at which one `bound_warning` nudge
 * goes out. A child that has spent this much of its bound with no return is
 * visible to the operator before the bound kills it, instead of the loss
 * surfacing only after a multi-hour attempt. The warning never changes the kill;
 * the bound branch stays the only terminal action.
 */
const BOUND_WARN_FRACTION = 0.75

/**
 * Persist the run state and keep the per-run session index in step with it:
 * every dispatched step and pending fold-conflict resolver gets an entry, and
 * every settled, parked, abandoned, stopped, or resolved one drops its entry.
 * The file stays present once written, so an empty index proves the run holds no
 * session rather than triggering a fallback state scan.
 */
function persistState(runDir: string, state: RunState): void {
  writeState(runDir, state)
  syncSessionIndex(runDir, state)
}

/**
 * Copy a return payload into an immutable per-attempt file under `<runDir>/payloads/`
 * (outside `mailbox/`), choosing a free collision-suffixed name before `.json`.
 * Returns the run-relative path stored on the record.
 */
function writeReturnPayload(
  runDir: string,
  stepId: string,
  attempt: number,
  payload: unknown,
): string {
  let collision = 0
  for (;;) {
    const relativePath = payloadRelativePath(stepId, attempt, collision)
    const absolutePath = join(runDir, relativePath)
    if (!existsSync(absolutePath)) {
      writeJsonAtomic(absolutePath, payload)
      return relativePath
    }
    collision += 1
  }
}

/**
 * Decide whether a return's summary/findings text exceeds the inline limit and,
 * when so, copy the return payload once and return the payload reference fields.
 * Text at or under the limit stays inline in full.
 */
function storeReturnPayload(
  runDir: string,
  stepId: string,
  attempt: number,
  returned: { readonly summary?: unknown; readonly findings?: unknown },
): { summaryPayload?: string; findingsPayload?: string } {
  const summaryLong =
    typeof returned.summary === "string" &&
    textCharCount(returned.summary) > INLINE_TEXT_LIMIT
  const findingsLong =
    typeof returned.findings === "string" &&
    textCharCount(returned.findings) > INLINE_TEXT_LIMIT
  if (!summaryLong && !findingsLong) return {}
  const relativePath = writeReturnPayload(runDir, stepId, attempt, returned)
  return {
    ...(summaryLong ? { summaryPayload: relativePath } : {}),
    ...(findingsLong ? { findingsPayload: relativePath } : {}),
  }
}

/** One live command attempt's handle, kept in memory for its owning runtime. */
interface CommandHandle {
  readonly stepId: string
  readonly attempt: number
  readonly child: CommandChild
  readonly pid: number
  readonly stdout: TailBuffer
  readonly stderr: TailBuffer
  readonly shell: string
  readonly cwd: string
  exit: CommandExit | null
  exitPromise: Promise<void>
}

/** The per-runtime map of spawned command attempts, keyed by run, step, attempt. */
const commandHandles = new Map<string, CommandHandle>()

function commandKey(runDir: string, stepId: string, attempt: number): string {
  return `${runDir}\u0000${stepId}\u0000${attempt}`
}

interface CommandMarker {
  readonly runtime?: { readonly pid?: number; readonly startedAt?: number }
  readonly child?: { readonly pid?: number; readonly startedAt?: number | null }
  readonly shell?: string
  readonly cwd?: string
  readonly attempt?: number
}

/** One command attempt's persisted output file paths and captured counts. */
interface CommandOutput {
  readonly stdoutPath: string
  readonly stderrPath: string
  readonly stdoutBytes: number
  readonly stderrBytes: number
  readonly stdoutTruncated: boolean
  readonly stderrTruncated: boolean
}

function pipeCommandStream(
  stream: NodeJS.ReadableStream | null,
  buffer: TailBuffer,
  outputPath: string,
): void {
  if (stream === null) return
  stream.on("data", (chunk: Buffer | string) => {
    buffer.append(chunk)
    // Write the retained tail on every chunk so the file stays bounded by the
    // limit and carries the newest bytes while the command still runs.
    writeFileSync(outputPath, buffer.toBuffer())
  })
  stream.on("error", () => {
    // A stream error is handled by the exit observation; the tail stays usable.
  })
}

function writeCommandOutput(
  runDir: string,
  stepId: string,
  attempt: number,
  stdout: TailBuffer,
  stderr: TailBuffer,
): CommandOutput {
  const stdoutPath = commandOutputPath(runDir, stepId, attempt, "stdout")
  const stderrPath = commandOutputPath(runDir, stepId, attempt, "stderr")
  mkdirSync(dirname(stdoutPath), { recursive: true })
  writeFileSync(stdoutPath, stdout.toBuffer())
  writeFileSync(stderrPath, stderr.toBuffer())
  return {
    stdoutPath,
    stderrPath,
    stdoutBytes: stdout.totalBytes,
    stderrBytes: stderr.totalBytes,
    stdoutTruncated: stdout.truncated,
    stderrTruncated: stderr.truncated,
  }
}

/**
 * Read back the output files for an attempt whose live handle is gone (for
 * example after a restart). An existing file is preserved; an absent one is
 * created empty so every advertised path exists. The retained byte count is
 * the file size, and a file at or above the limit is flagged truncated because
 * a full-limit tail may have discarded older bytes while a shorter tail cannot.
 */
function readCommandOutputFromDisk(
  runDir: string,
  stepId: string,
  attempt: number,
): CommandOutput {
  const stdoutPath = commandOutputPath(runDir, stepId, attempt, "stdout")
  const stderrPath = commandOutputPath(runDir, stepId, attempt, "stderr")
  mkdirSync(dirname(stdoutPath), { recursive: true })
  const readBack = (path: string): { bytes: number; truncated: boolean } => {
    let size: number
    try {
      size = statSync(path).size
    } catch (error) {
      if ((error as NodeJS.ErrnoException | null)?.code !== "ENOENT") throw error
      writeFileSync(path, Buffer.alloc(0))
      size = 0
    }
    return { bytes: size, truncated: size >= COMMAND_OUTPUT_LIMIT_BYTES }
  }
  const stdout = readBack(stdoutPath)
  const stderr = readBack(stderrPath)
  return {
    stdoutPath,
    stderrPath,
    stdoutBytes: stdout.bytes,
    stderrBytes: stderr.bytes,
    stdoutTruncated: stdout.truncated,
    stderrTruncated: stderr.truncated,
  }
}

function commandResultOf(
  record: StepRecord,
  shell: string,
  cwd: string,
  attempt: number,
  exitCode: number | null,
  signal: string | null,
  durationMs: number,
  output: CommandOutput,
): CommandResult {
  return {
    shell,
    cwd,
    attempt,
    exitCode,
    signal,
    durationMs,
    stdoutPath: output.stdoutPath,
    stderrPath: output.stderrPath,
    stdoutBytes: output.stdoutBytes,
    stderrBytes: output.stderrBytes,
    stdoutTruncated: output.stdoutTruncated,
    stderrTruncated: output.stderrTruncated,
  }
}

function commandLogRecord(
  event: "command_result" | "command_interrupted",
  record: StepRecord,
  exitCode: number | null,
  signal: string | null,
  durationMs: number,
  output: CommandOutput,
): Record<string, unknown> {
  return {
    event,
    step: record.id,
    verb: "command",
    attempt: record.attempts,
    exitCode,
    signal,
    durationMs,
    stdoutPath: output.stdoutPath,
    stderrPath: output.stderrPath,
    stdoutBytes: output.stdoutBytes,
    stderrBytes: output.stderrBytes,
    stdoutTruncated: output.stdoutTruncated,
    stderrTruncated: output.stderrTruncated,
  }
}

/** The result of trying to kill a stranded command's recorded process group. */
type StrandedKillOutcome = "killed" | "already_gone" | "failed"

interface StrandedKillResult {
  readonly outcome: StrandedKillOutcome
  readonly code?: string
}

function errorCodeOf(error: unknown): string {
  if (error !== null && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code
    if (typeof code === "string" && code.length > 0) return code
  }
  return error instanceof Error ? error.message : String(error)
}

/**
 * Kill the recorded command process group for a record with no in-memory handle
 * (for example after a restart). Whether the marker is owned by this process or
 * another, the recorded group is killed only when the live process at that pid
 * still reports the marker's recorded start time, so a reused pid is never
 * killed. Returns `killed` when the kill was issued, `already_gone` when there
 * is nothing live to kill (missing marker, unrecorded child identity, a
 * mismatched start time, or an `ESRCH`), and `failed` with the error code on
 * any other kill error.
 */
async function killStrandedCommandGroup(
  runDir: string,
  record: StepRecord,
  deps: RuntimeDeps,
): Promise<StrandedKillResult> {
  const marker = readJson<CommandMarker>(commandMarkerPath(runDir, record.id, record.attempts))
  if (
    marker === null ||
    typeof marker.child?.pid !== "number" ||
    typeof marker.child?.startedAt !== "number"
  ) {
    return { outcome: "already_gone" }
  }
  const live = await (deps.processStartTime ?? processStartTime)(marker.child.pid)
  if (live === null || live !== marker.child.startedAt) {
    return { outcome: "already_gone" }
  }
  const kill =
    deps.killProcessGroup ??
    ((pid: number, signal: NodeJS.Signals) => {
      process.kill(-pid, signal)
    })
  try {
    kill(marker.child.pid, "SIGKILL")
    return { outcome: "killed" }
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === "ESRCH") {
      return { outcome: "already_gone" }
    }
    return { outcome: "failed", code: errorCodeOf(error) }
  }
}

/**
 * Record an interrupted command attempt's result and output. The captured tail
 * buffers are written when a live handle exists; otherwise the output files
 * written while the command ran are read back and preserved, with an absent
 * file created empty so every advertised path exists on disk. Shell and
 * relative cwd come from the handle, the marker, or the instance, in that
 * order.
 */
function interruptedCommandResult(
  runDir: string,
  record: StepRecord,
  instance: StepInstance | undefined,
  handle: CommandHandle | undefined,
  now: number,
): { readonly output: CommandOutput; readonly result: CommandResult } {
  const marker =
    handle === undefined
      ? readJson<CommandMarker>(commandMarkerPath(runDir, record.id, record.attempts))
      : null
  const output =
    handle !== undefined
      ? writeCommandOutput(runDir, record.id, record.attempts, handle.stdout, handle.stderr)
      : readCommandOutputFromDisk(runDir, record.id, record.attempts)
  const shell = handle?.shell ?? marker?.shell ?? instance?.commandShell ?? "sh"
  const cwd = handle?.cwd ?? marker?.cwd ?? instance?.commandCwd ?? "."
  const durationMs = now - (record.dispatchedAt ?? now)
  return {
    output,
    result: commandResultOf(record, shell, cwd, record.attempts, null, null, durationMs, output),
  }
}

/** Settle a command attempt as failed before or at spawn, through `on_error`. */
function failCommandAttempt(
  runDir: string,
  record: StepRecord,
  summary: string,
  now: number,
): void {
  record.status = "failed"
  record.returnStatus = "failed"
  record.summary = summary
  delete record.summaryPayload
  record.command = undefined
  record.owedAction = "failure"
  record.settledActionApplied = false
  appendLog(
    runDir,
    {
      event: "command_failed",
      step: record.id,
      verb: "command",
      attempt: record.attempts,
      reason: summary,
    },
    now,
  )
}

interface CommandPreflight {
  readonly root: string
  readonly cwd: string
  readonly relativeCwd: string
  readonly shell: string
  readonly shellPath: string
}

/**
 * Validate a command's cwd and shell before spawning. Returns a bounded fixed
 * summary on the first failure, consuming no dispatch and starting no process.
 */
function commandPreflight(
  state: RunState,
  runDir: string,
  instance: StepInstance,
): { readonly ok: true; readonly value: CommandPreflight } | { readonly ok: false; readonly summary: string } {
  const root = repoOf(state, runDir, instance)
  const rawCwd = instance.commandCwd ?? "."
  if (rawCwd.trim() === "" || rawCwd.includes("\0") || isAbsolute(rawCwd)) {
    return { ok: false, summary: "command cwd outside root" }
  }
  const resolvedCwd = resolve(root, rawCwd)
  const rel = relative(root, resolvedCwd)
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    return { ok: false, summary: "command cwd outside root" }
  }
  try {
    if (!statSync(resolvedCwd).isDirectory()) return { ok: false, summary: "command cwd unavailable" }
  } catch {
    return { ok: false, summary: "command cwd unavailable" }
  }
  // Resolve symlinks so a link inside the root cannot point the cwd outside it.
  let realRoot: string
  let realCwd: string
  try {
    realRoot = realpathSync(root)
    realCwd = realpathSync(resolvedCwd)
  } catch {
    return { ok: false, summary: "command cwd unavailable" }
  }
  const realRel = relative(realRoot, realCwd)
  if (realRel === ".." || realRel.startsWith(`..${sep}`) || isAbsolute(realRel)) {
    return { ok: false, summary: "command cwd outside root" }
  }
  const shell = instance.commandShell ?? "sh"
  const shellPath = commandShellPath(shell)
  if (shellPath === null) return { ok: false, summary: "command shell unavailable" }
  return {
    ok: true,
    value: {
      root,
      cwd: resolvedCwd,
      relativeCwd: rel === "" ? "." : rel,
      shell,
      shellPath,
    },
  }
}

/** Start one pending command attempt directly in the runtime, with no child session. */
async function runCommand(
  state: RunState,
  runDir: string,
  instance: StepInstance,
  record: StepRecord,
  now: number,
  deps: RuntimeDeps,
): Promise<"dispatched" | "failed"> {
  const preflight = commandPreflight(state, runDir, instance)
  if (!preflight.ok) {
    failCommandAttempt(runDir, record, preflight.summary, now)
    return "failed"
  }
  const checked = preflight.value
  const shell = checked.shell
  const commandText = instance.commandText ?? ""
  record.attempts += 1
  const attempt = record.attempts
  state.consumed = countDispatch(state.consumed)
  record.dispatchedAt = now
  record.boundPausedMs = 0
  delete record.boundPausedAt
  record.backoffUntil = undefined
  record.status = "dispatched"
  record.returnStatus = undefined
  record.summary = undefined
  delete record.summaryPayload
  record.classifierInput = undefined
  record.findings = undefined
  delete record.findingsPayload
  record.owedAction = undefined
  record.settleAs = undefined
  record.settledActionApplied = false
  record.command = undefined
  record.sessionID = undefined
  record.promptHash = undefined
  record.question = undefined
  record.recoverFresh = false
  delete record.background
  delete record.lostReturn
  delete record.nudgedAt
  delete record.boundWarned
  delete record.activity

  let child: CommandChild
  try {
    child = deps.spawnCommand
      ? deps.spawnCommand({
          shell,
          shellPath: checked.shellPath,
          command: commandText,
          cwd: checked.cwd,
        })
      : spawnShellCommand({ shellPath: checked.shellPath, command: commandText, cwd: checked.cwd })
  } catch {
    failCommandAttempt(runDir, record, "command spawn failed", now)
    return "failed"
  }
  if (child.pid === undefined) {
    child.exited.then(
      () => {},
      () => {},
    )
    failCommandAttempt(runDir, record, "command spawn failed", now)
    return "failed"
  }
  const pid = child.pid
  const stdout = new TailBuffer(COMMAND_OUTPUT_LIMIT_BYTES)
  const stderr = new TailBuffer(COMMAND_OUTPUT_LIMIT_BYTES)
  const stdoutPath = commandOutputPath(runDir, instance.id, attempt, "stdout")
  const stderrPath = commandOutputPath(runDir, instance.id, attempt, "stderr")
  mkdirSync(dirname(stdoutPath), { recursive: true })
  writeFileSync(stdoutPath, Buffer.alloc(0))
  writeFileSync(stderrPath, Buffer.alloc(0))
  pipeCommandStream(child.stdout, stdout, stdoutPath)
  pipeCommandStream(child.stderr, stderr, stderrPath)
  const startedAt = await (deps.processStartTime ?? processStartTime)(pid)
  try {
    writeJsonAtomic(commandMarkerPath(runDir, instance.id, attempt), {
      runtime: processIdentity(),
      child: { pid, startedAt },
      shell,
      cwd: checked.relativeCwd,
      attempt,
    })
  } catch {
    try {
      child.killGroup("SIGKILL")
    } catch {
      // The child is already gone.
    }
    failCommandAttempt(runDir, record, "command spawn failed", now)
    return "failed"
  }
  const handle: CommandHandle = {
    stepId: instance.id,
    attempt,
    child,
    pid,
    stdout,
    stderr,
    shell,
    cwd: checked.relativeCwd,
    exit: null,
    exitPromise: Promise.resolve(),
  }
  handle.exitPromise = child.exited
    .then((exit) => {
      handle.exit = exit
    })
    .catch(() => {
      handle.exit = { code: null, signal: null, error: new Error("command spawn failed") }
    })
  commandHandles.set(commandKey(runDir, instance.id, attempt), handle)
  appendLog(
    runDir,
    {
      event: "command_start",
      step: instance.id,
      verb: "command",
      shell,
      cwd: checked.relativeCwd,
      attempt,
      pid,
    },
    now,
  )
  persistState(runDir, state)
  return "dispatched"
}

/** Observe a dispatched command: exit, bound, pause, or restart interruption. */
async function reconcileCommand(
  state: RunState,
  runDir: string,
  record: StepRecord,
  instance: StepInstance,
  now: number,
  deps: RuntimeDeps,
): Promise<void> {
  const key = commandKey(runDir, record.id, record.attempts)
  const handle = commandHandles.get(key)
  if (handle === undefined) {
    // No in-memory handle exists after a restart. Kill the recorded process
    // group after verifying the live child identity, whether the marker is
    // owned by this process or another, before marking the record failed.
    const kill = await killStrandedCommandGroup(runDir, record, deps)
    record.status = "failed"
    record.returnStatus = "failed"
    record.summary = kill.outcome === "failed" ? "command kill failed" : "command interrupted"
    delete record.summaryPayload
    record.owedAction = "failure"
    record.settledActionApplied = false
    const interrupted = interruptedCommandResult(runDir, record, instance, undefined, now)
    record.command = interrupted.result
    appendLog(
      runDir,
      commandLogRecord(
        "command_interrupted",
        record,
        null,
        null,
        interrupted.result.durationMs,
        interrupted.output,
      ),
      now,
    )
    if (kill.outcome === "failed") {
      appendLog(
        runDir,
        {
          event: "command_kill_failed",
          step: record.id,
          verb: "command",
          attempt: record.attempts,
          code: kill.code,
        },
        now,
      )
    }
    return
  }

  if (handle.exit !== null) {
    const exit = handle.exit
    commandHandles.delete(key)
    const durationMs = now - (record.dispatchedAt ?? now)
    if (exit.error !== undefined) {
      failCommandAttempt(runDir, record, "command spawn failed", now)
      return
    }
    const output = writeCommandOutput(runDir, record.id, record.attempts, handle.stdout, handle.stderr)
    record.command = commandResultOf(
      record,
      handle.shell,
      handle.cwd,
      record.attempts,
      exit.code,
      exit.signal,
      durationMs,
      output,
    )
    if (exit.code === 0) {
      record.returnStatus = "ok"
      record.summary = "command exited 0"
      delete record.summaryPayload
    } else if (exit.signal !== null && exit.code === null) {
      record.returnStatus = "failed"
      record.summary = `command killed by ${exit.signal}`
      delete record.summaryPayload
    } else {
      record.returnStatus = "failed"
      record.summary = `command exited ${exit.code ?? 1}`
      delete record.summaryPayload
    }
    record.status = "returned"
    record.owedAction = undefined
    record.settledActionApplied = false
    appendLog(
      runDir,
      commandLogRecord("command_result", record, exit.code, exit.signal, durationMs, output),
      now,
    )
    return
  }

  const runWaiting = state.run.status === "paused" || state.run.status === "awaiting_operator"
  if (runWaiting) {
    if (record.boundPausedAt === undefined) openBoundPause(record, now)
  } else if (record.boundPausedAt !== undefined) {
    closeBoundPause(record, now)
  }
  if (boundElapsedMs(record, now) <= instance.boundMs) return

  // The bound kill takes the whole process group down and hands the record to
  // settlement; it never re-pends the command and never touches record.retries,
  // so a policy retry keeps its full cap.
  handle.child.killGroup("SIGKILL")
  commandHandles.delete(key)
  const durationMs = now - (record.dispatchedAt ?? now)
  const output = writeCommandOutput(runDir, record.id, record.attempts, handle.stdout, handle.stderr)
  record.command = commandResultOf(
    record,
    handle.shell,
    handle.cwd,
    record.attempts,
    null,
    null,
    durationMs,
    output,
  )
  record.status = "failed"
  record.returnStatus = "failed"
  record.summary = "command timed out"
  delete record.summaryPayload
  record.owedAction = "failure"
  record.settledActionApplied = false
  appendLog(
    runDir,
    {
      event: "bound_overrun",
      step: record.id,
      verb: "command",
      attempt: record.attempts,
      retries: record.retries,
      durationMs,
    },
    now,
  )
}

/** The mailbox return a child writes as its last act. */
interface MailboxReturn {
  readonly step: string
  readonly session: string
  readonly status: "ok" | "failed"
  readonly summary: string
  /** Untrusted: the gap list a later step must work; readers validate it. */
  readonly findings?: unknown
  readonly artifacts?: readonly string[]
  readonly question?: QuestionPayload
  /** A `pick` step's chosen repo-relative task path, or null for no work. */
  readonly selected?: unknown
  /** Untrusted: a child may write a string, so every reader validates it. */
  readonly tokens?: unknown
}

/**
 * The token value one log line reports, with the source that produced it:
 * `measured` from the session API, `self_report` from the mailbox, or
 * `unreadable` when neither supplied a usable number.
 */
interface TokenReading {
  readonly tokens: number
  readonly source: "measured" | "self_report" | "unreadable"
}

function instanceMap(state: RunState): Map<string, StepInstance> {
  return new Map(state.instances.map((instance) => [instance.id, instance]))
}

/** The instance with this id, or undefined. */
function instanceOf(state: RunState, id: string): StepInstance | undefined {
  return state.instances.find((instance) => instance.id === id)
}

/**
 * Create a lane's worktree and branch, and every enclosing lane's first, when
 * they do not exist. A retried first instance reuses both instead of failing on
 * `git worktree add`. Returns the failure message when a worktree cannot be
 * created, so the caller fails the step instead of dispatching into the run
 * repository.
 */
function ensureLaneChain(
  state: RunState,
  runDir: string,
  instance: StepInstance,
  now: number,
): string | null {
  const keys = laneKeysOf(instance)
  for (let index = 0; index < keys.length; index++) {
    const key = keys[index]
    const path = laneWorktreePath(runDir, key)
    if (existsSync(join(path, ".git"))) continue
    const parent = index > 0 ? keys[index - 1] : null
    try {
      const ref = ensureLaneWorktree({
        repo: state.run.repo,
        runId: state.run.id,
        runDir,
        key,
        parent,
      })
      appendLog(runDir, { event: "lane_worktree", lane: key, branch: ref.branch }, now)
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
  }
  return null
}

/** The lane depth of an instance: one per lane boundary it sits under. */
function laneDepth(instance: StepInstance): number {
  return laneKeysOf(instance).length
}

/** The worktree frame an instance runs under, or undefined outside a worktree block. */
function worktreeFrameOf(instance: StepInstance): ForeachFrame | undefined {
  return (instance.foreachs ?? []).find((frame) => frame.kind === "worktree")
}

/** The worktree key a worktree frame names, or null for any other frame. */
function worktreeKeyOfFrame(frame: ForeachFrame): string | null {
  if (frame.kind !== "worktree" || frame.id === "" || frame.name === undefined) return null
  return `${frame.id}/wt-${frame.name}`
}

/** Whether a worktree block carries `retain`, read from any member's frame. */
function worktreeRetainFlag(state: RunState, key: string): boolean {
  for (const instance of state.instances) {
    for (const frame of instance.foreachs ?? []) {
      if (worktreeKeyOfFrame(frame) === key) return frame.retain === true
    }
  }
  return false
}

/** Write the retention reason onto every member instance's matching worktree frame. */
function writeRetainedReason(state: RunState, key: string, reason: string): void {
  state.instances = state.instances.map((instance) => {
    const frames = instance.foreachs
    if (frames === undefined) return instance
    let changed = false
    const updated = frames.map((frame) => {
      if (worktreeKeyOfFrame(frame) !== key) return frame
      changed = true
      return { ...frame, retainedReason: reason }
    })
    return changed ? { ...instance, foreachs: updated } : instance
  })
}

/**
 * Retain one top-level worktree: record it in `retainedWorktrees`, stamp the
 * reason onto every member's worktree frame, and log one `worktree_retained`
 * event. A worktree already recorded is left untouched, so repeated ticks log
 * the retention exactly once.
 */
function retainWorktree(
  state: RunState,
  runDir: string,
  key: string,
  path: string,
  reason: string,
  now: number,
): void {
  state.retainedWorktrees ??= {}
  if (state.retainedWorktrees[key] !== undefined) {
    writeRetainedReason(state, key, reason)
    return
  }
  state.retainedWorktrees[key] = {
    key,
    path,
    branch: laneBranch(state.run.id, key),
    reason,
  }
  writeRetainedReason(state, key, reason)
  appendLog(runDir, { event: "worktree_retained", lane: key, path, reason }, now)
}

/**
 * The first matching retention condition for a worktree, in the order the
 * header's `retain`, a dirty tree, an abandoned instance, a failed fold, and a
 * skipped folding step with unintegrated commits. Null when the worktree is
 * clean and may be removed.
 */
function worktreeRetentionReason(
  retain: boolean,
  dirty: boolean,
  abandoned: boolean,
  foldFailed: boolean,
  skippedUnintegrated: boolean,
): string | null {
  if (retain) return "retain"
  if (dirty) return "dirty"
  if (abandoned) return "abandoned"
  if (foldFailed) return "fold_failed"
  if (skippedUnintegrated) return "skipped_fold"
  return null
}

/** A self-reported count, accepted only when it is a finite non-negative number. */
function selfReported(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0
}

/**
 * Read one session's measured usage, or `null` when it is unreadable. A missing
 * session, a thrown read, a `null` result, and a value that is not a finite
 * non-negative number all read as unreadable.
 */
async function sessionUsage(
  deps: RuntimeDeps,
  sessionID: string,
): Promise<number | null> {
  let usage: { tokens: number } | null
  try {
    usage = await deps.spawner.usage({ sessionID })
  } catch {
    return null
  }
  const tokens = usage?.tokens
  return typeof tokens === "number" && Number.isFinite(tokens) && tokens >= 0 ? tokens : null
}

/**
 * Read one dispatched session's measured usage across its session tree: the
 * dispatched session plus every descendant subagent session, each counted once
 * through a breadth-first walk with a cycle guard. A dispatched session that is
 * itself unreadable returns `null`, so the caller falls back to the child's
 * self-report. A spawner without the optional descendant seam, or an unreadable
 * child list, reads as no descendants, and an unreadable descendant contributes
 * nothing rather than discarding the readable sessions beside it.
 */
async function measuredUsage(
  deps: RuntimeDeps,
  sessionID: string | undefined,
): Promise<number | null> {
  if (sessionID === undefined) return null
  const root = await sessionUsage(deps, sessionID)
  if (root === null) return null
  let total = root
  const seen = new Set<string>([sessionID])
  const queue = [sessionID]
  while (queue.length > 0 && seen.size < 500) {
    const parent = queue.shift() as string
    let children: ReadonlyArray<{ id: string }>
    try {
      children = (await deps.spawner.descendants?.({ sessionID: parent })) ?? []
    } catch {
      children = []
    }
    for (const child of children) {
      if (seen.has(child.id)) continue
      seen.add(child.id)
      const tokens = await sessionUsage(deps, child.id)
      if (tokens !== null) total += tokens
      queue.push(child.id)
    }
  }
  return total
}

/**
 * Whether a counted session still reports work that may keep accruing usage.
 * An unreadable state read (`null`) is not evidence of activity, and an
 * unreadable descendant read (`null`) is unknown rather than active. A session
 * is active while it holds background work, while it has a live descendant,
 * or while its own outcome and busy/idle times read as running under the
 * `isRunningSession` definition: a terminal outcome with no times is settled,
 * a session with no times and no outcome has not settled, and a busy time
 * newer than its idle time is mid-turn.
 */
function sessionStillActive(childState: ChildState | null): boolean {
  if (childState === null) return false
  if (childState.background) return true
  if (childState.liveDescendant === true) return true
  return isRunningSession({
    id: "",
    outcome: childState.outcome,
    time: { busy: childState.busyAt, idle: childState.idleAt },
  })
}

/**
 * Whether a parsed mailbox value settles this dispatched record: its `step`
 * names the record, its `session` is the current attempt, its `status` is one of
 * the two outcomes the runtime knows, and its `summary` is a string. A canonical
 * file written for another step or attempt, and a malformed one, all read as no
 * return, and a misnamed file that fails the same check is never adopted.
 */
function validReturn(value: unknown, record: StepRecord): MailboxReturn | null {
  if (typeof value !== "object" || value === null) return null
  const candidate = value as Partial<MailboxReturn>
  if (record.sessionID === undefined || candidate.step !== record.id) return null
  if (candidate.session !== record.sessionID) return null
  if (candidate.status !== "ok" && candidate.status !== "failed") return null
  if (typeof candidate.summary !== "string") return null
  return candidate as MailboxReturn
}

function readReturn(runDir: string, record: StepRecord): MailboxReturn | null {
  if (record.attempts > 0) {
    const current = validReturn(
      readJson<unknown>(mailboxPath(runDir, record.id, record.attempts)),
      record,
    )
    if (current) return current
  }
  // An attemptless canonical file from an earlier run still adopts.
  return validReturn(readJson<unknown>(mailboxPath(runDir, record.id)), record)
}

/**
 * Whether a mailbox file name belongs to `stepId`: its legacy or attempt-scoped
 * canonical name, its current pointer, its legacy `${step}.<n>.json` aside, or
 * one of its attempt-scoped aside names (including a resolver's attemptless
 * aside and any collision suffix). Aside and pointer files belong to
 * `moveMailboxAside` or the pointer contract, so `adoptMisnamedReturn` skips
 * them instead of adopting them.
 */
export function isRecordMailboxName(name: string, stepId: string): boolean {
  if (name === `${stepId}.json`) return true
  if (stepId.endsWith(".fold-resolver")) {
    const base = stepId.slice(0, -".fold-resolver".length)
    if (name === `${base}.aside-fold-resolver.json`) return true
    const prefix = `${base}.aside-fold-resolver.`
    if (name.startsWith(prefix) && name.endsWith(".json")) {
      const suffix = name.slice(prefix.length, -".json".length)
      if (/^\d+$/.test(suffix)) return true
    }
  }
  if (!name.startsWith(`${stepId}.`) || !name.endsWith(".json")) return false
  const middle = name.slice(stepId.length + 1, -".json".length)
  if (middle.length === 0) return false
  if (middle === "current") return true
  if (/^\d+$/.test(middle)) return true
  if (/^attempt-\d+$/.test(middle)) return true
  if (/^aside-attempt-\d+(?:\.session-.+?)?(?:\.\d+)?$/.test(middle)) return true
  return /^aside-fold-resolver(?:\.\d+)?$/.test(middle)
}

/**
 * Find a valid return written to a misnamed file in `mailbox/` and move it to
 * the record's canonical path. The content already carries the step and session
 * the runtime needs, so a child's filename mistake recovers on the next tick
 * instead of waiting for the step bound. A canonical return that appeared during
 * the scan wins, and a rejected canonical file from a prior attempt contributes
 * its self-reported tokens before the rename replaces it.
 */
function adoptMisnamedReturn(
  state: RunState,
  runDir: string,
  record: StepRecord,
  now: number,
): MailboxReturn | null {
  let names: string[]
  try {
    names = readdirSync(join(runDir, "mailbox")).sort()
  } catch {
    return null
  }
  for (const name of names) {
    if (!name.endsWith(".json") || isRecordMailboxName(name, record.id)) continue
    const source = join(runDir, "mailbox", name)
    const candidate = validReturn(readJson<unknown>(source), record)
    if (!candidate) continue
    // A canonical return that appeared between the scan and the rename takes
    // precedence, so a correct write is never second-guessed by a misnamed one.
    const canonical = readReturn(runDir, record)
    if (canonical) return canonical
    // A canonical file this record's read rejected is about to be replaced.
    // When it carries a prior attempt's session, its self-report is that
    // attempt's only token source, so count it before the rename discards it. A
    // rejected file from the current session needs no count: the adopted return
    // records that session's tokens below. Both the attempt-scoped path and a
    // legacy attemptless file are read, because an earlier run wrote the latter.
    const rejectedPaths = [
      ...(record.attempts > 0 ? [mailboxPath(runDir, record.id, record.attempts)] : []),
      mailboxPath(runDir, record.id),
    ]
    for (const path of new Set(rejectedPaths)) {
      const rejected = readJson<MailboxReturn>(path)
      if (rejected && typeof rejected.session === "string" && rejected.session !== record.sessionID) {
        countAttempt(state, rejected.session, selfReported(rejected.tokens), "self_report")
      }
    }
    const target =
      record.attempts > 0
        ? mailboxPath(runDir, record.id, record.attempts)
        : mailboxPath(runDir, record.id)
    renameSync(source, target)
    appendLog(
      runDir,
      { event: "return_adopted", step: record.id, session: candidate.session, source: name },
      now,
    )
    return candidate
  }
  return null
}

/** The dispatched child's liveness, or null when the read is unavailable. */
async function childStateOf(
  deps: RuntimeDeps,
  sessionID: string | undefined,
  runDir: string,
): Promise<ChildState | null> {
  if (sessionID === undefined) return null
  try {
    return await deps.spawner.state({ sessionID, runDir })
  } catch {
    return null
  }
}

/**
 * Whether a dispatched record's child is waiting on the host's built-in
 * `question` prompt. A spawner without the seam, a missing session, and a read
 * that throws all read as no question.
 */
async function questionWaiting(
  deps: RuntimeDeps,
  record: { sessionID?: string },
): Promise<boolean> {
  const spawner = deps.spawner
  if (spawner.questionPending === undefined || record.sessionID === undefined) return false
  try {
    // Called on the spawner so an implementation that reads its own fields
    // keeps its receiver.
    return (await spawner.questionPending({ sessionID: record.sessionID })) === true
  } catch {
    return false
  }
}

/**
 * Open the excluded interval on every in-flight record at a wait transition, so
 * the wait is excluded from the instant it starts rather than from the tick that
 * later observes it. An interval already open is left alone, so an operator
 * pause that overlaps a pending question is excluded once.
 */
function openDispatchedWaits(state: RunState, now: number): void {
  for (const record of Object.values(state.steps)) {
    if (record.status === "dispatched") openBoundPause(record, now)
  }
  openResolverWaits(state, now)
}

/** Every completion-fold resolver carried on a lane's own fold entry. */
function laneFoldResolvers(
  state: RunState,
): Array<{ readonly key: string; readonly fold: LaneFold; readonly resolver: FoldResolverRecord }> {
  return Object.entries(state.laneFolds ?? {}).flatMap(([key, fold]) =>
    fold.resolver !== undefined ? [{ key, fold, resolver: fold.resolver }] : [],
  )
}

/** Open the excluded interval on every pending fold-conflict resolver. */
function openResolverWaits(state: RunState, now: number): void {
  for (const record of Object.values(state.steps)) {
    const resolver = record.foldResolver
    if (resolver?.status === "pending") openBoundPause(resolver, now)
  }
  for (const { resolver } of laneFoldResolvers(state)) {
    if (resolver.status === "pending") openBoundPause(resolver, now)
  }
}

/** Close every pending resolver's open excluded interval. */
function closeResolverWaits(state: RunState, now: number): void {
  for (const record of Object.values(state.steps)) {
    const resolver = record.foldResolver
    if (resolver?.status === "pending") closeBoundPause(resolver, now)
  }
  for (const { resolver } of laneFoldResolvers(state)) {
    if (resolver.status === "pending") closeBoundPause(resolver, now)
  }
}

function classifyStallGap(
  tickInFlight: boolean | undefined,
  lastTickDurationMs: number | undefined,
): "in-flight" | "slow" | "suspended" {
  if (tickInFlight === true) return "in-flight"
  if (lastTickDurationMs !== undefined && lastTickDurationMs > STALE_MS) return "slow"
  return "suspended"
}

/**
 * Open every in-flight record's excluded interval when the runtime itself did
 * not tick for longer than the registry's stale window. A host sleep, a server
 * outage, or a wedged ticker is the absence of ticks, so no transition runs to
 * open the interval; this per-record open at `lastTickAt`, never earlier than
 * the record's own dispatch, makes the gap bank exactly once when reconcile
 * closes it at this tick. A record whose interval is already open keeps it, so
 * one operator wait that spans the gap counts once.
 */
function openStallGap(
  state: RunState,
  runDir: string,
  now: number,
  priorTickInFlight: boolean | undefined,
  priorTickDurationMs: number | undefined,
): void {
  const lastTickAt = state.run.lastTickAt ?? now
  const gapMs = now - lastTickAt
  if (gapMs <= STALE_MS) return
  const gapCause = classifyStallGap(priorTickInFlight, priorTickDurationMs)
  const opened: string[] = []
  for (const record of Object.values(state.steps)) {
    if (record.status !== "dispatched" || record.boundPausedAt !== undefined) continue
    record.boundPausedAt = Math.max(record.dispatchedAt ?? lastTickAt, lastTickAt)
    opened.push(record.id)
  }
  for (const record of Object.values(state.steps)) {
    const resolver = record.foldResolver
    if (resolver?.status !== "pending" || resolver.boundPausedAt !== undefined) continue
    resolver.boundPausedAt = Math.max(resolver.dispatchedAt ?? lastTickAt, lastTickAt)
    opened.push(resolver.resolverStep)
  }
  for (const { resolver } of laneFoldResolvers(state)) {
    if (resolver.status !== "pending" || resolver.boundPausedAt !== undefined) continue
    resolver.boundPausedAt = Math.max(resolver.dispatchedAt ?? lastTickAt, lastTickAt)
    opened.push(resolver.resolverStep)
  }
  appendLog(runDir, { event: "stall_gap", gapMs, gapCause, steps: opened }, now)
}

/**
 * Mark an abandoned child's session archived at the host, falling back to
 * removing it when the host offers no archive or the archive rejects. Best
 * effort: a failed archive never fails the stop, because the abandoned entry is
 * already persisted and the log line records the observation. Returns true when
 * the host archived or removed the session, and false when no archive or remove
 * method exists or both attempts threw.
 */
async function archiveAbandonedChild(
  deps: RuntimeDeps,
  runDir: string,
  sessionID: string,
): Promise<boolean> {
  // The marker clear runs at entry on every call site, including the
  // bound-overrun retry path where the record is still `dispatched`, and
  // regardless of whether the archive or removal succeeds: it releases no held
  // step, and a later attempt starts without the abandoned child's stale
  // marker.
  clearBackgroundMarker(runDir, sessionID)
  const spawner = deps.spawner
  try {
    if (spawner.archiveSession !== undefined) {
      await spawner.archiveSession({ sessionID, archived: true })
      return true
    }
  } catch {
    // Fall through to removal.
  }
  try {
    if (spawner.removeSession !== undefined) {
      await spawner.removeSession({ sessionID })
      return true
    }
  } catch {
    // The host refused both; the abandoned record still guards the session.
  }
  return false
}

/**
 * Record a child session a terminal transition left behind, persist the run
 * state, then archive it. The record keeps the step beside the id, so the
 * `prompt` hook can name both when the host resumes the session after its run
 * stopped, and the early write makes that entry durable as soon as the archive
 * happens rather than waiting for the tick's final write. Best effort: a write
 * that throws is logged once and passed over, so the stop still archives the
 * child and reaches `stopped`.
 */
async function abandonChild(
  state: RunState,
  runDir: string,
  now: number,
  deps: RuntimeDeps,
  sessionID: string,
  step: string,
): Promise<void> {
  recordAbandonedSession(state, sessionID, step)
  try {
    persistState(runDir, state)
  } catch (error) {
    appendLog(runDir, { event: "state_write_failed", step, reason: String(error) }, now)
  }
  await archiveAbandonedChild(deps, runDir, sessionID)
}

/**
 * Apply the existing per-step stop path to one dispatched record: adopt a
 * written valid return instead of abandoning, otherwise interrupt and abandon
 * the child (or preempt a command process group), record its token reading, log
 * the stop, and write its checkpoint. Returns whether a stop event was logged.
 */
async function stopDispatchedRecord(
  state: RunState,
  runDir: string,
  record: StepRecord,
  now: number,
  deps: RuntimeDeps,
  adoptReturn = true,
): Promise<boolean> {
  const stopInstance = instanceOf(state, record.id)
  if (stopInstance?.verb === "command") {
    // A stop preempts settlement even when the process already exited
    // before reconcile ran: kill the group when live, mark abandoned, and
    // record the interruption beside the ordinary stop event.
    const key = commandKey(runDir, record.id, record.attempts)
    const handle = commandHandles.get(key)
    let kill: StrandedKillResult = { outcome: "already_gone" }
    if (handle !== undefined) {
      if (handle.exit === null) handle.child.killGroup("SIGKILL")
    } else {
      kill = await killStrandedCommandGroup(runDir, record, deps)
    }
    commandHandles.delete(key)
    record.status = "abandoned"
    record.tokens = 0
    const interrupted = interruptedCommandResult(runDir, record, stopInstance, handle, now)
    record.command = interrupted.result
    appendLog(
      runDir,
      {
        event: "stop",
        reason: "operator",
        step: record.id,
        tokens: 0,
        tokenSource: "unreadable",
      },
      now,
    )
    appendLog(
      runDir,
      commandLogRecord(
        "command_interrupted",
        record,
        null,
        null,
        interrupted.result.durationMs,
        interrupted.output,
      ),
      now,
    )
    if (kill.outcome === "failed") {
      appendLog(
        runDir,
        {
          event: "command_kill_failed",
          step: record.id,
          verb: "command",
          attempt: record.attempts,
          reason: "operator",
          code: kill.code,
        },
        now,
      )
    }
    writeCheckpoint(runDir, record.id, repoOf(state, runDir, stopInstance), now)
    return true
  }
  if (adoptReturn) {
    const returned =
      readReturn(runDir, record) ?? adoptMisnamedReturn(state, runDir, record, now)
    if (returned) {
      await acceptReturn(
        state,
        runDir,
        record,
        instanceOf(state, record.id),
        returned,
        now,
        deps,
      )
      return false
    }
  }
  let reading: TokenReading = { tokens: 0, source: "unreadable" }
  // Mark the status before the guard's early write so the persisted state is
  // one the prompt-hook guard accepts.
  record.status = "abandoned"
  if (record.sessionID) {
    const measured = await measuredUsage(deps, record.sessionID)
    if (measured !== null) countAttempt(state, record.sessionID, measured)
    reading = {
      tokens: measured ?? 0,
      source: measured !== null ? "measured" : "unreadable",
    }
    // Interrupt and verify the child before archiving it, so a post-stop
    // active session is logged rather than silently left to keep spending.
    await interruptChild(deps, runDir, now, record.sessionID, record.id)
    // The stop abandons this child, so the guard records and archives it in
    // the same transition that interrupts it.
    await abandonChild(state, runDir, now, deps, record.sessionID, record.id)
  }
  record.tokens = reading.tokens
  appendLog(
    runDir,
    {
      event: "stop",
      reason: "operator",
      step: record.id,
      tokens: reading.tokens,
      tokenSource: reading.source,
    },
    now,
  )
  const stoppedInstance = instanceOf(state, record.id)
  writeCheckpoint(
    runDir,
    record.id,
    stoppedInstance ? repoOf(state, runDir, stoppedInstance) : state.run.repo,
    now,
  )
  return true
}

/**
 * Apply the single verb a control file holds, then delete it. Returns true when
 * the verb was a step-scoped requeue, which ends the tick before `schedule` so
 * the requeued record stays pending until the next tick re-dispatches it.
 */
async function applyControl(
  state: RunState,
  runDir: string,
  now: number,
  deps: RuntimeDeps,
): Promise<boolean> {
  const raw = readText(controlPath(runDir))
  if (raw === null) return false
  let verb: string | null = null
  let step: string | null = null
  let session: string | null = null
  let text: string | null = null
  let budget: unknown = null
  try {
    const parsed = JSON.parse(raw) as {
      verb?: string
      step?: unknown
      session?: unknown
      text?: unknown
      budget?: unknown
    }
    verb = parsed.verb ?? null
    step = typeof parsed.step === "string" && parsed.step.length > 0 ? parsed.step : null
    session = typeof parsed.session === "string" && parsed.session.length > 0 ? parsed.session : null
    text = typeof parsed.text === "string" ? parsed.text : null
    budget = parsed.budget ?? null
  } catch {
    verb = null
  }
  try {
    unlinkSync(controlPath(runDir))
  } catch {
    // The file was already consumed; the verb below still applies once.
  }

  if (verb === "requeue") {
    if (step === null) {
      appendLog(runDir, { event: "requeue_ignored", reason: "missing step" }, now)
      return false
    }
    const record = state.steps[step]
    const status = record?.status
    if (
      record === undefined ||
      (status !== "dispatched" &&
        status !== "failed" &&
        status !== "abandoned" &&
        status !== "parked")
    ) {
      appendLog(
        runDir,
        { event: "requeue_ignored", step, status: status ?? "unknown" },
        now,
      )
      return false
    }
    if (record.status === "parked") {
      // A requeued parked step forgets its question and any recorded answer, so
      // the next dispatch starts fresh instead of consuming a stale answer.
      for (const path of [questionPath(runDir, record.id), answerPath(runDir, record.id)]) {
        try {
          unlinkSync(path)
        } catch {
          // The file was already absent.
        }
      }
      delete record.answered
      record.pendingAnswer = undefined
      record.lastReminderAt = undefined
      record.question = undefined
      resetStoppedRecord(record)
      // Restore the pre-park status only when no parked record remains,
      // matching `consumeAnswers`; a sibling still parked keeps the run waiting.
      if (!Object.values(state.steps).some((candidate) => candidate.status === "parked")) {
        let restored: RunStatus = "running"
        for (const candidate of Object.values(state.steps)) {
          if (candidate.preParkStatus === undefined) continue
          restored = candidate.preParkStatus
          candidate.preParkStatus = undefined
        }
        state.run.status = restored
        if (restored === "running") {
          delete state.run.stopReason
          delete state.run.stopDimension
          for (const candidate of Object.values(state.steps)) {
            if (candidate.status === "dispatched") continue
            closeBoundPause(candidate, now)
          }
          closeResolverWaits(state, now)
        }
      }
      appendLog(
        runDir,
        { event: "requeue", step: record.id, verb: instanceOf(state, record.id)?.verb },
        now,
      )
      return true
    }
    // A stopped or failed run is inert, and a paused run's pause is cleared the
    // way `resume` clears it, so the named record can re-dispatch on the next
    // tick when the budget allows (or the budget gate re-pauses with no dispatch).
    if (state.run.status === "stopped" || state.run.status === "failed") {
      delete state.run.stopReason
      delete state.run.stopDimension
      state.run.status = "running"
    } else if (state.run.status === "paused") {
      if (state.run.stopReason === "budget") {
        state.consumed = emptyCounters()
        state.budgetOrigin = now
      }
      delete state.run.stopReason
      delete state.run.stopDimension
      state.run.status = "running"
    }
    const instance = instanceOf(state, record.id)
    if (instance?.verb === "command") {
      // A command has no child session, so preempt its process group the way a
      // stop does before returning the record to pending.
      const key = commandKey(runDir, record.id, record.attempts)
      const handle = commandHandles.get(key)
      let kill: StrandedKillResult = { outcome: "already_gone" }
      if (handle !== undefined) {
        if (handle.exit === null) handle.child.killGroup("SIGKILL")
      } else {
        kill = await killStrandedCommandGroup(runDir, record, deps)
      }
      commandHandles.delete(key)
      record.status = "abandoned"
      const interrupted = interruptedCommandResult(runDir, record, instance, handle, now)
      record.command = interrupted.result
      appendLog(
        runDir,
        commandLogRecord(
          "command_interrupted",
          record,
          null,
          null,
          interrupted.result.durationMs,
          interrupted.output,
        ),
        now,
      )
      if (kill.outcome === "failed") {
        appendLog(
          runDir,
          {
            event: "command_kill_failed",
            step: record.id,
            verb: "command",
            attempt: record.attempts,
            reason: "requeue",
            code: kill.code,
          },
          now,
        )
      }
      resetStoppedRecord(record)
      appendLog(runDir, { event: "requeue", step: record.id, verb: "command" }, now)
      return true
    }
    const session = record.sessionID
    if (session !== undefined) {
      const measured = await measuredUsage(deps, session)
      if (measured !== null) countAttempt(state, session, measured)
      await interruptChild(deps, runDir, now, session, record.id)
    }
    // Reset before the abandon write so the early persisted state already reads
    // pending with the abandoned session recorded beside it.
    resetStoppedRecord(record)
    if (session !== undefined) {
      await abandonChild(state, runDir, now, deps, session, record.id)
    }
    appendLog(
      runDir,
      { event: "requeue", step: record.id, ...(session !== undefined ? { session } : {}) },
      now,
    )
    return true
  }

  if (verb === "budget") {
    const validated = validateBudgetPatch(budget)
    if (!validated.ok) {
      const error = validated.error
      appendLog(
        runDir,
        {
          event: "budget_ignored",
          ...(error.field !== undefined ? { field: error.field } : {}),
          reason: error.reason,
        },
        now,
      )
      return false
    }
    state.budget = { ...state.budget, ...validated.patch }
    appendLog(runDir, { event: "budget", fields: Object.keys(validated.patch) }, now)
    liftBudgetPause(state, runDir, now)
    return false
  }

  if (verb === "message") {
    if (session === null || text === null || text.length === 0) {
      appendLog(runDir, { event: "child_message_ignored", reason: "missing session or text" }, now)
      return false
    }
    const target = messageTargetInState(state, session)
    if (target === null) {
      const recorded = sessionRecordInState(state, session)
      appendLog(
        runDir,
        {
          event: "child_message_ignored",
          session,
          ...(recorded !== null
            ? { step: recorded.step, status: recorded.status, reason: "not_dispatched" }
            : { reason: "unknown_session" }),
        },
        now,
      )
      return false
    }
    try {
      await deps.spawner.prompt({ sessionID: session, text })
      appendLog(runDir, { event: "child_message", step: target.step, session }, now)
    } catch {
      appendLog(runDir, { event: "child_message_failed", step: target.step, session }, now)
    }
    return false
  }

  if (verb === "pause") {
    if (state.run.status === "running") {
      state.run.status = "paused"
      // The bound clock stops at the pause instant, not at the next tick, so the
      // interval between the two is never charged to an in-flight step.
      openDispatchedWaits(state, now)
      appendLog(runDir, { event: "pause" }, now)
      return false
    }
    // A control written outside the service still reaches a non-running run;
    // record that the pause was consumed without effect instead of dropping it.
    appendLog(runDir, { event: "pause_ignored", status: state.run.status }, now)
    return false
  }
  if (verb === "stop") {
    if (step !== null) {
      const record = state.steps[step]
      if (record === undefined || record.status !== "dispatched") {
        appendLog(
          runDir,
          { event: "stop_ignored", step, status: record?.status ?? "unknown" },
          now,
        )
        return false
      }
      await stopDispatchedRecord(state, runDir, record, now, deps, false)
      return false
    }
    // Every dispatched child with a valid written return is adopted instead of
    // being abandoned and interrupted; the rest are abandoned and interrupted so
    // a pool leaves no orphan running behind a stop.
    let loggedStop = false
    for (const record of Object.values(state.steps)) {
      if (record.status !== "dispatched") continue
      if (await stopDispatchedRecord(state, runDir, record, now, deps)) loggedStop = true
    }
    // A pending fold-conflict resolver is a dispatched child too: adopt a
    // written return, otherwise abandon and interrupt it, restore the target to
    // its pre-fold state, and let the folding step's on_error policy apply.
    for (const record of Object.values(state.steps)) {
      const resolver = record.foldResolver
      if (resolver?.status !== "pending") continue
      const returned = readResolverReturn(runDir, resolver)
      if (returned) {
        await adoptResolverReturn(state, runDir, record, resolver, returned, now, deps)
        continue
      }
      let measured: number | null = null
      if (resolver.sessionID !== undefined) {
        measured = await measuredUsage(deps, resolver.sessionID)
        if (measured !== null) countAttempt(state, resolver.sessionID, measured)
        await interruptChild(deps, runDir, now, resolver.sessionID, resolver.resolverStep)
        await abandonChild(state, runDir, now, deps, resolver.sessionID, resolver.resolverStep)
      }
      resolver.tokens = measured ?? 0
      failFoldResolver(
        state,
        runDir,
        record,
        resolver,
        "stopped",
        "fold conflict resolver stopped by operator",
        now,
      )
    }
    for (const [key, fold] of Object.entries(state.laneFolds ?? {})) {
      const resolver = fold.resolver
      if (resolver?.status !== "pending") continue
      const returned = readResolverReturn(runDir, resolver)
      if (returned) {
        await adoptCompletionResolverReturn(state, runDir, key, resolver, returned, now, deps)
        continue
      }
      let measured: number | null = null
      if (resolver.sessionID !== undefined) {
        measured = await measuredUsage(deps, resolver.sessionID)
        if (measured !== null) countAttempt(state, resolver.sessionID, measured)
        await interruptChild(deps, runDir, now, resolver.sessionID, resolver.resolverStep)
        await abandonChild(state, runDir, now, deps, resolver.sessionID, resolver.resolverStep)
      }
      resolver.tokens = measured ?? 0
      failCompletionFoldResolver(
        state,
        runDir,
        key,
        resolver,
        "stopped",
        "fold conflict resolver stopped by operator",
        now,
      )
    }
    state.run.status = "stopped"
    state.run.stopReason = "operator"
    delete state.run.stopDimension
    if (!loggedStop) {
      appendLog(
        runDir,
        { event: "stop", reason: "operator", tokens: 0, tokenSource: "unreadable" },
        now,
      )
    }
    return false
  }
  if (
    verb === "resume" &&
    (state.run.status === "paused" ||
      state.run.status === "stopped" ||
      state.run.status === "failed")
  ) {
    const wasStopped = state.run.status === "stopped" || state.run.status === "failed"
    // The reason a stop recorded decides how `resumeStopped` re-exits the
    // repeat that stopped the run, so it is read before the resume clears it.
    const stopReason = state.run.stopReason
    if (state.run.stopReason === "budget") {
      state.consumed = emptyCounters()
      state.budgetOrigin = now
    } else if (wasStopped) {
      // A stopped run keeps its iterations, tokens, and wallclock origin, but a
      // streak that reached the consecutive-error cap must not pause the run
      // again on the very next tick.
      state.consumed = countVerified(state.consumed)
    }
    delete state.run.stopReason
    delete state.run.stopDimension
    state.run.status = "running"
    // A resume clears each terminal per-lane fold marker so the next tick
    // retries that lane's fold with a fresh three-attempt budget, while
    // reconciliation clears an already-integrated lane's stale state. A
    // settle-time fold failure in a `worktree` block has no terminal lane fold,
    // so its `fold_failed` retention clears alongside those entries; a `retain`,
    // `dirty`, or `abandoned` retention not tied to a terminal lane fold
    // survives the resume.
    const terminalFoldKeys = new Set<string>()
    if (state.laneFolds !== undefined) {
      for (const [key, entry] of Object.entries(state.laneFolds)) {
        if (entry.terminal !== true) continue
        terminalFoldKeys.add(key)
        if (entry.step !== undefined) {
          const foldingRecord = state.steps[entry.step]
          if (foldingRecord !== undefined) {
            delete foldingRecord.foldStatus
            delete foldingRecord.foldErrorClass
            delete foldingRecord.summary
          }
        }
        delete state.laneFolds[key]
      }
      if (Object.keys(state.laneFolds).length === 0) delete state.laneFolds
    }
    if (state.retainedWorktrees !== undefined) {
      for (const [key, retained] of Object.entries(state.retainedWorktrees)) {
        if (terminalFoldKeys.has(key) || retained.reason === "fold_failed") {
          delete state.retainedWorktrees[key]
        }
      }
      if (Object.keys(state.retainedWorktrees).length === 0) delete state.retainedWorktrees
    }
    appendLog(runDir, { event: "resume" }, now)
    // A stopped run is inert, so an edit made while it was stopped has not been
    // adopted. Apply it here, before `resumeStopped` re-exits the repeat that
    // stopped the run, so a widened cap re-opens the rounds instead of the
    // resume exiting them. The reload sits before `reconcile` only on this
    // path, where the stop has already settled every dispatched record, so no
    // in-flight child loses the bound it was dispatched with.
    if (wasStopped) hotSwap(state, runDir, now)
    // A `do` loop already at its `max_rounds` gets one more round on either
    // resume path, so a budget pause at the cap still dispatches the next item.
    for (const instance of state.instances) {
      if (instance.verb !== "do") continue
      if (state.steps[instance.id]?.status === "pending") grantDoResumeRound(state, runDir, instance, now)
    }
    if (wasStopped) await resumeStopped(state, runDir, now, deps, stopReason)
  }
  return false
}

/**
 * Adopt a still-parked record when a stopped run resumes: the record waits for
 * its answer, so the run moves to `awaiting_operator` and the answer's later
 * restore lands `running`. Clears the recorded pre-park status on every parked
 * record, as the answered-parked adoption does, and reports whether any record
 * was parked.
 */
function adoptParkedOnResume(state: RunState): boolean {
  const parked = Object.values(state.steps).filter((record) => record.status === "parked")
  if (parked.length === 0) return false
  for (const record of parked) record.preParkStatus = undefined
  state.run.status = "awaiting_operator"
  return true
}

/**
 * Put a stopped run's records back into a runnable shape. A stop leaves one of
 * two shapes behind: a `failed` or `abandoned` record to re-dispatch, or a
 * terminal record whose repeat already reached its round cap. The second shape
 * must exit that repeat and let every enclosing repeat decide its own round; the
 * first is simply cleared so it re-dispatches with a fresh retry counter.
 */
async function resumeStopped(
  state: RunState,
  runDir: string,
  now: number,
  deps: RuntimeDeps,
  stopReason: string | undefined,
): Promise<void> {
  for (const record of Object.values(state.steps)) {
    if (record.status !== "failed" && record.status !== "abandoned") continue
    resetStoppedRecord(record)
  }

  const instance =
    state.instances.find((candidate) => candidate.id === state.stopAt) ??
    state.instances[positionOf(state)]
  // Every resume consumes the target it looked up, so a later operator stop —
  // which sets no target of its own — cannot inherit an earlier stop's record
  // and apply its repeat-exit walk on resume. The exit walk below writes a
  // fresh `stopAt` when it re-stops an enclosing repeat.
  delete state.stopAt
  if (!instance) {
    adoptParkedOnResume(state)
    return
  }
  const record = state.steps[instance.id]
  if (record && record.status === "pending" && instance.verb === "do") {
    grantDoResumeRound(state, runDir, instance, now)
    adoptParkedOnResume(state)
    return
  }
  // Only the `on_unmet` stop owns a repeat-exit walk; any other stop resumes the
  // step that stopped it without touching the enclosing repeat's rounds.
  if (stopReason !== "on_unmet") {
    adoptParkedOnResume(state)
    return
  }
  if (!record || (record.status !== "done" && record.status !== "skipped")) {
    adoptParkedOnResume(state)
    return
  }

  const frames = framesOf(instance)
  if (frames.length === 0) {
    adoptParkedOnResume(state)
    return
  }
  const decided = new Set(state.decidedRounds ?? [])
  // The stop came from the innermost repeat's `on_unmet`; exit that repeat and
  // let every enclosing frame whose round ends here decide its own round.
  const innermost = frames[frames.length - 1]
  // A reload that widened the stopping repeat's cap already dropped its decided
  // rounds and cleared its exhaustion record, so re-exiting it here would re-add
  // the entries and re-skip the rounds the widened cap materialized as pending.
  // The stop may be recorded for an enclosing frame rather than the innermost
  // one, so the early return covers only a stop whose repeat the reload already
  // cleared; any frame still marked exhausted falls through to the exit walk.
  const exhausted = state.exhaustedRepeats ?? []
  if (!frames.some((frame) => exhausted.includes(frame.repeat.key))) {
    state.decidedRounds = [...decided]
    adoptParkedOnResume(state)
    return
  }
  exitRepeat(state, instance, innermost, decided, false)
  let end = innermost.repeatEndIndex
  for (let i = frames.length - 2; i >= 0; i--) {
    const frame = frames[i]
    // Only a round that ends where the exited repeat ended is complete; an outer
    // body that continues past this point runs on normally.
    if (frame.roundEndIndex !== end) continue
    if (evaluatePredicate(state, frame.repeat, frame.roundStartIndex, frame.roundEndIndex)) {
      exitRepeat(state, instance, frame, decided, false)
      end = frame.repeatEndIndex
      continue
    }
    if (frame.repeat.round >= frame.repeat.maxRounds) {
      if (frame.repeat.onUnmet === "skip") {
        appendLog(runDir, { event: "repeat_unmet", repeat: frame.repeat.id, policy: "skip" }, now)
        exitRepeat(state, instance, frame, decided, false)
        end = frame.repeatEndIndex
        continue
      }
      if (frame.repeat.onUnmet === "abandon") {
        appendLog(runDir, { event: "repeat_unmet", repeat: frame.repeat.id, policy: "abandon" }, now)
        exitRepeat(state, instance, frame, decided, true)
        end = frame.repeatEndIndex
        continue
      }
      if (frame.repeat.onUnmet === "escalate") {
        decided.add(`${frame.repeat.key}#${frame.repeat.round}`)
        const deciding = state.instances[frame.roundEndIndex] ?? instance
        const target = state.steps[deciding.id]
        if (target) {
          await park(
            state,
            runDir,
            target,
            deciding,
            { text: `Repeat ${frame.repeat.id} never met ${frame.repeat.until}`, context: frame.repeat.until },
            now,
            deps,
          )
          target.settleAs = "done"
        }
        state.decidedRounds = [...decided]
        return
      }
      // The `on_unmet: stop` this resume is undoing already decided an enclosing
      // frame's round and marked it exhausted, so that frame exits here instead
      // of stopping the run again; a frame the run has not decided keeps the
      // stop branch.
      if (
        stopReason === "on_unmet" &&
        (state.exhaustedRepeats ?? []).includes(frame.repeat.key)
      ) {
        exitRepeat(state, instance, frame, decided, false)
        end = frame.repeatEndIndex
        continue
      }
      decided.add(`${frame.repeat.key}#${frame.repeat.round}`)
      state.run.status = "stopped"
      state.run.stopReason = "on_unmet"
      delete state.run.stopDimension
      markExhausted(state, frame.repeat.key)
      state.stopAt = instance.id
      appendLog(runDir, { event: "repeat_unmet", repeat: frame.repeat.id, policy: "stop" }, now)
      state.decidedRounds = [...decided]
      return
    }
    // The frame has rounds left, so it runs its next one; the next round's
    // instances are pending and become eligible on the next scheduling pass.
  }
  state.decidedRounds = [...decided]
  adoptParkedOnResume(state)
}

/**
 * Accept one return for a dispatched record: mark it returned, apply a pick's
 * selection, count the attempt's tokens, and log the `return`. A canonical read
 * and an adopted misnamed file both land here, so token counting, pick
 * validation, and the `returned` status have one implementation.
 */
async function acceptReturn(
  state: RunState,
  runDir: string,
  record: StepRecord,
  instance: StepInstance | undefined,
  returned: MailboxReturn,
  now: number,
  deps: RuntimeDeps,
): Promise<void> {
  record.status = "returned"
  record.returnStatus = returned.status
  record.summary = returned.summary
  record.classifierInput = undefined
  const payload = storeReturnPayload(runDir, record.id, record.attempts, returned)
  if (payload.summaryPayload !== undefined) record.summaryPayload = payload.summaryPayload
  else delete record.summaryPayload
  if (typeof returned.findings === "string" && returned.findings.trim().length > 0) {
    record.findings = returned.findings
    if (payload.findingsPayload !== undefined) record.findingsPayload = payload.findingsPayload
    else delete record.findingsPayload
  } else {
    delete record.findings
    delete record.findingsPayload
  }
  delete record.lostReturn
  // The session's measured usage wins; the mailbox's self-report is the
  // fallback when the session's usage is unreadable.
  const measured = await measuredUsage(deps, record.sessionID)
  const tokens = measured ?? selfReported(returned.tokens)
  const source: TokenReading["source"] = measured !== null ? "measured" : "self_report"
  record.tokens = tokens
  if (returned.question) record.question = returned.question
  if (instance?.verb === "pick" && returned.status === "ok") {
    const selected = returned.selected
    if (selected === null) {
      state.picked = null
    } else if (typeof selected === "string") {
      const item = taskItemAt(instance ? repoOf(state, runDir, instance) : state.run.repo, selected)
      const handled = Object.values(state.doLoops ?? {}).flatMap((loop) => loop.handled)
      if (item === null) {
        record.returnStatus = "failed"
        record.summary = `pick returned an unknown task path: ${selected}`
        delete record.summaryPayload
      } else if (handled.includes(item.path ?? item.id)) {
        record.returnStatus = "failed"
        record.summary = `pick returned an already handled task: ${selected}`
        delete record.summaryPayload
      } else {
        const allowed = pickedStatusFilter(state, instance)
        const status = item.meta?.status ?? ""
        if (allowed !== null && !allowed.includes(status)) {
          // A pick outside the loop's filter fails here, so `on_error`
          // applies to the pick step instead of the loop reading an empty
          // set and ending as a success while eligible work remains.
          record.returnStatus = "failed"
          record.summary = `pick returned a task outside the loop's status filter (${allowed.join(", ")}): ${selected} has status ${status || "none"}`
          delete record.summaryPayload
        } else {
          state.picked = item
        }
      }
    } else {
      record.returnStatus = "failed"
      record.summary = "pick returned no selected task path"
      delete record.summaryPayload
    }
  }
  countAttempt(state, record.sessionID, tokens, measured !== null ? "measured" : "self_report")
  // The duration is measured at the tick that reads the mailbox, not when the
  // child wrote it, so it overstates the child's own wall time by up to one
  // tick interval and any downtime between the write and the read. The report
  // is a bound-setting measurement, not a stopwatch.
  appendLog(
    runDir,
    {
      event: "return",
      step: record.id,
      verb: instance?.verb,
      attempt: record.attempts,
      status: record.returnStatus,
      ...(instance?.verb === "pick"
        ? { selected: typeof returned.selected === "string" ? returned.selected : null }
        : {}),
      tokens,
      tokenSource: source,
      durationMs: now - (record.dispatchedAt ?? now),
    },
    now,
  )
}

/**
 * The one nudge a dispatched child gets when its own liveness read says nothing
 * is running and it has written no return. It restates the step, the session,
 * and the session-scoped mailbox path so the child can return without re-reading
 * its brief, and it claims only what the tick observed: no live subagent and no
 * background work held. The liveness read includes a running shell job in the
 * session history, so the claim covers a shell the idle hook missed too.
 */
function nudgeText(runDir: string, record: StepRecord): string {
  return (
    `Nothing is running for session ${record.sessionID ?? "unknown"} as far as the runtime's liveness read shows: ` +
    `no live subagent and no background work held. Your wait is over, so do not redo any work. ` +
    `Write your return now for Step id: ${record.id} with the macro_return tool, ` +
    `or write the file ${sessionMailboxPath(runDir, record.id, record.sessionID ?? "unknown", record.attempts)}`
  )
}

/**
 * The one warning a dispatched child gets when it has consumed most of its bound
 * with no return. It names the step, the consumed and bound time, asks for a
 * checkpoint, and asks for the return now. It is advisory: the bound branch
 * remains the only kill, so a legitimately long-running child is warned and then
 * handled exactly as before.
 */
function boundWarningText(
  runDir: string,
  record: StepRecord,
  consumedMs: number,
  boundMs: number,
): string {
  return (
    `Bound warning: Step id: ${record.id} has used ${(consumedMs / 60_000).toFixed(1)} of its ` +
    `${(boundMs / 60_000).toFixed(1)} minute bound with no return. Stop waiting or sleeping, write a ` +
    `checkpoint of what you have established, and return now: call the macro_return tool with ` +
    `status "ok" and the partial result plus what remains, or status "failed" and a question naming ` +
    `the blocker, or write the file ${sessionMailboxPath(runDir, record.id, record.sessionID ?? "unknown", record.attempts)}. Do not poll or wait for a clock ` +
    `time; the bound kills the step when it runs out.`
  )
}

/**
 * Fail a dispatched record whose child went idle with no return. The second
 * grace window and a nudge whose prompt throws both land here, so the attempt's
 * measured usage is counted, the record is marked failed, and `owedAction`
 * makes `settleAll` apply the step's `on_error` policy. A return that lands
 * after the failure still belongs to the failed attempt, so `lostReturn` marks
 * the window for the retry dispatch to adopt it.
 */
async function failMissingReturn(
  state: RunState,
  runDir: string,
  record: StepRecord,
  instance: StepInstance,
  childState: ChildState,
  now: number,
  deps: RuntimeDeps,
  logMissing = true,
): Promise<void> {
  const measured = await measuredUsage(deps, record.sessionID)
  if (measured !== null) countAttempt(state, record.sessionID, measured)
  record.tokens = measured ?? 0
  record.status = "failed"
  record.returnStatus = "failed"
  record.summary = `child ${record.sessionID ?? "unknown"} went idle with outcome ${childState.outcome ?? "unknown"} and wrote no return`
  delete record.summaryPayload
  record.classifierInput = childState.idleError ?? undefined
  record.owedAction = "failure"
  record.lostReturn = true
  // A lost return is an interrupt-free terminal site, so this is the session's
  // first guard; it is recorded and archived before the early return below.
  if (record.sessionID) await abandonChild(state, runDir, now, deps, record.sessionID, record.id)
  if (!logMissing) return
  appendLog(
    runDir,
    {
      event: "return_missing",
      step: record.id,
      verb: instance.verb,
      attempt: record.attempts,
      session: record.sessionID,
      outcome: childState.outcome,
      idleAt: childState.idleAt,
      durationMs: now - (record.dispatchedAt ?? now),
    },
    now,
  )
}

/**
 * Promote a dispatched step to returned when its current child's mailbox exists,
 * either at the canonical path or written to a misnamed file in `mailbox/`.
 */
async function reconcile(
  state: RunState,
  runDir: string,
  now: number,
  deps: RuntimeDeps,
): Promise<void> {
  const instances = instanceMap(state)
  for (const record of Object.values(state.steps)) {
    if (record.status !== "dispatched") continue
    if (record.backoffUntil !== undefined && now < record.backoffUntil) continue
    // The mode guards only a child the host may have resumed: one already
    // dispatched when this instance claimed the run. A child this process
    // dispatched carries a later `dispatchedAt`, so its lost return and its
    // bound are reconciled normally instead of being skipped for the rest of
    // the run.
    const supervise = deps.superviseOnly?.(runDir, record.dispatchedAt) === true
    const instance = instances.get(record.id)
    if (instance?.verb === "command") {
      await reconcileCommand(state, runDir, record, instance, now, deps)
      continue
    }
    const returned =
      readReturn(runDir, record) ?? adoptMisnamedReturn(state, runDir, record, now)
    if (returned) {
      await acceptReturn(state, runDir, record, instance, returned, now, deps)
      continue
    }
    if (!instance) continue
    const dispatchedAt = record.dispatchedAt ?? now
    // A paused run, an awaiting-operator run, and a child blocked on a question
    // all stop this record's bound clock. The wait's transition sites open the
    // interval at the transition instant; this per-tick check opens it for a
    // wait that has no transition of its own and closes it once the wait ends.
    const runWaiting =
      state.run.status === "paused" || state.run.status === "awaiting_operator"
    // A run already waiting on the operator needs no permission read: the wait
    // is true regardless of the child's own question.
    const childWaiting = runWaiting ? false : await questionWaiting(deps, record)
    if (runWaiting || childWaiting) {
      if (record.boundPausedAt === undefined) {
        // A wait first seen through the child's question opens at the previous
        // tick, so the stretch before this tick is not charged to the bound and
        // a bound shorter than one tick interval never fires on the ask.
        const openedAt =
          !runWaiting && childWaiting
            ? Math.max(dispatchedAt, state.run.lastTickAt ?? dispatchedAt)
            : now
        record.boundPausedAt = openedAt
      }
    } else if (record.boundPausedAt !== undefined) {
      closeBoundPause(record, now)
    }
    // A dispatched child that has consumed most of its bound with no return gets
    // one warning, so a step burning its bound on a sleep or a stalled wait is
    // visible before the bound kills it. It fires regardless of the liveness
    // read, never sets `nudgedAt`, never fails the step, and swallows a failed
    // prompt so the record stays dispatched; the bound branch below is still the
    // only kill. The consumed value is the pause-excluded bound clock, so time
    // spent paused or awaiting an operator answer never counts toward it, and an
    // open excluded interval suppresses the warning entirely: the elapsed value
    // still charges the stretch since the previous tick, so a pause consumed on
    // the tick that first crosses the fraction would otherwise warn a child
    // whose clock the operator has just frozen.
    const boundConsumed = boundElapsedMs(record, now)
    if (
      !supervise &&
      record.boundWarned !== true &&
      record.sessionID !== undefined &&
      record.boundPausedAt === undefined &&
      boundConsumed >= instance.boundMs * BOUND_WARN_FRACTION &&
      boundConsumed <= instance.boundMs
    ) {
      record.boundWarned = true
      appendLog(
        runDir,
        {
          event: "bound_warning",
          step: record.id,
          verb: instance.verb,
          attempt: record.attempts,
          consumedMs: boundConsumed,
          boundMs: instance.boundMs,
        },
        now,
      )
      try {
        await deps.spawner.prompt({
          sessionID: record.sessionID,
          text: boundWarningText(runDir, record, boundConsumed, instance.boundMs),
        })
      } catch {
        // The warning is advisory; a session that cannot be woken stays
        // dispatched and the bound branch below remains the only kill.
      }
    }
    // A child that finished its turn and wrote no return is a lost return, not
    // work still in progress. Its session reports the outcome and busy/idle
    // times; the idle hook and the session history report the background work
    // those times cannot see, including a running shell job. A busy child, a
    // retrying one, or one whose own shells or subagents still run keeps
    // waiting, and the step bound stays the last resort below. Both gates read
    // the pause-excluded bound clock, so a budget pause does not push a child
    // past the ceiling and disable the grace path. A bound shorter than the
    // grace period keeps its own branch, so a lost child under a tight bound is
    // still retried before this check can see it.
    if (
      !runWaiting &&
      !childWaiting &&
      boundConsumed >= RETURN_GRACE_MS &&
      boundConsumed <= instance.boundMs
    ) {
      const childState = await childStateOf(deps, record.sessionID, runDir)
      if (childState !== null && record.sessionID !== undefined) {
        if (childState.activity !== undefined) record.activity = childState.activity
        if (childState.background) {
          setBackgroundFlag(state, record.sessionID, true)
        } else if (childState.backgroundObserved) {
          setBackgroundFlag(state, record.sessionID, false)
        }
        // In supervise-only mode this read is the whole point: the background
        // flags stay current, but the nudge and the lost-return failure are the
        // re-dispatch paths the mode exists to keep off.
        if (supervise) continue
        // A marker-held lane child, a hook-reported shell, and an unreadable
        // session tree each hold the step. `liveDescendant === null` is an
        // unknown read, not an idle tree, so it neither fails the child nor
        // invites the nudge's claim that nothing is running.
        const backgroundHeld =
          childState.background ||
          record.background === true ||
          childState.liveDescendant !== false
        const idle =
          childState.idleAt !== null &&
          (childState.busyAt === null || childState.idleAt >= childState.busyAt)
        if (!backgroundHeld && idle) {
          // A child already idle-failed on a non-policy error (for example a
          // `run_backoff` provider error) never ran its brief, so nudging it
          // would only restart a turn the provider already rejected. Fail it
          // through the missing-return path on this tick so the classified
          // policy takes over instead.
          const idleFailedNonPolicy =
            childState.outcome === "failed" &&
            classify(childState.idleError ?? "").response !== "policy"
          // One nudge per dispatch: a definite idle child with no live work and
          // no return gets one prompt asking for its return. The failure is then
          // measured from that nudge, not from `idleAt`, because `idleAt` keeps
          // its old value while the nudged execution runs.
          if (
            record.nudgedAt === undefined &&
            now - (childState.idleAt ?? now) >= RETURN_GRACE_MS &&
            childState.liveDescendant === false
          ) {
            if (idleFailedNonPolicy) {
              await failMissingReturn(state, runDir, record, instance, childState, now, deps)
              continue
            }
            try {
              await deps.spawner.prompt({ sessionID: record.sessionID, text: nudgeText(runDir, record) })
            } catch {
              // The session cannot be woken, so the step fails on this tick and
              // its `on_error` policy applies as for any other failure.
              appendLog(
                runDir,
                {
                  event: "nudge_failed",
                  step: record.id,
                  attempt: record.attempts,
                  session: record.sessionID,
                },
                now,
              )
              await failMissingReturn(state, runDir, record, instance, childState, now, deps, false)
              continue
            }
            record.nudgedAt = now
            appendLog(
              runDir,
              {
                event: "return_nudged",
                step: record.id,
                attempt: record.attempts,
                session: record.sessionID,
              },
              now,
            )
            continue
          }
          if (record.nudgedAt !== undefined && now - record.nudgedAt >= RETURN_GRACE_MS) {
            await failMissingReturn(state, runDir, record, instance, childState, now, deps)
            continue
          }
        }
      }
    }
    if (boundElapsedMs(record, now) <= instance.boundMs) continue
    // A supervised child may be the one the host resumed, so the bound never
    // interrupts, archives, re-pends, or fails it here. The operator's
    // `macro resume` clears the mode and lets this path run normally.
    if (supervise) continue

    // An attempt killed at its bound is counted here, before the record is
    // retried or failed, whether or not this branch interrupts it. A `null`
    // read leaves the session uncounted, so its late mailbox still contributes
    // when `dispatch` moves it aside.
    const overrunMeasured = await measuredUsage(deps, record.sessionID)
    if (overrunMeasured !== null) countAttempt(state, record.sessionID, overrunMeasured)
    const overrunTokens = overrunMeasured ?? 0
    const overrunSource: TokenReading["source"] =
      overrunMeasured !== null ? "measured" : "unreadable"

    if (record.retries < 1) {
      if (record.sessionID) {
        // The retry archives the attempt's session before re-dispatching, so it
        // joins the guard, is archived, and is then cleared only when the host
        // archived or removed it: the step's next attempt gets a fresh session,
        // while a host that refused both keeps the record guarding the old one.
        recordAbandonedSession(state, record.sessionID, record.id)
        await interruptChild(deps, runDir, now, record.sessionID, record.id)
        if (await archiveAbandonedChild(deps, runDir, record.sessionID)) {
          clearAbandonedSession(state, record.sessionID)
        }
      }
      // Checkpoint the killed attempt before the retry is queued, so the retry
      // can read what the previous attempt established instead of re-deriving
      // it. A failed write leaves no path to hand over and does not block the
      // retry; the overrun line then omits the path.
      const overrunCheckpoint = checkpointOverrun(state, runDir, instance, record, now)
      const overrunDuration = now - dispatchedAt
      record.retries += 1
      if (overrunCheckpoint !== null) {
        record.priorAttempt = {
          verb: instance.verb,
          durationMs: overrunDuration,
          tokens: overrunTokens,
          tokenSource: overrunSource,
          checkpointPath: overrunCheckpoint,
          forAttempt: record.attempts + 1,
        }
      } else {
        delete record.priorAttempt
      }
      record.status = "pending"
      record.backoffUntil = undefined
      record.settledActionApplied = false
      record.tokens = overrunTokens
      appendLog(
        runDir,
        {
          event: "bound_overrun",
          step: record.id,
          verb: instance.verb,
          attempt: record.attempts,
          retries: record.retries,
          tokens: overrunTokens,
          tokenSource: overrunSource,
          durationMs: overrunDuration,
          ...(overrunCheckpoint !== null ? { checkpoint: overrunCheckpoint } : {}),
        },
        now,
      )
      continue
    }
    record.status = "failed"
    record.returnStatus = "failed"
    record.summary = "child produced no return past its bound"
    delete record.summaryPayload
    record.owedAction = "failure"
    record.tokens = overrunTokens
    // The terminal overrun interrupts and verifies the child before recording
    // and archiving it, so a still-running turn is logged rather than left to
    // keep spending behind an archived session.
    if (record.sessionID) {
      await interruptChild(deps, runDir, now, record.sessionID, record.id)
      await abandonChild(state, runDir, now, deps, record.sessionID, record.id)
    }
    const terminalCheckpoint = checkpointOverrun(state, runDir, instance, record, now)
    appendLog(
      runDir,
      {
        event: "bound_overrun",
        step: record.id,
        verb: instance.verb,
        attempt: record.attempts,
        retries: record.retries,
        tokens: overrunTokens,
        tokenSource: overrunSource,
        durationMs: now - dispatchedAt,
        status: "failed",
        ...(terminalCheckpoint !== null ? { checkpoint: terminalCheckpoint } : {}),
      },
      now,
    )
  }
  await reconcileFoldResolvers(state, runDir, now, deps)
}

/** The synthetic step id and mailbox name a folding step's resolver uses. */
function resolverStepId(stepId: string): string {
  return `${stepId}.fold-resolver`
}

/** A fold-conflict resolver's mailbox return, untrusted until validated. */
interface ResolverReturn {
  readonly status: "ok" | "failed"
  readonly summary: string
  readonly tokens?: unknown
}

/** Read and validate the resolver child's mailbox return for this session. */
function readResolverReturn(
  runDir: string,
  resolver: FoldResolverRecord,
): ResolverReturn | null {
  if (resolver.sessionID === undefined) return null
  const value = readJson<unknown>(mailboxPath(runDir, resolver.resolverStep))
  if (typeof value !== "object" || value === null) return null
  const candidate = value as Record<string, unknown>
  if (candidate.step !== resolver.resolverStep) return null
  if (candidate.session !== resolver.sessionID) return null
  if (candidate.status !== "ok" && candidate.status !== "failed") return null
  if (typeof candidate.summary !== "string") return null
  return candidate as unknown as ResolverReturn
}

/** The brief a fold-conflict resolver child receives. */
function foldResolverPrompt(input: {
  readonly resolverStep: string
  readonly target: string
  readonly targetBranch: string
  readonly laneBranch: string
  readonly commits: readonly string[]
  readonly paths: readonly string[]
  readonly mailbox: string
}): string {
  const paths = input.paths.map((path) => `- ${path}`).join("\n")
  return [
    "A lane fold hit a genuine git cherry-pick conflict in the target worktree and needs you to resolve it.",
    "",
    `Step id: ${input.resolverStep}`,
    `Lane branch: ${input.laneBranch}`,
    `Target worktree: ${input.target}`,
    `Target branch: ${input.targetBranch}`,
    `Commit range (oldest first): ${input.commits.join(" ")}`,
    "Conflicting files:",
    paths,
    "",
    "The cherry-pick is paused mid-sequence with conflict markers in the conflicting files. Resolve every conflict in this target worktree, stage each resolved file with git add, and continue the cherry-pick (git -c core.editor=true cherry-pick --continue) until every selected commit is applied. Do not abort the cherry-pick, do not overwrite unrelated uncommitted work, do not run another macro, and run the relevant verification for the changed files.",
    "",
    "Version lockstep rule: when resolving version lines in plugin or marketplace manifests, raise one plugin's versions together across plugins/<plugin>/.codex-plugin/plugin.json, plugins/<plugin>/.claude-plugin/plugin.json, and that plugin's entry in .agents/plugins/marketplace.json and .claude-plugin/marketplace.json. Keep each plugin's four surfaces at one version, while different plugins keep their own versions.",
    "",
    `Report what changed, then return status "ok" with a summary of the resolution and verification or status "failed" with a summary naming the blocker, using Step id: ${input.resolverStep} or write the file ${input.mailbox}`,
  ].join("\n")
}

type ResolverStartResult =
  | { readonly ok: true; readonly resolver: FoldResolverRecord }
  | { readonly ok: false; readonly message: string; readonly resolver: FoldResolverRecord }

/**
 * Spawn one fold-conflict resolver child, prompt it with the resolver brief, and
 * return its pending or failed record. On a dispatch error the target is
 * restored to its pre-fold state and the returned record is already failed, so
 * the step and completion-fold callers record the outcome on their own carrier.
 */
async function startFoldResolver(
  state: RunState,
  runDir: string,
  key: string,
  stepId: string,
  resolverStep: string,
  boundMs: number,
  conflict: FoldConflict,
  now: number,
  deps: RuntimeDeps,
): Promise<ResolverStartResult> {
  const base = {
    step: stepId,
    lane: key,
    resolverStep,
    target: conflict.target,
    branch: conflict.branch,
    commits: [...conflict.commits],
    paths: [...conflict.paths],
    preHead: conflict.preHead,
    error: conflict.error,
    boundMs,
  }
  let sessionID: string
  try {
    if (deps.agentExists && !(await deps.agentExists(state.run.childAgent))) {
      throw new Error(`agent: Missing key '${state.run.childAgent}'`)
    }
    sessionID = await deps.spawner.create({
      agent: state.run.childAgent,
      directory: conflict.target,
    })
  } catch (error) {
    abortFold({ target: conflict.target, preHead: conflict.preHead })
    const message = error instanceof Error ? error.message : String(error)
    const resolver: FoldResolverRecord = {
      status: "failed",
      ...base,
      outcome: "dispatch_failed",
      summary: message,
      finishedAt: now,
    }
    appendLog(
      runDir,
      {
        event: "fold_resolver_failed",
        step: stepId,
        lane: key,
        outcome: "dispatch_failed",
        error: message,
      },
      now,
    )
    return { ok: false, message, resolver }
  }

  const resolver: FoldResolverRecord = {
    status: "pending",
    ...base,
    sessionID,
    dispatchedAt: now,
  }
  state.consumed = countDispatch(state.consumed)
  const mailbox = mailboxPath(runDir, resolverStep)
  if (existsSync(mailbox)) {
    try {
      unlinkSync(mailbox)
    } catch {
      // A stale resolver mailbox is replaced by the child's own return.
    }
  }
  const text = foldResolverPrompt({
    resolverStep,
    target: conflict.target,
    targetBranch: conflict.branch,
    laneBranch: laneBranch(state.run.id, key),
    commits: conflict.commits,
    paths: conflict.paths,
    mailbox,
  })
  try {
    await deps.spawner.prompt({ sessionID, text })
  } catch (error) {
    const measured = await measuredUsage(deps, sessionID)
    if (measured !== null) countAttempt(state, sessionID, measured)
    resolver.tokens = measured ?? 0
    await interruptChild(deps, runDir, now, sessionID, resolverStep)
    await abandonChild(state, runDir, now, deps, sessionID, resolverStep)
    const message = error instanceof Error ? error.message : String(error)
    const abortError = abortFold({ target: conflict.target, preHead: conflict.preHead })
    resolver.status = "failed"
    resolver.outcome = "dispatch_failed"
    resolver.summary = message
    delete resolver.summaryPayload
    resolver.finishedAt = now
    appendLog(
      runDir,
      {
        event: "fold_resolver_failed",
        step: stepId,
        lane: key,
        session: sessionID,
        outcome: "dispatch_failed",
        error: message,
        tokens: resolver.tokens,
        ...(abortError ? { abortError } : {}),
      },
      now,
    )
    return { ok: false, message, resolver }
  }
  appendLog(
    runDir,
    {
      event: "fold_resolver_dispatched",
      step: stepId,
      lane: key,
      session: sessionID,
      target: conflict.target,
      branch: conflict.branch,
      commits: conflict.commits,
      paths: conflict.paths,
    },
    now,
  )
  return { ok: true, resolver }
}

/**
 * Dispatch one resolver child for a genuine fold conflict left paused in the
 * target. Returns true when the resolver was dispatched and the folding step is
 * held pending; on a dispatch error the target is restored and the resolver is
 * recorded failed so the caller applies the step's on_error policy.
 */
async function dispatchFoldResolver(
  state: RunState,
  runDir: string,
  instance: StepInstance,
  record: StepRecord,
  key: string,
  conflict: FoldConflict,
  now: number,
  deps: RuntimeDeps,
): Promise<boolean> {
  const resolverStep = resolverStepId(instance.id)
  const boundMs = instance.boundMs ?? 30 * 60 * 1000
  const started = await startFoldResolver(
    state,
    runDir,
    key,
    instance.id,
    resolverStep,
    boundMs,
    conflict,
    now,
    deps,
  )
  record.foldResolver = started.resolver
  if (!started.ok) return false
  record.status = "returned"
  record.owedAction = undefined
  record.settledActionApplied = false
  syncSessionIndex(runDir, state)
  return true
}

/**
 * Dispatch one resolver child for a genuine completion-fold conflict. The
 * resolver lives on the lane's own fold entry, never on a step record, so a
 * lane with no folding step still has a carrier and no step re-settles.
 */
async function dispatchCompletionFoldResolver(
  state: RunState,
  runDir: string,
  key: string,
  stepId: string,
  foldingStepId: string | undefined,
  boundMs: number,
  conflict: FoldConflict,
  now: number,
  deps: RuntimeDeps,
): Promise<boolean> {
  const resolverStep = resolverStepId(stepId)
  const started = await startFoldResolver(
    state,
    runDir,
    key,
    stepId,
    resolverStep,
    boundMs,
    conflict,
    now,
    deps,
  )
  if (!started.ok) {
    recordCompletionFoldFailure(
      state,
      runDir,
      key,
      foldingStepId,
      "conflict",
      started.message,
      now,
      started.resolver,
    )
    return false
  }
  const folds = (state.laneFolds ??= {})
  const existing = folds[key]
  folds[key] = {
    lane: key,
    ...(foldingStepId !== undefined
      ? { step: foldingStepId }
      : existing?.step !== undefined
        ? { step: existing.step }
        : {}),
    failures: existing?.failures ?? 0,
    errorClass: existing?.errorClass ?? "conflict",
    resolver: started.resolver,
  }
  syncSessionIndex(runDir, state)
  return true
}

/** Whether a lane's completion fold has reached its terminal failure cap. */
function isTerminalLaneFold(state: RunState, key: string): boolean {
  return state.laneFolds?.[key]?.terminal === true
}

/**
 * Record one failed completion-fold attempt against the lane's own entry and
 * apply the shared three-attempt budget. Below the cap the folding step record
 * stays untouched so `failedFold` does not retain the lane and skip its retry;
 * at the cap only that lane turns terminal and, when it has a folding step, its
 * record is marked failed without applying the step's `on_error` policy.
 */
function recordCompletionFoldFailure(
  state: RunState,
  runDir: string,
  key: string,
  foldingStepId: string | undefined,
  errorClass: FoldErrorClass,
  summary: string,
  now: number,
  resolver?: FoldResolverRecord,
): void {
  const previous = state.laneFolds?.[key]
  const failures = (previous?.failures ?? 0) + 1
  const stepId = foldingStepId ?? previous?.step
  const terminal = failures >= 3
  const keptResolver = resolver ?? previous?.resolver
  const entry: LaneFold = {
    lane: key,
    ...(stepId !== undefined ? { step: stepId } : {}),
    failures,
    errorClass,
    ...(keptResolver !== undefined ? { resolver: keptResolver } : {}),
    ...(terminal
      ? { terminal: true, foldStatus: "failed", foldErrorClass: errorClass, summary }
      : { retryAt: now + nextBackoff(failures) }),
  }
  const folds = (state.laneFolds ??= {})
  folds[key] = entry
  appendLog(
    runDir,
    {
      event: "lane_fold_failed",
      lane: key,
      ...(stepId !== undefined ? { step: stepId } : {}),
      errorClass,
      failures,
    },
    now,
  )
  if (!terminal) return
  appendLog(
    runDir,
    {
      event: "lane_fold_escalated",
      lane: key,
      ...(stepId !== undefined ? { step: stepId } : {}),
      errorClass,
      failures,
    },
    now,
  )
  if (foldingStepId !== undefined) {
    const record = state.steps[foldingStepId]
    if (record !== undefined) {
      record.foldStatus = "failed"
      record.foldErrorClass = errorClass
      record.summary = summary
      delete record.summaryPayload
    }
  }
}

/** Record a completion-fold resolver failure and apply the per-lane budget. */
function failCompletionFoldResolver(
  state: RunState,
  runDir: string,
  key: string,
  resolver: FoldResolverRecord,
  outcome: string,
  message: string,
  now: number,
  summaryPayload?: string,
): void {
  const abortError = abortFold({ target: resolver.target, preHead: resolver.preHead })
  resolver.status = "failed"
  resolver.outcome = outcome
  resolver.summary = message
  if (summaryPayload !== undefined) resolver.summaryPayload = summaryPayload
  else delete resolver.summaryPayload
  resolver.finishedAt = now
  appendLog(
    runDir,
    {
      event: "fold_resolver_failed",
      step: resolver.step,
      lane: key,
      session: resolver.sessionID,
      outcome,
      error: message,
      tokens: resolver.tokens ?? 0,
      ...(abortError ? { abortError } : {}),
    },
    now,
  )
  const summary = abortError ? `${message}; ${abortError}` : message
  recordCompletionFoldFailure(
    state,
    runDir,
    key,
    state.laneFolds?.[key]?.step,
    "conflict",
    summary,
    now,
    resolver,
  )
}

/** Complete a resolved completion fold, keep its carrier, and push a run-repo target. */
function succeedCompletionFoldResolver(
  state: RunState,
  runDir: string,
  key: string,
  resolver: FoldResolverRecord,
  returned: ResolverReturn,
  now: number,
): void {
  resolver.status = "resolved"
  resolver.outcome = "resolved"
  resolver.summary = returned.summary
  const payload = storeReturnPayload(runDir, resolver.resolverStep, 1, returned)
  if (payload.summaryPayload !== undefined) resolver.summaryPayload = payload.summaryPayload
  else delete resolver.summaryPayload
  resolver.finishedAt = now
  const folds = state.laneFolds
  if (folds !== undefined && folds[key] !== undefined) {
    const entry = folds[key]
    entry.failures = 0
    entry.resolver = resolver
    delete entry.retryAt
    delete entry.terminal
    delete entry.foldStatus
    delete entry.foldErrorClass
    delete entry.summary
  }
  appendLog(
    runDir,
    {
      event: "fold_resolver_resolved",
      step: resolver.step,
      lane: key,
      session: resolver.sessionID,
      tokens: resolver.tokens ?? 0,
      summary: returned.summary,
    },
    now,
  )
  appendLog(
    runDir,
    {
      event: "fold",
      step: resolver.step,
      lane: key,
      target: resolver.target,
      commits: resolver.commits.length,
      resolved: true,
    },
    now,
  )
  if (resolver.target === state.run.repo) {
    const branch = currentBranch(state.run.repo)
    if (branch !== null) {
      const pushes = (state.lanePushes ??= {})
      const existing = pushes[key]
      const entry: LanePush =
        existing !== undefined
          ? { ...existing, runBranch: branch, pushed: false, pushFailures: 0 }
          : { lane: key, runBranch: branch }
      pushes[key] = entry
      attemptLanePush(state, runDir, entry, now)
    }
  }
}

/** Adopt one completion-fold resolver return: count tokens, verify, and resolve or fail. */
async function adoptCompletionResolverReturn(
  state: RunState,
  runDir: string,
  key: string,
  resolver: FoldResolverRecord,
  returned: ResolverReturn,
  now: number,
  deps: RuntimeDeps,
): Promise<void> {
  const measured = await measuredUsage(deps, resolver.sessionID)
  const tokens = measured ?? selfReported(returned.tokens)
  resolver.tokens = tokens
  countAttempt(state, resolver.sessionID, tokens, measured !== null ? "measured" : "self_report")
  if (returned.status === "ok") {
    const completed = completeResolvedFold({
      target: resolver.target,
      commits: resolver.commits,
      preHead: resolver.preHead,
    })
    if (completed.ok) {
      succeedCompletionFoldResolver(state, runDir, key, resolver, returned, now)
      return
    }
    failCompletionFoldResolver(
      state,
      runDir,
      key,
      resolver,
      "unresolved",
      completed.error ?? "resolver left unresolved conflicts",
      now,
    )
    return
  }
  const summaryPayload =
    returned.summary.trim().length > 0
      ? storeReturnPayload(runDir, resolver.resolverStep, 1, returned).summaryPayload
      : undefined
  failCompletionFoldResolver(
    state,
    runDir,
    key,
    resolver,
    "resolver_failed",
    returned.summary.trim().length > 0 ? returned.summary : "fold conflict resolver failed",
    now,
    summaryPayload,
  )
}

/** Record a resolver failure, restore the target, and fail the folding step. */
function failFoldResolver(
  state: RunState,
  runDir: string,
  record: StepRecord,
  resolver: FoldResolverRecord,
  outcome: string,
  message: string,
  now: number,
  summaryPayload?: string,
): void {
  const abortError = abortFold({ target: resolver.target, preHead: resolver.preHead })
  resolver.status = "failed"
  resolver.outcome = outcome
  resolver.summary = message
  if (summaryPayload !== undefined) resolver.summaryPayload = summaryPayload
  else delete resolver.summaryPayload
  resolver.finishedAt = now
  record.foldStatus = "failed"
  record.foldErrorClass = "conflict"
  record.status = "failed"
  record.returnStatus = "failed"
  record.owedAction = "failure"
  record.settledActionApplied = false
  record.summary = abortError ? `${message}; ${abortError}` : message
  if (summaryPayload !== undefined && abortError === null) record.summaryPayload = summaryPayload
  else delete record.summaryPayload
  appendLog(
    runDir,
    {
      event: "fold_resolver_failed",
      step: record.id,
      lane: resolver.lane,
      session: resolver.sessionID,
      outcome,
      error: message,
      tokens: resolver.tokens ?? 0,
      ...(abortError ? { abortError } : {}),
    },
    now,
  )
  appendLog(
    runDir,
    {
      event: "fold_failed",
      step: record.id,
      lane: resolver.lane,
      error: record.summary,
      resolver: outcome,
    },
    now,
  )
}

/** Complete a resolved fold, record its outcome, and push a run-repo target. */
function succeedFoldResolver(
  state: RunState,
  runDir: string,
  record: StepRecord,
  resolver: FoldResolverRecord,
  returned: ResolverReturn,
  now: number,
): void {
  resolver.status = "resolved"
  resolver.outcome = "resolved"
  resolver.summary = returned.summary
  const payload = storeReturnPayload(runDir, resolver.resolverStep, 1, returned)
  if (payload.summaryPayload !== undefined) resolver.summaryPayload = payload.summaryPayload
  else delete resolver.summaryPayload
  resolver.finishedAt = now
  record.foldStatus = "folded"
  delete record.foldErrorClass
  record.status = "done"
  record.returnStatus = "ok"
  record.owedAction = "reset"
  record.settledActionApplied = false
  appendLog(
    runDir,
    {
      event: "fold_resolver_resolved",
      step: record.id,
      lane: resolver.lane,
      session: resolver.sessionID,
      tokens: resolver.tokens ?? 0,
      summary: returned.summary,
    },
    now,
  )
  appendLog(
    runDir,
    {
      event: "fold",
      step: record.id,
      lane: resolver.lane,
      target: resolver.target,
      commits: resolver.commits.length,
      resolved: true,
    },
    now,
  )
  if (resolver.target === state.run.repo) {
    const branch = currentBranch(state.run.repo)
    if (branch !== null) {
      record.runBranch = branch
      attemptPush(state, runDir, record, now)
    }
  }
}

/** Adopt one resolver return: count its tokens, verify, and resolve or fail. */
async function adoptResolverReturn(
  state: RunState,
  runDir: string,
  record: StepRecord,
  resolver: FoldResolverRecord,
  returned: ResolverReturn,
  now: number,
  deps: RuntimeDeps,
): Promise<void> {
  const measured = await measuredUsage(deps, resolver.sessionID)
  const tokens = measured ?? selfReported(returned.tokens)
  resolver.tokens = tokens
  countAttempt(state, resolver.sessionID, tokens, measured !== null ? "measured" : "self_report")
  if (returned.status === "ok") {
    const completed = completeResolvedFold({
      target: resolver.target,
      commits: resolver.commits,
      preHead: resolver.preHead,
    })
    if (completed.ok) {
      succeedFoldResolver(state, runDir, record, resolver, returned, now)
      return
    }
    failFoldResolver(
      state,
      runDir,
      record,
      resolver,
      "unresolved",
      completed.error ?? "resolver left unresolved conflicts",
      now,
    )
    return
  }
  const summaryPayload =
    returned.summary.trim().length > 0
      ? storeReturnPayload(runDir, resolver.resolverStep, 1, returned).summaryPayload
      : undefined
  failFoldResolver(
    state,
    runDir,
    record,
    resolver,
    "resolver_failed",
    returned.summary.trim().length > 0 ? returned.summary : "fold conflict resolver failed",
    now,
    summaryPayload,
  )
}

/**
 * Poll every pending fold-conflict resolver once per tick: adopt a return,
 * pause its bound clock while the run or child waits, and abandon it when its
 * bound runs out.
 */
async function reconcileFoldResolvers(
  state: RunState,
  runDir: string,
  now: number,
  deps: RuntimeDeps,
): Promise<void> {
  for (const record of Object.values(state.steps)) {
    const resolver = record.foldResolver
    if (resolver?.status !== "pending") continue
    const returned = readResolverReturn(runDir, resolver)
    if (returned) {
      await adoptResolverReturn(state, runDir, record, resolver, returned, now, deps)
      continue
    }
    const runWaiting = state.run.status === "paused" || state.run.status === "awaiting_operator"
    const childWaiting = runWaiting ? false : await questionWaiting(deps, resolver)
    if (runWaiting || childWaiting) {
      if (resolver.boundPausedAt === undefined) {
        const openedAt =
          !runWaiting && childWaiting
            ? Math.max(resolver.dispatchedAt ?? now, state.run.lastTickAt ?? resolver.dispatchedAt ?? now)
            : now
        resolver.boundPausedAt = openedAt
      }
    } else if (resolver.boundPausedAt !== undefined) {
      closeBoundPause(resolver, now)
    }
    if (runWaiting) continue
    if (boundElapsedMs(resolver, now) <= resolver.boundMs) continue
    const measured = await measuredUsage(deps, resolver.sessionID)
    if (measured !== null) countAttempt(state, resolver.sessionID, measured)
    resolver.tokens = measured ?? 0
    if (resolver.sessionID !== undefined) {
      await interruptChild(deps, runDir, now, resolver.sessionID, resolver.resolverStep)
      await abandonChild(state, runDir, now, deps, resolver.sessionID, resolver.resolverStep)
    }
    failFoldResolver(
      state,
      runDir,
      record,
      resolver,
      "bound_overrun",
      "fold conflict resolver exceeded its bound",
      now,
    )
  }
  for (const [key, fold] of Object.entries(state.laneFolds ?? {})) {
    const resolver = fold.resolver
    if (resolver?.status !== "pending") continue
    const returned = readResolverReturn(runDir, resolver)
    if (returned) {
      await adoptCompletionResolverReturn(state, runDir, key, resolver, returned, now, deps)
      continue
    }
    const runWaiting = state.run.status === "paused" || state.run.status === "awaiting_operator"
    const childWaiting = runWaiting ? false : await questionWaiting(deps, resolver)
    if (runWaiting || childWaiting) {
      if (resolver.boundPausedAt === undefined) {
        const openedAt =
          !runWaiting && childWaiting
            ? Math.max(resolver.dispatchedAt ?? now, state.run.lastTickAt ?? resolver.dispatchedAt ?? now)
            : now
        resolver.boundPausedAt = openedAt
      }
    } else if (resolver.boundPausedAt !== undefined) {
      closeBoundPause(resolver, now)
    }
    if (runWaiting) continue
    if (boundElapsedMs(resolver, now) <= resolver.boundMs) continue
    const measured = await measuredUsage(deps, resolver.sessionID)
    if (measured !== null) countAttempt(state, resolver.sessionID, measured)
    resolver.tokens = measured ?? 0
    if (resolver.sessionID !== undefined) {
      await interruptChild(deps, runDir, now, resolver.sessionID, resolver.resolverStep)
      await abandonChild(state, runDir, now, deps, resolver.sessionID, resolver.resolverStep)
    }
    failCompletionFoldResolver(
      state,
      runDir,
      key,
      resolver,
      "bound_overrun",
      "fold conflict resolver exceeded its bound",
      now,
    )
  }
}

/**
 * Checkpoint a bound-killed attempt and return the file it wrote, or null when
 * the write failed. A failed write logs one `checkpoint_failed` line naming the
 * step and the reason, matching `nudge_failed` and `route_failed`.
 */
function checkpointOverrun(
  state: RunState,
  runDir: string,
  instance: StepInstance,
  record: StepRecord,
  now: number,
): string | null {
  try {
    writeCheckpoint(runDir, record.id, repoOf(state, runDir, instance), now)
    return checkpointPath(runDir, record.id)
  } catch (error) {
    appendLog(
      runDir,
      { event: "checkpoint_failed", step: record.id, reason: String(error) },
      now,
    )
    return null
  }
}

/** Route one question to the session that started the run, with a durable fallback. */
async function routeQuestion(
  state: RunState,
  runDir: string,
  record: { id: string; question: string; context: string; options?: readonly string[]; default?: string },
  now: number,
  deps: RuntimeDeps,
): Promise<void> {
  const text = routeText({
    id: record.id,
    step: record.id,
    question: record.question,
    context: record.context,
    created: new Date(now).toISOString(),
    ...(record.options !== undefined ? { options: record.options } : {}),
    ...(record.default !== undefined ? { default: record.default } : {}),
  })
  const origin = state.origin.sessionID
  if (origin === null) {
    appendLog(runDir, { event: "route_failed", step: record.id, reason: "no_origin" }, now)
    return
  }
  try {
    await deps.spawner.prompt({ sessionID: origin, text })
    appendLog(runDir, { event: "routed", step: record.id }, now)
  } catch {
    appendLog(runDir, { event: "route_failed", step: record.id, reason: "origin_gone" }, now)
  }
}

/** Park a step on a question: write the durable record and hold dispatch. */
async function park(
  state: RunState,
  runDir: string,
  record: StepRecord,
  instance: StepInstance | null,
  question: QuestionPayload,
  now: number,
  deps: RuntimeDeps,
): Promise<void> {
  const context = question.context ?? instance?.workItem?.id ?? ""
  const saved = makeQuestionRecord({
    stepId: record.id,
    question: question.text,
    context,
    now: new Date(now),
    ...(question.options !== undefined ? { options: question.options } : {}),
    ...(question.default !== undefined ? { default: question.default } : {}),
  })
  writeQuestion(runDir, saved)
  // A re-park starts a new question, so a previously consumed answer no longer
  // settles it; the freshness check in `consumeAnswers` keeps the old answer
  // from being read again.
  record.answered = false
  // The first park of a stretch records the status it interrupted; a park that
  // lands while the run is already awaiting an operator keeps that first status.
  if (state.run.status !== "awaiting_operator") record.preParkStatus = state.run.status
  // The operator wait starts at the park instant, not at the next tick, so the
  // interval between the two is never charged to a bound. The parked record is
  // `returned` here, which `reconcile` never visits, so its own open keeps the
  // snapshot's elapsed frozen through the whole wait; every sibling still in
  // flight gets the same interval because `park` runs after `reconcile`.
  openBoundPause(record, now)
  openDispatchedWaits(state, now)
  record.status = "parked"
  state.run.status = "awaiting_operator"
  appendLog(runDir, { event: "park", step: record.id }, now)
  await routeQuestion(state, runDir, saved, now, deps)
  persistState(runDir, state)
}

/** Whether `log.jsonl` already records a `done` event for `stepId`. */
function hasDoneEvent(runDir: string, stepId: string): boolean {
  return readLog(runDir, 0).some((line) => {
    let record: { event?: string; step?: string }
    try {
      record = JSON.parse(line) as { event?: string; step?: string }
    } catch {
      return false
    }
    return record.event === "done" && record.step === stepId
  })
}

/** Consume a matching answer and turn the parked step back into a pending one. */
function consumeAnswers(state: RunState, runDir: string, now: number): void {
  // A stopped run is inert: an answer already on disk stays in `inbox/` for the
  // resume, so the stop tick logs no `answer` event and never restores the
  // pre-park status over the stop.
  if (state.run.status === "stopped") return
  const parked = Object.values(state.steps).filter((record) => record.status === "parked")
  if (parked.length === 0) return

  let files: string[]
  try {
    files = readdirSync(join(runDir, "inbox")).filter((name) => name.endsWith(".answer.json"))
  } catch {
    return
  }

  for (const name of files) {
    const answer = readJson<{ id: string; answer: string; at?: string }>(join(runDir, "inbox", name))
    if (!answer) continue
    // A consumed or terminal step's answer file stays on disk; it must not fall
    // through to the rejection branch just because another step is parked.
    const known = state.steps[answer.id]
    if (known && (known.answered || isTerminalStatus(known.status))) continue
    const match = parked.find((record) => record.id === answer.id)
    if (!match) {
      state.rejectedAnswers ??= []
      if (!state.rejectedAnswers.includes(answer.id)) {
        state.rejectedAnswers.push(answer.id)
        appendLog(runDir, { event: "answer_rejected", step: answer.id }, now)
      }
      continue
    }
    if (match.answered) continue

    // A durable answer is kept after it is consumed. On a re-park, an answer
    // written before the current question's creation must not settle it.
    const question = readQuestion(runDir, match.id)
    if (question && answer.at !== undefined) {
      const answeredAt = Date.parse(answer.at)
      const createdAt = Date.parse(question.created)
      if (!Number.isNaN(answeredAt) && !Number.isNaN(createdAt) && answeredAt < createdAt) continue
    }

    match.answered = true
    const instance = state.instances.find((candidate) => candidate.id === match.id)
    let completion: "done" | "skip" | null = null
    if (match.settleAs !== undefined) {
      // An escalation answer writes the terminal status it carried instead of
      // re-dispatching a step whose return can never satisfy the predicate.
      const settled = match.settleAs
      match.status = settled
      match.settleAs = undefined
      // A `do` escalation ends the loop through the placeholder's own `done`
      // status; only a repeat escalation marks the repeat's remainder skipped.
      if (settled === "done" && instance && instance.verb !== "do") {
        markEscalationRemainder(state, instance)
      }
      if (settled === "skipped" && instance) {
        // A fold escalation answers as a skipped lane step: it counts as
        // verified and abandons the lane's remainder except its finish step.
        state.consumed = countVerified(state.consumed)
        markLaneSkipped(state, instance, true)
      }
      if (settled === "done" && !hasDoneEvent(runDir, match.id)) completion = "done"
      if (settled === "skipped") completion = "skip"
    } else if (instance?.verb === "ask") {
      // An `ask` node has no child to re-dispatch; the answer advances past it.
      match.status = "done"
      completion = "done"
    } else {
      match.pendingAnswer = answer.answer
      match.status = "pending"
      match.settledActionApplied = false
      match.owedAction = undefined
    }
    appendLog(runDir, { event: "answer", step: match.id }, now)
    if (completion === "done") appendLog(runDir, { event: "done", step: match.id }, now)
    if (completion === "skip") appendLog(runDir, { event: "skip", step: match.id }, now)
  }

  // Restore the status the first park interrupted only once no record remains
  // parked, so answering one of several open questions keeps dispatch held.
  if (Object.values(state.steps).some((record) => record.status === "parked")) return
  let restored: RunStatus = "running"
  for (const record of Object.values(state.steps)) {
    if (record.preParkStatus === undefined) continue
    restored = record.preParkStatus
    record.preParkStatus = undefined
  }
  state.run.status = restored
  // The operator wait ends at this instant, so bank every interval that is not
  // a still-in-flight child's. A restore to `paused` leaves them open, because
  // the run is still waiting; a dispatched sibling's interval closes on the next
  // tick's `reconcile`, which is the only place that re-reads its question.
  if (restored === "running") {
    for (const record of Object.values(state.steps)) {
      if (record.status === "dispatched") continue
      closeBoundPause(record, now)
    }
    closeResolverWaits(state, now)
  }
}

/**
 * Mark the remainder of an answered repeat escalation as skipped. The parked
 * record is the deciding round's last instance, so the next instances through
 * the repeat's end are the rounds the answer declined to run.
 */
function markEscalationRemainder(state: RunState, instance: StepInstance): void {
  const decided = new Set(state.decidedRounds ?? [])
  const index = instanceIndex(state, instance.id)
  for (const frame of framesOf(instance)) {
    if (frame.roundEndIndex !== index) continue
    exitRepeat(state, instance, frame, decided, false)
  }
  state.decidedRounds = [...decided]
}

/** Re-route an unanswered question every reminder interval. */
async function routeReminders(
  state: RunState,
  runDir: string,
  now: number,
  deps: RuntimeDeps,
): Promise<void> {
  const interval = state.budget.reminder_minutes * 60_000
  for (const record of Object.values(state.steps)) {
    if (record.status !== "parked") continue
    const saved = readQuestion(runDir, record.id)
    if (!saved) continue
    if (!reminderDue(saved, now, state.budget.reminder_minutes)) continue
    if (record.lastReminderAt !== undefined && now - record.lastReminderAt < interval) continue
    record.lastReminderAt = now
    await routeQuestion(state, runDir, saved, now, deps)
    appendLog(runDir, { event: "reminder", step: record.id }, now)
  }
}

/**
 * Move a step's canonical mailbox and the prior attempt's session-scoped
 * mailbox out of the way before its next dispatch. Each file still carries the
 * prior attempt's session and its self-report; when that session's
 * usage was never measured (an overrun read returned `null`), the self-report is
 * the attempt's only token source, so count it here. A session already counted
 * is skipped, so a measured attempt never contributes twice.
 */
function moveMailboxAside(
  state: RunState,
  runDir: string,
  stepId: string,
  newAttempt: number,
  sessionID?: string,
): void {
  // `dispatch` increments `record.attempts` before calling here, so the files
  // on disk were written by the previous attempt.
  const writerAttempt = newAttempt - 1
  const candidates: Array<{ readonly path: string; readonly aside: string }> = [
    {
      path: mailboxPath(runDir, stepId, writerAttempt),
      aside: mailboxAsidePath(runDir, stepId, writerAttempt),
    },
    {
      path: mailboxPath(runDir, stepId),
      aside: mailboxAsidePath(runDir, stepId, writerAttempt),
    },
  ]
  if (sessionID !== undefined) {
    candidates.push(
      {
        path: sessionMailboxPath(runDir, stepId, sessionID, writerAttempt),
        aside: mailboxAsidePath(runDir, stepId, writerAttempt, sessionID),
      },
      {
        path: sessionMailboxPath(runDir, stepId, sessionID),
        aside: mailboxAsidePath(runDir, stepId, writerAttempt, sessionID),
      },
    )
  }
  for (const { path, aside } of candidates) {
    if (!existsSync(path)) continue
    const prior = readJson<MailboxReturn>(path)
    if (prior && typeof prior.session === "string") {
      countAttempt(state, prior.session, selfReported(prior.tokens), "self_report")
    }
    let target = aside
    let collision = 2
    const stem = aside.slice(0, -".json".length)
    while (existsSync(target)) {
      target = `${stem}.${collision}.json`
      collision += 1
    }
    renameSync(path, target)
  }
}

/** Handle a failure raised while creating or prompting a child. */
function handleDispatchError(
  state: RunState,
  runDir: string,
  record: StepRecord,
  message: string,
  now: number,
  reading: TokenReading = { tokens: 0, source: "unreadable" },
): void {
  const classification = classify(message)
  record.summary = message
  delete record.summaryPayload
  record.classifierInput = undefined
  record.settledActionApplied = false
  if (classification.response === "run_backoff") {
    state.providerBackoffCount += 1
    record.status = "pending"
    record.backoffUntil = now + jitteredBackoff(state.providerBackoffCount)
    appendLog(
      runDir,
      {
        event: "run_backoff",
        step: record.id,
        count: state.providerBackoffCount,
      },
      now,
    )
    return
  }
  if (classification.response === "recover_fresh") {
    record.status = "pending"
    record.recoverFresh = true
    appendLog(runDir, { event: "recover_fresh", step: record.id }, now)
    return
  }
  record.status = "failed"
  record.returnStatus = "failed"
  record.owedAction = "failure"
  record.tokens = reading.tokens
  appendLog(
    runDir,
    {
      event: "dispatch_failed",
      step: record.id,
      class: classification.response,
      tokens: reading.tokens,
      tokenSource: reading.source,
    },
    now,
  )
}

/** Dispatch a fresh child for one pending step. */
async function dispatch(
  state: RunState,
  runDir: string,
  instance: StepInstance,
  record: StepRecord,
  now: number,
  deps: RuntimeDeps,
): Promise<"dispatched" | "wait" | "failed"> {
  // A pending record has no active attempt, so clear any prior pointer before
  // this dispatch creates a child or moves the prior attempt's mailbox aside:
  // the pointer is written again only once the record reaches `dispatched`.
  clearMailboxCurrent(runDir, instance.id)
  let sessionID: string
  const repo = repoOf(state, runDir, instance)
  // A fresh attempt starts with no cross-location background marker, and a
  // return that landed after this step was failed as a lost return settles it
  // instead of being renamed aside by the dispatch below. A return already
  // consumed by a policy retry is not re-adopted, because only a lost-return
  // failure sets the flag.
  if (record.sessionID !== undefined) clearBackgroundMarker(runDir, record.sessionID)
  const lateReturn =
    record.lostReturn === true
      ? (readReturn(runDir, record) ?? adoptMisnamedReturn(state, runDir, record, now))
      : null
  if (lateReturn) {
    record.settledActionApplied = false
    delete record.background
    await acceptReturn(state, runDir, record, instance, lateReturn, now, deps)
    return "wait"
  }
  // The single spawn gate: in supervise-only mode a step whose child the host
  // may have resumed carries a recorded child dispatched before this instance
  // claimed the run, so no second child is created for it. A step with no
  // recorded child was never dispatched, and a step this instance dispatched
  // itself carries a later `dispatchedAt`, so neither is blocked here. Every
  // retry path re-pends the record before `schedule` reaches here, and the
  // record keeps its session id, so this one rule catches each re-dispatch.
  if (
    deps.superviseOnly?.(runDir, record.dispatchedAt) === true &&
    record.sessionID !== undefined
  ) {
    return "wait"
  }
  try {
    if (deps.agentExists && !(await deps.agentExists(state.run.childAgent))) {
      throw new Error(`agent: Missing key '${state.run.childAgent}'`)
    }
    sessionID = await deps.spawner.create({
      agent: state.run.childAgent,
      directory: repo,
    })
  } catch (error) {
    handleDispatchError(state, runDir, record, String(error), now)
    return record.status === "failed" ? "failed" : "wait"
  }

  record.attempts += 1
  record.returnPath = mailboxPath(runDir, instance.id, record.attempts)
  state.consumed = countDispatch(state.consumed)
  clearBackgroundMarker(runDir, sessionID)
  moveMailboxAside(state, runDir, instance.id, record.attempts, record.sessionID)
  const text = renderPrompt({
    instance,
    state,
    runDir,
    repo,
    childSessionID: sessionID,
    attempt: record.attempts,
    ...(record.pendingAnswer !== undefined ? { answer: record.pendingAnswer } : {}),
    ...(record.recoverFresh ? { compacted: true } : {}),
    // A bound overrun checkpoints the attempt it killed and names the retry
    // that will read it; a later re-dispatch never matches, so it gets no block.
    ...(record.priorAttempt !== undefined && record.priorAttempt.forAttempt === record.attempts
      ? { priorAttempt: record.priorAttempt }
      : {}),
  })

  try {
    await deps.spawner.prompt({ sessionID, text })
  } catch (error) {
    // The session exists but was never prompted, so any spend it accrued is
    // real: read and count it before the record is failed or retried.
    const measured = await measuredUsage(deps, sessionID)
    if (measured !== null) countAttempt(state, sessionID, measured)
    // Interrupt it so a rejected dispatch leaves no orphan session running.
    try {
      await deps.spawner.interrupt({ sessionID })
    } catch {
      // An interrupt failure must not mask the dispatch error.
    }
    handleDispatchError(state, runDir, record, String(error), now, {
      tokens: measured ?? 0,
      source: measured !== null ? "measured" : "unreadable",
    })
    return record.status === "failed" ? "failed" : "wait"
  }

  record.sessionID = sessionID
  record.dispatchedAt = now
  // A fresh attempt gets the full bound: the prior attempt's excluded time
  // belongs to that attempt, not this one.
  record.boundPausedMs = 0
  delete record.boundPausedAt
  record.status = "dispatched"
  record.promptHash = promptHash(instance, state.run.paramValues ?? {})
  record.recoverFresh = false
  record.question = undefined
  record.returnStatus = undefined
  record.summary = undefined
  delete record.summaryPayload
  record.classifierInput = undefined
  record.findings = undefined
  delete record.findingsPayload
  record.settledActionApplied = false
  record.settleAs = undefined
  record.owedAction = undefined
  delete record.background
  delete record.lostReturn
  delete record.nudgedAt
  delete record.boundWarned
  delete record.activity
  appendLog(
    runDir,
    { event: "dispatch", step: instance.id, verb: instance.verb, session: sessionID, attempt: record.attempts },
    now,
  )
  persistState(runDir, state)
  return "dispatched"
}

/** The `on_error`/`on_unmet` base policy of a policy token. */
function basePolicy(policy: string): string {
  const compound = /^retry\(\d+\) (stop|skip|escalate)$/.exec(policy)
  if (compound) return compound[1]
  return policy.startsWith("retry(") ? "stop" : policy
}

/** The index of a `do` placeholder instance, or -1 when it is gone. */
function doPlaceholderIndex(state: RunState, placeholderId: string): number {
  return state.instances.findIndex((instance) => instance.id === placeholderId)
}

/** The index of an instance id, or -1 when it is gone. */
function instanceIndex(state: RunState, instanceId: string): number {
  return state.instances.findIndex((instance) => instance.id === instanceId)
}

/** The contiguous instance range one `do` iteration occupies, or null. */
function doIterationRange(
  state: RunState,
  marker: DoIteration,
): { start: number; end: number } | null {
  let start = -1
  let end = -1
  state.instances.forEach((instance, index) => {
    const current = instance.doIteration
    if (!current) return
    if (current.placeholderId !== marker.placeholderId || current.iteration !== marker.iteration) {
      return
    }
    if (start < 0) start = index
    end = index
  })
  return start < 0 ? null : { start, end }
}

/** Shift every absolute index an instance carries by `delta` from `from`. */
function shiftInstanceIndices(instance: StepInstance, from: number, delta: number): StepInstance {
  const shift = (value: number): number => (value >= from ? value + delta : value)
  const enclosing = instance.enclosing?.map((frame) => ({
    ...frame,
    roundStartIndex: shift(frame.roundStartIndex),
    roundEndIndex: shift(frame.roundEndIndex),
    repeatEndIndex: shift(frame.repeatEndIndex),
  }))
  return {
    ...instance,
    roundStartIndex: shift(instance.roundStartIndex),
    roundEndIndex: shift(instance.roundEndIndex),
    repeatEndIndex: shift(instance.repeatEndIndex),
    ...(enclosing !== undefined ? { enclosing } : {}),
  }
}

/**
 * Renumber every absolute index a splice shifts. A splice inserts instances
 * mid-array, so the instances after it and the records that point past it must
 * move by the inserted count.
 */
function shiftAbsoluteIndices(state: RunState, from: number, delta: number): void {
  state.instances = state.instances.map((instance) => shiftInstanceIndices(instance, from, delta))
}

/**
 * Grow the round and repeat bounds that end exactly at the splice point. A
 * frame that ends on the placeholder closes on the instances inserted after it,
 * so its end moves by the inserted count; `shiftAbsoluteIndices` already moves
 * every bound at or past the splice point.
 */
function extendBoundsAt(state: RunState, at: number, delta: number): void {
  const edge = at - 1
  const extend = (value: number): number => (value === edge ? value + delta : value)
  state.instances = state.instances.map((instance) => {
    const enclosing = instance.enclosing?.map((frame) => ({
      ...frame,
      roundEndIndex: extend(frame.roundEndIndex),
      repeatEndIndex: extend(frame.repeatEndIndex),
    }))
    return {
      ...instance,
      roundEndIndex: extend(instance.roundEndIndex),
      repeatEndIndex: extend(instance.repeatEndIndex),
      ...(enclosing !== undefined ? { enclosing } : {}),
    }
  })
}

/** Splice one iteration's instances after its placeholder, renumbering the rest. */
function spliceDoIteration(
  state: RunState,
  runDir: string,
  placeholderIndex: number,
  instances: readonly StepInstance[],
): void {
  if (instances.length === 0) return
  const spliceAt = placeholderIndex + 1
  shiftAbsoluteIndices(state, spliceAt, instances.length)
  extendBoundsAt(state, spliceAt, instances.length)
  // The spliced instances sit inside the placeholder's round, so they adopt its
  // just-extended full-array frames instead of the iteration-local ones the
  // body expansion recomputed.
  const placeholderFrames = framesOf(state.instances[placeholderIndex])
  const inserted = instances.map((instance) =>
    withPlaceholderFrames(shiftInstanceIndices(instance, 0, spliceAt), placeholderFrames),
  )
  state.instances.splice(spliceAt, 0, ...inserted)
  // A spliced iteration's instances get their records when the splice lands, so
  // the derived position and `completeRun` see them immediately.
  for (const instance of inserted) {
    state.steps[instance.id] ??= newStepRecord(runDir, instance.id)
  }
}

/** Mark a skipped iteration's unvisited instances terminal so they never run. */
function abandonDoIteration(state: RunState, runDir: string, marker: DoIteration): void {
  const range = doIterationRange(state, marker)
  if (!range) return
  for (let index = range.start; index <= range.end; index++) {
    const instance = state.instances[index]
    const record = state.steps[instance.id] ?? newStepRecord(runDir, instance.id)
    state.steps[instance.id] = record
    if (record.status === "pending") record.status = "skipped"
  }
}

/** Mark every pending record in an index range as skipped. */
function markPendingSkippedRange(state: RunState, from: number, to: number): void {
  const start = Math.max(0, from)
  const end = Math.min(to, state.instances.length - 1)
  for (let index = start; index <= end; index++) {
    const record = state.steps[state.instances[index].id]
    if (record && record.status === "pending") record.status = "skipped"
  }
}

/**
 * Mark the rest of an instance's lane as skipped. A lane-less instance (a
 * top-level step) marks only itself; a skip inside a `do` iteration abandons
 * that iteration instead, which `applyFailure` handles before this runs.
 */
function markLaneSkipped(state: RunState, instance: StepInstance, exemptFinish = false): void {
  const lane = instance.lane
  if (lane === "") return
  const from = instanceIndex(state, instance.id)
  if (from < 0) return
  for (let index = from + 1; index < state.instances.length; index++) {
    const other = state.instances[index]
    if (other.lane !== lane && !other.lane.startsWith(`${lane}/`)) continue
    if (exemptFinish && other.verb === "finish") continue
    const record = state.steps[other.id]
    if (record && record.status === "pending") record.status = "skipped"
  }
  // A repeat after the skipped step belongs to the abandoned work item too, so
  // its rounds are decided rather than evaluated: an unmet round would otherwise
  // apply its own `on_unmet` policy (a `stop`) to a task already left behind.
  decideLaneRoundsFrom(state, lane, from)
}

/**
 * Decide every later repeat round whose round starts after `from` in a lane, so
 * an abandoned work item never applies a repeat's `on_unmet` policy to work
 * already left behind. The repeat's current round is left undecided because its
 * start is at or before `from`.
 */
function decideLaneRoundsFrom(state: RunState, lane: string, from: number): void {
  decideRoundsFrom(state, from, (ref) => {
    const startLane = state.instances[ref.start]?.lane ?? ""
    return startLane === lane || startLane.startsWith(`${lane}/`)
  })
}

/**
 * Decide every later repeat round whose round starts after `from` inside an
 * abandoned `do` iteration, including rounds of repeats at the iteration's lane
 * when the skipped step sits in one of its nested lanes, so the abandoned
 * iteration never applies a repeat's `on_unmet` policy to work already left
 * behind.
 */
function decideIterationRoundsFrom(
  state: RunState,
  range: { start: number; end: number },
  from: number,
): void {
  decideRoundsFrom(state, from, (ref) => ref.start >= range.start && ref.start <= range.end)
}

/** Decide every later repeat round whose round starts after `from` and matches. */
function decideRoundsFrom(
  state: RunState,
  from: number,
  matches: (ref: RoundRef) => boolean,
): void {
  const decided = new Set(state.decidedRounds ?? [])
  for (const ref of collectRoundRefs(state)) {
    if (ref.start <= from || !matches(ref)) continue
    for (let round = ref.round; round <= ref.repeat.maxRounds; round++) {
      decided.add(`${ref.repeat.key}#${round}`)
    }
  }
  state.decidedRounds = [...decided]
}

/** Record a repeat round as decided, so a later tick never re-decides it. */
function markDecided(state: RunState, frame: EnclosingRepeat): void {
  const decided = new Set(state.decidedRounds ?? [])
  decided.add(`${frame.repeat.key}#${frame.repeat.round}`)
  state.decidedRounds = [...decided]
}

/**
 * Record that a repeat's `on_unmet: stop` policy stopped the run at its round
 * cap, so a reload can tell that exhaustion apart from a met `until` and re-open
 * the rounds a widened `max_rounds` materializes.
 */
function markExhausted(state: RunState, key: string): void {
  const keys = state.exhaustedRepeats ?? []
  if (keys.includes(key)) return
  state.exhaustedRepeats = [...keys, key]
}

/**
 * Exit a repeat at a decided round: mark its not-run remainder `skipped`, so an
 * exited repeat is visible as that remainder and the instance after it becomes
 * eligible. An `abandon` also leaves the work item (or `do` iteration) behind.
 */
function exitRepeat(
  state: RunState,
  instance: StepInstance,
  frame: EnclosingRepeat,
  decided: Set<string>,
  abandon: boolean,
): void {
  markPendingSkippedRange(state, frame.roundStartIndex, frame.repeatEndIndex)
  if (abandon) {
    markLaneSkipped(state, instance)
    state.consumed = countVerified(state.consumed)
  }
  // Every round from the deciding one on belongs to the exited repeat, so its
  // already-skipped remainder must never be re-decided as a fresh round.
  for (let round = frame.repeat.round; round <= frame.repeat.maxRounds; round++) {
    decided.add(`${frame.repeat.key}#${round}`)
  }
  // A nested repeat wholly inside the skipped remainder was never run either, so
  // mark its rounds decided too instead of evaluating a skipped body as unmet.
  const depth = framesOf(instance).findIndex(
    (candidate) =>
      candidate.repeat.key === frame.repeat.key && candidate.repeat.round === frame.repeat.round,
  )
  for (const ref of collectRoundRefs(state)) {
    if (ref.depth <= depth) continue
    if (ref.start >= frame.roundStartIndex && ref.end <= frame.repeatEndIndex) {
      decided.add(ref.key)
    }
  }
  // The exhaustion record means "currently exhausted at its cap", so every exit
  // route clears it, the resume re-exit included: a repeat that has exited must
  // not be re-opened by a later `max_rounds` widening. The reload's own widening
  // clears the key when it drops the entries, so a repeat still sitting at its
  // cap keeps its record until it actually exits.
  if (state.exhaustedRepeats !== undefined) {
    state.exhaustedRepeats = state.exhaustedRepeats.filter(
      (key) => key !== frame.repeat.key,
    )
  }
}

/** Apply a `do` loop's `on_unmet` policy once its round cap is reached. */
async function finishDoUnmet(
  state: RunState,
  runDir: string,
  instance: StepInstance,
  record: StepRecord,
  frame: DoFrame,
  now: number,
  deps: RuntimeDeps,
): Promise<"done" | "stop"> {
  const iterations = state.doLoops?.[instance.id]?.iterations ?? 0
  if (frame.onUnmet === "skip") {
    record.status = "done"
    appendLog(
      runDir,
      { event: "do_unmet", step: instance.id, policy: "skip", iterations },
      now,
    )
    return "done"
  }
  if (frame.onUnmet === "escalate") {
    await park(
      state,
      runDir,
      record,
      instance,
      { text: `Do ${instance.nodeId} never met ${frame.until}`, context: frame.until },
      now,
      deps,
    )
    // The answer ends the loop instead of re-dispatching the placeholder.
    record.settleAs = "done"
    return "stop"
  }
  state.run.status = "stopped"
  state.run.stopReason = "on_unmet"
  delete state.run.stopDimension
  state.stopAt = instance.id
  appendLog(runDir, { event: "do_unmet", step: instance.id, policy: "stop", iterations }, now)
  await abandonDispatched(state, runDir, now, deps)
  return "stop"
}

/**
 * Run one `do` placeholder: re-resolve the selector, drop already-handled items,
 * and either finish the loop or splice one iteration's instances in.
 */
async function runDo(
  state: RunState,
  runDir: string,
  instance: StepInstance,
  record: StepRecord,
  now: number,
  deps: RuntimeDeps,
): Promise<"advance" | "stop" | "done"> {
  const frame = instance.do
  const placeholderIndex = doPlaceholderIndex(state, instance.id)
  if (!frame || placeholderIndex < 0) {
    record.status = "done"
    return "advance"
  }

  state.doLoops ??= {}
  const loop: DoLoopRecord = state.doLoops[instance.id] ?? {
    nodeId: instance.nodeId,
    iterations: 0,
    handled: [],
    resolved: [],
    selected: [],
  }
  state.doLoops[instance.id] = loop

  const doRepo = repoOf(state, runDir, instance)
  const items = doItems(state, frame, doRepo)
  const unhandled = items.filter((item) => !loop.handled.includes(itemKey(item)))

  // `no_work_left` is top-tested only: an empty set stops the loop before a
  // body iteration runs, even when the round cap has been reached.
  if (unhandled.length === 0) {
    record.status = "done"
    appendLog(runDir, { event: "do_end", step: instance.id, iterations: loop.iterations }, now)
    return "done"
  }

  const allowance = loop.resumeAllowance ?? 0
  if (frame.maxRounds !== undefined && loop.iterations >= frame.maxRounds + allowance) {
    return finishDoUnmet(state, runDir, instance, record, frame, now, deps)
  }

  const item = unhandled[0]
  const iteration = loop.iterations + 1
  loop.iterations = iteration
  loop.handled.push(itemKey(item))
  loop.resolved.push(items.map(itemKey))
  loop.selected.push(itemKey(item))

  const iterationInstances = expandDoIteration({
    node: {
      kind: "do",
      id: instance.nodeId,
      selector: frame.selector,
      var: frame.varName,
      ...(frame.maxRounds !== undefined ? { max_rounds: frame.maxRounds } : {}),
      on_unmet: frame.onUnmet,
      until: frame.until,
      body: frame.body,
    },
    item,
    iteration,
    placeholder: instance,
    repo: doRepo,
    paramValues: state.run.paramValues ?? {},
  })

  const pinnedIterationInstances =
    instance.argsSpecHash === undefined
      ? iterationInstances
      : iterationInstances.map((spliced) => ({ ...spliced, argsSpecHash: instance.argsSpecHash }))
  spliceDoIteration(state, runDir, placeholderIndex, pinnedIterationInstances)
  // Persist the iteration's resolved set and selected item before dispatching
  // its first child, so a restart mid-iteration replays the same body.
  persistState(runDir, state)
  appendLog(
    runDir,
    {
      event: "do_iteration",
      step: instance.id,
      iteration,
      item: itemKey(item),
      size: pinnedIterationInstances.length,
    },
    now,
  )
  return "advance"
}

/** Abandon and interrupt every dispatched child, keeping the run's stop reason. */
async function abandonDispatched(
  state: RunState,
  runDir: string,
  now: number,
  deps: RuntimeDeps,
): Promise<void> {
  for (const record of Object.values(state.steps)) {
    if (record.status !== "dispatched") continue
    const commandInstance = instanceOf(state, record.id)
    if (commandInstance?.verb === "command") {
      const key = commandKey(runDir, record.id, record.attempts)
      const handle = commandHandles.get(key)
      let kill: StrandedKillResult = { outcome: "already_gone" }
      if (handle !== undefined) {
        if (handle.exit === null) handle.child.killGroup("SIGKILL")
      } else {
        kill = await killStrandedCommandGroup(runDir, record, deps)
      }
      commandHandles.delete(key)
      record.status = "abandoned"
      record.tokens = 0
      const interrupted = interruptedCommandResult(runDir, record, commandInstance, handle, now)
      record.command = interrupted.result
      appendLog(
        runDir,
        {
          event: "stop",
          reason: state.run.stopReason ?? "policy",
          step: record.id,
          tokens: 0,
          tokenSource: "unreadable",
        },
        now,
      )
      appendLog(
        runDir,
        commandLogRecord(
          "command_interrupted",
          record,
          null,
          null,
          interrupted.result.durationMs,
          interrupted.output,
        ),
        now,
      )
      if (kill.outcome === "failed") {
        appendLog(
          runDir,
          {
            event: "command_kill_failed",
            step: record.id,
            verb: "command",
            attempt: record.attempts,
            reason: state.run.stopReason ?? "policy",
            code: kill.code,
          },
          now,
        )
      }
      writeCheckpoint(runDir, record.id, repoOf(state, runDir, commandInstance), now)
      continue
    }
    // Mark the status before the guard's early write so the persisted state is
    // one the prompt-hook guard accepts.
    record.status = "abandoned"
    if (record.sessionID) {
      const measured = await measuredUsage(deps, record.sessionID)
      if (measured !== null) countAttempt(state, record.sessionID, measured)
      await interruptChild(deps, runDir, now, record.sessionID, record.id)
      // A policy stop abandons this child too, so its session joins the guard.
      await abandonChild(state, runDir, now, deps, record.sessionID, record.id)
    }
    appendLog(
      runDir,
      { event: "stop", reason: state.run.stopReason ?? "policy", step: record.id },
      now,
    )
    const abandoned = instanceOf(state, record.id)
    writeCheckpoint(
      runDir,
      record.id,
      abandoned ? repoOf(state, runDir, abandoned) : state.run.repo,
      now,
    )
  }
  // A pending fold-conflict resolver is a dispatched child too, living on a
  // folding record whose own status is `returned`. Abandon and interrupt it,
  // restore the target to its pre-fold state, and fail the fold so the folding
  // step's on_error policy applies.
  for (const record of Object.values(state.steps)) {
    const resolver = record.foldResolver
    if (resolver?.status !== "pending") continue
    let measured: number | null = null
    if (resolver.sessionID !== undefined) {
      measured = await measuredUsage(deps, resolver.sessionID)
      if (measured !== null) countAttempt(state, resolver.sessionID, measured)
      await interruptChild(deps, runDir, now, resolver.sessionID, resolver.resolverStep)
      await abandonChild(state, runDir, now, deps, resolver.sessionID, resolver.resolverStep)
    }
    resolver.tokens = measured ?? 0
    failFoldResolver(
      state,
      runDir,
      record,
      resolver,
      "stopped",
      "fold conflict resolver stopped by policy",
      now,
    )
  }
  for (const [key, fold] of Object.entries(state.laneFolds ?? {})) {
    const resolver = fold.resolver
    if (resolver?.status !== "pending") continue
    let measured: number | null = null
    if (resolver.sessionID !== undefined) {
      measured = await measuredUsage(deps, resolver.sessionID)
      if (measured !== null) countAttempt(state, resolver.sessionID, measured)
      await interruptChild(deps, runDir, now, resolver.sessionID, resolver.resolverStep)
      await abandonChild(state, runDir, now, deps, resolver.sessionID, resolver.resolverStep)
    }
    resolver.tokens = measured ?? 0
    failCompletionFoldResolver(
      state,
      runDir,
      key,
      resolver,
      "stopped",
      "fold conflict resolver stopped by policy",
      now,
    )
  }
}

/** Apply a failed step's policy, or a classified response, and report the outcome. */
async function applyFailure(
  state: RunState,
  runDir: string,
  instance: StepInstance,
  record: StepRecord,
  now: number,
  deps: RuntimeDeps,
): Promise<"wait" | "advance" | "stop" | "done"> {
  // A question-bearing return on a base `skip` step takes the ordinary skip
  // path directly: no retry budget is spent and the summary is never
  // classified into another response class.
  if (record.question !== undefined && basePolicy(instance.onError) === "skip") {
    return skipFailedStep(state, runDir, instance, record, now)
  }
  const message = record.summary ?? ""
  const classification = classify(record.classifierInput ?? message)
  // Provider backpressure and a context-limit recovery are run-level waits
  // bounded by their own backoff or fresh attempt, matching `handleDispatchError`:
  // a settle-path `run_backoff` or `recover_fresh` does not spend the
  // consecutive_errors budget. Every fold failure still counts regardless of its
  // classification, and every other failure counts as before.
  const skipCount =
    record.foldStatus !== "failed" &&
    (classification.response === "run_backoff" || classification.response === "recover_fresh")
  if (!skipCount) state.consumed = countFailure(state.consumed)

  // A fold failure is the folding step's failure. Its `retry(n)` policy is a
  // stop, because re-running the committing child would only commit and fold
  // again; `skip` and `escalate` leave the lane's finish step eligible.
  if (record.foldStatus === "failed") {
    switch (basePolicy(instance.onError)) {
      case "skip":
        record.status = "skipped"
        state.consumed = countVerified(state.consumed)
        appendLog(runDir, { event: "skip", step: record.id }, now)
        markLaneSkipped(state, instance, true)
        return "advance"
      case "escalate":
        await park(
          state,
          runDir,
          record,
          instance,
          { text: `Operator decision needed: ${message}`, context: message },
          now,
          deps,
        )
        record.settleAs = "skipped"
        return "stop"
      default:
        state.run.status = "stopped"
        state.run.stopReason = "on_error"
        delete state.run.stopDimension
        state.stopAt = record.id
        appendLog(runDir, { event: "stop", step: record.id, reason: "on_error" }, now)
        await abandonDispatched(state, runDir, now, deps)
        return "stop"
    }
  }

  if (classification.response === "fail_fast") {
    state.run.status = "stopped"
    state.run.stopReason = "fail_fast"
    delete state.run.stopDimension
    state.stopAt = record.id
    appendLog(runDir, { event: "fail_fast", step: record.id, class: classification.response }, now)
    await abandonDispatched(state, runDir, now, deps)
    return "stop"
  }
  if (classification.response === "escalate") {
    await park(
      state,
      runDir,
      record,
      instance,
      { text: `Operator decision needed: ${message}`, context: message },
      now,
      deps,
    )
    return "stop"
  }
  if (classification.response === "recover_fresh") {
    record.status = "pending"
    record.recoverFresh = true
    // The failure is not counted toward consecutive_errors, matching
    // handleDispatchError; the retry is a fresh dispatch that resets the marker,
    // so a higher record's gate is not held by a pending retry.
    record.settledActionApplied = true
    return "wait"
  }
  if (classification.response === "run_backoff") {
    state.providerBackoffCount += 1
    record.status = "pending"
    record.backoffUntil = now + jitteredBackoff(state.providerBackoffCount)
    record.settledActionApplied = true
    appendLog(
      runDir,
      { event: "run_backoff", step: record.id, count: state.providerBackoffCount },
      now,
    )
    return "wait"
  }

  const capMatch = /^retry\((\d+)\)/.exec(instance.onError)
  if (isRetryable(classification, instance.onError) && capMatch) {
    const cap = Number(capMatch[1])
    if (record.retries < cap) {
      record.retries += 1
      record.status = "pending"
      record.backoffUntil = now + jitteredBackoff(record.retries)
      record.settledActionApplied = true
      appendLog(runDir, { event: "retry", step: record.id, retries: record.retries }, now)
      return "wait"
    }
  }

  switch (basePolicy(instance.onError)) {
    case "skip":
      return skipFailedStep(state, runDir, instance, record, now)
    case "escalate":
      await park(
        state,
        runDir,
        record,
        instance,
        { text: `Operator decision needed: ${message}`, context: message },
        now,
        deps,
      )
      return "stop"
    default:
      state.run.status = "stopped"
      state.run.stopReason = "on_error"
      delete state.run.stopDimension
      state.stopAt = record.id
      appendLog(runDir, { event: "stop", step: record.id, reason: "on_error" }, now)
      await abandonDispatched(state, runDir, now, deps)
      return "stop"
  }
}

/**
 * Apply the step's `on_error skip`: mark the record skipped, clear any open
 * question, reset the consecutive-error streak, and abandon the rest of the
 * innermost work item (or `do` iteration).
 */
function skipFailedStep(
  state: RunState,
  runDir: string,
  instance: StepInstance,
  record: StepRecord,
  now: number,
): "done" | "advance" {
  record.status = "skipped"
  record.question = undefined
  // A skip resolves the failure, so it breaks the consecutive-error streak;
  // otherwise an AFK loop would pause one item after the one it skipped.
  state.consumed = countVerified(state.consumed)
  appendLog(runDir, { event: "skip", step: record.id }, now)
  // A skip inside a `do` body abandons its iteration, so the item is never
  // reselected and its later steps never run.
  if (instance.doIteration) {
    const range = doIterationRange(state, instance.doIteration)
    abandonDoIteration(state, runDir, instance.doIteration)
    const from = instanceIndex(state, instance.id)
    if (from >= 0) {
      if (range) decideIterationRoundsFrom(state, range, from)
      else decideLaneRoundsFrom(state, instance.lane, from)
    }
    return "done"
  }
  // A skip abandons the rest of the work item, so an unattended run moves to
  // the next item instead of committing and pushing one it never did. A
  // skipped folding step leaves the lane's finish eligible to fold what the
  // skipped commit left behind.
  markLaneSkipped(state, instance, instance.verb === "commit" || instance.verb === "finish")
  return "advance"
}

/** Evaluate a repeat's `until` predicate against its round's returns. */
function evaluatePredicate(
  state: RunState,
  repeat: RepeatFrameInfo,
  roundStart: number,
  roundEnd: number,
): boolean {
  if (roundStart < 0 || roundEnd < roundStart) return false
  const round = state.instances.slice(roundStart, roundEnd + 1)
  const wanted =
    repeat.until === "audit_stamped" || repeat.until === "findings_zero"
      ? "audit"
      : repeat.until === "review_clean" || repeat.until === "no_bugs"
        ? "review"
        : null
  // A named predicate reads its own verb's last return; one that names no step
  // reads the round's last step return, in document order.
  const candidates = wanted ? round.filter((candidate) => candidate.verb === wanted) : round
  // Only a return that actually happened can decide the predicate: an instance
  // an inner repeat's early exit skipped never ran.
  const returned = candidates.filter(
    (candidate) => state.steps[candidate.id]?.returnStatus !== undefined,
  )
  // The round's document-order last return decides, not the last arrival, so a
  // pooled out-of-order settlement reads the same answer as a serial run.
  const chosen = returned[returned.length - 1]
  if (!chosen) return false
  const record = state.steps[chosen.id]
  if (!record) return false
  const summary = record.summary ?? ""
  // Each prose token is anchored at the start and ends on a word boundary, so
  // a negated or prefixed summary ("not clean", "cleanup needed") never passes.
  switch (repeat.until) {
    case "audit_stamped":
      return record.returnStatus === "ok" && /^\s*(audited|full task compliance)\b/i.test(summary)
    case "findings_zero":
      return (
        record.returnStatus === "ok" &&
        /^\s*(no findings|0 findings|findings: 0|zero findings)\b/i.test(summary)
      )
    case "review_clean":
    case "no_bugs":
      return record.returnStatus === "ok" && /^\s*(clean|no bugs|no issues|no findings)\b/i.test(summary)
    default:
      if (repeat.until.startsWith("status_is(")) {
        const wantedStatus = repeat.until.slice("status_is(".length, -1)
        return (
          record.returnStatus === wantedStatus ||
          summary.trim().toLowerCase() === wantedStatus.toLowerCase()
        )
      }
      return false
  }
}

/** One repeat frame an instance sits inside, with the round bounds it ends at. */
function framesOf(instance: StepInstance): readonly EnclosingRepeat[] {
  if (instance.enclosing && instance.enclosing.length > 0) return instance.enclosing
  if (!instance.repeat) return []
  return [
    {
      repeat: instance.repeat,
      roundStartIndex: instance.roundStartIndex,
      roundEndIndex: instance.roundEndIndex,
      repeatEndIndex: instance.repeatEndIndex,
    },
  ]
}

/** One repeat round the scheduler can decide. */
interface RoundRef {
  readonly key: string
  readonly repeat: RepeatFrameInfo
  readonly round: number
  readonly start: number
  readonly end: number
  readonly repeatEnd: number
  readonly depth: number
}

/** Build the enclosing-repeat shape an exit needs from a round reference. */
function roundFrameOf(ref: RoundRef): EnclosingRepeat {
  return {
    repeat: ref.repeat,
    roundStartIndex: ref.start,
    roundEndIndex: ref.end,
    repeatEndIndex: ref.repeatEnd,
  }
}

/** Every distinct repeat round present in the instance list. */
function collectRoundRefs(state: RunState): RoundRef[] {
  const refs = new Map<string, RoundRef>()
  state.instances.forEach((instance) => {
    framesOf(instance).forEach((frame, depth) => {
      const key = `${frame.repeat.key}#${frame.repeat.round}`
      if (refs.has(key)) return
      refs.set(key, {
        key,
        repeat: frame.repeat,
        round: frame.repeat.round,
        start: frame.roundStartIndex,
        end: frame.roundEndIndex,
        repeatEnd: frame.repeatEndIndex,
        depth,
      })
    })
  })
  return [...refs.values()]
}

/**
 * Whether every record in an index range is terminal and, for a failure it still
 * owes, has settled its action. A still-gated `reset` only updates the ordered
 * counters, so it must not hold the round's `until` decision behind another
 * lane's pending work; a `failure` can still turn its record back to `pending`,
 * so that one keeps the round undecided until its retry or policy applies.
 */
function allTerminalRange(state: RunState, start: number, end: number): boolean {
  if (start < 0 || end < start) return false
  for (let index = start; index <= end && index < state.instances.length; index++) {
    const record = state.steps[state.instances[index].id]
    if (!record || !isTerminalStatus(record.status)) return false
    if (
      record.owedAction !== undefined &&
      record.owedAction !== "reset" &&
      !record.settledActionApplied
    ) {
      return false
    }
  }
  return true
}

/**
 * Decide every repeat round whose whole round is now terminal, in document
 * order. An exit marks the not-run remainder `skipped`; a round with rounds left
 * simply releases the next one; an unmet round applies its `on_unmet` policy.
 */
async function settleRounds(
  state: RunState,
  runDir: string,
  now: number,
  deps: RuntimeDeps,
): Promise<void> {
  if (state.run.status !== "running") return
  const decided = new Set(state.decidedRounds ?? [])
  const refs = collectRoundRefs(state).sort(
    (a, b) => a.end - b.end || b.depth - a.depth,
  )
  for (const ref of refs) {
    if (state.run.status !== "running") break
    if (decided.has(ref.key)) continue
    if (!allTerminalRange(state, ref.start, ref.end)) continue
    const instance =
      state.instances[ref.end] ?? state.instances[Math.min(ref.end, state.instances.length - 1)]
    if (!instance) continue
    if (evaluatePredicate(state, ref.repeat, ref.start, ref.end)) {
      exitRepeat(state, instance, roundFrameOf(ref), decided, false)
      appendLog(runDir, { event: "repeat_met", repeat: ref.repeat.id }, now)
      continue
    }
    if (ref.round < ref.repeat.maxRounds) {
      decided.add(ref.key)
      continue
    }
    switch (ref.repeat.onUnmet) {
      case "skip":
        appendLog(runDir, { event: "repeat_unmet", repeat: ref.repeat.id, policy: "skip" }, now)
        exitRepeat(state, instance, roundFrameOf(ref), decided, false)
        break
      case "abandon":
        appendLog(runDir, { event: "repeat_unmet", repeat: ref.repeat.id, policy: "abandon" }, now)
        exitRepeat(state, instance, roundFrameOf(ref), decided, true)
        break
      case "escalate": {
        decided.add(ref.key)
        const target = state.steps[instance.id]
        if (target) {
          await park(
            state,
            runDir,
            target,
            instance,
            { text: `Repeat ${ref.repeat.id} never met ${ref.repeat.until}`, context: ref.repeat.until },
            now,
            deps,
          )
          target.settleAs = "done"
        }
        break
      }
      default:
        decided.add(ref.key)
        state.run.status = "stopped"
        state.run.stopReason = "on_unmet"
        delete state.run.stopDimension
        markExhausted(state, ref.repeat.key)
        state.stopAt = instance.id
        appendLog(runDir, { event: "repeat_unmet", repeat: ref.repeat.id, policy: "stop" }, now)
        await abandonDispatched(state, runDir, now, deps)
        break
    }
  }
  state.decidedRounds = [...decided]
}

/**
 * Write the terminal outcome and one per-item record. A run whose last fold's
 * push failed owns its retry here, running the remaining attempts back to back
 * before the run is marked done.
 */
async function completeRun(state: RunState, runDir: string, now: number): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const pending = pendingPushes(state)
    const lanes = pendingLanePushes(state)
    if (pending.length === 0 && lanes.length === 0) break
    for (const record of pending) attemptPush(state, runDir, record, now)
    for (const push of lanes) attemptLanePush(state, runDir, push, now)
  }
  const failedLanes = Object.entries(state.laneFolds ?? {})
    .filter(([, entry]) => entry.terminal === true)
    .map(([key]) => key)
    .sort()
  if (failedLanes.length > 0) {
    state.run.status = "failed"
    state.run.result = `failed lanes: ${failedLanes.join(", ")}`
  } else {
    state.run.status = "done"
    state.run.result = "done"
  }
  // Name every worktree that survived the run, and why: a failed removal is a
  // cleanup fault the operator must know about, while a retained worktree is
  // the lane retention policy keeping evidence on purpose.
  const failedRemovals = lanesWithFailedRemoval(runDir)
  for (const key of laneKeysOfRun(state)) {
    const path = laneWorktreePath(runDir, key)
    if (!existsSync(join(path, ".git"))) continue
    // A worktree that already logged `worktree_retained` emits no duplicate
    // cleanup-pending entry; a failed removal still logs its removal_failed line.
    if (
      worktreeNameOf(key) !== null &&
      state.retainedWorktrees?.[key] !== undefined &&
      !failedRemovals.has(key)
    ) {
      continue
    }
    appendLog(
      runDir,
      {
        event: "lane_cleanup_pending",
        lane: key,
        path,
        reason: failedRemovals.has(key) ? "removal_failed" : "retained",
      },
      now,
    )
  }
  const outcomes = new Map<string, string>()
  for (const instance of state.instances) {
    const record = state.steps[instance.id]
    if (!record) continue
    outcomes.set(instance.workItem?.id ?? instance.nodeId, record.status)
  }
  for (const [item, status] of outcomes) {
    appendLog(runDir, { event: "outcome", item, status }, now)
  }
  appendLog(runDir, { event: "done", result: state.run.result ?? "done" }, now)
  persistState(runDir, state)
}

/**
 * Whether every lower-index record that is not parked has settled its ordered
 * action. A record whose counter or policy already applied no longer gates a
 * higher one even when its retry left it pending, so a document-order success
 * after a lower failure still resets the streak.
 */
function gateOpen(state: RunState, index: number): boolean {
  const instance = state.instances[index]
  const ownPlaceholder =
    instance?.doIteration !== undefined
      ? doPlaceholderIndex(state, instance.doIteration.placeholderId)
      : -1
  for (let lower = 0; lower < index; lower++) {
    if (lower === ownPlaceholder) continue
    const other = state.instances[lower]
    const record = state.steps[other.id]
    if (!record) continue
    if (record.status === "parked") continue
    if (record.settledActionApplied === true) continue
    if (isTerminalStatus(record.status)) continue
    // A lower step in an independent parallel family is still running on its
    // own work, so its completion says nothing about this record's policy. It
    // used to hold the settle until every family lane had drained, which turned
    // one lane's failure into a multi-hour stall of the whole run.
    if (independentParallel(state, other, instance)) continue
    return false
  }
  return true
}

/**
 * Whether two instances belong to parallel families that never order against
 * each other: both sit in a parallel block, and neither one's enclosing block
 * chain contains the other's. Two items of the same family, or a nested block
 * and the step around it, keep their document order.
 */
function independentParallel(state: RunState, a: StepInstance, b: StepInstance): boolean {
  if (!bothParallel(state, a, b)) return false
  const mine = (a.blocks ?? []).map((block) => block.nodeId)
  const theirs = (b.blocks ?? []).map((block) => block.nodeId)
  if (mine.length === theirs.length) {
    return mine.some((nodeId, position) => nodeId !== theirs[position])
  }
  const shorter = mine.length < theirs.length ? mine : theirs
  const longer = mine.length < theirs.length ? theirs : mine
  return !shorter.every((nodeId, position) => nodeId === longer[position])
}

/** Whether two instances both belong to a parallel block (width greater than 1). */
function bothParallel(state: RunState, a: StepInstance, b: StepInstance): boolean {
  // A non-git run or a state whose frames predate `kind`/`id` is clamped to one
  // child at a time, so no two instances ever run together.
  if (!lanesActive(state)) return false
  const parallel = (instance: StepInstance): boolean =>
    (instance.blocks ?? []).some((block) => block.width > 1)
  return parallel(a) && parallel(b)
}

/** Whether `a` is a strict prefix of `b`. */
function isStrictPrefix(a: readonly string[], b: readonly string[]): boolean {
  if (a.length >= b.length) return false
  return a.every((value, index) => value === b[index])
}

/**
 * The frame identity from `from` on. A foreach or `do` frame carries its block's
 * node id beside the item value, so two sibling blocks that both hold `t1` stay
 * distinct; a repeat round has no block and carries its round marker alone.
 */
function frameKeys(instance: StepInstance, from: number): string[] {
  const keys: string[] = []
  const blocks = instance.blocks ?? []
  for (let index = from; index < instance.frames.length; index++) {
    const frame = instance.frames[index]
    const enclosing = blocks.find((candidate) => candidate.frameDepth === index + 1)
    keys.push(enclosing ? `${enclosing.nodeId}:${frame}` : frame)
  }
  return keys
}

/** Every instance of each enclosing repeat's earlier round must be terminal. */
function earlierRoundsTerminal(state: RunState, frame: EnclosingRepeat): boolean {
  for (const other of state.instances) {
    for (const candidate of framesOf(other)) {
      if (candidate.repeat.key !== frame.repeat.key) continue
      if (candidate.repeat.round >= frame.repeat.round) continue
      if (!isTerminalStatus(state.steps[other.id]?.status ?? "pending")) return false
    }
  }
  return true
}

/**
 * Every earlier round of an enclosing repeat must be decided, not merely
 * terminal: a round whose `until` already met must never release its successor
 * while its own settlement still waits on the ordered-action gate.
 */
function earlierRoundsDecided(state: RunState, frame: EnclosingRepeat): boolean {
  const decided = new Set(state.decidedRounds ?? [])
  for (let round = 1; round < frame.repeat.round; round++) {
    if (!decided.has(`${frame.repeat.key}#${round}`)) return false
  }
  return true
}

/** Whether an instance's own lane has an earlier non-terminal instance. */
function laneOrdered(state: RunState, index: number, instance: StepInstance): boolean {
  for (let lower = 0; lower < index; lower++) {
    const other = state.instances[lower]
    if (other.lane !== instance.lane) continue
    if (!isTerminalStatus(state.steps[other.id]?.status ?? "pending")) return false
  }
  return true
}

/**
 * Whether one instance may be dispatched now. The rules keep a work item's own
 * steps in order, let sibling `parallel` blocks run together, cap each block at
 * its declared width, and hold a `do` placeholder until its current iteration
 * has finished.
 */
function eligible(state: RunState, index: number, now: number, blockedFrom: number): boolean {
  const instance = state.instances[index]
  const record = state.steps[instance.id]
  if (!record || record.status !== "pending") return false
  if (state.run.status !== "running") return false
  if (record.backoffUntil !== undefined && now < record.backoffUntil) return false
  // A pending stop, fail_fast, or escalate holds back every later instance but
  // never an earlier one. A lower pending step must still dispatch so the
  // failure's gate can open; blocking it too would deadlock the stop behind the
  // very step it is waiting for.
  if (blockedFrom >= 0 && index > blockedFrom) return false

  for (const frame of framesOf(instance)) {
    if (!earlierRoundsTerminal(state, frame)) return false
    if (!earlierRoundsDecided(state, frame)) return false
  }
  if (!laneOrdered(state, index, instance)) return false

  // A work item whose earlier record still owes its unapplied failure policy
  // never advances its later instances: the policy may skip the item, re-pend
  // the step, or stop the run, and only the ordered-action gate in `settleAll`
  // may apply it. The lane scope matches `markLaneSkipped`; a lane-less
  // top-level record gates only itself.
  for (let lower = 0; lower < index; lower++) {
    const other = state.instances[lower]
    const otherRecord = state.steps[other.id]
    if (!otherRecord || !isTerminalStatus(otherRecord.status)) continue
    if (otherRecord.owedAction !== "failure" || otherRecord.settledActionApplied === true) continue
    if (other.lane === "") continue
    if (instance.lane === other.lane || instance.lane.startsWith(`${other.lane}/`)) return false
  }

  const ownPlaceholder =
    instance.doIteration !== undefined
      ? doPlaceholderIndex(state, instance.doIteration.placeholderId)
      : -1

  // A lower-index instance gates this one unless both sit inside parallel blocks.
  for (let lower = 0; lower < index; lower++) {
    if (lower === ownPlaceholder) continue
    const other = state.instances[lower]
    const otherRecord = state.steps[other.id]
    if (!otherRecord || isTerminalStatus(otherRecord.status)) continue
    if (otherRecord.status === "parked") continue
    if (!bothParallel(state, other, instance)) return false
  }

  // A step before or after a nested block waits for that block within its own
  // item, while a sibling item of the same block stays independent.
  for (const block of instance.blocks ?? []) {
    for (let lower = 0; lower < index; lower++) {
      if (lower === ownPlaceholder) continue
      const other = state.instances[lower]
      const otherBlock = (other.blocks ?? []).find(
        (candidate) => candidate.nodeId === block.nodeId && candidate.instKey === block.instKey,
      )
      if (!otherBlock) continue
      // Compare from the block's own item on by block identity plus the frame
      // value: two sibling inner blocks can both hold an item named `t1`, and
      // comparing the values alone would mistake one for a nested block of the
      // other, while block identity alone would lose a `do` iteration marker.
      const mine = frameKeys(instance, block.frameDepth - 1)
      const theirs = frameKeys(other, block.frameDepth - 1)
      if (!isStrictPrefix(mine, theirs) && !isStrictPrefix(theirs, mine)) continue
      if (!isTerminalStatus(state.steps[other.id]?.status ?? "pending")) return false
    }
  }

  // Each declaring block caps its own subtree at its declared width, the
  // default width 1 included; a synthesized `do` frame declares no width.
  for (const block of instance.blocks ?? []) {
    if (block.nonCapping === true) continue
    let inFlight = 0
    for (const other of state.instances) {
      const shares = (other.blocks ?? []).some(
        (candidate) => candidate.nodeId === block.nodeId && candidate.instKey === block.instKey,
      )
      if (!shares) continue
      if (state.steps[other.id]?.status === "dispatched") inFlight += 1
    }
    if (inFlight >= (lanesActive(state) ? block.width : 1)) return false
  }

  // A `do` placeholder is eligible again only once its current iteration's last
  // record is terminal; an iteration that spliced nothing leaves it eligible.
  if (instance.verb === "do") {
    const loop = state.doLoops?.[instance.id]
    if (loop && loop.iterations > 0) {
      const range = doIterationRange(state, {
        placeholderId: instance.id,
        nodeId: instance.nodeId,
        iteration: loop.iterations,
      })
      if (range) {
        for (let cursor = range.start; cursor <= range.end; cursor++) {
          if (!isTerminalStatus(state.steps[state.instances[cursor].id]?.status ?? "pending")) {
            return false
          }
        }
      }
    }
  }
  return true
}

/** The first eligible, not-yet-processed instance index, or -1. */
function firstEligible(state: RunState, processed: ReadonlySet<string>, now: number): number {
  const blockedFrom = firstOwedBlockingIndex(state)
  for (let index = 0; index < state.instances.length; index++) {
    const instance = state.instances[index]
    if (processed.has(instance.id)) continue
    if (eligible(state, index, now, blockedFrom)) return index
  }
  return -1
}

/**
 * The lowest index of a failed record that still owes a `stop`, `fail_fast`, or
 * `escalate` action, or -1. Every later instance waits for it; earlier ones stay
 * eligible so a stop whose gate a lower pending step holds can still settle.
 */
function firstOwedBlockingIndex(state: RunState): number {
  for (let index = 0; index < state.instances.length; index++) {
    const instance = state.instances[index]
    const record = state.steps[instance.id]
    if (!record || record.status !== "failed" || record.settledActionApplied) continue
    // A question-bearing return on a base `skip` step resolves as a skip
    // without classification, so it never raises this global blocker; the
    // lane-scoped gate in `eligible` still holds the item's own later steps.
    if (record.question !== undefined && basePolicy(instance.onError) === "skip") continue
    const classification = classify(record.classifierInput ?? record.summary ?? "")
    if (classification.response === "fail_fast" || classification.response === "escalate") {
      return index
    }
    if (basePolicy(instance.onError) === "stop") return index
  }
  return -1
}

/**
 * Dispatch eligible instances in ascending index, filling each block up to its
 * declared width. A dispatch that returns `wait` skips that instance and keeps
 * scheduling; a dispatch failure ends scheduling for this tick so the next
 * `settleAll` applies its gated counter and policy.
 */
async function schedule(
  state: RunState,
  runDir: string,
  now: number,
  deps: RuntimeDeps,
): Promise<void> {
  if (state.run.status !== "running") return
  const processed = new Set<string>()
  let guard = 0
  while (guard++ < 10_000) {
    // A checkpoint or `do` resolved in the previous pass may have completed a
    // repeat round; decide it before another instance past the repeat can be
    // scheduled against a round that has not exited yet.
    await settleRounds(state, runDir, now, deps)
    if (state.run.status !== "running") return
    const index = firstEligible(state, processed, now)
    if (index < 0) return
    const instance = state.instances[index]
    const record = state.steps[instance.id]
    if (!record) return
    processed.add(instance.id)

    // Create the lane worktree when its first instance is handled, whatever its
    // verb, so a lane opening with a `do` placeholder or `checkpoint` still has
    // one. A failed creation fails this instance's step instead of dispatching
    // the child into the run repository's tree and index. A worktree block in a
    // non-git repository or a run with lanes disabled refuses creation the same
    // way instead of silently running in the run repository.
    if (worktreeFrameOf(instance) !== undefined && !lanesActive(state)) {
      const key = ownLaneKey(instance) ?? ""
      const failure = "worktree block requires a git repository with lanes enabled"
      record.status = "failed"
      delete record.summaryPayload
      record.returnStatus = "failed"
      record.owedAction = "failure"
      record.settledActionApplied = false
      record.summary = failure
      delete record.summaryPayload
      appendLog(runDir, { event: "lane_failed", step: instance.id, lane: key, error: failure }, now)
      continue
    }
    const laneKey = lanesActive(state) ? ownLaneKey(instance) : null
    if (laneKey !== null) {
      const laneFailure = ensureLaneChain(state, runDir, instance, now)
      if (laneFailure !== null) {
        record.status = "failed"
        record.returnStatus = "failed"
        record.owedAction = "failure"
        record.settledActionApplied = false
        record.summary = laneFailure
        delete record.summaryPayload
        appendLog(
          runDir,
          { event: "lane_failed", step: instance.id, lane: laneKey, error: laneFailure },
          now,
        )
        continue
      }
    }

    // The budget gate is evaluated before every pending instance, so a spent
    // dimension pauses at a clean boundary before a `do` splices or a step
    // dispatches.
    const exceeded = exceedsBudget(
      { budget: state.budget, wallclockOrigin: state.budgetOrigin, consumed: state.consumed },
      now,
    )
    if (exceeded !== null) {
      state.run.status = "paused"
      state.run.stopReason = "budget"
      state.run.stopDimension = exceeded
      // A budget pause is an operator wait: every child still in flight stops
      // its bound clock from this instant, so a resume does not charge the
      // paused stretch to the step.
      openDispatchedWaits(state, now)
      appendLog(runDir, { event: "budget_stop", dimension: exceeded }, now)
      return
    }

    if (instance.verb === "do") {
      const outcome = await runDo(state, runDir, instance, record, now, deps)
      if (outcome === "stop") return
      continue
    }
    if (instance.verb === "ask") {
      await park(
        state,
        runDir,
        record,
        instance,
        { text: instance.askText ?? "Operator decision requested by the macro" },
        now,
        deps,
      )
      return
    }
    if (instance.verb === "checkpoint") {
      writeCheckpoint(runDir, instance.id, repoOf(state, runDir, instance), now)
      record.status = "done"
      appendLog(runDir, { event: "checkpoint", step: instance.id }, now)
      continue
    }
    if (instance.verb === "command") {
      const outcome = await runCommand(state, runDir, instance, record, now, deps)
      if (outcome === "failed") return
      continue
    }

    const outcome = await dispatch(state, runDir, instance, record, now, deps)
    if (outcome === "failed") return
  }
}

/**
 * The fold target for a lane key: the run repository for a top-level lane, or
 * the enclosing lane's worktree for a nested lane.
 */
function foldTargetForKey(
  state: RunState,
  runDir: string,
  instance: StepInstance,
  key: string,
): { target: string; isRepo: boolean } {
  const parent = enclosingLaneKey(instance, key)
  return {
    target: parent !== null ? laneWorktreePath(runDir, parent) : state.run.repo,
    isRepo: parent === null,
  }
}

/** A push still owed to `origin`, whether a step's fold or a lane's completion fold. */
interface PushTarget {
  runBranch?: string
  pushFailures?: number
  pushed?: boolean
}

/** Attempt one run-branch push for a target, tracking its failures. */
function pushWithRetry(
  state: RunState,
  runDir: string,
  target: PushTarget,
  log: { step?: string; lane?: string },
  now: number,
): void {
  if (target.runBranch === undefined || target.pushed === true) return
  if ((target.pushFailures ?? 0) >= 3) return
  if (pushBranch(state.run.repo, target.runBranch)) {
    target.pushed = true
    target.pushFailures = 0
    appendLog(runDir, { event: "pushed", ...log, branch: target.runBranch }, now)
  } else {
    target.pushFailures = (target.pushFailures ?? 0) + 1
    appendLog(
      runDir,
      {
        event: "push_failed",
        ...log,
        branch: target.runBranch,
        failures: target.pushFailures,
      },
      now,
    )
  }
}

/** Attempt one run-branch push for a settled fold, tracking its failures. */
function attemptPush(state: RunState, runDir: string, record: StepRecord, now: number): void {
  pushWithRetry(state, runDir, record, { step: record.id }, now)
}

/** Attempt one run-branch push for a lane's completion fold. */
function attemptLanePush(state: RunState, runDir: string, push: LanePush, now: number): void {
  pushWithRetry(state, runDir, push, { lane: push.lane }, now)
}

/** Every settled fold whose run-branch push still has an attempt left. */
function pendingPushes(state: RunState): StepRecord[] {
  return Object.values(state.steps).filter(
    (record) =>
      record.runBranch !== undefined &&
      record.pushed !== true &&
      (record.pushFailures ?? 0) < 3,
  )
}

/** Every completion fold whose run-branch push still has an attempt left. */
function pendingLanePushes(state: RunState): LanePush[] {
  return Object.values(state.lanePushes ?? {}).filter(
    (push) => push.pushed !== true && (push.pushFailures ?? 0) < 3,
  )
}

/** Retry each pending run-branch push once on this tick. */
function retryPushes(state: RunState, runDir: string, now: number): void {
  for (const record of pendingPushes(state)) attemptPush(state, runDir, record, now)
  for (const push of pendingLanePushes(state)) attemptLanePush(state, runDir, push, now)
}

/**
 * Whether any folding step holds a pending conflict resolver on `target`, whose
 * cherry-pick is still paused there. Another fold into the same target must wait
 * until that resolver settles, or its failed pick would abort the paused one.
 */
function targetHasPendingResolver(state: RunState, target: string): boolean {
  const onStep = Object.values(state.steps).some(
    (record) => record.foldResolver?.status === "pending" && record.foldResolver.target === target,
  )
  if (onStep) return true
  return Object.values(state.laneFolds ?? {}).some(
    (fold) => fold.resolver?.status === "pending" && fold.resolver.target === target,
  )
}

/**
 * Fold every lane `commit`/`finish` step that settled ok in this tick. Folds that
 * land in the same tick apply deepest lane first, then ascending first-instance
 * index, so a nested lane reaches its enclosing tree before that lane folds into
 * the run repository.
 */
async function foldSettled(
  state: RunState,
  runDir: string,
  now: number,
  deps: RuntimeDeps,
): Promise<void> {
  if (!lanesActive(state)) return
  const candidates = state.instances
    .map((instance, index) => ({ instance, index, record: state.steps[instance.id] }))
    .filter(({ instance, record }) => {
      if (!record || record.status !== "done" || record.returnStatus !== "ok") return false
      if (record.foldStatus !== undefined) return false
      if (record.foldResolver !== undefined) return false
      if (instance.verb !== "commit" && instance.verb !== "finish") return false
      return ownLaneKey(instance) !== null
    })
    .sort((a, b) => laneDepth(b.instance) - laneDepth(a.instance) || a.index - b.index)

  for (const { instance, record } of candidates) {
    if (!record) continue
    const key = ownLaneKey(instance)
    if (key === null) continue
    const { target, isRepo } = foldTargetForKey(state, runDir, instance, key)
    if (targetHasPendingResolver(state, target)) continue
    const result = foldLane({ target, runId: state.run.id, key, keepConflict: true })
    if (result.status === "failed" && result.conflict !== undefined) {
      const dispatched = await dispatchFoldResolver(
        state,
        runDir,
        instance,
        record,
        key,
        result.conflict,
        now,
        deps,
      )
      if (dispatched) continue
      record.foldStatus = "failed"
      record.foldErrorClass = result.errorClass ?? "conflict"
      record.status = "failed"
      record.returnStatus = "failed"
      record.owedAction = "failure"
      record.settledActionApplied = false
      record.summary = record.foldResolver?.summary ?? result.error ?? "fold failed"
      if (record.foldResolver?.summaryPayload !== undefined) {
        record.summaryPayload = record.foldResolver.summaryPayload
      } else {
        delete record.summaryPayload
      }
      appendLog(
        runDir,
        { event: "fold_failed", step: instance.id, lane: key, error: record.summary },
        now,
      )
      continue
    }
    record.foldStatus = result.status
    if (result.status === "failed") {
      record.foldErrorClass = result.errorClass ?? "git-error"
      record.status = "failed"
      record.returnStatus = "failed"
      record.owedAction = "failure"
      record.settledActionApplied = false
      record.summary = result.error ?? "fold failed"
      delete record.summaryPayload
      appendLog(
        runDir,
        { event: "fold_failed", step: instance.id, lane: key, error: result.error ?? "" },
        now,
      )
      continue
    }
    delete record.foldErrorClass
    // A successful settle-time fold clears any completion-fold failure state
    // for the same lane.
    if (state.laneFolds !== undefined) delete state.laneFolds[key]
    if (result.status !== "folded") continue
    appendLog(
      runDir,
      { event: "fold", step: instance.id, lane: key, target, commits: result.commits.length },
      now,
    )
    if (isRepo) {
      const branch = currentBranch(state.run.repo)
      if (branch !== null) {
        record.runBranch = branch
        attemptPush(state, runDir, record, now)
      }
    }
  }
}

/**
 * Every lane key in the run, deepest first, so a nested lane finalizes before
 * its enclosing lane.
 */
function laneKeysOfRun(state: RunState): string[] {
  const keys = new Set<string>()
  for (const instance of state.instances) {
    for (const key of laneKeysOf(instance)) keys.add(key)
  }
  return [...keys].sort((a, b) => b.split("/").length - a.split("/").length)
}

/** Lane keys whose worktree removal logged a failure this run. */
function lanesWithFailedRemoval(runDir: string): Set<string> {
  const failed = new Set<string>()
  for (const line of readLog(runDir, 0)) {
    let entry: { event?: unknown; lane?: unknown }
    try {
      entry = JSON.parse(line) as { event?: unknown; lane?: unknown }
    } catch {
      continue
    }
    if (entry.event === "lane_remove_failed" && typeof entry.lane === "string") {
      failed.add(entry.lane)
    }
  }
  return failed
}

/**
 * Complete and clean up lanes. A lane completes once every instance in its
 * subtree is terminal; a lane with no folding step folds at completion. A lane
 * keeps its worktree when its tree is dirty, an instance was abandoned, a fold
 * failed, or a skipped or abandoned folding step left commits not yet integrated
 * into the fold target, so the operator can inspect it. A skipped folding step
 * later superseded by a clean fold on a clean tree proceeds to removal. A
 * completion-fold failure retries with exponential backoff up to three
 * consecutive attempts and then marks only that lane terminal, retains its
 * worktree and branch, and leaves the other lanes running. A removal or branch
 * deletion that fails is logged with its git error instead of disappearing, and
 * the next tick retries it.
 */
async function finalizeLanes(
  state: RunState,
  runDir: string,
  now: number,
  deps: RuntimeDeps,
): Promise<void> {
  if (!lanesActive(state)) return
  const ordered = laneKeysOfRun(state)
  for (const key of ordered) {
    const members = state.instances.filter((instance) => inLaneSubtree(instance, key))
    if (members.length === 0) continue
    const allTerminal = members.every((instance) =>
      isTerminalStatus(state.steps[instance.id]?.status ?? "pending"),
    )
    if (!allTerminal) continue
    const path = laneWorktreePath(runDir, key)
    if (!existsSync(join(path, ".git"))) continue
    const isWorktree = worktreeNameOf(key) !== null
    // Read the tree's state once before every completion-fold skip guard, so an
    // ordinary lane's dirty-log flag clears on a clean tick that stops at a
    // guard and the next dirty episode logs once more.
    const dirtyNow = laneDirty(path)
    if (!isWorktree) {
      if (dirtyNow) {
        state.laneDirtyLogged ??= {}
        if (state.laneDirtyLogged[key] !== true) {
          state.laneDirtyLogged[key] = true
          appendLog(runDir, { event: "lane_dirty", lane: key }, now)
        }
      } else if (state.laneDirtyLogged !== undefined) {
        delete state.laneDirtyLogged[key]
        if (Object.keys(state.laneDirtyLogged).length === 0) delete state.laneDirtyLogged
      }
    }
    // A lane whose completion fold has a pending conflict resolver keeps its
    // paused cherry-pick untouched; the resolver polls it on each tick.
    if (state.laneFolds?.[key]?.resolver?.status === "pending") continue
    const retain = isWorktree ? worktreeRetainFlag(state, key) : false
    const anyAbandoned = members.some(
      (instance) => state.steps[instance.id]?.status === "abandoned",
    )
    // A worktree recorded as retained survives until the operator removes it;
    // later ticks must not re-fold, push, re-evaluate the tree, or remove it.
    if (isWorktree && state.retainedWorktrees?.[key] !== undefined) continue
    // A lane whose completion fold already reached the three-attempt cap is
    // skipped entirely, so a stopped run does not re-log every tick. A worktree
    // whose completion fold reached the cap still logs its retention once.
    if (state.laneFolds?.[key]?.terminal === true) {
      if (isWorktree && state.retainedWorktrees?.[key] === undefined) {
        const reason =
          worktreeRetentionReason(retain, dirtyNow, anyAbandoned, true, false) ?? "fold_failed"
        retainWorktree(state, runDir, key, path, reason, now)
      }
      continue
    }

    const folding = members.filter(
      (instance) =>
        ownLaneKey(instance) === key &&
        (instance.verb === "commit" || instance.verb === "finish"),
    )
    const sample = members.find((instance) => laneKeysOf(instance).includes(key))
    if (!sample) continue
    const { target, isRepo } = foldTargetForKey(state, runDir, sample, key)

    // Reconcile stale fold-failure state before the failed-fold skip: when a
    // folding record carries a failed fold or the lane has a completion-fold
    // failure entry, probe the lane branch read-only and treat an empty `+`
    // selection as fully integrated. Only a clean, integrated lane clears its
    // stale state; never call `foldLane` here, because it cherry-picks.
    const staleFold = folding.some(
      (instance) => state.steps[instance.id]?.foldStatus === "failed",
    )
    if ((staleFold || state.laneFolds?.[key] !== undefined) && !laneDirty(path)) {
      if (laneIntegrated(target, state.run.id, key)) {
        for (const instance of folding) {
          const record = state.steps[instance.id]
          if (record?.foldStatus === "failed") {
            record.foldStatus = undefined
            delete record.foldErrorClass
          }
        }
        if (state.laneFolds !== undefined) delete state.laneFolds[key]
      }
    }

    const skippedFold = folding.some((instance) => {
      const status = state.steps[instance.id]?.status
      return status === "skipped" || status === "abandoned"
    })
    const failedFold = folding.some(
      (instance) => state.steps[instance.id]?.foldStatus === "failed",
    )
    // A skipped or abandoned folding step retains the lane only while its branch
    // still carries commits not integrated into the fold target. Once a later
    // clean fold supersedes it, the lane proceeds to completion and removal.
    const skippedUnintegrated = skippedFold && !laneIntegrated(target, state.run.id, key)
    if (anyAbandoned || failedFold || skippedUnintegrated) {
      if (isWorktree) {
        const reason =
          worktreeRetentionReason(retain, dirtyNow, anyAbandoned, failedFold, skippedUnintegrated) ??
          "fold_failed"
        retainWorktree(state, runDir, key, path, reason, now)
      }
      continue
    }

    // A completion-fold failure waits out its backoff before retrying, so a
    // failing lane is not re-attempted or re-logged on every tick.
    const foldState = state.laneFolds?.[key]
    if (foldState?.retryAt !== undefined && now < foldState.retryAt) continue

    // A settle-time or completion-fold resolver already verified its lane
    // commits applied, and a conflict resolution can change a commit's patch id
    // so a later `git cherry` still lists those commits as pending. Exclude
    // only the commits the resolver verified so later commits still fold.
    const resolvedCommits = [
      ...folding.flatMap((instance) => {
        const record = state.steps[instance.id]
        return record?.foldResolver?.status === "resolved" && record.foldStatus === "folded"
          ? record.foldResolver.commits
          : []
      }),
      ...(state.laneFolds?.[key]?.resolver?.status === "resolved"
        ? state.laneFolds[key].resolver!.commits
        : []),
    ]

    // Fold at completion even when an earlier commit step already folded: a
    // nested lane that finished after that fold leaves commits the run still
    // needs, and a clean selection makes this a no-op.
    if (targetHasPendingResolver(state, target)) continue
    const result = foldLane({
      target,
      runId: state.run.id,
      key,
      keepConflict: true,
      ...(resolvedCommits.length > 0 ? { excludeCommits: resolvedCommits } : {}),
    })
    if (result.status === "failed" && result.conflict !== undefined) {
      const boundInstance = folding[0] ?? sample
      const boundMs = boundInstance.boundMs ?? 30 * 60 * 1000
      const dispatched = await dispatchCompletionFoldResolver(
        state,
        runDir,
        key,
        folding[0]?.id ?? sample.id,
        folding[0]?.id,
        boundMs,
        result.conflict,
        now,
        deps,
      )
      if (dispatched) continue
      if (isTerminalLaneFold(state, key) && isWorktree) {
        const reason =
          worktreeRetentionReason(retain, dirtyNow, anyAbandoned, true, false) ??
          "fold_failed"
        retainWorktree(state, runDir, key, path, reason, now)
      }
      continue
    }
    if (result.status === "failed") {
      const stepId =
        folding.find((instance) => state.steps[instance.id]?.foldStatus === "failed")?.id ??
        folding[0]?.id
      const errorClass = result.errorClass ?? "git-error"
      const summary = result.error ?? "fold failed"
      recordCompletionFoldFailure(state, runDir, key, stepId, errorClass, summary, now)
      if (isTerminalLaneFold(state, key) && isWorktree) {
        const reason =
          worktreeRetentionReason(retain, dirtyNow, anyAbandoned, true, false) ??
          "fold_failed"
        retainWorktree(state, runDir, key, path, reason, now)
      }
      continue
    }
    // A resolved completion-fold carrier stays until the lane is removed (or
    // retained), so a later fold pass excludes the resolver's verified commits.
    const resolvedCarrier = state.laneFolds?.[key]?.resolver?.status === "resolved"
    if (!resolvedCarrier && state.laneFolds !== undefined) delete state.laneFolds[key]
    if (result.status === "folded" && isRepo) {
      const branch = currentBranch(state.run.repo)
      if (branch !== null) {
        // Record the branch so `pendingPushes` and `completeRun` retry this push
        // exactly as they retry a settle-time fold's push.
        const pushes = (state.lanePushes ??= {})
        const existing = pushes[key]
        const entry: LanePush =
          existing !== undefined
            ? { ...existing, runBranch: branch, pushed: false, pushFailures: 0 }
            : { lane: key, runBranch: branch }
        pushes[key] = entry
        attemptLanePush(state, runDir, entry, now)
      }
    }

    if (isWorktree) {
      const reason = worktreeRetentionReason(retain, dirtyNow, false, false, false)
      if (reason !== null) {
        retainWorktree(state, runDir, key, path, reason, now)
        const retainedFolds = state.laneFolds
        if (retainedFolds !== undefined && retainedFolds[key]?.resolver?.status === "resolved") {
          delete retainedFolds[key]
          if (Object.keys(retainedFolds).length === 0) delete state.laneFolds
        }
        continue
      }
    } else if (dirtyNow) {
      continue
    }
    const removal = removeLaneWorktree({
      repo: state.run.repo,
      runId: state.run.id,
      runDir,
      key,
    })
    if (removal.removed) {
      const removedFolds = state.laneFolds
      if (removedFolds !== undefined && removedFolds[key]?.resolver?.status === "resolved") {
        delete removedFolds[key]
        if (Object.keys(removedFolds).length === 0) delete state.laneFolds
      }
      if (state.laneDirtyLogged !== undefined) {
        delete state.laneDirtyLogged[key]
        if (Object.keys(state.laneDirtyLogged).length === 0) delete state.laneDirtyLogged
      }
      appendLog(runDir, { event: "lane_removed", lane: key }, now)
    } else {
      appendLog(
        runDir,
        { event: "lane_remove_failed", lane: key, path, error: removal.error ?? "" },
        now,
      )
    }
    if (!removal.branchDeleted) {
      appendLog(
        runDir,
        { event: "lane_branch_delete_failed", lane: key, branch: laneBranch(state.run.id, key) },
        now,
      )
    }
    if (!removal.remoteDeleted) {
      appendLog(runDir, { event: "lane_remote_delete_failed", lane: key }, now)
    }
  }
}

/**
 * Settle every record that can settle now: a returned child becomes verified or
 * failed, a verified child becomes done, and a failed child applies its counter
 * and policy. Counter and policy effects apply in document order, so a higher
 * success never resets a streak before a lower failure is counted.
 */
async function settleAll(
  state: RunState,
  runDir: string,
  now: number,
  deps: RuntimeDeps,
): Promise<void> {
  if (state.run.status === "done" || state.run.status === "failed") return
  // Phase 1: promote every returned record to its terminal status.
  for (let index = 0; index < state.instances.length; index++) {
    const instance = state.instances[index]
    const record = state.steps[instance.id]
    if (!record || record.status !== "returned") continue
    // A folding step with a pending conflict resolver stays held as `returned`
    // until the resolver settles; its fold and settlement are not applied yet.
    if (record.foldResolver?.status === "pending") continue
    if (record.question) {
      // A question-bearing return follows the step's base `on_error` policy:
      // a `skip` step skips through the ordinary skip path without retrying or
      // classifying, while `stop` and `escalate` park the run for a human
      // answer. The record keeps `question` so `applyFailure` resolves the
      // skip once its ordered-action gate opens.
      if (basePolicy(instance.onError) === "skip") {
        record.status = "failed"
        record.owedAction = "failure"
        continue
      }
      await park(state, runDir, record, instance, record.question, now, deps)
      continue
    }
    if (record.returnStatus === "ok") {
      record.status = "done"
      record.owedAction = "reset"
      appendLog(runDir, { event: "verified", step: instance.id }, now)
    } else {
      record.status = "failed"
      record.owedAction = "failure"
    }
  }

  // Phase 2: fold the lane steps that settled ok, deepest lane first.
  await foldSettled(state, runDir, now, deps)

  // Phase 3: apply each settled record's ordered counter or policy.
  for (let index = 0; index < state.instances.length; index++) {
    const instance = state.instances[index]
    const record = state.steps[instance.id]
    if (!record || record.owedAction === undefined || record.settledActionApplied) continue
    if (!gateOpen(state, index)) continue
    if (record.owedAction === "reset") {
      state.consumed = countVerified(state.consumed)
      state.providerBackoffCount = 0
      record.settledActionApplied = true
      record.owedAction = undefined
      appendLog(runDir, { event: "done", step: instance.id }, now)
    } else {
      record.settledActionApplied = true
      record.owedAction = undefined
      await applyFailure(state, runDir, instance, record, now, deps)
    }
  }

  // Phase 4: retry a failed run-branch push once on this tick.
  retryPushes(state, runDir, now)

  if (state.run.status === "running") await settleRounds(state, runDir, now, deps)

  // Phase 5: complete and clean up lanes whose whole subtree is terminal.
  await finalizeLanes(state, runDir, now, deps)
}

/**
 * Phase 6: re-measure every counted session for usage accrued after its return
 * was first read, adding only the increase above its persisted baseline, and
 * return whether any of them still reports active work. A counted session the
 * sweep observes settled is recorded in `settledCountedSessions`, so later
 * ticks skip its reads and the tick cost no longer scales with the number of
 * completed steps. The sweep runs once per tick, before the completion guard.
 */
async function sweepCountedSessions(
  state: RunState,
  runDir: string,
  deps: RuntimeDeps,
): Promise<boolean> {
  const settled = new Set(state.settledCountedSessions ?? [])
  let countedActive = false
  for (const sessionID of [...(state.countedSessions ?? [])]) {
    if (settled.has(sessionID)) continue
    // Read liveness before usage: a session observed settled at the earlier
    // instant cannot accrue usage between the two reads, so the later usage
    // read is complete when the session is recorded as settled.
    const childState = await childStateOf(deps, sessionID, runDir)
    const reading = await measuredUsage(deps, sessionID)
    if (reading !== null) countAttempt(state, sessionID, reading)
    if (sessionStillActive(childState)) {
      countedActive = true
    } else if (childState !== null) {
      settled.add(sessionID)
    }
  }
  if (settled.size > 0) state.settledCountedSessions = [...settled]
  return countedActive
}

/**
 * A run completes only when no record is non-terminal, no lane completion fold
 * is waiting on a retry, and no counted session is still active, so a pending
 * retry or a still-active counted session keeps the run open even though the
 * position has reached the end.
 */
async function completeIfReady(
  state: RunState,
  runDir: string,
  now: number,
  countedActive: boolean,
): Promise<void> {
  const pendingLaneFold = Object.values(state.laneFolds ?? {}).some(
    (entry) => entry.terminal !== true && entry.resolver?.status !== "resolved",
  )
  if (
    state.run.status === "running" &&
    positionOf(state) >= state.instances.length &&
    !pendingLaneFold &&
    !countedActive
  ) {
    await completeRun(state, runDir, now)
  }
}

/**
 * Drop the pending answer once a record reaches a final terminal status. A
 * terminal record still owing an unapplied failure action is not settled: the
 * policy may re-pend it, and the retry must keep the answer.
 */
function clearSettledAnswers(state: RunState): void {
  for (const record of Object.values(state.steps)) {
    if (!isTerminalStatus(record.status)) continue
    if (record.owedAction === "failure" && record.settledActionApplied !== true) continue
    record.pendingAnswer = undefined
  }
}

/** Run one tick over a run directory. */
export async function tick(runDir: string, deps: RuntimeDeps): Promise<void> {
  const state = readState(runDir)
  if (!state) return
  const now = deps.clock.now()

  // A state written before `isGit` existed is resolved once from the same probe,
  // then recorded so the tick never re-probes.
  if (state.run.isGit === undefined) {
    state.run.isGit = isGitRepo(state.run.repo)
    persistState(runDir, state)
  }

  // The prior tick's persisted signals decide the gap cause, so they are read
  // before this tick marks itself in flight.
  const priorTickInFlight = state.run.tickInFlight
  const priorTickDurationMs = state.run.lastTickDurationMs

  // A stretch with no tick is a wait the runtime itself observed only after it
  // ended, so it opens here, before any transition this tick performs.
  openStallGap(state, runDir, now, priorTickInFlight, priorTickDurationMs)

  // Mark this tick in flight and persist it early, so a crash or a hung tick
  // leaves the marker set for the next tick's stall-gap diagnosis.
  state.run.tickInFlight = true
  persistState(runDir, state)
  const requeued = await applyControl(state, runDir, now, deps)
  await reconcile(state, runDir, now, deps)
  // The reload point sits after `reconcile`, so an in-flight child keeps the
  // bound it was dispatched with, and before answers and settlement, so the rest
  // of the tick already executes the new plan.
  hotSwap(state, runDir, now)
  consumeAnswers(state, runDir, now)
  await routeReminders(state, runDir, now, deps)

  let countedActive = false
  if (state.run.status !== "done" && state.run.status !== "failed") {
    await settleAll(state, runDir, now, deps)
    // Phase 6: re-measure counted sessions once per tick, before the budget
    // gate sees this tick's totals and before completion decides. A counted
    // session still reporting active work keeps the run open so the next tick
    // measures the rest before completion.
    countedActive = await sweepCountedSessions(state, runDir, deps)
    await completeIfReady(state, runDir, now, countedActive)
  }

  if (state.run.status === "running" && !requeued) {
    await schedule(state, runDir, now, deps)
    await settleAll(state, runDir, now, deps)
    await completeIfReady(state, runDir, now, countedActive)
  }

  // A settled record carries no answer line into a later dispatch; a record the
  // policy re-pends stays non-terminal here and keeps its pending answer for the
  // retry that renders it.
  clearSettledAnswers(state)

  // Record this tick's instant before the final write, so the next tick can
  // open a question-driven wait at the last observed instant instead of the
  // observing one. Record the tick's duration and clear the in-flight marker in
  // the same write, so a completed tick reads as clear and a crashed one stays
  // marked.
  state.run.lastTickAt = now
  state.run.lastTickDurationMs = Math.max(0, deps.clock.now() - now)
  delete state.run.tickInFlight
  persistState(runDir, state)
  // Publish after the final write, so every tick refreshes the heartbeat and
  // the position, including the tick that makes a run terminal.
  if (deps.registry !== undefined) {
    publishSafely(
      deps.registry,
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
}

/** Write state atomically; exported so the atomicity test can drive the path. */
export function writeStateAtomic(runDir: string, state: RunState): void {
  writeState(runDir, state)
}
