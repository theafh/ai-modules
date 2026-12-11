import { describe, expect, test } from "bun:test"
import { TokenBudget } from "../src/budget.js"
import { RequestScheduler, type SchedulerTransition } from "../src/scheduler.js"

/** Resolves true when `promise` settles before the next macrotask. */
function settled(promise: Promise<unknown>): Promise<boolean> {
  return Promise.race([
    promise.then(
      () => true,
      () => true,
    ),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 0)),
  ])
}

describe("RequestScheduler context cap", () => {
  test("a small request passes a large one that cannot fit", async () => {
    const scheduler = new RequestScheduler({ maxSlots: 3, contextCapacity: 1000 })

    const big = await scheduler.acquire("a", { newTokens: 0, contextTokens: 900 })
    const bigTwo = scheduler.acquire("b", { newTokens: 0, contextTokens: 900 })
    expect(await settled(bigTwo)).toBe(false)

    // The small request fits beside the first big one, even though the older
    // big request is still waiting.
    const small = await scheduler.acquire("c", { newTokens: 0, contextTokens: 50 })
    expect(scheduler.queuedCount).toBe(1)
    expect(scheduler.status().contextInFlight).toBe(950)

    small.release()
    big.release()
    const bigTwoSlot = await bigTwo
    expect(scheduler.queuedCount).toBe(0)
    bigTwoSlot.release()
    scheduler.cancelAll()
  })

  test("a single request larger than the cap still runs alone", async () => {
    const scheduler = new RequestScheduler({ maxSlots: 1, contextCapacity: 500 })
    const slot = await scheduler.acquire("a", { newTokens: 0, contextTokens: 900 })
    expect(scheduler.status().contextInFlight).toBe(900)
    slot.release()
    expect(scheduler.status().contextInFlight).toBe(0)
    scheduler.cancelAll()
  })

  test("the cap shrinks only when the breaker opens and grows back in quarters", () => {
    const scheduler = new RequestScheduler({
      maxSlots: 1,
      contextCapacity: 800_000,
      contextCeiling: 800_000,
      breaker: { threshold: 3, cooldownMs: 60_000, mode: "wait" },
    })

    // A single transient stall must not cut the width the whole fan-out uses.
    scheduler.recordStall()
    scheduler.recordStall()
    expect(scheduler.status().contextCapacity).toBe(800_000)

    scheduler.recordStall()
    expect(scheduler.status().contextCapacity).toBe(400_000)

    scheduler.recordSuccess()
    expect(scheduler.status().contextCapacity).toBe(500_000)
    scheduler.recordSuccess()
    // A quarter of the remaining gap each time, so recovery accelerates as it
    // approaches the ceiling.
    expect(scheduler.status().contextCapacity).toBe(575_000)
    scheduler.cancelAll()
  })

  test("contextCeiling 0 keeps a fixed cap through a stall", () => {
    const scheduler = new RequestScheduler({
      maxSlots: 8,
      contextCapacity: 800_000,
      contextCeiling: 0,
      breaker: { threshold: 1, cooldownMs: 1_000, mode: "wait" },
    })
    scheduler.recordStall()
    expect(scheduler.status().contextCapacity).toBe(800_000)
    scheduler.cancelAll()
  })

  test("the cap never drops below one", () => {
    const scheduler = new RequestScheduler({ maxSlots: 1, contextCapacity: 4, contextCeiling: 4 })
    scheduler.recordTimeout()
    scheduler.recordTimeout()
    scheduler.recordTimeout()
    expect(scheduler.status().contextCapacity).toBe(1)
    scheduler.cancelAll()
  })
})

