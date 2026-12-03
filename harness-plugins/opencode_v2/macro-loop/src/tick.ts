/**
 * The tick engine. One tick reconciles the run directory from disk, applies a
 * control verb, consumes answers and reminders, and advances the step machine by
 * at most one child dispatch. Every transition is a deterministic function of the
 * run directory and `now`, so a repeated tick, a process restart, or a plugin
 * restart produces the same next transition for equal inputs.
 */

import { existsSync, readdirSync, renameSync, unlinkSync } from "node:fs"
import { join } from "node:path"
import { readJson, readText, writeJsonAtomic } from "./atomic.js"
import {
  countDispatch,
  countFailure,
  countTokens,
  countVerified,
  emptyCounters,
  exceedsBudget,
} from "./budget.js"
import { writeCheckpoint } from "./checkpoint.js"
import { classify, isRetryable, jitteredBackoff } from "./error-policy.js"
import type { RuntimeDeps } from "./deps.js"
import { expandDoIteration, withPlaceholderFrames } from "./expander.js"
import { resolveSelector, taskItemAt, type WorkItem } from "./language/selector.js"
import {
  makeQuestionRecord,
  readQuestion,
  reminderDue,
  routeText,
  writeQuestion,
  type QuestionPayload,
} from "./inbox.js"
import { promptHash, renderPrompt } from "./prompt.js"
import {
  appendLog,
  mailboxAsidePath,
  mailboxPath,
  newStepRecord,
  pickedStatusFilter,
  readState,
  writeState,
  type DoFrame,
  type DoIteration,
  type DoLoopRecord,
  type EnclosingRepeat,
  type RepeatFrameInfo,
  type RunState,
  type StepInstance,
  type StepRecord,
} from "./state.js"
import { controlPath } from "./state.js"

