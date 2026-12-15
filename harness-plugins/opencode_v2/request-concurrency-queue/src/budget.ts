/**
 * A token bucket for a provider's new-context allowance.
 *
 * Providers meter *new, uncached* context: a budget that can
 * be spent all at once and refills at a fixed rate. The bucket refills lazily on
 * read, so a waiting request costs no timer and no background work.
 */
export interface TokenBudgetOptions {
  /** Tokens that may be spent at once, e.g. 500000. */
  readonly capacity: number
  /** Tokens added back per minute, e.g. 500000. */
  readonly refillPerMinute: number
  /** Multiplier applied by `estimateTokens`; 1 means no extra margin. */
  readonly safetyFactor?: number
  /** Clock override for tests. */
  readonly now?: () => number
}

/** The bucket's state as the status panel renders it. */
export interface TokenBudgetSnapshot {
  /** Whole tokens currently available; never negative. */
  readonly available: number
  readonly capacity: number
  /** Epoch milliseconds until which the provider asked us to wait; 0 when not paused. */
  readonly pausedUntil: number
}

export class TokenBudget {
  capacity: number
  /**
   * The exact refill rate the bucket was configured with. `refillPerMs` is the
   * derived value admission reads; this one keeps the integer the settings form
   * wrote, so an unchanged save can round-trip it without a fractional drift.
   */
  refillPerMinute: number
  refillPerMs: number
  safetyFactor: number
  private readonly now: () => number
  private available: number
  private lastRefill: number
  private pausedUntil = 0

  constructor(options: TokenBudgetOptions) {
    if (!Number.isFinite(options.capacity) || options.capacity <= 0) {
      throw new Error(`token budget capacity must be positive, got ${String(options.capacity)}`)
    }
    if (!Number.isFinite(options.refillPerMinute) || options.refillPerMinute <= 0) {
      throw new Error(
        `token budget refillPerMinute must be positive, got ${String(options.refillPerMinute)}`,
      )
    }
    this.capacity = options.capacity
    this.refillPerMinute = options.refillPerMinute
    this.refillPerMs = options.refillPerMinute / 60_000
    this.safetyFactor = resolveSafetyFactor(options.safetyFactor)
    this.now = options.now ?? Date.now
    this.available = this.capacity
    this.lastRefill = this.now()
  }

  /**
   * Applies new limits without losing the bucket's current fill. A larger
   * capacity is available at once; a smaller one clamps what is available.
   */
  reconfigure(options: { capacity: number; refillPerMinute: number; safetyFactor?: number }): void {
    if (!Number.isFinite(options.capacity) || options.capacity <= 0) {
      throw new Error(`token budget capacity must be positive, got ${String(options.capacity)}`)
    }
    if (!Number.isFinite(options.refillPerMinute) || options.refillPerMinute <= 0) {
      throw new Error(
        `token budget refillPerMinute must be positive, got ${String(options.refillPerMinute)}`,
      )
    }
    // Credit the interval since the last refill at the old rate before the new
    // one applies: otherwise a raise pays the elapsed time at the new rate and
    // invents tokens the provider never allowed.
    this.refill(this.now())
    this.capacity = options.capacity
    this.refillPerMinute = options.refillPerMinute
    this.refillPerMs = options.refillPerMinute / 60_000
    this.safetyFactor = resolveSafetyFactor(options.safetyFactor)
    this.available = Math.min(this.available, this.capacity)
  }

  /** Milliseconds until `tokens` can be spent; 0 when they can be spent now. */
  waitFor(tokens: number, now = this.now()): number {
    this.refill(now)
    if (now < this.pausedUntil) return this.pausedUntil - now
    if (tokens <= this.available) return 0
    // A request larger than the bucket can never be covered by waiting: the
    // bucket never holds more than its capacity. Admitting it lets the provider
    // answer (and reject it) instead of parking it in the queue forever.
    if (tokens > this.capacity) return 0
    return Math.ceil((tokens - this.available) / this.refillPerMs)
  }