describe("RequestScheduler budget lanes", () => {
  test("the reserve holds a small request only while a large one waits", async () => {
    const now = { value: 0 }
    const budget = new TokenBudget({ capacity: 1000, refillPerMinute: 60_000, now: () => now.value })
    const scheduler = new RequestScheduler({
      maxSlots: 2,
      budget,
      smallShare: 0.1,
      reserveShare: 0.25,
      agingMs: 1_000,
      now: () => now.value,
    })
    budget.spend(800) // 200 available

    // A large request is above the small threshold, so it waits for the bucket
    // rather than for the reserve.
    const large = scheduler.acquire("large", { newTokens: 400, contextTokens: 0 })
    expect(await settled(large)).toBe(false)

    // The small request behind it must leave the reserve intact.
    const small = scheduler.acquire("small", { newTokens: 50, contextTokens: 0 })
    expect(await settled(small)).toBe(false)
    expect(scheduler.queuedCount).toBe(2)

    // Once the bucket refills, the large request is served first and the small
    // one follows it, because no large request waits any more.
    now.value += 1_000
    scheduler.reconfigure({})
    const largeSlot = await large
    const smallSlot = await small
    expect(scheduler.queuedCount).toBe(0)
    largeSlot.release()
    smallSlot.release()
    scheduler.cancelAll()
  })

  test("the oldest fitting waiter is served first", async () => {
    const scheduler = new RequestScheduler({ maxSlots: 1 })
    const held = await scheduler.acquire("held", { newTokens: 0, contextTokens: 0 })

    const order: string[] = []
    const first = scheduler.acquire("first", { newTokens: 0, contextTokens: 0 }).then((slot) => {
      order.push("first")
      return slot
    })
    const second = scheduler.acquire("second", { newTokens: 0, contextTokens: 0 }).then((slot) => {
      order.push("second")
      return slot
    })
    await Promise.resolve()
    expect(order).toEqual([])

    held.release()
    const firstSlot = await first
    expect(order).toEqual(["first"])
    firstSlot.release()
    const secondSlot = await second
    expect(order).toEqual(["first", "second"])
    secondSlot.release()
    scheduler.cancelAll()
  })

  test("a cancelled session leaves the queue and never dispatches", async () => {
    const scheduler = new RequestScheduler({ maxSlots: 1 })
    const held = await scheduler.acquire("a", { newTokens: 0, contextTokens: 0 })

    let rejected = false
    const waiting = scheduler.acquire("b", { newTokens: 0, contextTokens: 0 }).catch(() => {
      rejected = true
    })
    await Promise.resolve()
    expect(scheduler.cancelSession("b")).toBe(1)
    await waiting
    expect(rejected).toBe(true)
    expect(scheduler.queuedCount).toBe(0)

    held.release()
    scheduler.cancelAll()
  })
})

describe("RequestScheduler queue deadline", () => {
  test("rejects a waiter that never gets a slot", async () => {
    const scheduler = new RequestScheduler({ maxSlots: 1, queueDeadlineMs: 20 })
    const held = await scheduler.acquire("a", { newTokens: 0, contextTokens: 0 })

    let error: Error | undefined
    await scheduler.acquire("b", { newTokens: 0, contextTokens: 0 }).catch((err) => {
      error = err
    })

    expect(error?.name).toBe("QueueTimeoutError")
    expect(error?.message).toContain("no slot within")
    expect(scheduler.queuedCount).toBe(0)
    held.release()
    scheduler.cancelAll()
  })

  test("an admitted waiter is not rejected later", async () => {
    const scheduler = new RequestScheduler({ maxSlots: 1, queueDeadlineMs: 20 })
    const held = await scheduler.acquire("a", { newTokens: 0, contextTokens: 0 })
    const waiting = scheduler.acquire("b", { newTokens: 0, contextTokens: 0 })

    held.release()
    const slot = await waiting
    await new Promise((resolve) => setTimeout(resolve, 40))

    expect(scheduler.queuedCount).toBe(0)
    expect(scheduler.activeCount).toBe(1)
    slot.release()
    scheduler.cancelAll()
  })
})