/** The mailbox return a child writes as its last act. */
interface MailboxReturn {
  readonly step: string
  readonly session: string
  readonly status: "ok" | "failed"
  readonly summary: string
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

/**
 * The work items a `do` iteration may select. A `picked()` loop reads the task
 * the latest `pick` step chose from run state; every other selector resolves
 * against the repository. A picked loop's status filter is enforced where the
 * pick is accepted, so a rejected pick fails its step instead of reading here
 * as an empty set that would end the loop as a success.
 */
function doItems(state: RunState, frame: DoFrame): WorkItem[] {
  if (frame.selector.kind === "picked") {
    const item = state.picked
    return item ? [item] : []
  }
  return resolveSelector(frame.selector, state.run.repo)
}

/** A self-reported count, accepted only when it is a finite non-negative number. */
function selfReported(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0
}

/**
 * Read one session's measured usage, or `null` when it is unreadable. A missing
 * session, a thrown read, a `null` result, and a value that is not a finite
 * non-negative number all read as unreadable, so the caller falls back to the
 * child's self-report.
 */
async function measuredUsage(
  deps: RuntimeDeps,
  sessionID: string | undefined,
): Promise<number | null> {
  if (sessionID === undefined) return null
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
 * Add one attempt's tokens to the budget window and the monotonic run total,
 * counting each session once. A session already in `countedSessions` is skipped,
 * so a mailbox counted at overrun and later moved aside never contributes twice.
 */
function countAttempt(state: RunState, sessionID: string | undefined, tokens: number): void {
  if (sessionID !== undefined) {
    state.countedSessions ??= []
    if (state.countedSessions.includes(sessionID)) return
    state.countedSessions.push(sessionID)
  }
  state.spentTokens += tokens
  state.consumed = countTokens(state.consumed, tokens)
}

function readReturn(runDir: string, record: StepRecord): MailboxReturn | null {
  const value = readJson<MailboxReturn>(mailboxPath(runDir, record.id))
  if (!value) return null
  if (record.sessionID === undefined || value.session !== record.sessionID) return null
  return value
}

function currentRecord(state: RunState): StepRecord | null {
  const instance = state.instances[state.cursor]
  if (!instance) return null
  return state.steps[instance.id] ?? null
}

/** Apply the single verb a control file holds, then delete it. */
async function applyControl(
  state: RunState,
  runDir: string,
  now: number,
  deps: RuntimeDeps,
): Promise<void> {
  const raw = readText(controlPath(runDir))
  if (raw === null) return
  let verb: string | null = null
  try {
    verb = (JSON.parse(raw) as { verb?: string }).verb ?? null
  } catch {
    verb = null
  }
  try {
    unlinkSync(controlPath(runDir))
  } catch {
    // The file was already consumed; the verb below still applies once.
  }

  if (verb === "pause" && state.run.status === "running") {
    state.run.status = "paused"
    appendLog(runDir, { event: "pause" }, now)
    return
  }
  if (verb === "stop") {
    const record = currentRecord(state)
    let reading: TokenReading = { tokens: 0, source: "unreadable" }
    if (record && record.status !== "done" && record.status !== "abandoned") {
      record.status = "abandoned"
      if (record.sessionID) {
        // The abandoned child's spend is real, so read it before the interrupt
        // and count it before the record is abandoned.
        const measured = await measuredUsage(deps, record.sessionID)
        if (measured !== null) countAttempt(state, record.sessionID, measured)
        reading = {
          tokens: measured ?? 0,
          source: measured !== null ? "measured" : "unreadable",
        }
        try {
          await deps.spawner.interrupt({ sessionID: record.sessionID })
        } catch {
          // The child is already gone; the abandoned status still stands.
        }
      }
      writeCheckpoint(runDir, record.id, state.run.repo, now)
    }
    state.run.status = "stopped"
    state.run.stopReason = "operator"
    appendLog(
      runDir,
      {
        event: "stop",
        reason: "operator",
        ...(record ? { step: record.id } : {}),
        tokens: reading.tokens,
        tokenSource: reading.source,
      },
      now,
    )
    return
  }
  if (verb === "resume" && (state.run.status === "paused" || state.run.status === "stopped")) {
    const wasStopped = state.run.status === "stopped"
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
    state.run.status = "running"
    appendLog(runDir, { event: "resume" }, now)
    // A `do` loop already at its `max_rounds` gets one more round on either
    // resume path, so a budget pause at the cap still dispatches the next item.
    const current = state.instances[state.cursor]
    if (current) grantDoResumeRound(state, runDir, current, now)
    if (wasStopped) await resumeStopped(state, runDir, now, deps)
  }
}

/**
 * Grant a `do` placeholder one more round on an explicit resume when its loop
 * already sits at `max_rounds` with unhandled work left. The allowance rises by
 * one per resume, so each resume buys exactly one round: after the grant the
 * loop's iteration count is below `max_rounds + allowance`, which makes the
 * second call of the same resume a no-op, and `runDo` re-evaluates the cap
 * after the granted round and stops again until the next resume arrives.
 */
function grantDoResumeRound(
  state: RunState,
  runDir: string,
  instance: StepInstance,
  now: number,
): boolean {
  const frame = instance.do
  if (!frame || frame.maxRounds === undefined) return false
  const loop = state.doLoops?.[instance.id]
  if (!loop) return false
  const allowance = loop.resumeAllowance ?? 0
  if (loop.iterations < frame.maxRounds + allowance) return false
  const items = doItems(state, frame)
  const unhandled = items.filter((item) => !loop.handled.includes(itemKey(item)))
  if (unhandled.length === 0) return false
  loop.resumeAllowance = allowance + 1
  appendLog(
    runDir,
    {
      event: "do_resume_round",
      step: instance.id,
      iterations: loop.iterations,
      remaining: unhandled.length,
    },
    now,
  )
  return true
}

/**
 * Put a stopped run's current step back into a runnable shape. A stop leaves
 * one of two records behind: a `failed` or `abandoned` step to re-dispatch, or a
 * `done`/`skipped` step whose repeat already reached its round cap. The second
 * shape must exit that repeat and let every enclosing repeat decide its own
 * round, exactly as `advanceTerminal` does once the deciding step's return is
 * settled; re-entering the repeat instead would hit `maxRounds` and stop again.
 */
async function resumeStopped(
  state: RunState,
  runDir: string,
  now: number,
  deps: RuntimeDeps,
): Promise<void> {
  const instance = state.instances[state.cursor]
  if (!instance) return
  const record = state.steps[instance.id]
  if (!record) return

  if (record.status === "failed" || record.status === "abandoned") {
    record.retries = 0
    record.backoffUntil = undefined
    record.dispatchedAt = undefined
    record.summary = undefined
    record.returnStatus = undefined
    record.status = "pending"
    return
  }
  // A `do` placeholder that stopped at its cap leaves its record pending, so it
  // is neither re-dispatchable above nor terminal below. Grant it one more
  // round against the remaining work instead of letting the resumed tick walk
  // straight back into `finishDoUnmet`.
  if (record.status === "pending" && grantDoResumeRound(state, runDir, instance, now)) return
  if (record.status !== "done" && record.status !== "skipped") return

  const frames = framesOf(instance)
  if (frames.length === 0) return
  // The stop came from the innermost repeat's `on_unmet`; leave its deciding
  // record terminal and continue past that repeat.
  const innermost = frames[frames.length - 1]
  let end = innermost.repeatEndIndex
  state.cursor = end + 1
  for (let i = frames.length - 2; i >= 0; i--) {
    const frame = frames[i]
    // Only a round that ends where the exited repeat ended is complete; an outer
    // body that continues past this point runs on normally.
    if (frame.roundEndIndex !== end) continue
    const repeat = frame.repeat
    if (evaluatePredicate(state, repeat, frame.roundStartIndex, frame.roundEndIndex)) {
      state.cursor = frame.repeatEndIndex + 1
      end = frame.repeatEndIndex
      continue
    }
    if (repeat.round >= repeat.maxRounds) {
      if (repeat.onUnmet === "skip") {
        appendLog(runDir, { event: "repeat_unmet", repeat: repeat.id, policy: "skip" }, now)
        state.cursor = frame.repeatEndIndex + 1
        end = frame.repeatEndIndex
        continue
      }
      if (repeat.onUnmet === "abandon") {
        // Mirror `finishRound`: the work item is left behind, so no enclosing
        // frame whose round ends inside it gets to decide its own round. A `do`
        // body's item is its iteration, so the skip's back-edge applies there.
        appendLog(runDir, { event: "repeat_unmet", repeat: repeat.id, policy: "abandon" }, now)
        state.consumed = countVerified(state.consumed)
        if (instance.doIteration && i >= bodyFrameDepth(state, instance)) {
          abandonDoIteration(state, runDir, instance.doIteration)
          const placeholder = doPlaceholderIndex(state, instance.doIteration.placeholderId)
          if (placeholder >= 0) {
            state.cursor = placeholder
            return
          }
        }
        const next = afterWorkItem(state, instance)
        state.cursor = next >= 0 ? next : frame.repeatEndIndex + 1
        return
      }
      if (repeat.onUnmet === "escalate") {
        await park(
          state,
          runDir,
          record,
          instance,
          { text: `Repeat ${repeat.id} never met ${repeat.until}`, context: repeat.until },
          now,
          deps,
        )
        // The answer ends the repeat instead of re-dispatching the step whose
        // return can never satisfy the predicate.
        record.nextCursor = frame.repeatEndIndex + 1
        return
      }
      state.run.status = "stopped"
      state.run.stopReason = "on_unmet"
      appendLog(runDir, { event: "repeat_unmet", repeat: repeat.id, policy: "stop" }, now)
      return
    }
    // The frame has rounds left, so it runs its next one; the comparison end
    // stays put and any outer frame that ends here still decides its own round.
    state.cursor = frame.roundEndIndex + 1
  }
}

/** Promote a dispatched step to returned when its current child's mailbox exists. */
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
    const instance = instances.get(record.id)
    const returned = readReturn(runDir, record)
    if (returned) {
      record.status = "returned"
      record.returnStatus = returned.status
      record.summary = returned.summary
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
          const item = taskItemAt(state.run.repo, selected)
          const handled = Object.values(state.doLoops ?? {}).flatMap((loop) => loop.handled)
          if (item === null) {
            record.returnStatus = "failed"
            record.summary = `pick returned an unknown task path: ${selected}`
          } else if (handled.includes(item.path ?? item.id)) {
            record.returnStatus = "failed"
            record.summary = `pick returned an already handled task: ${selected}`
          } else {
            const allowed = pickedStatusFilter(state, instance)
            const status = item.meta?.status ?? ""
            if (allowed !== null && !allowed.includes(status)) {
              // A pick outside the loop's filter fails here, so `on_error`
              // applies to the pick step instead of the loop reading an empty
              // set and ending as a success while eligible work remains.
              record.returnStatus = "failed"
              record.summary = `pick returned a task outside the loop's status filter (${allowed.join(", ")}): ${selected} has status ${status || "none"}`
            } else {
              state.picked = item
            }
          }
        } else {
          record.returnStatus = "failed"
          record.summary = "pick returned no selected task path"
        }
      }
      countAttempt(state, record.sessionID, tokens)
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
      continue
    }
    if (!instance) continue
    const dispatchedAt = record.dispatchedAt ?? now
    if (now <= dispatchedAt + instance.boundMs) continue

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
        try {
          await deps.spawner.interrupt({ sessionID: record.sessionID })
        } catch {
          // The lost child is already gone.
        }
      }
      record.retries += 1
      record.status = "pending"
      record.backoffUntil = undefined
      appendLog(
        runDir,
        {
          event: "lost_child",
          step: record.id,
          verb: instance.verb,
          attempt: record.attempts,
          retries: record.retries,
          tokens: overrunTokens,
          tokenSource: overrunSource,
          durationMs: now - dispatchedAt,
        },
        now,
      )
      continue
    }
    record.status = "failed"
    record.returnStatus = "failed"
    record.summary = "child produced no return past its bound"
    appendLog(
      runDir,
      {
        event: "lost_child",
        step: record.id,
        verb: instance.verb,
        attempt: record.attempts,
        retries: record.retries,
        tokens: overrunTokens,
        tokenSource: overrunSource,
        durationMs: now - dispatchedAt,
        status: "failed",
      },
      now,
    )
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

