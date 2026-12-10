/**
 * The operator inbox: a durable question record, the answer intake, and the
 * routed prompt text. Kept apart from the tick wiring so it tests as a data
 * transform.
 */

import { join } from "node:path"
import { readJson, writeJsonAtomic } from "./atomic.js"

/** The question object a child return may carry. */
export interface QuestionPayload {
  readonly text: string
  readonly options?: readonly string[]
  readonly default?: string
  readonly context?: string
}

/** A durable question record at `inbox/<step-id>.question.json`. */
export interface QuestionRecord {
  /** The step id, which is also the question id. */
  readonly id: string
  readonly step: string
  readonly question: string
  readonly options?: readonly string[]
  readonly default?: string
  readonly context: string
  /** ISO-8601 creation time. */
  readonly created: string
}

/** A durable answer record at `inbox/<step-id>.answer.json`. */
export interface AnswerRecord {
  /** The question id this answer settles. */
  readonly id: string
  readonly answer: string
  readonly by: string
  /** ISO-8601 answer time. */
  readonly at: string
}

/** The path of one step's question file. */
export function questionPath(runDir: string, stepId: string): string {
  return join(runDir, "inbox", `${stepId}.question.json`)
}

/** The path of one step's answer file. */
export function answerPath(runDir: string, stepId: string): string {
  return join(runDir, "inbox", `${stepId}.answer.json`)
}

/** Build a question record; `context` is minimal evidence, never a transcript. */
export function makeQuestionRecord(input: {
  stepId: string
  question: string
  options?: readonly string[]
  default?: string
  context: string
  now: Date
}): QuestionRecord {
  const record: QuestionRecord = {
    id: input.stepId,
    step: input.stepId,
    question: input.question,
    context: input.context,
    created: input.now.toISOString(),
  }
  return {
    ...record,
    ...(input.options !== undefined ? { options: input.options } : {}),
    ...(input.default !== undefined ? { default: input.default } : {}),
  }
}

/** Write a question record durably. */
export function writeQuestion(runDir: string, record: QuestionRecord): void {
  writeJsonAtomic(questionPath(runDir, record.id), record)
}

/** Read a step's question record, or null when there is none. */
export function readQuestion(runDir: string, stepId: string): QuestionRecord | null {
  return readJson<QuestionRecord>(questionPath(runDir, stepId))
}

/** Write an answer record durably. */
export function writeAnswer(runDir: string, record: AnswerRecord): void {
  writeJsonAtomic(answerPath(runDir, record.id), record)
}

/** Read a step's answer record, or null when there is none. */
export function readAnswer(runDir: string, stepId: string): AnswerRecord | null {
  return readJson<AnswerRecord>(answerPath(runDir, stepId))
}

/** Whether an answer targets the parked step; any other id is rejected. */
export function answerMatches(answer: AnswerRecord, stepId: string): boolean {
  return answer.id === stepId
}

/**
 * Whether a recorded answer would settle this step on the next tick. An answer
 * is fresh when its `at` is not before the current question's `created`, the
 * same condition `consumeAnswers` applies before it settles a step: a re-park
 * leaves the consumed answer file on disk, so only a fresh one is evidence that
 * the run can advance.
 */
export function hasFreshAnswer(runDir: string, stepId: string): boolean {
  const answer = readAnswer(runDir, stepId)
  if (answer === null) return false
  const question = readQuestion(runDir, stepId)
  if (question === null) return true
  const answeredAt = Date.parse(answer.at)
  const createdAt = Date.parse(question.created)
  if (Number.isNaN(answeredAt) || Number.isNaN(createdAt)) return true
  return answeredAt >= createdAt
}

/** The prompt text that routes a question to the operator's session. */
export function routeText(record: QuestionRecord): string {
  const lines = [`Question ${record.id}: ${record.question}`]
  if (record.context.length > 0) lines.push(`Context: ${record.context}`)
  if (record.options && record.options.length > 0) {
    lines.push(`Options: ${record.options.join(", ")}`)
  }
  if (record.default !== undefined) {
    lines.push(`Default: ${record.default} (a suggestion only; answer explicitly)`)
  }
  lines.push(`Answer with: macro answer <run> ${record.id} "<answer>"`)
  return lines.join("\n")
}

/** Whether a reminder is due, measured from the record's `created`. */
export function reminderDue(record: QuestionRecord, now: number, minutes: number): boolean {
  const created = Date.parse(record.created)
  if (Number.isNaN(created)) return false
  return now - created >= minutes * 60_000
}