describe("RequestScheduler circuit breaker", () => {
  test("opens after the configured number of stalls and rejects new requests", async () => {
    const now = { value: 0 }
    const scheduler = new RequestScheduler({
      maxSlots: 2,
      breaker: { threshold: 2, cooldownMs: 60_000, mode: "fail" },
      now: () => now.value,
    })

    scheduler.recordStall()
    expect(scheduler.status().breaker).toBe("closed")
    scheduler.recordStall()
    expect(scheduler.status().breaker).toBe("open")
    expect(scheduler.status().breakerRetryAfterMs).toBe(60_000)

    await expect(scheduler.acquire("a", { newTokens: 0, contextTokens: 0 })).rejects.toThrow(
      "provider circuit open",
    )
    scheduler.cancelAll()
  })

  test("opening rejects the requests already queued", async () => {
    const now = { value: 0 }
    const scheduler = new RequestScheduler({
      maxSlots: 1,
      breaker: { threshold: 1, cooldownMs: 60_000, mode: "fail" },
      now: () => now.value,
    })
    const held = await scheduler.acquire("a", { newTokens: 0, contextTokens: 0 })

    let rejected = false
    const queued = scheduler.acquire("b", { newTokens: 0, contextTokens: 0 }).catch(() => {
      rejected = true
    })
    await Promise.resolve()
    expect(scheduler.queuedCount).toBe(1)

    scheduler.recordStall()
    await queued
    expect(rejected).toBe(true)
    expect(scheduler.queuedCount).toBe(0)

    held.release()
    scheduler.cancelAll()
  })

  test("half-open admits one probe, and a success closes the circuit", async () => {
    const now = { value: 0 }
    const scheduler = new RequestScheduler({
      maxSlots: 2,
      breaker: { threshold: 1, cooldownMs: 1_000, mode: "fail" },
      now: () => now.value,
    })
    scheduler.recordStall()
    expect(scheduler.status().breaker).toBe("open")

    now.value = 1_000
    expect(scheduler.status().breaker).toBe("half-open")

    const probe = await scheduler.acquire("probe", { newTokens: 0, contextTokens: 0 })
    // A second request queues behind the probe instead of failing, so a
    // recovery never turns the rest of a fan-out into errors.
    let otherAdmitted = false
    const other = scheduler.acquire("other", { newTokens: 0, contextTokens: 0 }).then((slot) => {
      otherAdmitted = true
      return slot
    })
    expect(await settled(other)).toBe(false)
    expect(scheduler.queuedCount).toBe(1)

    scheduler.recordSuccess()
    expect(scheduler.status().breaker).toBe("closed")
    probe.release()

    const otherSlot = await other
    expect(otherAdmitted).toBe(true)
    otherSlot.release()
    scheduler.cancelAll()
  })

  test("a stalled probe reopens the circuit", async () => {
    const now = { value: 0 }
    const scheduler = new RequestScheduler({
      maxSlots: 2,
      breaker: { threshold: 2, cooldownMs: 1_000, mode: "fail" },
      now: () => now.value,
    })
    scheduler.recordStall()
    scheduler.recordStall()
    now.value = 1_000

    const probe = await scheduler.acquire("probe", { newTokens: 0, contextTokens: 0 })
    scheduler.recordStall()

    expect(scheduler.status().breaker).toBe("open")
    expect(scheduler.status().breakerRetryAfterMs).toBe(1_000)
    probe.release()
    scheduler.cancelAll()
  })

  test("wait mode holds the request until the cooldown ends", async () => {
    const now = { value: 0 }
    const scheduler = new RequestScheduler({
      maxSlots: 2,
      breaker: { threshold: 1, cooldownMs: 1_000, mode: "wait" },
      now: () => now.value,
    })
    scheduler.recordStall()

    let admitted = false
    const waiting = scheduler.acquire("a", { newTokens: 0, contextTokens: 0 }).then((slot) => {
      admitted = true
      return slot
    })
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(admitted).toBe(false)

    now.value = 1_000
    scheduler.cancelAll()
    await waiting.catch(() => {})
  })

  test("a success resets the stall count", async () => {
    const now = { value: 0 }
    const scheduler = new RequestScheduler({
      maxSlots: 1,
      breaker: { threshold: 2, cooldownMs: 60_000, mode: "fail" },
      now: () => now.value,
    })
    scheduler.recordStall()
    scheduler.recordSuccess()
    scheduler.recordStall()

    expect(scheduler.status().breaker).toBe("closed")
    expect(scheduler.status().stalls).toBe(1)
    scheduler.cancelAll()
  })
})

describe("half-open probe recovery", () => {
  test("a probe that ends without a verdict does not wedge the circuit", async () => {
    const now = { value: 0 }
    const scheduler = new RequestScheduler({
      maxSlots: 2,
      breaker: { threshold: 1, cooldownMs: 1_000, mode: "fail" },
      now: () => now.value,
    })

    scheduler.recordStall()
    now.value = 1_000

    // The probe is admitted, then the session goes idle before any response is
    // recorded: no recordSuccess and no recordStall.
    const probe = await scheduler.acquire("probe", { newTokens: 0, contextTokens: 0 })
    probe.release()

    now.value = 60_000
    const next = await scheduler.acquire("next", { newTokens: 0, contextTokens: 0 })
    expect(next).toBeDefined()
    next.release()
    scheduler.cancelAll()
  })

  test("a second request queues behind the probe instead of failing", async () => {
    const now = { value: 0 }
    const scheduler = new RequestScheduler({
      maxSlots: 4,
      breaker: { threshold: 1, cooldownMs: 1_000, mode: "fail" },
      now: () => now.value,
    })
    scheduler.recordStall()
    now.value = 1_000

    const probe = await scheduler.acquire("probe", { newTokens: 0, contextTokens: 0 })
    const other = scheduler.acquire("other", { newTokens: 0, contextTokens: 0 })
    expect(await settled(other)).toBe(false)

    probe.release()
    const otherSlot = await other
    expect(otherSlot).toBeDefined()
    otherSlot.release()
    scheduler.cancelAll()
  })

  test("a probe that never reports back stops blocking after its lease", async () => {
    const now = { value: 0 }
    const scheduler = new RequestScheduler({
      maxSlots: 4,
      breaker: { threshold: 1, cooldownMs: 1_000, mode: "fail" },
      now: () => now.value,
    })
    scheduler.recordStall()
    now.value = 1_000

    const probe = await scheduler.acquire("probe", { newTokens: 0, contextTokens: 0 })
    // The probe hangs and is never released.
    now.value = 1_000 + 400_000

    const next = await scheduler.acquire("next", { newTokens: 0, contextTokens: 0 })
    expect(next).toBeDefined()
    next.release()
    probe.release()
    scheduler.cancelAll()
  })
})

