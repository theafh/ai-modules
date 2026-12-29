/**
 * Control-file and answer writers shared by the RPC surface and the CLI, so both
 * surfaces leave the same bytes behind.
 */

import { readJson, writeJsonAtomic } from "./atomic.js"
import { parseDuration, type Budget } from "./language/ast.js"
import { controlPath, positionOf, type RunState } from "./state.js"
import { answerPath, type AnswerRecord } from "./inbox.js"

export type ControlVerb = "pause" | "stop" | "resume" | "requeue" | "message" | "budget"

/** The session and text a `message` control carries. */
export interface ControlMessage {
  readonly session: string
  readonly text: string
}

/** The `Budget` field names a top-up control may name. */
export const BUDGET_FIELDS = [
  "iterations",
  "wallclock",
  "tokens",
  "consecutive_errors",
  "reminder_minutes",
] as const

export type BudgetField = (typeof BUDGET_FIELDS)[number]

/** A top-up control's budget patch: any subset of the `Budget` fields. */
export type BudgetPatch = Partial<Budget>

/** The fields a run fixes at `startRun`, which no mid-run top-up may change. */
const IMMUTABLE_RUN_FIELDS = new Set(["params", "agent"])

export interface BudgetPatchError {
  readonly field?: string
  readonly reason: "not_object" | "empty" | "immutable" | "unknown_field" | "invalid_value"
  readonly message: string
}

export type BudgetPatchResult =
  | { readonly ok: true; readonly patch: BudgetPatch }
  | { readonly ok: false; readonly error: BudgetPatchError }

/** Whether a field name is one of the five `Budget` fields. */
export function isBudgetField(name: string): name is BudgetField {
  return (BUDGET_FIELDS as readonly string[]).includes(name)
}

/** Resolve a flag or key name to its canonical `Budget` field, accepting hyphens. */
export function budgetFieldOf(name: string): BudgetField | null {
  const normalized = name.replace(/-/g, "_")
  return isBudgetField(normalized) ? normalized : null
}

/**
 * Validate a budget top-up object: every key must be a `Budget` field, and
 * `params` or `agent` is refused as immutable, naming the offending field. Each
 * value must satisfy the same positive-integer or positive-duration rule the
 * macro parser applies to a `budget` statement.
 */
export function validateBudgetPatch(value: unknown): BudgetPatchResult {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {
      ok: false,
      error: { reason: "not_object", message: "budget must be an object of Budget fields" },
    }
  }
  const entries = Object.entries(value as Record<string, unknown>)
  if (entries.length === 0) {
    return {
      ok: false,
      error: { reason: "empty", message: "budget requires at least one Budget field" },
    }
  }
  const patch: Record<string, unknown> = {}
  for (const [key, raw] of entries) {
    if (IMMUTABLE_RUN_FIELDS.has(key)) {
      return {
        ok: false,
        error: {
          field: key,
          reason: "immutable",
          message: `budget field '${key}' is immutable: params and agent are fixed at run start`,
        },
      }
    }
    if (!isBudgetField(key)) {
      return {
        ok: false,
        error: {
          field: key,
          reason: "unknown_field",
          message: `unknown budget field '${key}'; allowed fields: ${BUDGET_FIELDS.join(", ")}`,
        },
      }
    }
    if (key === "tokens") {
      if (raw === null) {
        patch.tokens = null
        continue
      }
      if (typeof raw !== "number" || !Number.isInteger(raw) || raw <= 0) {
        return {
          ok: false,
          error: {
            field: key,
            reason: "invalid_value",
            message: "budget field 'tokens' must be a positive integer or null",
          },
        }
      }
      patch.tokens = raw
      continue
    }
    if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) {
      return {
        ok: false,
        error: {
          field: key,
          reason: "invalid_value",
          message: `budget field '${key}' must be a positive number`,
        },
      }
    }
    if (key === "wallclock") {
      patch.wallclock = raw
      continue
    }
    if (!Number.isInteger(raw)) {
      return {
        ok: false,
        error: {
          field: key,
          reason: "invalid_value",
          message: `budget field '${key}' must be a positive integer`,
        },
      }
    }
    patch[key] = raw
  }
  return { ok: true, patch: patch as BudgetPatch }
}

/**
 * Parse one string budget value for the CLI and `/macro` command. `wallclock`
 * accepts a duration (`2h`, `30m`) or a bare millisecond count; `tokens` accepts
 * `unbounded`/`null` or a positive integer; the rest are positive integers.
 */
export function parseBudgetString(
  field: string,
  raw: string,
): { readonly ok: true; readonly field: BudgetField; readonly value: number | null } | {
  readonly ok: false
  readonly error: string
} {
  const canonical = budgetFieldOf(field)
  if (canonical === null) {
    return { ok: false, error: `unknown budget field '${field}'` }
  }
  if (canonical === "tokens" && (raw === "unbounded" || raw === "null")) {
    return { ok: true, field: canonical, value: null }
  }
  if (canonical === "wallclock") {
    const trimmed = raw.trim()
    const ms = /^\d+(?:\.\d+)?$/.test(trimmed) ? Number(trimmed) : parseDuration(trimmed)
    if (ms === null || !Number.isFinite(ms) || ms <= 0) {
      return { ok: false, error: "budget field 'wallclock' must be a positive duration" }
    }
    return { ok: true, field: canonical, value: ms }
  }
  const n = Number(raw)
  if (!Number.isInteger(n) || n <= 0) {
    return {
      ok: false,
      error: `budget field '${canonical}' must be a positive integer${
        canonical === "tokens" ? " or unbounded" : ""
      }`,
    }
  }
  return { ok: true, field: canonical, value: n }
}

/**
 * Write the single control file the next tick consumes. `requeue` and `stop`
 * may carry a step id beside the verb; a `message` carries the target session
 * and text; a `budget` carries a patch of `Budget` fields; the run-wide verbs
 * write neither.
 */
export function writeControl(
  runDir: string,
  verb: ControlVerb,
  now: number,
  step?: string,
  message?: ControlMessage,
  budget?: BudgetPatch,
): void {
  writeJsonAtomic(controlPath(runDir), {
    verb,
    at: new Date(now).toISOString(),
    ...(step !== undefined ? { step } : {}),
    ...(message !== undefined ? { session: message.session, text: message.text } : {}),
    ...(budget !== undefined ? { budget } : {}),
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