/** Park a step on a question: write the durable record and hold the run. */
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
  record.status = "parked"
  state.run.status = "awaiting_operator"
  appendLog(runDir, { event: "park", step: record.id, question: saved.id }, now)
  await routeQuestion(state, runDir, saved, now, deps)
  writeState(runDir, state)
}

/** Consume a matching answer and turn the parked step back into a pending one. */
function consumeAnswers(state: RunState, runDir: string, now: number): void {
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
    const match = parked.find((record) => record.id === answer.id)
    if (!match) {
      state.rejectedAnswers ??= []
      if (!state.rejectedAnswers.includes(answer.id)) {
        state.rejectedAnswers.push(answer.id)
        appendLog(runDir, { event: "answer_rejected", answer: answer.id }, now)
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
    if (match.nextCursor !== undefined) {
      // An unmet-repeat escalation: the answer ends the repeat instead of
      // re-dispatching the step whose return can never satisfy the predicate.
      match.status = "done"
      state.cursor = match.nextCursor
      match.nextCursor = undefined
    } else if (instance?.verb === "ask") {
      // An `ask` node has no child to re-dispatch; the answer advances past it.
      match.status = "done"
    } else {
      match.pendingAnswer = answer.answer
      match.status = "pending"
    }
    state.run.status = "running"
    appendLog(runDir, { event: "answer", step: match.id, answer: answer.id }, now)
  }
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
 * Move a step's mailbox out of the way before its next dispatch. The file still
 * carries the prior attempt's session and its self-report; when that session's
 * usage was never measured (an overrun read returned `null`), the self-report is
 * the attempt's only token source, so count it here. A session already counted
 * is skipped, so a measured attempt never contributes twice.
 */
function moveMailboxAside(state: RunState, runDir: string, stepId: string, n: number): void {
  const path = mailboxPath(runDir, stepId)
  if (!existsSync(path)) return
  const prior = readJson<MailboxReturn>(path)
  if (prior && typeof prior.session === "string") {
    countAttempt(state, prior.session, selfReported(prior.tokens))
  }
  renameSync(path, mailboxAsidePath(runDir, stepId, n))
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
  let sessionID: string
  try {
    if (deps.agentExists && !(await deps.agentExists(state.run.childAgent))) {
      throw new Error(`agent: Missing key '${state.run.childAgent}'`)
    }
    sessionID = await deps.spawner.create({
      agent: state.run.childAgent,
      directory: state.run.repo,
    })
  } catch (error) {
    handleDispatchError(state, runDir, record, String(error), now)
    return record.status === "failed" ? "failed" : "wait"
  }

  record.attempts += 1
  state.consumed = countDispatch(state.consumed)
  moveMailboxAside(state, runDir, instance.id, record.attempts)
  const text = renderPrompt({
    instance,
    state,
    runDir,
    childSessionID: sessionID,
    ...(record.pendingAnswer !== undefined ? { answer: record.pendingAnswer } : {}),
    ...(record.recoverFresh ? { compacted: true } : {}),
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
  record.status = "dispatched"
  record.promptHash = promptHash(instance, state.run.paramValues ?? {})
  record.recoverFresh = false
  record.pendingAnswer = undefined
  record.question = undefined
  record.returnStatus = undefined
  record.summary = undefined
  appendLog(
    runDir,
    { event: "dispatch", step: instance.id, verb: instance.verb, session: sessionID, attempt: record.attempts },
    now,
  )
  writeState(runDir, state)
  return "dispatched"
}

/** The `on_error`/`on_unmet` base policy of a policy token. */
function basePolicy(policy: string): string {
  const compound = /^retry\(\d+\) (stop|skip|escalate)$/.exec(policy)
  if (compound) return compound[1]
  return policy.startsWith("retry(") ? "stop" : policy
}

/** The index just past the last instance of an instance's foreach item, or -1. */
function afterWorkItem(state: RunState, instance: StepInstance): number {
  if (instance.workItem === null) return -1
  // The jump is bounded to the innermost foreach instance, so a second foreach
  // over the same selector, or a top-level step between loops, still runs.
  let lastForeach = -1
  instance.frames.forEach((frame, index) => {
    if (frame.startsWith("t")) lastForeach = index
  })
  if (lastForeach < 0) return -1
  const prefix = instance.frames.slice(0, lastForeach + 1)
  let last = -1
  state.instances.forEach((candidate, index) => {
    if (candidate.workItem?.id !== instance.workItem?.id) return
    if (candidate.foreachNodeId !== instance.foreachNodeId) return
    if (candidate.frames.length < prefix.length) return
    if (!prefix.every((frame, i) => candidate.frames[i] === frame)) return
    last = index
  })
  return last >= 0 ? last + 1 : -1
}

/** The dedupe key of a work item: its path when it names a file, else its id. */
function itemKey(item: WorkItem): string {
  return item.path ?? item.id
}

/** The index of a `do` placeholder instance, or -1 when it is gone. */
function doPlaceholderIndex(state: RunState, placeholderId: string): number {
  return state.instances.findIndex((instance) => instance.id === placeholderId)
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
 * mid-array, so the instances after it and the step records that point past it
 * must move by the inserted count.
 */
function shiftAbsoluteIndices(state: RunState, from: number, delta: number): void {
  state.instances = state.instances.map((instance) => shiftInstanceIndices(instance, from, delta))
  for (const record of Object.values(state.steps)) {
    if (record.nextCursor !== undefined && record.nextCursor >= from) {
      record.nextCursor += delta
    }
  }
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
  state.instances.splice(
    spliceAt,
    0,
    ...instances.map((instance) =>
      withPlaceholderFrames(shiftInstanceIndices(instance, 0, spliceAt), placeholderFrames),
    ),
  )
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

/** Apply a `do` loop's `on_unmet` policy once its round cap is reached. */
async function finishDoUnmet(
  state: RunState,
  runDir: string,
  instance: StepInstance,
  record: StepRecord,
  frame: DoFrame,
  placeholderIndex: number,
  now: number,
  deps: RuntimeDeps,
): Promise<"advance" | "stop" | "done"> {
  const iterations = state.doLoops?.[instance.id]?.iterations ?? 0
  if (frame.onUnmet === "skip") {
    record.status = "done"
    appendLog(
      runDir,
      {
        event: "do_unmet",
        step: instance.id,
        policy: "skip",
        iterations,
      },
      now,
    )
    // Report the same `done` an exhausted work set does: when no iteration
    // spliced anything the placeholder is the round's last instance, so only
    // that routing evaluates the enclosing repeat's round exit here.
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
    // The answer ends the loop instead of re-dispatching the placeholder. It
    // leaves the cursor on the placeholder so the answered record's `done` walk
    // applies the enclosing round's exit, exactly as an exhausted set does.
    record.nextCursor = placeholderIndex
    return "stop"
  }
  state.run.status = "stopped"
  state.run.stopReason = "on_unmet"
  appendLog(runDir, { event: "do_unmet", step: instance.id, policy: "stop", iterations }, now)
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
    state.cursor = placeholderIndex >= 0 ? placeholderIndex + 1 : state.cursor + 1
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

  const items = doItems(state, frame)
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
    return finishDoUnmet(state, runDir, instance, record, frame, placeholderIndex, now, deps)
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
    repo: state.run.repo,
    paramValues: state.run.paramValues ?? {},
  })

  spliceDoIteration(state, placeholderIndex, iterationInstances)
  // An iteration that expanded to nothing has no instance to carry the
  // back-edge, so leave the cursor on the placeholder to resolve again.
  state.cursor = iterationInstances.length === 0 ? placeholderIndex : placeholderIndex + 1
  // Persist the iteration's resolved set and selected item before dispatching
  // its first child, so a restart mid-iteration replays the same body.
  writeState(runDir, state)
  appendLog(
    runDir,
    {
      event: "do_iteration",
      step: instance.id,
      iteration,
      item: itemKey(item),
      size: iterationInstances.length,
    },
    now,
  )
  return "advance"
}

/** Apply a failed step's policy, or a classified response, and report the outcome. */
async function applyFailure(
  state: RunState,
  runDir: string,
  instance: StepInstance,
  record: StepRecord,
  now: number,
  deps: RuntimeDeps,
): Promise<"wait" | "advance" | "stop" | "jump"> {
  const message = record.summary ?? ""
  const classification = classify(message)
  state.consumed = countFailure(state.consumed)

  if (classification.response === "fail_fast") {
    state.run.status = "stopped"
    state.run.stopReason = "fail_fast"
    appendLog(runDir, { event: "fail_fast", step: record.id, class: classification.response }, now)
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
    return "wait"
  }
  if (classification.response === "run_backoff") {
    state.providerBackoffCount += 1
    record.status = "pending"
    record.backoffUntil = now + jitteredBackoff(state.providerBackoffCount)
    return "wait"
  }

  const capMatch = /^retry\((\d+)\)/.exec(instance.onError)
  if (isRetryable(classification, instance.onError) && capMatch) {
    const cap = Number(capMatch[1])
    if (record.retries < cap) {
      record.retries += 1
      record.status = "pending"
      record.backoffUntil = now + jitteredBackoff(record.retries)
      appendLog(runDir, { event: "retry", step: record.id, retries: record.retries }, now)
      return "wait"
    }
  }

  switch (basePolicy(instance.onError)) {
    case "skip": {
      record.status = "skipped"
      // A skip resolves the failure, so it breaks the consecutive-error streak;
      // otherwise an AFK loop would pause one item after the one it skipped.
      state.consumed = countVerified(state.consumed)
      appendLog(runDir, { event: "skip", step: record.id }, now)
      // A skip inside a `do` body abandons its iteration and back-edges to the
      // placeholder, so the item is never reselected and its later steps never run.
      if (instance.doIteration) {
        abandonDoIteration(state, runDir, instance.doIteration)
        const placeholder = doPlaceholderIndex(state, instance.doIteration.placeholderId)
        if (placeholder >= 0) {
          state.cursor = placeholder
          return "jump"
        }
      }
      // A skip abandons the rest of the work item, so an unattended run moves
      // to the next item instead of committing and pushing one it never did.
      const next = afterWorkItem(state, instance)
      if (next >= 0) {
        state.cursor = next
        return "jump"
      }
      return "advance"
    }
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
      appendLog(runDir, { event: "stop", step: record.id, reason: "on_error" }, now)
      return "stop"
  }
}

/** Evaluate a repeat's `until` predicate against its round's returns. */
function evaluatePredicate(
  state: RunState,
  repeat: RepeatFrameInfo,
  roundStart: number,
  roundEnd: number,
): boolean {
  const round = state.instances.slice(roundStart, roundEnd + 1)
  const wanted =
    repeat.until === "audit_stamped" || repeat.until === "findings_zero"
      ? "audit"
      : repeat.until === "review_clean" || repeat.until === "no_bugs"
        ? "review"
        : null
  // A named predicate reads its own verb's last return; one that names no step
  // reads the round's last step return, in document order.
  const candidates = wanted
    ? round.filter((candidate) => candidate.verb === wanted)
    : round
  // Only a return that actually happened can decide the predicate: an instance
  // an inner repeat's early exit skipped never ran.
  const returned = candidates.filter(
    (candidate) => state.steps[candidate.id]?.returnStatus !== undefined,
  )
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

/**
 * The number of frames a `do` iteration inherits from its placeholder. Every
 * frame at or past that index was introduced inside the iteration's body, so
 * only those belong to the iteration the placeholder owns.
 */
function bodyFrameDepth(state: RunState, instance: StepInstance): number {
  if (!instance.doIteration) return 0
  const placeholder = state.instances[doPlaceholderIndex(state, instance.doIteration.placeholderId)]
  return placeholder ? framesOf(placeholder).length : 0
}

/**
 * Apply one repeat round's exit rule once its last instance is done.
 * `abandoned` reports that the round left the work item behind, so no enclosing
 * frame whose round ends inside that item gets to decide its own round.
 */
async function finishRound(
  state: RunState,
  runDir: string,
  instance: StepInstance,
  doneIndex: number,
  now: number,
  deps: RuntimeDeps,
  frame: EnclosingRepeat,
  frameIndex: number,
): Promise<"continued" | "ended" | "abandoned"> {
  const repeat = frame.repeat
  if (doneIndex !== frame.roundEndIndex) return "continued"
  if (evaluatePredicate(state, repeat, frame.roundStartIndex, frame.roundEndIndex)) {
    state.cursor = frame.repeatEndIndex + 1
    return "ended"
  }
  if (repeat.round >= repeat.maxRounds) {
    if (repeat.onUnmet === "skip") {
      appendLog(runDir, { event: "repeat_unmet", repeat: repeat.id, policy: "skip" }, now)
      state.cursor = frame.repeatEndIndex + 1
      return "ended"
    }
    if (repeat.onUnmet === "abandon") {
      // A loop-level `abandon` leaves the work item the way a step-level `skip`
      // does, so the rest of that item's steps never run. Inside a `do` body the
      // item is the iteration, so a repeat the body introduced applies the
      // skip's own handling: the rest of the iteration is terminal and the
      // cursor back-edges to the placeholder. A repeat that encloses the loop is
      // outside that body, so it leaves through its own end instead.
      appendLog(runDir, { event: "repeat_unmet", repeat: repeat.id, policy: "abandon" }, now)
      state.consumed = countVerified(state.consumed)
      if (instance.doIteration && frameIndex >= bodyFrameDepth(state, instance)) {
        abandonDoIteration(state, runDir, instance.doIteration)
        const placeholder = doPlaceholderIndex(state, instance.doIteration.placeholderId)
        if (placeholder >= 0) {
          state.cursor = placeholder
          return "abandoned"
        }
      }
      const next = afterWorkItem(state, instance)
      state.cursor = next >= 0 ? next : frame.repeatEndIndex + 1
      return "abandoned"
    }
    if (repeat.onUnmet === "escalate") {
      const record = state.steps[instance.id]
      if (record) {
        await park(
          state,
          runDir,
          record,
          instance,
          { text: `Repeat ${repeat.id} never met ${repeat.until}`, context: repeat.until },
          now,
          deps,
        )
        // The answer ends the repeat instead of re-dispatching a step whose
        // return can never satisfy the predicate.
        record.nextCursor = frame.repeatEndIndex + 1
      }
      return "ended"
    }
    state.run.status = "stopped"
    state.run.stopReason = "on_unmet"
    appendLog(runDir, { event: "repeat_unmet", repeat: repeat.id, policy: "stop" }, now)
    return "ended"
  }
  state.cursor = doneIndex + 1
  return "continued"
}

/** Write the terminal outcome and one per-item record. */
function completeRun(state: RunState, runDir: string, now: number): void {
  state.run.status = "done"
  state.run.result = "done"
  const outcomes = new Map<string, string>()
  for (const instance of state.instances) {
    const record = state.steps[instance.id]
    if (!record) continue
    outcomes.set(instance.workItem?.id ?? instance.nodeId, record.status)
  }
  for (const [item, status] of outcomes) {
    appendLog(runDir, { event: "outcome", item, status }, now)
  }
  appendLog(runDir, { event: "done", result: "done" }, now)
  writeState(runDir, state)
}

/** Advance the step machine by at most one child dispatch. */
async function advance(
  state: RunState,
  runDir: string,
  now: number,
  deps: RuntimeDeps,
): Promise<void> {
  let guard = 0
  // Every enclosing repeat whose round ends at this index evaluates its exit
  // rule, innermost first, so an outer round that ends after a nested repeat
  // still applies its own `until` and `on_unmet`.
  const advanceTerminal = async (instance: StepInstance, doneIndex: number): Promise<void> => {
    let handled = false
    let exitedEnd: number | null = null
    const frames = framesOf(instance)
    const marker = instance.doIteration
    // A `do` iteration never decides its enclosing repeat's round exit: the
    // placeholder owns that exit and applies it when the loop ends. Frames the
    // body introduced (a nested repeat) still evaluate here.
    const placeholder =
      marker !== undefined ? state.instances[doPlaceholderIndex(state, marker.placeholderId)] : undefined
    // The frames a `do` placeholder already carries are the ones enclosing the
    // loop; every later frame was introduced inside the iteration's body.
    const placeholderDepth = marker !== undefined && placeholder !== undefined ? framesOf(placeholder).length : 0
    const deferred =
      marker !== undefined && placeholder !== undefined && state.steps[marker.placeholderId]?.status === "pending"
        ? placeholderDepth
        : 0
    // A finished `do` loop already resolved the repeat frames its body
    // introduced while the iteration ran, so walking its spliced instances
    // afterwards must not re-apply those `on_unmet`. The frames enclosing the
    // placeholder still decide their own round.
    const bodyResolved =
      marker !== undefined &&
      placeholder !== undefined &&
      state.steps[marker.placeholderId]?.status === "done"
    for (let i = frames.length - 1; i >= 0; i--) {
      if (i < deferred) continue
      if (bodyResolved && i >= placeholderDepth) continue
      const frame = frames[i]
      const endsHere = frame.roundEndIndex === doneIndex
      // An inner repeat that exited early skipped the rest of its rounds, so an
      // outer round that ends exactly where that repeat ends is complete too.
      const endsAtExit = exitedEnd !== null && frame.roundEndIndex === exitedEnd
      if (!endsHere && !endsAtExit) continue
      handled = true
      const outcome = await finishRound(state, runDir, instance, frame.roundEndIndex, now, deps, frame, i)
      if (state.run.status !== "running") return
      // The work item is gone, so its enclosing rounds are not complete and no
      // outer frame decides a round against a body that never finished.
      if (outcome === "abandoned") return
      if (outcome === "ended") exitedEnd = frame.repeatEndIndex
    }
    if (!handled) state.cursor = doneIndex + 1
    // A completed `do` iteration back-edges to its placeholder, which resolves
    // the selector again. The placeholder stays pending until the loop ends, so
    // walking an already-finished loop's instances never restarts it.
    if (marker && state.steps[marker.placeholderId]?.status === "pending") {
      const range = doIterationRange(state, marker)
      if (range && state.cursor === range.end + 1) {
        const placeholder = doPlaceholderIndex(state, marker.placeholderId)
        if (placeholder >= 0) state.cursor = placeholder
      }
    }
  }
  while (guard++ < 10_000) {
    if (state.cursor >= state.instances.length) {
      completeRun(state, runDir, now)
      return
    }
    const instance = state.instances[state.cursor]
    const record = state.steps[instance.id] ?? newStepRecord(runDir, instance.id)
    state.steps[instance.id] = record

    switch (record.status) {
      case "pending": {
        if (record.backoffUntil !== undefined) {
          if (now < record.backoffUntil) return
          record.backoffUntil = undefined
        }
        const exceeded = exceedsBudget(
          { budget: state.budget, wallclockOrigin: state.budgetOrigin, consumed: state.consumed },
          now,
        )
        if (exceeded !== null) {
          state.run.status = "paused"
          state.run.stopReason = "budget"
          appendLog(runDir, { event: "budget_stop", dimension: exceeded }, now)
          return
        }
        if (instance.verb === "do") {
          const outcome = await runDo(state, runDir, instance, record, now, deps)
          if (outcome === "stop") return
          if (outcome === "done") {
            const placeholderIndex = doPlaceholderIndex(state, instance.id)
            // When no iteration spliced anything the placeholder is the round's
            // last instance, so no later instance can carry the round exit;
            // evaluate it here. Otherwise the walk to the round's last instance
            // applies it, once the placeholder is no longer pending.
            if (framesOf(instance).length > 0 && instance.roundEndIndex === placeholderIndex) {
              await advanceTerminal(instance, instance.roundEndIndex)
              if (state.run.status !== "running") return
            } else {
              state.cursor = placeholderIndex + 1
            }
          }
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
          writeCheckpoint(runDir, instance.id, state.run.repo, now)
          record.status = "done"
          appendLog(runDir, { event: "checkpoint", step: instance.id }, now)
          const doneIndex = state.cursor
          await advanceTerminal(instance, doneIndex)
          if (state.run.status === "stopped" || state.run.status === "awaiting_operator") return
          continue
        }
        const outcome = await dispatch(state, runDir, instance, record, now, deps)
        if (outcome === "failed") continue
        return
      }
      case "dispatched":
      case "parked":
        return
      case "returned": {
        if (record.question) {
          await park(state, runDir, record, instance, record.question, now, deps)
          return
        }
        if (record.returnStatus === "ok") {
          record.status = "verified"
          state.consumed = countVerified(state.consumed)
          state.providerBackoffCount = 0
          appendLog(runDir, { event: "verified", step: instance.id }, now)
          continue
        }
        record.status = "failed"
        const outcome = await applyFailure(state, runDir, instance, record, now, deps)
        if (outcome === "wait") return
        if (outcome === "stop") return
        if (outcome === "jump") {
          if (state.run.status === "stopped" || state.run.status === "awaiting_operator") return
          continue
        }
        const doneIndex = state.cursor
        await advanceTerminal(instance, doneIndex)
        if (state.run.status === "stopped" || state.run.status === "awaiting_operator") return
        continue
      }
      case "verified": {
        record.status = "done"
        appendLog(runDir, { event: "done", step: instance.id }, now)
        const doneIndex = state.cursor
        await advanceTerminal(instance, doneIndex)
        if (state.run.status === "stopped" || state.run.status === "awaiting_operator") return
        continue
      }
      case "done": {
        const doneIndex = state.cursor
        await advanceTerminal(instance, doneIndex)
        if (state.run.status === "stopped" || state.run.status === "awaiting_operator") return
        continue
      }
      case "skipped":
      case "abandoned": {
        const doneIndex = state.cursor
        await advanceTerminal(instance, doneIndex)
        if (state.run.status === "stopped" || state.run.status === "awaiting_operator") return
        continue
      }
      case "failed": {
        const outcome = await applyFailure(state, runDir, instance, record, now, deps)
        if (outcome === "wait") return
        if (outcome === "stop") return
        if (outcome === "jump") {
          if (state.run.status === "stopped" || state.run.status === "awaiting_operator") return
          continue
        }
        const doneIndex = state.cursor
        await advanceTerminal(instance, doneIndex)
        if (state.run.status === "stopped" || state.run.status === "awaiting_operator") return
        continue
      }
    }
  }
}

/** Run one tick over a run directory. */
export async function tick(runDir: string, deps: RuntimeDeps): Promise<void> {
  const state = readState(runDir)
  if (!state) return
  const now = deps.clock.now()

  await applyControl(state, runDir, now, deps)
  await reconcile(state, runDir, now, deps)
  consumeAnswers(state, runDir, now)
  await routeReminders(state, runDir, now, deps)

  if (state.run.status === "running") {
    await advance(state, runDir, now, deps)
  }

  writeState(runDir, state)
}

/** Write state atomically; exported so the atomicity test can drive the path. */
export function writeStateAtomic(runDir: string, state: RunState): void {
  writeJsonAtomic(`${runDir}/state.json`, state)
}
