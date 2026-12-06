/**
 * The `do` loop's resume and repository helpers, shared by the tick engine and
 * the hot-swap reload.
 *
 * `tick.ts` owns the dispatch and iteration machinery, but the reload needs the
 * same one-round resume grant an explicit `resume` makes. These helpers live in
 * their own module so `hot-swap.ts` and `tick.ts` both import them instead of
 * importing each other: the cycle was benign only while every shared binding
 * stayed a hoisted function called at runtime, and it made either file
 * impossible to load or test on its own.
 */

import { laneWorktreePath, ownLaneKey } from "./lanes.js"
import { resolveSelector, type WorkItem } from "./language/selector.js"
import { appendLog, type DoFrame, type RunState, type StepInstance } from "./state.js"

/** Whether this run isolates lanes in worktrees (git, and frames carry ids). */
export function lanesActive(state: RunState): boolean {
  return state.run.isGit === true && state.run.lanesDisabled !== true
}

/** The worktree or repository an instance runs in. */
export function repoOf(state: RunState, runDir: string, instance: StepInstance): string {
  const key = lanesActive(state) ? ownLaneKey(instance) : null
  return key !== null ? laneWorktreePath(runDir, key) : state.run.repo
}

/**
 * The work items a `do` iteration may select. A `picked()` loop reads the task
 * the latest `pick` step chose from run state; every other selector resolves
 * against the repository. A picked loop's status filter is enforced where the
 * pick is accepted, so a rejected pick fails its step instead of reading here
 * as an empty set that would end the loop as a success.
 */
export function doItems(state: RunState, frame: DoFrame, repo: string): WorkItem[] {
  if (frame.selector.kind === "picked") {
    const item = state.picked
    return item ? [item] : []
  }
  return resolveSelector(frame.selector, repo)
}

/** The dedupe key of a work item: its path when it names a file, else its id. */
export function itemKey(item: WorkItem): string {
  return item.path ?? item.id
}

/**
 * Grant a `do` placeholder one more round on an explicit resume when its loop
 * already sits at `max_rounds` with unhandled work left. The allowance rises by
 * one per resume, so each resume buys exactly one round: after the grant the
 * loop's iteration count is below `max_rounds + allowance`, which makes the
 * second call of the same resume a no-op, and `runDo` re-evaluates the cap
 * after the granted round and stops again until the next resume arrives.
 */
export function grantDoResumeRound(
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
  const items = doItems(state, frame, repoOf(state, runDir, instance))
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
