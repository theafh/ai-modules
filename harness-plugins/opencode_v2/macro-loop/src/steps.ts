/**
 * The bounded per-step diagnosis read behind `macro_steps`, the `steps` command
 * verb, and the CLI `steps` subcommand. It renders each step's status,
 * attempts/retries, summary, capped findings, child session, and question
 * payload, so an operator can see why a step is parked or failed without
 * opening raw run files.
 */

import { classify } from "./error-policy.js"
import { readQuestion } from "./inbox.js"
import { collapseText } from "./snapshot.js"
import { readState, type RunState } from "./state.js"

/** The maximum length of a rendered findings field, including the ellipsis. */
export const FINDINGS_CAP = 500

/** One step's bounded diagnosis, assembled from state and the question record. */
export interface StepDiagnosis {
  readonly id: string
  readonly verb: string
  readonly status: string
  readonly attempts: number
  readonly retries: number
  readonly summary?: string
  /** The failed step's bounded response class from `classify`, never free text. */
  readonly reason?: string
  readonly findings?: string
  readonly sessionID?: string
  readonly question?: {
    readonly text: string
    readonly options?: readonly string[]
    readonly default?: string
    readonly context?: string
  }
}

/** Truncate a findings string to `FINDINGS_CAP` characters with a trailing `…`. */
export function capFindings(text: string): string {
  return text.length > FINDINGS_CAP ? `${text.slice(0, FINDINGS_CAP - 1)}…` : text
}

/** Build the diagnosis list for one run state, optionally narrowed to one step. */
export function diagnoseSteps(
  state: RunState,
  runDir: string,
  stepId?: string,
): StepDiagnosis[] | { error: string } {
  const instances = state.instances.filter(
    (instance) => stepId === undefined || instance.id === stepId,
  )
  if (stepId !== undefined && instances.length === 0) {
    return { error: `no step '${stepId}'` }
  }
  return instances.map((instance) => {
    const record = state.steps[instance.id]
    const questionRecord =
      record?.status === "parked" ? readQuestion(runDir, instance.id) : null
    const payload =
      record?.question ??
      (questionRecord !== null
        ? {
            text: questionRecord.question,
            ...(questionRecord.options !== undefined ? { options: questionRecord.options } : {}),
            ...(questionRecord.default !== undefined ? { default: questionRecord.default } : {}),
            ...(questionRecord.context !== undefined ? { context: questionRecord.context } : {}),
          }
        : undefined)
    const reason =
      record?.status === "failed"
        ? classify(record.classifierInput ?? record.summary ?? "").response
        : undefined
    return {
      id: instance.id,
      verb: instance.verb,
      status: record?.status ?? "pending",
      attempts: record?.attempts ?? 0,
      retries: record?.retries ?? 0,
      ...(record?.summary !== undefined ? { summary: record.summary } : {}),
      ...(reason !== undefined ? { reason } : {}),
      ...(record?.findings !== undefined ? { findings: record.findings } : {}),
      ...(record?.sessionID !== undefined ? { sessionID: record.sessionID } : {}),
      ...(payload !== undefined ? { question: payload } : {}),
    }
  })
}

/** Render the bounded step-diagnosis read for one run. */
export function formatSteps(runId: string, steps: readonly StepDiagnosis[]): string {
  const lines = [`run ${runId}`]
  if (steps.length === 0) {
    lines.push("no steps")
    return lines.join("\n")
  }
  for (const step of steps) {
    lines.push(
      `step ${step.id} ${step.verb} ${step.status} attempts ${step.attempts} retries ${step.retries}`,
    )
    if (step.summary !== undefined) {
      lines.push(`step ${step.id} summary ${collapseText(step.summary)}`)
    }
    if (step.reason !== undefined) lines.push(`step ${step.id} reason ${step.reason}`)
    if (step.findings !== undefined) {
      lines.push(`step ${step.id} findings ${capFindings(collapseText(step.findings))}`)
    }
    if (step.sessionID !== undefined) lines.push(`step ${step.id} session ${step.sessionID}`)
    if (step.question !== undefined) {
      lines.push(`step ${step.id} question ${collapseText(step.question.text)}`)
      if (step.question.options !== undefined && step.question.options.length > 0) {
        lines.push(
          `step ${step.id} options ${collapseText(step.question.options.join(", "))}`,
        )
      }
      if (step.question.default !== undefined) {
        lines.push(`step ${step.id} default ${collapseText(step.question.default)}`)
      }
      const context =
        step.question.context !== undefined ? collapseText(step.question.context) : ""
      if (context.length > 0) {
        lines.push(`step ${step.id} context ${context}`)
      }
    }
  }
  return lines.join("\n")
}

/** Read and format one run's step diagnosis, or an error when the run is unknown. */
export function stepsReport(
  runId: string,
  runDir: string,
  stepId?: string,
): { text: string } | { error: string } {
  const state = readState(runDir)
  if (!state) return { error: "run state is unreadable" }
  const steps = diagnoseSteps(state, runDir, stepId)
  if (!Array.isArray(steps)) return steps
  return { text: formatSteps(runId, steps) }
}
