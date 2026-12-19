import { describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { configSnapshot, saveConfig } from "../src/index.js"
import {
  adoptStore,
  applyConfig,
  clearGlobalStore,
  createStore,
  fingerprintOf,
  globalStore,
  publish,
  releaseStore,
  setSubagentProbe,
  snapshotOf,
  STORE_KEY,
  subscribeStore,
  summaryOf,
  TransitionBuffer,
  TRANSITION_LIMIT,
} from "../src/store.js"
import type { TransitionRecord } from "../src/rpc.js"
import { providerRow } from "../src/status.js"

function transition(index: number): TransitionRecord {
  return {
    timestamp: 1_700_000_000_000 + index,
    providerID: "acme",
    kind: "acquired",
    sessionID: `session-${index}`,
    active: 1,
    queued: 0,
  }
}

describe("createStore", () => {
  test("builds one limiter per configured provider", async () => {
    const store = createStore(
      new Map([
        ["acme", 2],
        ["other", 1],
      ]),
    )

    expect([...store.providers.keys()]).toEqual(["acme", "other"])
    expect(snapshotOf(store).providers.map((provider) => provider.max)).toEqual([2, 1])

    const slot = await store.providers.get("acme")?.scheduler.acquire("session-a")
    expect(snapshotOf(store).providers[0]).toMatchObject({ providerID: "acme", active: 1, max: 2 })
    slot?.release()
    expect(snapshotOf(store).providers[0]).toMatchObject({ active: 0 })
  })

  test("the status snapshot clamps utilization at 1 when the maximum drops below the active count", async () => {
    const store = createStore(new Map([["acme", 4]]))
    const scheduler = store.providers.get("acme")!.scheduler

    const first = await scheduler.acquire("session-a")
    const second = await scheduler.acquire("session-b")
    scheduler.setMax(1)

    const status = snapshotOf(store).providers[0]
    expect(status.utilization).toBe(1)
    expect(status.demand).toBeGreaterThan(1)

    first.release()
    second.release()
  })

  test("each factory call builds an isolated store", async () => {
    const first = createStore(new Map([["acme", 1]]))
    const second = createStore(new Map([["acme", 1]]))

    const slot = await first.providers.get("acme")?.scheduler.acquire("session-a")
    expect(snapshotOf(first).providers[0]).toMatchObject({ active: 1 })
    expect(snapshotOf(second).providers[0]).toMatchObject({ active: 0 })
    slot?.release()
  })

  test("a limiter transition publishes to every subscriber", async () => {
    const store = createStore(new Map([["acme", 1]]))
    let first = 0
    let second = 0
    const unsubscribeFirst = subscribeStore(store, () => {
      first += 1
    })
    subscribeStore(store, () => {
      second += 1
    })

    const slot = await store.providers.get("acme")?.scheduler.acquire("session-a")
    expect({ first, second }).toEqual({ first: 1, second: 1 })

    unsubscribeFirst()
    slot?.release()
    expect({ first, second }).toEqual({ first: 1, second: 2 })
  })

  test("a throwing subscriber does not stop the others", () => {
    const store = createStore(new Map([["acme", 1]]))
    let reached = 0
    subscribeStore(store, () => {
      throw new Error("emitter failed")
    })
    subscribeStore(store, () => {
      reached += 1
    })

    expect(() => publish(store)).not.toThrow()
    expect(reached).toBe(1)
  })

  test("fingerprints a provider set order-independently", () => {
    expect(fingerprintOf(new Map([
      ["other", 2],
      ["acme", 1],
    ]))).toBe("acme=1,other=2")
    expect(fingerprintOf(new Map())).toBe("")
  })

  test("the status snapshot carries the transitions the limiter recorded", async () => {
    const store = createStore(new Map([["acme", 1]]))

    const slot = await store.providers.get("acme")?.scheduler.acquire("session-a")
    const queued = store.providers.get("acme")?.scheduler.acquire("session-b")
    slot?.release()
    await queued

    expect(snapshotOf(store).transitions).toEqual([
      { timestamp: expect.any(Number), providerID: "acme", kind: "acquired", sessionID: "session-a", active: 1, queued: 0 },
      {
        timestamp: expect.any(Number),
        providerID: "acme",
        kind: "queued",
        sessionID: "session-b",
        active: 1,
        queued: 1,
        reason: "slots",
      },
      { timestamp: expect.any(Number), providerID: "acme", kind: "released", sessionID: "session-a", active: 0, queued: 1 },
      { timestamp: expect.any(Number), providerID: "acme", kind: "acquired", sessionID: "session-b", active: 1, queued: 0 },
    ])
  })
})

describe("TransitionBuffer", () => {
  test("retains TRANSITION_LIMIT entries and drops the oldest when one more is appended", () => {
    expect(TRANSITION_LIMIT).toBe(100)
    const buffer = new TransitionBuffer()
    for (let index = 0; index < TRANSITION_LIMIT; index += 1) buffer.append(transition(index))

    expect(buffer.recent()).toHaveLength(TRANSITION_LIMIT)
    expect(buffer.recent()[0].sessionID).toBe("session-0")

    buffer.append(transition(TRANSITION_LIMIT))

    const retained = buffer.recent()
    expect(retained).toHaveLength(TRANSITION_LIMIT)
    expect(retained[0].sessionID).toBe("session-1")
    expect(retained[retained.length - 1].sessionID).toBe(`session-${TRANSITION_LIMIT}`)
    expect(retained.map((entry) => entry.sessionID)).not.toContain("session-0")
  })

  test("returns a copy, so a caller cannot mutate the retained history", () => {
    const buffer = new TransitionBuffer()
    buffer.append(transition(0))

    const first = buffer.recent()
    first.pop()

    expect(buffer.recent()).toHaveLength(1)
  })
})


describe("reload grace", () => {
  test("a reload within the grace adopts the store and serves its waiters", async () => {
    const limits = new Map([["acme", 1]])
    const store = adoptStore(limits)
    const scheduler = store.providers.get("acme")!.scheduler

    const held = await scheduler.acquire("a")
    let admitted = false
    const waiting = scheduler.acquire("b").then((slot) => {
      admitted = true
      return slot
    })
    await Promise.resolve()
    expect(admitted).toBe(false)

    // The old instance disposes; a reload arrives before the grace expires.
    releaseStore(store, 100)
    const reloaded = adoptStore(limits)
    expect(reloaded).toBe(store)
    expect(globalStore()).toBe(store)

    held.release()
    const slot = await waiting
    expect(admitted).toBe(true)
    slot.release()

    releaseStore(reloaded, 0)
    expect(globalStore()).toBeUndefined()
  })

  test("without a reload the grace expires and cancels the waiters", async () => {
    const store = adoptStore(new Map([["acme", 1]]))
    const scheduler = store.providers.get("acme")!.scheduler

    const held = await scheduler.acquire("a")
    let error: Error | undefined
    const waiting = scheduler.acquire("b").catch((err) => {
      error = err
    })
    await Promise.resolve()

    releaseStore(store, 10)
    await new Promise((resolve) => setTimeout(resolve, 40))

    expect(error?.message).toContain("the queue plugin was unloaded")
    expect(globalStore()).toBeUndefined()
    held.release()
    await waiting
  })

  test("a disposing instance stops admitting until the reload adopts it", async () => {
    const limits = new Map([["acme", 1]])
    const store = adoptStore(limits)
    const scheduler = store.providers.get("acme")!.scheduler

    const held = await scheduler.acquire("a")
    let admitted = false
    const waiting = scheduler.acquire("b").then((slot) => {
      admitted = true
      return slot
    })
    await Promise.resolve()

    scheduler.beginDrain()
    held.release()
    await Promise.resolve()
    expect(admitted).toBe(false)

    const reloaded = adoptStore(limits)
    const slot = await waiting
    expect(admitted).toBe(true)
    slot.release()
    releaseStore(reloaded, 0)
    clearGlobalStore()
  })
})

describe("adopting an older store", () => {
  test("a store whose scheduler lacks a newer method still adopts", () => {
    const limits = new Map([["acme", 1]])
    const store = adoptStore(limits)
    // Simulate a store created by a build that predates `endDrain`.
    const scheduler = store.providers.get("acme")!.scheduler as unknown as Record<string, unknown>
    scheduler.endDrain = undefined

    expect(() => adoptStore(limits)).not.toThrow()
    expect(globalStore()).toBe(store)

    clearGlobalStore()
  })
})

describe("live subagent config", () => {
  test("clearing the subagent setting turns the gate off", () => {
    const store = createStore(new Map([["acme", 1]]), new Map(), undefined, { max: 2 })
    expect(store.subagents).toBeDefined()

    applyConfig(store, {
      providers: new Map([["acme", 1]]),
      tokens: new Map(),
      subagents: undefined,
      adaptive: false,
    })

    expect(store.subagents).toBeUndefined()
  })

  test("a permit bound before adoptStore is kept and liveSessionIDs names the adopted child", async () => {
    const limits = new Map([["acme", 1]])
    const store = adoptStore(limits, new Map(), undefined, { max: 2 })
    const permit = await store.subagents!.acquire("parent")
    permit.bind("ses_child")

    const adopted = adoptStore(limits, new Map(), undefined, { max: 2 })

    expect(adopted).toBe(store)
    expect(adopted.subagents?.status().live).toBe(1)
    expect(adopted.subagents?.status().liveSessionIDs).toEqual(["ses_child"])
    expect(adopted.subagents?.liveCount).toBe(1)

    permit.release()
    clearGlobalStore()
  })

  test("a gate created by applyConfig reconciles through the store probe and drops a stale key", async () => {
    const store = createStore(new Map([["acme", 1]]))
    let listCalls = 0
    setSubagentProbe(store, {
      get: async ({ sessionID }) =>
        sessionID === "parent"
          ? { id: "parent", location: { directory: "/work/parent" }, time: { busy: 1, idle: 2 } }
          : { id: sessionID, parentID: "parent", time: { busy: 1, idle: 2 } },
      list: async () => {
        listCalls += 1
        return {
          data: [{ id: "ses_stale", parentID: "parent", time: { busy: 1, idle: 2 } }],
          cursor: { next: null },
        }
      },
    })

    applyConfig(store, {
      providers: new Map([["acme", 1]]),
      tokens: new Map(),
      subagents: { max: 2 },
      adaptive: false,
    })
    const gate = store.subagents!
    gate.setReconcileIntervalMs(20)
    const permit = await gate.acquire("parent")
    permit.bind("ses_stale")
    expect(gate.status().live).toBe(1)

    const started = Date.now()
    while (gate.liveCount !== 0) {
      if (Date.now() - started > 1_000) throw new Error("stale key was not dropped")
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    expect(listCalls).toBeGreaterThan(0)
    expect(gate.status().liveSessionIDs).toEqual([])
  })

  test("a save that clears the setting rejects a launch waiting on the dropped gate", async () => {
    const store = createStore(new Map([["acme", 1]]), new Map(), undefined, { max: 1 })
    const gate = store.subagents!
    const held = await gate.acquire("parent")
    held.bind("ses_a")

    let error: Error | undefined
    const waiting = gate.acquire("parent").catch((err: Error) => {
      error = err
    })
    expect(gate.queuedCount).toBe(1)

    applyConfig(store, {
      providers: new Map([["acme", 1]]),
      tokens: new Map(),
      subagents: undefined,
      adaptive: false,
    })

    await waiting
    expect(error?.message).toContain("the fan-out gate was turned off")
    expect(store.subagents).toBeUndefined()
  })
})

describe("adopting process-wide settings on a genuine reload", () => {
  test("a reload applies a flipped adaptive flag and a changed hostAware", () => {
    const limits = new Map([["acme", 1]])
    const store = adoptStore(limits, new Map(), undefined, { max: 2, hostAware: false }, false)
    expect(store.adaptive).toBe(false)
    expect(store.subagents?.hostAware).toBe(false)

    releaseStore(store, 100)
    const reloaded = adoptStore(limits, new Map(), undefined, { max: 2, hostAware: true }, true)

    expect(reloaded).toBe(store)
    expect(reloaded.adaptive).toBe(true)
    expect(reloaded.subagents?.hostAware).toBe(true)
    expect(reloaded.subagents?.status().max).toBe(2)
    releaseStore(reloaded, 0)
  })

  test("a reload whose configuration carries no subagents section clears the gate", () => {
    const limits = new Map([["acme", 1]])
    const store = adoptStore(limits, new Map(), undefined, { max: 2, hostAware: true })
    expect(store.subagents).toBeDefined()

    releaseStore(store, 100)
    const reloaded = adoptStore(limits)

    expect(reloaded.subagents).toBeUndefined()
    releaseStore(reloaded, 0)
  })

  test("a reload that drops the section rejects a launch waiting on the dropped gate", async () => {
    const limits = new Map([["acme", 1]])
    const store = adoptStore(limits, new Map(), undefined, { max: 1 })
    const gate = store.subagents!
    const held = await gate.acquire("parent")
    held.bind("ses_a")

    let error: Error | undefined
    const waiting = gate.acquire("parent").catch((err: Error) => {
      error = err
    })
    expect(gate.queuedCount).toBe(1)

    releaseStore(store, 100)
    const reloaded = adoptStore(limits)

    await waiting
    expect(error?.message).toContain("the fan-out gate was turned off")
    expect(reloaded).toBe(store)
    expect(reloaded.subagents).toBeUndefined()
    releaseStore(reloaded, 0)
  })

  test("a second live location leaves the gate, its hostAware, and adaptive in place", () => {
    const limits = new Map([["acme", 1]])
    const store = adoptStore(limits, new Map(), undefined, { max: 2, hostAware: true }, true)

    const second = adoptStore(limits, new Map(), undefined, undefined, false)

    expect(second).toBe(store)
    expect(second.subagents).toBe(store.subagents)
    expect(second.subagents?.hostAware).toBe(true)
    expect(second.adaptive).toBe(true)
    clearGlobalStore()
  })
})

describe("budget fill across a config edit", () => {
  test("changing the budget keeps what is left in it", async () => {
    const store = createStore(
      new Map([["acme", 1]]),
      new Map([["acme", { capacity: 1_000, refillPerMinute: 1 }]]),
    )
    const scheduler = store.providers.get("acme")!.scheduler
    const slot = await scheduler.acquire("a", { newTokens: 400, contextTokens: 0 })
    expect(scheduler.budgetSnapshot?.available).toBe(600)

    applyConfig(store, {
      providers: new Map([["acme", 1]]),
      tokens: new Map([["acme", { capacity: 2_000, refillPerMinute: 1 }]]),
      adaptive: false,
    })

    // The capacity grew, but the 400 already spent is not handed back.
    expect(scheduler.budgetSnapshot?.capacity).toBe(2_000)
    expect(scheduler.budgetSnapshot?.available).toBe(600)
    slot.release()
  })

  test("adding a budget starts it full", () => {
    const store = createStore(new Map([["acme", 1]]))

    applyConfig(store, {
      providers: new Map([["acme", 1]]),
      tokens: new Map([["acme", { capacity: 1_000, refillPerMinute: 1 }]]),
      adaptive: false,
    })

    expect(store.providers.get("acme")!.scheduler.budgetSnapshot?.available).toBe(1_000)
  })
})

describe("a provider-set change with in-place edits", () => {
  test("applies every in-place edit, writes the new set, and reports the restart", () => {
    const dir = mkdtempSync(join(tmpdir(), "rcq-store-"))
    const filePath = join(dir, "request-concurrency-queue.json")
    try {
      const store = createStore(
        new Map([
          ["acme", 8],
          ["other", 2],
        ]),
        new Map(),
        { contextCapacity: 1_000, contextCeiling: 2_000 },
        { max: 2 },
        false,
      )

      const result = saveConfig(
        store,
        {
          providers: { acme: 4, other: 3, third: 1 },
          providerSetEditable: true,
          tokens: { acme: { capacity: 400_000, refillPerMinute: 200_000, safetyFactor: 1.2 } },
          scheduler: {
            contextCapacity: 5_000,
            contextCeiling: 5_000,
            reserveShare: 0.25,
            smallShare: 0.1,
            agingMs: 30_000,
            queueDeadlineMs: 0,
            relayQueueDeadlineMs: 0,
            auxiliaryLeaseMs: 330_000,
            breaker: { threshold: 2, cooldownMs: 60_000, mode: "fail" },
          },
          subagents: { max: 5, hostAware: true },
          adaptive: true,
        },
        filePath,
      )

      expect(result.ok).toBe(true)
      expect(result.restartRequired).toBe(true)

      const acme = store.providers.get("acme")!.scheduler
      expect(acme.maxConcurrency).toBe(4)
      expect(acme.status().contextCapacity).toBe(5_000)
      expect(acme.budgetSnapshot?.capacity).toBe(400_000)
      expect(store.subagents?.status().max).toBe(5)
      expect(store.adaptive).toBe(true)
      // The added provider is deferred to the restart, not half-applied.
      expect(store.providers.has("third")).toBe(false)

      const written = JSON.parse(readFileSync(filePath, "utf8"))
      expect(written.providers).toEqual({ acme: 4, other: 3, third: 1 })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("a deferred provider stays out of the fingerprint while shared maximums enter it", () => {
    const store = createStore(
      new Map([
        ["acme", 8],
        ["other", 2],
      ]),
    )

    const result = applyConfig(store, {
      providers: new Map([
        ["acme", 4],
        ["other", 2],
        ["third", 1],
      ]),
      tokens: new Map(),
      adaptive: false,
    })

    expect(result.restartRequired).toBe(true)
    expect(store.providers.has("third")).toBe(false)
    // A later reload compares its configured set against the applied values, so
    // the mismatch the deferred provider causes is still visible.
    expect(store.fingerprint).toBe("acme=4,other=2")
    expect(fingerprintOf(new Map([["acme", 4], ["other", 2], ["third", 1]]))).not.toBe(store.fingerprint)
  })
})

describe("a saved provider maximum is the new ceiling", () => {
  function adaptiveStore(max: number) {
    return createStore(new Map([["acme", max]]), new Map(), undefined, undefined, true)
  }

  function save(store: ReturnType<typeof createStore>, providers: Record<string, number>, adaptive: boolean) {
    return applyConfig(store, {
      providers: new Map(Object.entries(providers)),
      tokens: new Map(),
      adaptive,
    })
  }

  test("lowering 8 → 4 writes the ceiling, the scheduler, the snapshot, and the fingerprint", () => {
    const store = createStore(new Map([["acme", 8]]), new Map(), undefined, undefined, false)

    const result = save(store, { acme: 4 }, false)

    const limit = store.providers.get("acme")!
    expect(result.restartRequired).toBe(false)
    expect(limit.maxConcurrency).toBe(4)
    expect(limit.scheduler.maxConcurrency).toBe(4)
    expect(snapshotOf(store).providers[0].ceiling).toBe(4)
    expect(snapshotOf(store).providers[0].max).toBe(4)
    expect(store.fingerprint).toBe("acme=4")
  })

  test("a raise with adaptive off applies at once", () => {
    const store = createStore(new Map([["acme", 2]]), new Map(), undefined, undefined, false)

    save(store, { acme: 8 }, false)

    expect(store.providers.get("acme")!.scheduler.maxConcurrency).toBe(8)
    expect(snapshotOf(store).providers[0]).toMatchObject({ max: 8, ceiling: 8 })
  })

  test("a save keeps an adaptive-lowered width while raising the ceiling", () => {
    const store = adaptiveStore(8)
    const limit = store.providers.get("acme")!
    // Adaptive control halved the width to 4 under the ceiling of 8.
    limit.scheduler.setMax(4)

    save(store, { acme: 12 }, true)

    expect(limit.scheduler.maxConcurrency).toBe(4)
    expect(snapshotOf(store).providers[0]).toMatchObject({ max: 4, ceiling: 12 })
    expect(store.fingerprint).toBe("acme=12")
  })

  test("a save that turns adaptive off restores the configured ceiling", () => {
    const store = adaptiveStore(8)
    const limit = store.providers.get("acme")!
    limit.scheduler.setMax(4)

    save(store, { acme: 8 }, false)

    expect(limit.scheduler.maxConcurrency).toBe(8)
    expect(snapshotOf(store).providers[0]).toMatchObject({ max: 8, ceiling: 8 })
  })

  test("an ordinary raise with the width at its ceiling applies at once", () => {
    const store = adaptiveStore(8)

    save(store, { acme: 12 }, true)

    expect(store.providers.get("acme")!.scheduler.maxConcurrency).toBe(12)
    expect(snapshotOf(store).providers[0]).toMatchObject({ max: 12, ceiling: 12 })
  })

  test("a lowering cannot leave the width above the new ceiling", () => {
    const store = adaptiveStore(8)
    const limit = store.providers.get("acme")!
    limit.scheduler.setMax(4)

    save(store, { acme: 2 }, true)

    expect(limit.scheduler.maxConcurrency).toBe(2)
    expect(snapshotOf(store).providers[0]).toMatchObject({ max: 2, ceiling: 2 })
  })
})

describe("summaryOf", () => {
  test("publishes integer token fields for a fractional capacity and pause", () => {
    const store = createStore(
      new Map([["acme", 1]]),
      new Map([["acme", { capacity: 400_000.75, refillPerMinute: 600_000 }]]),
    )
    // A fractional `Retry-After` produces a fractional pause instant.
    store.providers.get("acme")!.scheduler.pauseBudget(1.2345)

    const provider = summaryOf(store).providers[0]
    expect(provider.tokensCapacity).toBe(400_000)
    expect(Number.isInteger(provider.tokensCapacity)).toBe(true)
    expect(Number.isInteger(provider.tokensPausedUntil)).toBe(true)
    expect(provider.tokensPausedUntil).toBeGreaterThan(0)
  })

  test("reports a sub-1 capacity as the smallest budget and renders a token label", () => {
    const store = createStore(
      new Map([["acme", 2]]),
      new Map([["acme", { capacity: 0.5, refillPerMinute: 1.5, safetyFactor: 1 }]]),
    )

    const provider = summaryOf(store).providers[0]
    // Zero is the sentinel every consumer reads as "no token budget configured",
    // so a configured sub-1 budget reports the smallest reportable count instead.
    expect(provider.tokensCapacity).toBe(1)
    expect(Number.isInteger(provider.tokensCapacity)).toBe(true)
    expect(providerRow(provider).tokensLabel).toBe("0 / 1")
  })

  test("equals the full snapshot minus the feed and session details", async () => {
    const store = createStore(new Map([["acme", 2]]), new Map(), undefined, { max: 4, hostAware: false })
    const slot = await store.providers.get("acme")!.scheduler.acquire("ses_a")
    const permit = await store.subagents!.acquire("parent")
    permit.bind("ses_a")

    const summary = summaryOf(store)
    const full = snapshotOf(store)

    expect(summary.providers).toEqual(full.providers)
    expect(summary.subagents).toEqual(full.subagents)
    expect(summary.providers[0].sessions).toBe(1)
    expect(summary.subagents?.active).toBe(1)
    expect(summary.subagents?.live).toBe(1)
    expect(summary.subagents?.permits).toBe(1)
    expect(summary.subagents?.liveSessionIDs).toEqual(["ses_a"])
    expect(summary).not.toHaveProperty("transitions")
    expect(full).not.toHaveProperty("sessionDetails")

    permit.release()
    slot.release()
  })

  test("does not copy the retained transition buffer", () => {
    const store = createStore(new Map([["acme", 1]]))
    const original = store.transitions.recent.bind(store.transitions)
    let calls = 0
    store.transitions.recent = () => {
      calls += 1
      return original()
    }

    summaryOf(store)

    expect(calls).toBe(0)
    store.transitions.recent = original
  })
})

describe("reload and dispose lifecycle", () => {
  test("a store registered under the previous key version is not adopted", () => {
    const previousKey = Symbol.for("opencode.request-concurrency-queue.store.v13")
    const earlier = createStore(new Map([["acme", 1]]))
    ;(globalThis as Record<symbol, unknown>)[previousKey] = earlier
    try {
      const store = adoptStore(new Map([["acme", 1]]))

      expect(store).not.toBe(earlier)
      expect(globalStore()).toBe(store)
      expect((globalThis as Record<symbol, unknown>)[STORE_KEY]).toBe(store)
      // The earlier build's store stays in its own slot for its own release path.
      expect((globalThis as Record<symbol, unknown>)[previousKey]).toBe(earlier)
    } finally {
      delete (globalThis as Record<symbol, unknown>)[previousKey]
      clearGlobalStore()
    }
  })

  test("an incompatible store whose endDrain throws is replaced and its waiter is rejected", async () => {
    const limits = new Map([["acme", 1]])
    const store = adoptStore(limits)
    const scheduler = store.providers.get("acme")!.scheduler

    await scheduler.acquire("held")
    let rejection: Error | undefined
    const waiting = scheduler.acquire("waiting").catch((error: Error) => {
      rejection = error
    })
    await Promise.resolve()

    // A build that predates the adoption contract: its `endDrain` throws.
    ;(scheduler as unknown as Record<string, unknown>).endDrain = () => {
      throw new Error("incompatible scheduler")
    }

    // The last instance releases the store, then a reload arrives in the grace.
    releaseStore(store, 100)
    const adopted = adoptStore(limits)

    expect(adopted).not.toBe(store)
    expect(globalStore()).toBe(adopted)
    // A second adoption reuses the replacement rather than creating a third.
    expect(adoptStore(limits)).toBe(adopted)
    // The discarded store's waiter was rejected, not left pending.
    await waiting
    expect(rejection?.message).toContain("the queue plugin was unloaded")

    clearGlobalStore()
  })

  test("with an instance still holding it, an endDrain throw returns the same store", () => {
    const limits = new Map([["acme", 1]])
    const held = adoptStore(limits)
    const scheduler = held.providers.get("acme")!.scheduler
    ;(scheduler as unknown as Record<string, unknown>).endDrain = () => {
      throw new Error("incompatible scheduler")
    }

    const adopted = adoptStore(limits)

    // One limiter set: the holding instance's store is the one returned, and it
    // is the one the process-wide registry hands out.
    expect(adopted).toBe(held)
    expect(globalStore()).toBe(held)

    clearGlobalStore()
  })

  test("an endDrain throw in the mid-dispose window clears every provider's drain flag", async () => {
    const limits = new Map([
      ["acme", 1],
      ["other", 1],
    ])
    const store = adoptStore(limits)
    const acme = store.providers.get("acme")!.scheduler
    const other = store.providers.get("other")!.scheduler
    acme.beginDrain()
    other.beginDrain()
    expect(acme.isDraining()).toBe(true)

    // The throw comes from `schedule()`, after `endDrain` cleared its own flag,
    // which is the real failure shape the catch isolates per provider.
    const schedule = (acme as unknown as { schedule: () => void }).schedule
    let throwsLeft = 1
    ;(acme as unknown as { schedule: () => void }).schedule = () => {
      if (throwsLeft-- > 0) throw new Error("schedule failed")
      schedule.call(acme)
    }

    const adopted = adoptStore(limits)

    expect(adopted).toBe(store)
    expect(acme.isDraining()).toBe(false)
    expect(other.isDraining()).toBe(false)
    // A request queued on each provider is admitted rather than waiting out its
    // deadline behind a drain flag the failed adoption left set.
    const acmeSlot = await acme.acquire("acme-session")
    const otherSlot = await other.acquire("other-session")
    expect(acme.activeCount).toBe(1)
    expect(other.activeCount).toBe(1)
    acmeSlot.release()
    otherSlot.release()

    clearGlobalStore()
  })
})

describe("genuine reload settings", () => {
  test("a genuine reload applies a changed budget and scheduler setting, keeping the ceiling", () => {
    const limits = new Map([["acme", 2]])
    const store = adoptStore(
      limits,
      new Map([["acme", { capacity: 1_000, refillPerMinute: 60 }]]),
      { contextCapacity: 1_000 },
    )

    releaseStore(store, 100)
    // The reload's provider set differs, but the first instance's ceiling stays.
    const reloaded = adoptStore(
      new Map([["acme", 8]]),
      new Map([["acme", { capacity: 3_000, refillPerMinute: 120 }]]),
      { contextCapacity: 4_000, contextCeiling: 4_000 },
    )

    expect(reloaded).toBe(store)
    const limit = reloaded.providers.get("acme")!
    expect(limit.maxConcurrency).toBe(2)
    expect(limit.scheduler.maxConcurrency).toBe(2)
    expect(limit.scheduler.budgetSnapshot?.capacity).toBe(3_000)

    const snapshot = configSnapshot(reloaded)
    expect(snapshot.tokens.acme.capacity).toBe(3_000)
    expect(snapshot.scheduler.contextCapacity).toBe(4_000)

    releaseStore(reloaded, 0)
  })

  test("a genuine reload adds a provider budget and a later one clears it", () => {
    const limits = new Map([["acme", 1]])
    const store = adoptStore(limits)
    expect(store.providers.get("acme")!.scheduler.budgetSnapshot).toBeUndefined()

    releaseStore(store, 100)
    const added = adoptStore(
      limits,
      new Map([["acme", { capacity: 1_000, refillPerMinute: 60 }]]),
    )
    expect(added.providers.get("acme")!.scheduler.budgetSnapshot?.capacity).toBe(1_000)

    releaseStore(added, 100)
    const cleared = adoptStore(limits)
    expect(cleared.providers.get("acme")!.scheduler.budgetSnapshot).toBeUndefined()

    releaseStore(cleared, 0)
  })

  test("a second live location keeps the first instance's values", () => {
    const limits = new Map([["acme", 1]])
    const store = adoptStore(
      limits,
      new Map([["acme", { capacity: 1_000, refillPerMinute: 60 }]]),
      { contextCapacity: 1_000 },
    )
    // A second location adopts the store and holds it: no dispose timer is set,
    // so a later adoption is not a genuine reload.
    adoptStore(limits)

    const adopted = adoptStore(
      limits,
      new Map([["acme", { capacity: 9_000, refillPerMinute: 60 }]]),
      { contextCapacity: 9_000 },
    )

    expect(adopted).toBe(store)
    expect(store.providers.get("acme")!.scheduler.budgetSnapshot?.capacity).toBe(1_000)
    expect(store.providers.get("acme")!.scheduler.status().contextCapacity).toBe(1_000)

    clearGlobalStore()
  })

  test("an adoption in the mid-dispose window applies the file's budgets, scheduler, adaptive, and hostAware", () => {
    const limits = new Map([["acme", 1]])
    const store = adoptStore(
      limits,
      new Map([["acme", { capacity: 1_000, refillPerMinute: 60 }]]),
      { contextCapacity: 1_000 },
      { max: 2, hostAware: false },
      false,
    )
    // The last instance paused admission and has not released the store yet, so
    // this is the mid-dispose window: refcount 1, every scheduler draining, no
    // dispose timer.
    for (const limit of store.providers.values()) limit.scheduler.beginDrain()

    const adopted = adoptStore(
      limits,
      new Map([["acme", { capacity: 3_000, refillPerMinute: 120 }]]),
      { contextCapacity: 4_000, contextCeiling: 4_000 },
      { max: 5, hostAware: true },
      true,
    )

    expect(adopted).toBe(store)
    expect(store.adaptive).toBe(true)
    expect(store.subagents?.hostAware).toBe(true)
    const snapshot = configSnapshot(store)
    expect(snapshot.tokens.acme.capacity).toBe(3_000)
    expect(snapshot.scheduler.contextCapacity).toBe(4_000)

    clearGlobalStore()
  })
})

describe("releaseStore documentation", () => {
  test("describes the grace path and no longer claims the registry was cleared", () => {
    const source = readFileSync(join(import.meta.dir, "..", "src", "store.ts"), "utf8")
    // The stale sentence said a `true` return meant the registry was gone, which
    // the grace path contradicts: it returns `true` while the store stays
    // registered and adoptable.
    expect(source).not.toContain("the process-wide registry was cleared")

    const at = source.indexOf("export function releaseStore")
    expect(at).toBeGreaterThan(-1)
    const docStart = source.lastIndexOf("/**", at)
    const docEnd = source.lastIndexOf("*/", at)
    expect(docStart).toBeGreaterThan(-1)
    const doc = source.slice(docStart, docEnd + 2)

    expect(doc).toContain("graceMs")
    expect(doc).toContain("grace timer")
    expect(doc).toContain("`true`")
    expect(doc).toContain("adopt")
  })
})