describe("half-open probe assignment", () => {
  test("an auxiliary waiter is admitted ahead of a queued primary and takes the probe", async () => {
    const now = { value: 0 }
    const scheduler = new RequestScheduler({
      maxSlots: 2,
      breaker: { threshold: 1, cooldownMs: 1_000, mode: "wait" },
      now: () => now.value,
    })
    scheduler.recordStall()

    // Both lanes wait out the cooldown. Neither holds a slot while the circuit
    // is open.
    const auxiliary = scheduler.acquire("aux", { newTokens: 0, contextTokens: 0 }, undefined, "auxiliary")
    const primary = scheduler.acquire("primary", { newTokens: 0, contextTokens: 0 })
    expect(await settled(auxiliary)).toBe(false)
    expect(await settled(primary)).toBe(false)
    expect(scheduler.queuedCount).toBe(2)

    // The cooldown ends. The auxiliary waiter is scanned first, holds a slot,
    // and becomes the probe; the primary stays queued behind it.
    now.value = 1_000
    scheduler.reconfigure({})
    const auxiliarySlot = await auxiliary
    expect(scheduler.activeCount).toBe(1)
    expect(await settled(primary)).toBe(false)
    expect(scheduler.queuedCount).toBe(1)

    // The auxiliary probe's release frees the circuit and the primary is
    // admitted as an ordinary request.
    auxiliarySlot.release()
    const primarySlot = await primary
    expect(scheduler.activeCount).toBe(1)
    primarySlot.release()
    scheduler.cancelAll()
  })

  test("an auxiliary waiter queues behind a probe in flight and is admitted before a queued primary", async () => {
    const now = { value: 0 }
    const scheduler = new RequestScheduler({
      maxSlots: 2,
      breaker: { threshold: 1, cooldownMs: 1_000, mode: "wait" },
      now: () => now.value,
    })
    scheduler.recordStall()
    now.value = 1_000

    // The primary takes the probe, so both later waiters queue behind it.
    const probe = await scheduler.acquire("probe", { newTokens: 0, contextTokens: 0 })
    const order: string[] = []
    const auxiliary = scheduler
      .acquire("aux", { newTokens: 0, contextTokens: 0 }, undefined, "auxiliary")
      .then((slot) => {
        order.push("auxiliary")
        return slot
      })
    const primary = scheduler.acquire("primary", { newTokens: 0, contextTokens: 0 }).then((slot) => {
      order.push("primary")
      return slot
    })
    expect(await settled(auxiliary)).toBe(false)
    expect(await settled(primary)).toBe(false)
    expect(scheduler.queuedCount).toBe(2)

    // The probe ends and its success closes the circuit; both waiters are then
    // admitted, the auxiliary first even though the primary joined first.
    probe.release()
    const auxiliarySlot = await auxiliary
    scheduler.recordSuccess()
    const primarySlot = await primary
    expect(order).toEqual(["auxiliary", "primary"])
    auxiliarySlot.release()
    primarySlot.release()
    scheduler.cancelAll()
  })
})

describe("cooldown authority", () => {
  test("a straggler success during the cooldown leaves the circuit open and the queue waiting", async () => {
    const now = { value: 0 }
    const scheduler = new RequestScheduler({
      maxSlots: 2,
      breaker: { threshold: 1, cooldownMs: 10_000, mode: "wait" },
      now: () => now.value,
    })
    scheduler.recordStall()

    const waiting = scheduler.acquire("waiting", { newTokens: 0, contextTokens: 0 })
    expect(await settled(waiting)).toBe(false)

    // A request admitted before the circuit opened finishes mid-cooldown: its
    // success is not the probe's, so the circuit stays open and the queue stays
    // held.
    now.value = 5_000
    scheduler.recordSuccess()
    expect(scheduler.status().breaker).toBe("open")
    expect(await settled(waiting)).toBe(false)
    expect(scheduler.queuedCount).toBe(1)

    scheduler.cancelAll()
    await waiting.catch(() => {})
  })

  test("a straggler stall during the cooldown neither extends it nor shrinks the cap", async () => {
    const now = { value: 0 }
    const scheduler = new RequestScheduler({
      maxSlots: 2,
      contextCapacity: 800_000,
      contextCeiling: 800_000,
      breaker: { threshold: 1, cooldownMs: 10_000, mode: "wait" },
      now: () => now.value,
    })
    scheduler.recordStall()
    expect(scheduler.status().contextCapacity).toBe(400_000)

    now.value = 5_000
    scheduler.recordStall()

    const status = scheduler.status()
    expect(status.breaker).toBe("open")
    // No larger than the remaining cooldown: the stall did not restart it.
    expect(status.breakerRetryAfterMs).toBe(5_000)
    // The cap is unchanged, so the suppression is real and not masked by the
    // zero-cap early return.
    expect(status.contextCapacity).toBe(400_000)
    scheduler.cancelAll()
  })

  test("a stalled probe at the cooldown reopens the circuit and shrinks the cap", async () => {
    const now = { value: 0 }
    const scheduler = new RequestScheduler({
      maxSlots: 2,
      contextCapacity: 800_000,
      contextCeiling: 800_000,
      breaker: { threshold: 2, cooldownMs: 1_000, mode: "wait" },
      now: () => now.value,
    })
    scheduler.recordStall()
    scheduler.recordStall()
    expect(scheduler.status().contextCapacity).toBe(400_000)
    now.value = 1_000

    const probe = await scheduler.acquire("probe", { newTokens: 0, contextTokens: 0 })
    expect(scheduler.status().breaker).toBe("half-open")
    scheduler.recordStall()

    const status = scheduler.status()
    expect(status.breaker).toBe("open")
    expect(status.breakerRetryAfterMs).toBe(1_000)
    expect(status.contextCapacity).toBe(200_000)
    probe.release()
    scheduler.cancelAll()
  })

  test("a success serves a queued wait-mode waiter with no context cap configured", async () => {
    const now = { value: 0 }
    const scheduler = new RequestScheduler({
      maxSlots: 2,
      breaker: { threshold: 1, cooldownMs: 1_000, mode: "wait" },
      now: () => now.value,
    })
    scheduler.recordStall()

    const waiting = scheduler.acquire("waiting", { newTokens: 0, contextTokens: 0 })
    expect(await settled(waiting)).toBe(false)

    now.value = 1_000
    scheduler.recordSuccess()
    // Served by the success itself, not by the two-second recheck timer.
    expect(await settled(waiting)).toBe(true)
    const slot = await waiting
    slot.release()
    scheduler.cancelAll()
  })
})

