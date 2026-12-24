/**
 * Control-file and answer writers shared by the RPC surface and the CLI, so both
 * surfaces leave the same bytes behind.
 */

import { writeJsonAtomic } from "./atomic.js"
import { controlPath, positionOf, type RunState } from "./state.js"
import { answerPath, type AnswerRecord } from "./inbox.js"

export type ControlVerb = "pause" | "stop" | "resume" | "requeue"

/**
 * Write the single control file the next tick consumes. `requeue` is the one
 * step-scoped verb, so it carries the step id beside the verb; the run-wide
 * verbs write no step.
 */
export function writeControl(
  runDir: string,
  verb: ControlVerb,
  now: number,
  step?: string,
): void {
  writeJsonAtomic(controlPath(runDir), {
    verb,
    at: new Date(now).toISOString(),
    ...(step !== undefined ? { step } : {}),
  })
}

/** Write an answer record for a parked step. */
export function writeAnswerFile(runDir: string, answer: AnswerRecord): void {
  writeJsonAtomic(answerPath(runDir, answer.id), answer)
}

/** The next instance's verb, for a status or list line. */
export function nextStepOf(state: RunState): { id: string; verb: string } | null {
  const instance = state.instances[positionOf(state)]
  if (!instance) return null
  return { id: instance.id, verb: instance.verb }
}
