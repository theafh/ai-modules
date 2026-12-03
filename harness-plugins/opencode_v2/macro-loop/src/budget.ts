/**
 * The run budget: four counters with one defined source each, and the
 * clean-boundary stop when any of them is spent.
 */

import type { Budget } from "./language/ast.js"

/** The counters a run consumes. */
export interface BudgetCounters {
  /** Dispatches, incremented on every child prompt. */
  readonly iterations: number
  /**
   * The budget window of the one token quantity `usageTokens` defines. Reset
   * inline by `applyControl` on a budget-stop resume; the monotonic run total
   * lives on `RunState.spentTokens`.
   */
  readonly tokens: number
  /** Consecutive failed steps. */
  readonly consecutive_errors: number
}

/** One budget dimension a stop names. */
export type BudgetDimension = "iterations" | "wallclock" | "tokens" | "consecutive_errors"

/** The budget slice of `state.json`. */
export interface BudgetState {
  readonly budget: Budget
  /** Epoch milliseconds the wallclock is measured from. */
  readonly wallclockOrigin: number
  readonly consumed: BudgetCounters
}

/** A fresh, fully consumed-nothing counter set. */
export function emptyCounters(): BudgetCounters {
  return { iterations: 0, tokens: 0, consecutive_errors: 0 }
}

/**
 * Return the first spent dimension at `now`, or null when the run is inside its
 * budget. Pure over its inputs.
 */
export function exceedsBudget(state: BudgetState, now: number): BudgetDimension | null {
  const { budget, consumed } = state
  if (consumed.iterations >= budget.iterations) return "iterations"
  if (now - state.wallclockOrigin >= budget.wallclock) return "wallclock"
  if (budget.tokens !== null && consumed.tokens >= budget.tokens) return "tokens"
  if (consumed.consecutive_errors >= budget.consecutive_errors) return "consecutive_errors"
  return null
}

/** Count one dispatch. */
export function countDispatch(counters: BudgetCounters): BudgetCounters {
  return { ...counters, iterations: counters.iterations + 1 }
}

/**
 * Add one attempt's tokens to the budget window. The value is already the one
 * token quantity `usageTokens` defines, measured or self-reported; a missing
 * value counts as 0.
 */
export function countTokens(counters: BudgetCounters, tokens: number | undefined): BudgetCounters {
  return { ...counters, tokens: counters.tokens + (tokens ?? 0) }
}

/** Record a failed step. */
export function countFailure(counters: BudgetCounters): BudgetCounters {
  return { ...counters, consecutive_errors: counters.consecutive_errors + 1 }
}

/** Reset the consecutive-error count on a verified step. */
export function countVerified(counters: BudgetCounters): BudgetCounters {
  return { ...counters, consecutive_errors: 0 }
}