/** Resolves true when `promise` settles within `ms` of real time. */
function settlesWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  return Promise.race([
    promise.then(
      () => true,
      () => true,
    ),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), ms)),
  ])
}

// These run on the real clock: the bug they pin is a timer that was never
// armed, which a frozen clock cannot show. Every request the tests queue is
// admitted without any slot being released and without a new request arriving,
// which is the state a fan-out reaches when every session waits on its own
// queued request.
describe("RequestScheduler wakes queued requests without a release", () => {
  test("requests held by the reserve are admitted once the bucket refills", async () => {
    // 10 tokens per millisecond; the reserve is 250 and a small request is at most 100.
    const budget = new TokenBudget({ capacity: 1000, refillPerMinute: 600_000 })
    const scheduler = new RequestScheduler({
      maxSlots: 8,
      budget,
      reserveShare: 0.25,
      smallShare: 0.1,
      agingMs: 60_000,
    })

    const big = await scheduler.acquire("big", { newTokens: 900, contextTokens: 0 })
    // A large request is waiting, so the reserve now protects it from the small
    // requests behind it.
    const large = scheduler.acquire("large", { newTokens: 200, contextTokens: 0 })
    const small = Array.from({ length: 6 }, (_, index) =>
      scheduler.acquire(`small-${index}`, { newTokens: 50, contextTokens: 0 }),
    )
    expect(scheduler.queuedCount).toBe(7)

    expect(await settlesWithin(Promise.all([large, ...small]), 1_000)).toBe(true)
    expect(scheduler.queuedCount).toBe(0)
    expect(scheduler.activeCount).toBe(8)

    for (const slot of await Promise.all(small)) slot.release()
    ;(await large).release()
    big.release()
    scheduler.cancelAll()
  })

  test("a small request the bucket cannot refill for is admitted once it ages", async () => {
    // One token per second: the reserve would take minutes to refill.
    const budget = new TokenBudget({ capacity: 1000, refillPerMinute: 60 })
    const scheduler = new RequestScheduler({
      maxSlots: 2,
      budget,
      reserveShare: 0.25,
      smallShare: 0.1,
      agingMs: 30,
    })
    budget.spend(900)

    // A large waiter makes the reserve apply to the small request behind it.
    const large = scheduler.acquire("large", { newTokens: 200, contextTokens: 0 })
    const small = scheduler.acquire("small", { newTokens: 50, contextTokens: 0 })
    expect(scheduler.queuedCount).toBe(2)

    // The small request ages out of the reserve while the bucket is still short.
    expect(await settlesWithin(small, 1_000)).toBe(true)
    ;(await small).release()

    scheduler.cancelSession("large")
    await expect(large).rejects.toThrow("session ended")
    scheduler.cancelAll()
  })

  test("a held small request does not cancel a large request's refill wake-up", async () => {
    // One token per millisecond; the large request needs about 50 ms of refill.
    const budget = new TokenBudget({ capacity: 1000, refillPerMinute: 60_000 })
    const scheduler = new RequestScheduler({
      maxSlots: 8,
      budget,
      reserveShare: 0.25,
      smallShare: 0.1,
      agingMs: 60_000,
    })
    budget.spend(900)

    const large = scheduler.acquire("large", { newTokens: 150, contextTokens: 0 })
    const small = scheduler.acquire("small", { newTokens: 20, contextTokens: 0 })
    expect(scheduler.queuedCount).toBe(2)

    expect(await settlesWithin(large, 1_000)).toBe(true)

    ;(await large).release()
    scheduler.cancelAll()
    await small.catch(() => {})
  })
})

