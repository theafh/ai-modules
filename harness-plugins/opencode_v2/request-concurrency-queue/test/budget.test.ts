import { describe, expect, test } from "bun:test"
import {
  BYTES_PER_TOKEN,
  TokenBudget,
  estimateTokens,
  parseRetryAfter,
} from "../src/budget.js"

/** A budget driven by a clock the test advances by hand. */
function budgetAt(now: { value: number }, capacity = 1000, refillPerMinute = 60_000) {
  return new TokenBudget({ capacity, refillPerMinute, now: () => now.value })
}

describe("TokenBudget", () => {
  test("starts full", () => {
    const now = { value: 0 }
    const budget = budgetAt(now)
    expect(budget.snapshot().available).toBe(1000)
  })

  test("spends immediately while the budget lasts", () => {
    const now = { value: 0 }
    const budget = budgetAt(now)
    expect(budget.waitFor(400)).toBe(0)
    budget.spend(400)
    expect(budget.snapshot().available).toBe(600)
  })

  test("waits for the refill to cover a spend it cannot afford", () => {
    const now = { value: 0 }
    // 60,000 tokens per minute is 1,000 tokens per second, so 1 ms per token.
    const budget = budgetAt(now)
    budget.spend(1000)

    // 500 tokens short at 1 token/ms is a 500 ms wait.
    expect(budget.waitFor(500)).toBe(500)

    now.value = 500
    expect(budget.waitFor(500)).toBe(0)
    budget.spend(500)
    expect(budget.snapshot().available).toBe(0)
  })

  test("never refills past capacity", () => {
    const now = { value: 0 }
    const budget = budgetAt(now)
    now.value = 60_000_000
    expect(budget.snapshot().available).toBe(1000)
  })

  test("a pause holds every request until it expires", () => {
    const now = { value: 0 }
    const budget = budgetAt(now)
    budget.pause(30)
    expect(budget.waitFor(1)).toBe(30_000)
    now.value = 30_000
    expect(budget.waitFor(1)).toBe(0)
  })

  test("the longest pause wins", () => {
    const now = { value: 0 }
    const budget = budgetAt(now)
    budget.pause(30)
    budget.pause(5)
    expect(budget.snapshot().pausedUntil).toBe(30_000)
  })

  test("reports the pause as a future epoch and clears it once expired", () => {
    const now = { value: 0 }
    const budget = budgetAt(now)
    budget.pause(30)

    expect(budget.snapshot().pausedUntil).toBe(30_000)

    // The field's contract is "0 when not paused", so an expired pause must not
    // keep reporting its past epoch.
    now.value = 30_000
    expect(budget.snapshot().pausedUntil).toBe(0)
  })

  test("a spend larger than capacity is admitted rather than stuck forever", () => {
    const now = { value: 0 }
    const budget = budgetAt(now, 1000, 60_000)
    // The bucket can never hold more than its capacity, so waiting cannot help.
    expect(budget.waitFor(1500)).toBe(0)
    budget.spend(1500)
    expect(budget.snapshot().available).toBe(0)
  })

  test("rejects a safetyFactor that is not a finite positive number", () => {
    for (const safetyFactor of [0, -1, Number.NaN]) {
      expect(
        () => new TokenBudget({ capacity: 1000, refillPerMinute: 500, safetyFactor }),
      ).toThrow(/safetyFactor/)
    }
  })

  test("reconfigure rejects a safetyFactor that is not a finite positive number", () => {
    const now = { value: 0 }
    const budget = budgetAt(now)
    for (const safetyFactor of [0, -1, Number.NaN]) {
      expect(() => budget.reconfigure({ capacity: 1000, refillPerMinute: 500, safetyFactor })).toThrow(
        /safetyFactor/,
      )
    }
  })

  test("a valid safety factor reaches estimateTokens", () => {
    const budget = new TokenBudget({ capacity: 1000, refillPerMinute: 500, safetyFactor: 1.5 })
    expect(budget.safetyFactor).toBe(1.5)
    expect(estimateTokens(350, budget.safetyFactor)).toBe(Math.ceil((350 / BYTES_PER_TOKEN) * 1.5))
  })

  test("reconfigure credits the elapsed interval at the old rate", () => {
    const now = { value: 0 }
    // One token per millisecond.
    const budget = budgetAt(now, 1000, 60_000)
    budget.spend(1000)
    expect(budget.snapshot().available).toBe(0)

    // A hundred milliseconds pass, then the rate is raised to ten per
    // millisecond. Crediting that interval at the new rate would invent 900
    // tokens; at the old rate it is the 100 the bucket actually earned.
    now.value = 100
    budget.reconfigure({ capacity: 1000, refillPerMinute: 600_000 })
    expect(budget.snapshot().available).toBe(100)
  })

  test("a negative spend is ignored rather than credited back", () => {
    const now = { value: 0 }
    const budget = budgetAt(now, 1000, 60_000)
    budget.spend(400)
    expect(budget.snapshot().available).toBe(600)

    budget.spend(-100)
    expect(budget.snapshot().available).toBe(600)
  })

  test("a spend above capacity leaves the bucket empty, never negative", () => {
    const now = { value: 0 }
    const budget = budgetAt(now, 1000, 60_000)
    budget.spend(2500)
    expect(budget.snapshot().available).toBe(0)
    expect(budget.waitFor(1)).toBeGreaterThan(0)
  })
})

describe("estimateTokens", () => {
  test("over-estimates at the configured bytes per token", () => {
    expect(estimateTokens(350)).toBe(Math.ceil(350 / BYTES_PER_TOKEN))
    expect(BYTES_PER_TOKEN).toBeLessThan(4)
  })

  test("applies the safety factor", () => {
    expect(estimateTokens(350, 1.5)).toBe(Math.ceil((350 / BYTES_PER_TOKEN) * 1.5))
  })

  test("treats a non-positive or invalid size as no tokens", () => {
    expect(estimateTokens(0)).toBe(0)
    expect(estimateTokens(-5)).toBe(0)
    expect(estimateTokens(Number.NaN)).toBe(0)
  })
})

describe("parseRetryAfter", () => {
  test("reads a number of seconds", () => {
    expect(parseRetryAfter("12")).toBe(12)
    expect(parseRetryAfter("0")).toBe(0)
  })

  test("reads an HTTP date", () => {
    const now = Date.parse("2026-11-20T12:00:00Z")
    expect(parseRetryAfter("Fri, 20 Nov 2026 12:00:30 GMT", now)).toBe(30)
  })

  test("returns zero for a missing or unreadable header", () => {
    expect(parseRetryAfter(null)).toBe(0)
    expect(parseRetryAfter("soon")).toBe(0)
  })
})