  /**
   * Spends `tokens` and returns the whole tokens actually deducted, matching
   * the gateway's `Bucket::charge`: a bucket floored at zero deducts only what
   * it held, and a credit is bounded by that deduction. A negative or
   * non-finite argument is ignored rather than credited back, and the bucket
   * never holds more than its capacity, so a spend cannot leave it outside
   * `[0, capacity]`.
   */
  spend(tokens: number, now = this.now()): number {
    this.refill(now)
    if (!Number.isFinite(tokens) || tokens <= 0) return 0
    const before = this.available
    this.available = Math.max(0, Math.min(this.capacity, this.available - tokens))
    return Math.floor(Math.min(before - this.available, tokens))
  }

  /**
   * Corrects the bucket after the response reported actual new tokens, matching
   * the gateway's `Permit::reconcile`. An over-estimate is credited by the
   * smallest of the difference, the charge actually deducted and the room below
   * capacity; an under-estimate charges the difference and floors at zero.
   */
  reconcile(estimate: number, deducted: number, actualNew: number, now = this.now()): void {
    this.refill(now)
    if (!Number.isFinite(actualNew) || actualNew < 0 || actualNew === estimate) return
    if (actualNew < estimate) {
      const want = estimate - actualNew
      const room = Math.max(0, this.capacity - this.available)
      const credit = Math.min(want, deducted, room)
      if (credit > 0) this.available = Math.min(this.capacity, this.available + credit)
    } else {
      const extra = actualNew - estimate
      this.available = Math.max(0, this.available - extra)
    }
  }

  /**
   * Returns a charge on an upstream 429, matching the gateway's `Permit::refund`:
   * the credit is bounded by the deduction and by the room below capacity.
   */
  refund(deducted: number, now = this.now()): void {
    this.refill(now)
    if (!Number.isFinite(deducted) || deducted <= 0) return
    const room = Math.max(0, this.capacity - this.available)
    const credit = Math.min(deducted, room)
    if (credit > 0) this.available = Math.min(this.capacity, this.available + credit)
  }

  /** Pauses every request for `seconds`, as a provider `Retry-After` asks. */
  pause(seconds: number, now = this.now()): void {
    if (!Number.isFinite(seconds) || seconds <= 0) return
    this.pausedUntil = Math.max(this.pausedUntil, now + seconds * 1000)
  }

  snapshot(now = this.now()): TokenBudgetSnapshot {
    this.refill(now)
    return {
      available: Math.max(0, Math.floor(this.available)),
      capacity: this.capacity,
      // `pausedUntil` is written once and never reset, so an expired pause must
      // be reported as the field's documented "not paused" value rather than
      // leaving a past epoch on the status surface.
      pausedUntil: now < this.pausedUntil ? this.pausedUntil : 0,
    }
  }

  private refill(now: number): void {
    if (now <= this.lastRefill) return
    this.available = Math.min(this.capacity, this.available + (now - this.lastRefill) * this.refillPerMs)
    this.lastRefill = now
  }
}

/**
 * The estimate margin a bucket runs with. An absent factor keeps the `1`
 * default; a present one must be a finite number greater than zero, because a
 * zero factor would charge nothing and `NaN` would poison every estimate.
 */
function resolveSafetyFactor(value: number | undefined): number {
  if (value === undefined) return 1
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(
      `token budget safetyFactor must be a finite number greater than zero, got ${String(value)}`,
    )
  }
  return value
}

/**
 * Bytes per token used to turn a request size into a token estimate. A value
 * below the usual 4 bytes per token deliberately over-estimates: the gate then
 * waits slightly longer than strictly needed instead of overshooting the
 * provider's budget.
 */
export const BYTES_PER_TOKEN = 3.5

/** Estimates a token count from a byte count, over-estimating on purpose. */
export function estimateTokens(bytes: number, safetyFactor = 1): number {
  if (!Number.isFinite(bytes) || bytes <= 0) return 0
  return Math.ceil((bytes / BYTES_PER_TOKEN) * safetyFactor)
}

/** Parses a `Retry-After` header, in seconds or as an HTTP date. */
export function parseRetryAfter(value: string | null, now = Date.now()): number {
  if (!value) return 0
  const seconds = Number(value)
  if (Number.isFinite(seconds)) return Math.max(0, seconds)
  const at = Date.parse(value)
  if (Number.isNaN(at)) return 0
  return Math.max(0, Math.ceil((at - now) / 1000))
}