describe("oversized token cost", () => {
  test("a request larger than the bucket is admitted instead of waiting forever", async () => {
    const now = { value: 0 }
    const budget = new TokenBudget({ capacity: 1000, refillPerMinute: 60_000, now: () => now.value })
    const scheduler = new RequestScheduler({ maxSlots: 2, budget, now: () => now.value })

    const slot = await scheduler.acquire("big", { newTokens: 5000, contextTokens: 0 })
    expect(scheduler.queuedCount).toBe(0)
    expect(scheduler.activeCount).toBe(1)
    slot.release()
    scheduler.cancelAll()
  })
})

describe("RequestScheduler blocked gate counts", () => {
  test("a waiter held by the context cap is counted under context", async () => {
    const now = { value: 0 }
    const scheduler = new RequestScheduler({
      maxSlots: 8,
      contextCapacity: 1_000,
      agingMs: 60_000,
      now: () => now.value,
    })
    const held = await scheduler.acquire("a", { newTokens: 0, contextTokens: 600 })
    const waiting = scheduler.acquire("b", { newTokens: 0, contextTokens: 600 })
    expect(scheduler.blocked()).toEqual({
      slots: 0,
      context: 1,
      budget: 0,
      breaker: 0,
      draining: 0,
    })

    held.release()
    ;(await waiting).release()
    scheduler.cancelAll()
  })

  test("a waiter held by the token budget is counted under budget", async () => {
    const budget = new TokenBudget({ capacity: 1_000, refillPerMinute: 60, now: () => 0 })
    const scheduler = new RequestScheduler({
      maxSlots: 4,
      budget,
      smallShare: 0.1,
      reserveShare: 0.25,
      agingMs: 60_000,
      now: () => 0,
    })
    budget.spend(950)

    const waiting = scheduler.acquire("a", { newTokens: 100, contextTokens: 0 })
    expect(scheduler.blocked().budget).toBe(1)

    scheduler.cancelAll()
    await waiting.catch(() => {})
  })
})

describe("RequestScheduler queue gate recording", () => {
  test("records the slot gate on a request parked against a full ceiling", async () => {
    const seen: SchedulerTransition[] = []
    const scheduler = new RequestScheduler({ maxSlots: 1 }, (transitions) => seen.push(...transitions))
    const held = await scheduler.acquire("a")
    const waiting = scheduler.acquire("b")

    const queued = seen.filter((transition) => transition.kind === "queued")
    expect(queued.map((transition) => transition.sessionID)).toEqual(["b"])
    expect(queued[0].gate).toBe("slots")
    for (const transition of queued) expect(transition.gate).toBeDefined()

    held.release()
    ;(await waiting).release()
    scheduler.cancelAll()
  })

  test("records the budget gate on a request parked against an exhausted bucket", async () => {
    const budget = new TokenBudget({ capacity: 1_000, refillPerMinute: 60, now: () => 0 })
    const seen: SchedulerTransition[] = []
    const scheduler = new RequestScheduler(
      { maxSlots: 4, budget, smallShare: 0.1, reserveShare: 0.25, agingMs: 60_000, now: () => 0 },
      (transitions) => seen.push(...transitions),
    )
    budget.spend(950)

    const waiting = scheduler.acquire("b", { newTokens: 100, contextTokens: 0 })

    const queued = seen.filter((transition) => transition.kind === "queued")
    expect(queued.map((transition) => transition.sessionID)).toEqual(["b"])
    expect(queued[0].gate).toBe("budget")
    for (const transition of queued) expect(transition.gate).toBeDefined()

    scheduler.cancelAll()
    await waiting.catch(() => {})
  })

  test("does not record a queued transition for a request admitted at once behind a waiter", async () => {
    const seen: SchedulerTransition[] = []
    const scheduler = new RequestScheduler(
      { maxSlots: 3, contextCapacity: 1_000 },
      (transitions) => seen.push(...transitions),
    )
    const big = await scheduler.acquire("a", { newTokens: 0, contextTokens: 900 })
    const bigTwo = scheduler.acquire("b", { newTokens: 0, contextTokens: 900 })
    const small = await scheduler.acquire("c", { newTokens: 0, contextTokens: 50 })

    const queued = seen.filter((transition) => transition.kind === "queued")
    expect(queued.map((transition) => transition.sessionID)).toEqual(["b"])
    expect(queued[0].gate).toBe("context")
    for (const transition of queued) expect(transition.gate).toBeDefined()

    small.release()
    big.release()
    ;(await bigTwo).release()
    scheduler.cancelAll()
  })
})

