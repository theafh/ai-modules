/**
 * Control-file and answer writers shared by the RPC surface and the CLI, so both
 * surfaces leave the same bytes behind.
 */

import { readJson, writeJsonAtomic } from "./atomic.js"
import { controlPath, positionOf, type RunState } from "./state.js"
import { answerPath, type AnswerRecord } from "./inbox.js"

export type ControlVerb = "pause" | "stop" | "resume" | "requeue" | "message"

/** The session and text a `message` control carries. */
export interface ControlMessage {
  readonly session: string
  readonly text: string
}

/**
 * Write the single control file the next tick consumes. `requeue` is the one
 * step-scoped verb, so it carries the step id beside the verb; a `message`
 * carries the target session and text; the run-wide verbs write neither.
 */
export function writeControl(
  runDir: string,
  verb: ControlVerb,
  now: number,
  step?: string,
  message?: ControlMessage,
): void {
  writeJsonAtomic(controlPath(runDir), {
    verb,
    at: new Date(now).toISOString(),
    ...(step !== undefined ? { step } : {}),
    ...(message !== undefined ? { session: message.session, text: message.text } : {}),
  })
}

/** The verb of a control file already waiting for the next tick, or null. */
export function pendingControlVerb(runDir: string): string | null {
  const parsed = readJson<{ verb?: unknown }>(controlPath(runDir))
  if (parsed === null || typeof parsed !== "object") return null
  return typeof parsed.verb === "string" && parsed.verb.length > 0 ? parsed.verb : null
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
