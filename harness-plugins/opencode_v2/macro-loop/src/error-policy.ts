/**
 * The failure classifier and retry schedule.
 *
 * `classify` maps an observed failure message to exactly one response class and
 * keys on the specific message, never on a log level. `nextBackoff` is the
 * un-jittered exponential delay; `jitter` adds the run's bounded spread.
 */

/** Every response a classified failure can take. */
export type ResponseClass =
  | "run_backoff"
  | "recover_fresh"
  | "compaction"
  | "redispatch"
  | "abandon"
  | "reclaim"
  | "escalate"
  | "fail_fast"
  | "driver_error"
  | "redispatch_then_fail"
  | "policy"

export interface Classification {
  readonly response: ResponseClass
  /** Whether the response re-dispatches after a backoff and consumes a retry. */
  readonly retryable: boolean
}

/** Base retry delay: 30 seconds. */
export const BACKOFF_BASE_MS = 30_000
/** Retry delay ceiling: 30 minutes. */
export const BACKOFF_CEILING_MS = 30 * 60 * 1000
/** The fraction of the base delay a jitter may add. */
export const JITTER_FRACTION = 0.25

interface Row {
  readonly pattern: RegExp
  readonly response: ResponseClass
  readonly retryable: boolean
}

/**
 * The measured failure table. A row matches on a message substring so the
 * appended provider text still classifies. Rows are ordered from the most
 * specific message to the least.
 */
const ROWS: readonly Row[] = [
  { pattern: /provider circuit open/i, response: "run_backoff", retryable: false },
  { pattern: /no slot within/i, response: "run_backoff", retryable: false },
  { pattern: /API key is currently in use/i, response: "run_backoff", retryable: false },
  {
    pattern: /session context limit exceeded|context window exceeded|request exceeds context/i,
    response: "recover_fresh",
    retryable: false,
  },
  { pattern: /tool aborted|request interrupted/i, response: "redispatch", retryable: true },
  { pattern: /CHARTER\.md is protected/i, response: "escalate", retryable: false },
  { pattern: /No tool named "/i, response: "fail_fast", retryable: false },
  { pattern: /agent: Missing key/i, response: "driver_error", retryable: false },
]

/** Classify one failure message into its response class. */
export function classify(message: string): Classification {
  for (const row of ROWS) {
    if (row.pattern.test(message)) return { response: row.response, retryable: row.retryable }
  }
  return { response: "policy", retryable: false }
}

/** Whether a classification retries under the step's declared `on_error`. */
export function isRetryable(classification: Classification, onError: string): boolean {
  if (classification.retryable) return true
  if (classification.response !== "policy") return false
  return /^retry\(\d+\)/.test(onError)
}

/** The un-jittered delay for the `count`th consecutive retry, capped at `ceiling`. */
export function nextBackoff(count: number, ceiling: number = BACKOFF_CEILING_MS): number {
  const step = Math.max(1, Math.floor(count))
  return Math.min(BACKOFF_BASE_MS * 2 ** (step - 1), ceiling)
}

/** Add the bounded jitter to a base delay. */
export function jitter(base: number, random: () => number = Math.random): number {
  return base + random() * base * JITTER_FRACTION
}

/** The full delay for the `count`th consecutive retry, jitter included. */
export function jitteredBackoff(
  count: number,
  random: () => number = Math.random,
  ceiling: number = BACKOFF_CEILING_MS,
): number {
  return jitter(nextBackoff(count, ceiling), random)
}