describe("RequestScheduler auxiliary lane", () => {
  const cost = { newTokens: 0, contextTokens: 0 }

  test("admits a waiting auxiliary request ahead of a waiting primary", async () => {
    const scheduler = new RequestScheduler({ maxSlots: 2 })
    const first = await scheduler.acquire("first", cost)
    const second = await scheduler.acquire("second", cost)

    const order: string[] = []
    const primary = scheduler.acquire("primary", cost).then((slot) => {
      order.push("primary")
      return slot
    })
    const auxiliary = scheduler
      .acquire("auxiliary", cost, undefined, "auxiliary")
      .then((slot) => {
        order.push("auxiliary")
        return slot
      })
    await Promise.resolve()
    expect(order).toEqual([])
    expect(scheduler.queuedCount).toBe(2)

    // One slot frees and the auxiliary waiter takes it, even though the primary
    // joined the queue first.
    first.release()
    const auxiliarySlot = await auxiliary
    expect(order).toEqual(["auxiliary"])
    expect(scheduler.activeCount).toBe(2)

    // The primary follows only when another slot frees.
    second.release()
    const primarySlot = await primary
    expect(order).toEqual(["auxiliary", "primary"])
    auxiliarySlot.release()
    primarySlot.release()
    scheduler.cancelAll()
  })

  test("the total in flight never exceeds the maximum while the lanes interleave", async () => {
    const scheduler = new RequestScheduler({ maxSlots: 2 })
    const first = await scheduler.acquire("p0", cost)
    const second = await scheduler.acquire("p1", cost)

    // A burst arrives while every slot is held: two auxiliary and two primary.
    const auxiliaryZero = scheduler.acquire("aux0", cost, undefined, "auxiliary")
    const primaryTwo = scheduler.acquire("p2", cost)
    const auxiliaryOne = scheduler.acquire("aux1", cost, undefined, "auxiliary")
    const primaryThree = scheduler.acquire("p3", cost)
    expect(scheduler.activeCount).toBe(2)
    expect(scheduler.queuedCount).toBe(4)

    first.release()
    const auxZeroSlot = await auxiliaryZero
    expect(scheduler.activeCount).toBe(2)

    second.release()
    const auxOneSlot = await auxiliaryOne
    expect(scheduler.activeCount).toBe(2)

    auxZeroSlot.release()
    const primaryTwoSlot = await primaryTwo
    expect(scheduler.activeCount).toBe(2)

    auxOneSlot.release()
    const primaryThreeSlot = await primaryThree
    expect(scheduler.activeCount).toBe(2)
    expect(scheduler.queuedCount).toBe(0)

    primaryTwoSlot.release()
    primaryThreeSlot.release()
    expect(scheduler.activeCount).toBe(0)
    scheduler.cancelAll()
  })

  test("no permanent reservation: primary admissions reach the maximum after an auxiliary completes", async () => {
    const scheduler = new RequestScheduler({ maxSlots: 2 })
    const auxiliary = await scheduler.acquire("aux", cost, undefined, "auxiliary")
    const first = await scheduler.acquire("first", cost)
    expect(scheduler.activeCount).toBe(2)

    let secondAdmitted = false
    const second = scheduler.acquire("second", cost).then((slot) => {
      secondAdmitted = true
      return slot
    })
    await Promise.resolve()
    expect(secondAdmitted).toBe(false)

    // The auxiliary request finishing frees its slot for a primary, so the
    // configured maximum is reachable by primaries alone.
    auxiliary.release()
    const secondSlot = await second
    expect(secondAdmitted).toBe(true)
    expect(scheduler.activeCount).toBe(2)

    first.release()
    secondSlot.release()
    scheduler.cancelAll()
  })

  test("an auxiliary request is exempt from the context cap and leaves contextInFlight unchanged", async () => {
    const scheduler = new RequestScheduler({ maxSlots: 3, contextCapacity: 100 })
    const primary = await scheduler.acquire("primary", { newTokens: 0, contextTokens: 100 })
    expect(scheduler.status().contextInFlight).toBe(100)

    // The context cap is full, so the second primary waits even though a slot
    // is free.
    let secondAdmitted = false
    const second = scheduler.acquire("second", { newTokens: 0, contextTokens: 100 }).then((slot) => {
      secondAdmitted = true
      return slot
    })
    await Promise.resolve()
    expect(secondAdmitted).toBe(false)

    // The auxiliary request takes the free slot without taking context room.
    const auxiliary = await scheduler.acquire(
      "aux",
      { newTokens: 0, contextTokens: 100 },
      undefined,
      "auxiliary",
    )
    expect(scheduler.activeCount).toBe(2)
    expect(scheduler.status().contextInFlight).toBe(100)
    expect(secondAdmitted).toBe(false)
    expect(scheduler.queuedCount).toBe(1)

    auxiliary.release()
    primary.release()
    const secondSlot = await second
    expect(secondAdmitted).toBe(true)
    secondSlot.release()
    scheduler.cancelAll()
  })

  test("the shipped auxiliary lease default exceeds the client header timeout", () => {
    const scheduler = new RequestScheduler({ maxSlots: 1 })
    expect(scheduler.auxiliaryLeaseMs).toBe(330_000)
    expect(scheduler.auxiliaryLeaseMs).toBeGreaterThan(300_000)
    scheduler.cancelAll()
  })
})

describe("RequestScheduler runtime edges", () => {
  // Real clock: the defect is a cooldown timer that `open` never armed, and a
  // frozen clock cannot show a missing wake-up.
  test("a wait-mode queue wakes at the cooldown remainder, not the recheck", async () => {
    const scheduler = new RequestScheduler({
      maxSlots: 2,
      breaker: { threshold: 1, cooldownMs: 300, mode: "wait" },
    })
    // Open the circuit, then let the cooldown pass so a probe may run.
    scheduler.recordStall()
    await new Promise((resolve) => setTimeout(resolve, 350))

    // The probe takes one slot and stays in flight past the next cooldown, so a
    // slot stays free and only the breaker gate can hold the waiter.
    const probe = await scheduler.acquire("probe", { newTokens: 0, contextTokens: 0 })
    const waiting = scheduler.acquire("waiter", { newTokens: 0, contextTokens: 0 })
    expect(await settled(waiting)).toBe(false)
    expect(scheduler.blocked().breaker).toBe(1)

    // The probe's own stall re-opens the circuit while it keeps its slot.
    scheduler.recordStall()
    expect(scheduler.status().breaker).toBe("open")

    // Admitted at the 300 ms cooldown remainder, well inside the 2 s recheck the
    // unarmed timer would have left it waiting for.
    expect(await settlesWithin(waiting, 1_200)).toBe(true)
    ;(await waiting).release()
    probe.release()
    scheduler.cancelAll()
  })

  test("agingMs 0 keeps the context cap strict however long a waiter waits", async () => {
    const now = { value: 0 }
    const scheduler = new RequestScheduler({
      maxSlots: 4,
      contextCapacity: 1_000,
      agingMs: 0,
      now: () => now.value,
    })
    const big = await scheduler.acquire("big", { newTokens: 0, contextTokens: 900 })
    const small = scheduler.acquire("small", { newTokens: 0, contextTokens: 200 })
    expect(await settled(small)).toBe(false)

    // Far past any aging window the default would grant: no aging means no
    // escape from the cap, so the small request still waits.
    now.value = 3_600_000
    scheduler.reconfigure({})
    expect(await settled(small)).toBe(false)
    expect(scheduler.blocked().context).toBe(1)

    scheduler.cancelSession("small")
    await expect(small).rejects.toThrow("session ended")
    big.release()
    scheduler.cancelAll()
  })

  test("agingMs 0 lifts the reserve only when the bucket refills", async () => {
    // Ten tokens per millisecond.
    const budget = new TokenBudget({ capacity: 1000, refillPerMinute: 600_000 })
    const scheduler = new RequestScheduler({
      maxSlots: 4,
      budget,
      reserveShare: 0.25,
      smallShare: 0.1,
      agingMs: 0,
    })
    budget.spend(900)

    // A large waiter makes the reserve apply to the small request behind it. The
    // large request needs 800 tokens, so it stays queued while the reserve lifts.
    const large = scheduler.acquire("large", { newTokens: 900, contextTokens: 0 })
    const small = scheduler.acquire("small", { newTokens: 50, contextTokens: 0 })
    // A disabled aging window must not read as "already aged": today's zero
    // setting returns 0 from `reserveDelay` and admits the small request at once.
    expect(await settled(small)).toBe(false)

    // The reserve lifts on the refill alone: 50 tokens plus the 250 held back.
    expect(await settlesWithin(small, 1_000)).toBe(true)
    ;(await small).release()

    scheduler.cancelSession("large")
    await expect(large).rejects.toThrow("session ended")
    scheduler.cancelAll()
  })

  test("a ceiling below the capacity clamps the constructed cap", () => {
    const scheduler = new RequestScheduler({
      maxSlots: 2,
      contextCapacity: 500_000,
      contextCeiling: 400_000,
    })
    expect(scheduler.status().contextCapacity).toBe(400_000)
    scheduler.cancelAll()
  })

  test("a straggler stall during the cooldown leaves the stall count unchanged", () => {
    const now = { value: 0 }
    const scheduler = new RequestScheduler({
      maxSlots: 2,
      breaker: { threshold: 1, cooldownMs: 10_000, mode: "wait" },
      now: () => now.value,
    })
    scheduler.recordStall()
    expect(scheduler.status().stalls).toBe(1)

    // The suppressed stall is a straggler admitted before the circuit opened, so
    // it must not raise the consecutive-stall counter the status reports.
    now.value = 5_000
    scheduler.recordStall()
    expect(scheduler.status().stalls).toBe(1)
    scheduler.cancelAll()
  })
})
