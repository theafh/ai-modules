import { describe, expect, test } from "bun:test"
import type { ProviderStatus, SessionDetail, StatusSnapshot, TransitionRecord } from "../src/rpc.js"
import { statusRpc } from "../src/rpc.js"
import { configSnapshot, resolveTokenBudgets } from "../src/index.js"
import { createStore, snapshotOf } from "../src/store.js"
import { SubagentGate } from "../src/subagents.js"
import {
  blockedLabel,
  COALESCE_WINDOW_MS,
  formatTokens,
  loadColor,
  providerRows,
  subagentRow,
  subscribeStatus,
  transitionRow,
  transitionRows,
  type StatusClient,
} from "../src/status.js"

function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/**
 * Drains pending microtasks without arming a timer, so a rejected publish is
 * reported by the runner instead of being held open by a pending timer.
 */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await Promise.resolve()
}

function provider(overrides: Partial<ProviderStatus> & Pick<ProviderStatus, "providerID">): ProviderStatus {
  const active = overrides.active ?? 0
  const queued = overrides.queued ?? 0
  const max = overrides.max ?? 1
  return {
    providerID: overrides.providerID,
    active,
    queued,
    max,
    ceiling: overrides.ceiling ?? max,
    sessions: overrides.sessions ?? 0,
    activeSessionIDs: overrides.activeSessionIDs ?? [],
    utilization: overrides.utilization ?? (max === 0 ? 0 : active / max),
    demand: overrides.demand ?? (max === 0 ? 0 : (active + queued) / max),
    tokensAvailable: overrides.tokensAvailable ?? 0,
    tokensCapacity: overrides.tokensCapacity ?? 0,
    tokensPausedUntil: overrides.tokensPausedUntil ?? 0,
    blocked: overrides.blocked ?? { slots: 0, context: 0, budget: 0, breaker: 0, draining: 0 },
    breaker: overrides.breaker ?? "closed",
    breakerRetryAfterMs: overrides.breakerRetryAfterMs ?? 0,
    stalls: overrides.stalls ?? 0,
  }
}

function snapshot(...providers: ProviderStatus[]): StatusSnapshot {
  return { providers, transitions: [] }
}

/** The same snapshot with the session metadata the server resolves for it. */
function withDetails(snapshot: StatusSnapshot, details: SessionDetail[]): StatusSnapshot {
  return { ...snapshot, sessionDetails: details }
}

/** Narrows a delivered value to the successful snapshot these tests expect. */
function present(next: StatusSnapshot | null): StatusSnapshot {
  if (next === null) throw new Error("expected a status snapshot")
  return next
}

interface FakeClient {
  client: StatusClient
  fire(): Promise<void>
  handlerCount(): number
}

function fakeClient(next: () => StatusSnapshot): FakeClient {
  const handlers = new Set<() => void | Promise<void>>()
  return {
    client: {
      status: async () => next(),
      summary: async () => ({ providers: [] }),
      events: {
        on: (_name, handler) => {
          handlers.add(handler)
          return () => {
            handlers.delete(handler)
          }
        },
      },
    },
    async fire() {
      for (const handler of [...handlers]) await handler()
    },
    handlerCount: () => handlers.size,
  }
}

describe("providerRows", () => {
  test("renders absolute counts and percentage utilization and demand", () => {
    const rows = providerRows(snapshot(provider({ providerID: "acme", active: 2, queued: 1, max: 4, sessions: 2 })))

    expect(rows).toEqual([
      {
        providerID: "acme",
        active: 2,
        queued: 1,
        max: 4,
        ceiling: 4,
        sessions: 2,
        total: 3,
        slotLabel: "2/4",
        queueLabel: "+1",
        title: "2 of 4 slots in use by 2 sessions · 1 waiting",
        utilization: "50%",
        demand: "75%",
        utilizationColor: loadColor(50),
        demandColor: loadColor(75),
        tokensAvailable: 0,
        tokensCapacity: 0,
        tokensPausedUntil: 0,
        blocked: { slots: 0, context: 0, budget: 0, breaker: 0, draining: 0 },
        blockedLabel: "",
        tokensLabel: "",
        tokensColor: "",
      },
    ])
  })

  test("formats a token budget compactly and colours it by the remaining share", () => {
    const [row] = providerRows(
      snapshot(provider({ providerID: "acme", tokensAvailable: 300_000, tokensCapacity: 400_000 })),
    )

    expect(row.tokensLabel).toBe("300k / 400k")
    expect(row.tokensColor).toBe(loadColor(75))
  })

  test("colours a full bucket dark green, a half-full one yellow, and an empty one dark red", () => {
    const tokensColor = (available: number): string => {
      const [row] = providerRows(
        snapshot(provider({ providerID: "acme", tokensAvailable: available, tokensCapacity: 400_000 })),
      )
      return row.tokensColor
    }

    const full = tokensColor(400_000)
    const half = tokensColor(200_000)
    const empty = tokensColor(0)

    expect(full).toBe(loadColor(0))
    expect(half).toBe(loadColor(150))
    expect(empty).toBe(loadColor(300))
    expect(new Set([full, half, empty]).size).toBe(3)
  })

  test("colours an over-subscribed provider by the raw ratio, not the clamped field", () => {
    const [row] = providerRows(
      snapshot(provider({ providerID: "acme", active: 4, queued: 0, max: 2, utilization: 1 })),
    )

    expect(row.utilization).toBe("100%")
    expect(row.utilizationColor).toBe(loadColor(200))
  })

  test("renders no token label when the provider has no budget", () => {
    const [row] = providerRows(snapshot(provider({ providerID: "acme" })))
    expect(row.tokensLabel).toBe("")
    expect(row.tokensColor).toBe("")
  })

  test("colors the active count by utilization and the combined count by demand", () => {
    const [row] = providerRows(snapshot(provider({ providerID: "acme", active: 2, queued: 1, max: 4 })))

    expect(row.total).toBe(3)
    expect(row.utilizationColor).toBe(loadColor(50))
    expect(row.demandColor).toBe(loadColor(75))
  })

  test("names the session count, the waiting gate, and the token allowance in the bar tooltip", () => {
    const [row] = providerRows(
      snapshot(
        provider({
          providerID: "acme",
          active: 1,
          queued: 2,
          max: 8,
          sessions: 1,
          blocked: { slots: 2, context: 0, budget: 0, breaker: 0, draining: 0 },
          tokensAvailable: 500_000,
          tokensCapacity: 500_000,
        }),
      ),
    )

    expect(row.title).toBe(
      "1 of 8 slots in use by 1 session · 2 waiting on slots 2 · 500k new-context tokens",
    )
    expect(row.slotLabel).toBe("1/8")
    expect(row.queueLabel).toBe("+2")
  })

  test("drops the queue badge when nothing waits", () => {
    const [row] = providerRows(
      snapshot(provider({ providerID: "acme", active: 2, max: 4, sessions: 2 })),
    )

    expect(row.queueLabel).toBe("")
    expect(row.title).toBe("2 of 4 slots in use by 2 sessions")
  })

  test("treats a snapshot from an older server as zero sessions", () => {
    const { sessions: _omitted, ...legacy } = provider({ providerID: "acme", active: 1, max: 2 })

    const [row] = providerRows(snapshot(legacy))

    expect(row.sessions).toBe(0)
    expect(row.title).toBe("1 of 2 slots in use by 0 sessions")
  })
})

describe("transitionRows", () => {
  const record: TransitionRecord = {
    timestamp: Date.UTC(2026, 0, 1, 12, 0, 0),
    providerID: "acme",
    kind: "acquired",
    sessionID: "ses_aaaaaaaa1",
    active: 1,
    queued: 0,
  }

  test("names the session in each activity row", () => {
    const base: StatusSnapshot = { providers: [], transitions: [record] }
    const rows = transitionRows(
      withDetails(base, [
        {
          sessionID: "ses_aaaaaaaa1",
          title: "Implement http response contract",
          agent: "general",
          directory: "/Users/x/Code/web_stack/no-cms",
        },
      ]),
    )

    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      providerID: "acme",
      kind: "acquired",
      sessionID: "ses_aaaaaaaa1",
      sessionLabel: "Implement http response contract",
      agent: "general",
      project: "no-cms",
      reason: "",
      active: 1,
      queued: 0,
    })
    expect(typeof rows[0].time).toBe("string")
  })

  test("falls back to the short session ID when no detail was resolved", () => {
    const rows = transitionRows({ providers: [], transitions: [record] })

    expect(rows[0].sessionLabel).toBe("aaaaaaaa")
    expect(rows[0].agent).toBe("")
    expect(rows[0].project).toBe("")
  })

  test("labels a queued row with the gate that held it and leaves other kinds empty", () => {
    const labels: Record<string, string> = {
      slots: "slots full",
      context: "context cap",
      budget: "token budget",
      breaker: "breaker open",
      draining: "draining",
    }
    for (const [gate, label] of Object.entries(labels)) {
      const queued = transitionRow({
        timestamp: 0,
        providerID: "acme",
        kind: "queued",
        sessionID: "ses_a",
        active: 0,
        queued: 1,
        reason: gate as "slots" | "context" | "budget" | "breaker" | "draining",
      })
      expect(queued.reason).toBe(label)
    }
    expect(transitionRow(record).reason).toBe("")
  })
})

describe("loadColor", () => {
  test("anchors the eight scale points from dark green to magenta", () => {
    expect(loadColor(0)).toBe("hsl(145 60% 28%)")
    expect(loadColor(100)).toBe("hsl(120 60% 60%)")
    expect(loadColor(150)).toBe("hsl(60 85% 70%)")
    expect(loadColor(200)).toBe("hsl(32 95% 55%)")
    expect(loadColor(250)).toBe("hsl(12 90% 68%)")
    expect(loadColor(300)).toBe("hsl(0 70% 35%)")
    expect(loadColor(350)).toBe("hsl(-24 75% 42%)")
    expect(loadColor(400)).toBe("hsl(-40 70% 30%)")
  })

  test("warms continuously as the load climbs between anchors", () => {
    const hue = (percent: number): number => Number(loadColor(percent).match(/^hsl\((-?\d+)/)?.[1])

    expect(hue(0)).toBeGreaterThan(hue(50))
    expect(hue(50)).toBeGreaterThan(hue(100))
    expect(hue(100)).toBeGreaterThan(hue(125))
    expect(hue(125)).toBeGreaterThan(hue(150))
    expect(hue(150)).toBeGreaterThan(hue(175))
    expect(hue(175)).toBeGreaterThan(hue(200))
    expect(hue(200)).toBeGreaterThan(hue(225))
    expect(hue(225)).toBeGreaterThan(hue(250))
    expect(hue(250)).toBeGreaterThan(hue(275))
    expect(hue(275)).toBeGreaterThan(hue(300))
    expect(hue(300)).toBeGreaterThan(hue(325))
    expect(hue(325)).toBeGreaterThan(hue(350))
    expect(hue(350)).toBeGreaterThan(hue(375))
    expect(hue(375)).toBeGreaterThan(hue(400))
  })

  test("holds magenta past 400 and treats a negative or missing load as zero", () => {
    expect(loadColor(450)).toBe(loadColor(400))
    expect(loadColor(-10)).toBe(loadColor(0))
    expect(loadColor(Number.NaN)).toBe(loadColor(0))
  })
})

describe("subscribeStatus", () => {
  test("publishes a fresh snapshot on every changed event until unsubscribed", async () => {
    let calls = 0
    const fake = fakeClient(() => snapshot(provider({ providerID: "acme", active: ++calls, queued: 0, max: 4 })))
    const seen: number[] = []

    const unsubscribe = subscribeStatus(
      () => fake.client,
      (next) => {
        seen.push(present(next).providers[0].active)
      },
      { coalesceWindowMs: 5 },
    )

    await tick()
    expect(seen).toEqual([1])
    expect(fake.handlerCount()).toBe(1)

    await fake.fire()
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(seen).toEqual([1, 2])

    unsubscribe()
    await fake.fire()
    await tick()
    expect(seen).toEqual([1, 2])
  })

  test("moves the subscription to the new session's server on a switch", async () => {
    const first = fakeClient(() => snapshot(provider({ providerID: "first", active: 1, queued: 0, max: 4 })))
    const second = fakeClient(() => snapshot(provider({ providerID: "second", active: 2, queued: 0, max: 4 })))
    let current = first.client
    const seen: string[] = []

    const firstUnsubscribe = subscribeStatus(
      () => current,
      (next) => {
        const value = present(next)
        seen.push(`${value.providers[0].providerID}:${value.providers[0].active}`)
      },
      { coalesceWindowMs: 5 },
    )
    await tick()
    expect(seen).toEqual(["first:1"])

    firstUnsubscribe()
    current = second.client
    const secondUnsubscribe = subscribeStatus(
      () => current,
      (next) => {
        const value = present(next)
        seen.push(`${value.providers[0].providerID}:${value.providers[0].active}`)
      },
      { coalesceWindowMs: 5 },
    )
    await tick()
    expect(seen).toEqual(["first:1", "second:2"])

    await first.fire()
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(seen).toEqual(["first:1", "second:2"])

    await second.fire()
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(seen).toEqual(["first:1", "second:2", "second:2"])

    secondUnsubscribe()
  })

  test("a rejected fetch delivers null and raises no unhandled rejection", async () => {
    const client: StatusClient = {
      status: async () => {
        throw new Error("status unavailable")
      },
      summary: async () => ({ providers: [] }),
      events: {
        on: () => () => {},
      },
    }
    const seen: Array<StatusSnapshot | null> = []

    const unsubscribe = subscribeStatus(() => client, (next) => {
      seen.push(next)
    })
    await settle()
    unsubscribe()

    expect(seen).toEqual([null])
  })

  test("sends the empty body and the session directory as the call location", async () => {
    const calls: Array<{ input: unknown; options: unknown }> = []
    const client: StatusClient = {
      status: async (input, options) => {
        calls.push({ input, options })
        return snapshot(provider({ providerID: "acme" }))
      },
      summary: async () => ({ providers: [] }),
      events: {
        on: () => () => {},
      },
    }

    const unsubscribe = subscribeStatus(() => client, () => {}, { directory: "/work/project-a" })
    await tick()
    unsubscribe()

    expect(calls).toEqual([{ input: {}, options: { location: { directory: "/work/project-a" } } }])
  })

  test("re-subscribes with the new session's directory on a switch", async () => {
    const directories: string[] = []
    const makeClient = (directory: string): StatusClient => ({
      status: async (_input, options) => {
        directories.push(options?.location?.directory ?? "")
        return snapshot(provider({ providerID: directory }))
      },
      summary: async () => ({ providers: [] }),
      events: {
        on: () => () => {},
      },
    })
    const first = makeClient("/work/first")
    const second = makeClient("/work/second")

    const firstUnsubscribe = subscribeStatus(() => first, () => {}, { directory: "/work/first" })
    await tick()
    firstUnsubscribe()

    const secondUnsubscribe = subscribeStatus(() => second, () => {}, { directory: "/work/second" })
    await tick()
    secondUnsubscribe()

    expect(directories).toEqual(["/work/first", "/work/second"])
  })

  test("refetches on its interval even without a changed event", async () => {
    let calls = 0
    const client: StatusClient = {
      status: async () => snapshot(provider({ providerID: "acme", active: ++calls })),
      summary: async () => ({ providers: [] }),
      events: {
        on: () => () => {},
      },
    }
    const seen: number[] = []

    const unsubscribe = subscribeStatus(
      () => client,
      (next) => {
        if (next) seen.push(next.providers[0].active)
      },
      { refetchIntervalMs: 10 },
    )
    await new Promise((resolve) => setTimeout(resolve, 60))
    unsubscribe()

    expect(seen.length).toBeGreaterThan(1)
  })

  test("recovers from a failed fetch on the next successful refetch", async () => {
    let fail = true
    const client: StatusClient = {
      status: async () => {
        if (fail) throw new Error("status unavailable")
        return snapshot(provider({ providerID: "acme", active: 3, max: 4 }))
      },
      summary: async () => ({ providers: [] }),
      events: {
        on: () => () => {},
      },
    }
    const seen: Array<StatusSnapshot | null> = []

    const unsubscribe = subscribeStatus(
      () => client,
      (next) => {
        seen.push(next)
      },
      { refetchIntervalMs: 10 },
    )
    await new Promise((resolve) => setTimeout(resolve, 25))
    fail = false
    await new Promise((resolve) => setTimeout(resolve, 40))
    unsubscribe()

    expect(seen[0]).toBeNull()
    expect(seen.some((next) => next !== null)).toBe(true)
  })

  test("a throwing onChange escapes the fetch guard instead of being swallowed", async () => {
    const statusModule = new URL("../src/status.ts", import.meta.url).href
    const script = `
      let escaped = null
      process.on("unhandledRejection", (reason) => {
        escaped = reason
      })
      const { subscribeStatus } = await import(${JSON.stringify(statusModule)})
      const client = {
        status: async () => ({ providers: [] }),
        events: { on: () => () => {} },
      }
      const unsubscribe = subscribeStatus(() => client, () => {
        throw new Error("render blew up")
      })
      await new Promise((resolve) => setTimeout(resolve, 0))
      unsubscribe()
      if (escaped instanceof Error && escaped.message === "render blew up") {
        console.log("escaped")
        process.exit(0)
      }
      console.error("swallowed")
      process.exit(1)
    `
    const child = Bun.spawn([process.execPath, "-e", script], { stdout: "pipe", stderr: "pipe" })
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ])

    expect(exitCode).toBe(0)
    expect(stdout.trim()).toBe("escaped")
    expect(stderr).not.toContain("swallowed")
  })

  test("drops a snapshot that resolves after unsubscribe", async () => {
    let resolveStatus!: (value: StatusSnapshot) => void
    const pending = new Promise<StatusSnapshot>((resolve) => {
      resolveStatus = resolve
    })
    const client: StatusClient = {
      status: () => pending,
      summary: async () => ({ providers: [] }),
      events: {
        on: () => () => {},
      },
    }
    const seen: StatusSnapshot[] = []

    const unsubscribe = subscribeStatus(() => client, (next) => {
      if (next) seen.push(next)
    })
    unsubscribe()
    resolveStatus(snapshot(provider({ providerID: "acme", active: 1, queued: 0, max: 4 })))
    await settle()

    expect(seen).toEqual([])
  })

  test("drops an older snapshot that resolves after a newer one", async () => {
    const pending: Array<(value: StatusSnapshot) => void> = []
    let fire: () => void | Promise<void> = () => {}
    const client: StatusClient = {
      status: () =>
        new Promise<StatusSnapshot>((resolve) => {
          pending.push(resolve)
        }),
      summary: async () => ({ providers: [] }),
      events: {
        on: (_name, handler) => {
          fire = handler
          return () => {}
        },
      },
    }
    const seen: number[] = []

    const unsubscribe = subscribeStatus(
      () => client,
      (next) => {
        seen.push(present(next).providers[0].active)
      },
      { coalesceWindowMs: 5 },
    )

    expect(pending.length).toBe(1)
    await fire()
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(pending.length).toBe(2)

    pending[1](snapshot(provider({ providerID: "acme", active: 2, queued: 0, max: 4 })))
    await settle()
    pending[0](snapshot(provider({ providerID: "acme", active: 1, queued: 0, max: 4 })))
    await settle()

    expect(seen).toEqual([2])
    unsubscribe()
  })
})

describe("blockedLabel", () => {
  test("names only the gates holding a request back", () => {
    expect(blockedLabel({ slots: 2, context: 0, budget: 1, breaker: 0, draining: 0 })).toBe(
      "slots 2 · budget 1",
    )
    expect(blockedLabel({ slots: 0, context: 0, budget: 0, breaker: 0, draining: 0 })).toBe("")
  })
})

describe("statusRpc", () => {
  test("declares a bounded utilization and serves a clamped snapshot value", async () => {
    const output = statusRpc.methods.status.output as {
      properties: {
        providers: { items: { properties: { utilization: { minimum?: number; maximum?: number } } } }
      }
    }
    const utilizationSchema = output.properties.providers.items.properties.utilization
    expect(utilizationSchema.maximum).toBe(1)

    const store = createStore(new Map([["acme", 2]]))
    const scheduler = store.providers.get("acme")!.scheduler
    const first = await scheduler.acquire("session-a")
    const second = await scheduler.acquire("session-b")
    scheduler.setMax(1)

    expect(snapshotOf(store).providers[0].utilization).toBeLessThanOrEqual(utilizationSchema.maximum!)

    first.release()
    second.release()
  })

  test("declares the token domain the loader accepts, and a loaded config reports inside it", () => {
    type TokenFieldSchema = {
      type?: string
      minimum?: number
      exclusiveMinimum?: number
      maximum?: number
    }
    // The same object `save.input` carries, so asserting here covers both ends.
    const tokensSchema = (
      statusRpc.methods.config.output as {
        properties: {
          tokens: { additionalProperties: { properties: Record<string, TokenFieldSchema> } }
        }
      }
    ).properties.tokens.additionalProperties
    const fields = ["capacity", "refillPerMinute", "safetyFactor"] as const

    for (const key of fields) {
      const field = tokensSchema.properties[key]
      expect(field.type).toBe("number")
      // Exclusive zero is the whole lower bound: 0 and every negative value are
      // outside the domain the loader and the bucket both accept.
      expect(field.exclusiveMinimum).toBe(0)
      expect(field.minimum).toBeUndefined()
      // No upper bound, so a large safety factor loads and reports back.
      expect(field.maximum).toBeUndefined()
    }

    const fileConfig = {
      tokens: {
        acme: { capacity: 123_456.5, refillPerMinute: 98_765.25, safetyFactor: 0.05 },
        other: { capacity: 0.5, refillPerMinute: 1.5, safetyFactor: 20 },
      },
    }
    const budgets = resolveTokenBudgets({}, fileConfig)
    expect(budgets.size).toBe(2)
    const store = createStore(
      new Map([
        ["acme", 2],
        ["other", 2],
      ]),
      budgets,
    )

    const snapshot = configSnapshot(store, fileConfig)
    expect(Object.keys(snapshot.tokens).sort()).toEqual(["acme", "other"])
    for (const budget of Object.values(snapshot.tokens)) {
      for (const key of fields) {
        const field = tokensSchema.properties[key]
        const value = budget[key]
        expect(Number.isFinite(value)).toBe(true)
        expect(value).toBeGreaterThan(field.exclusiveMinimum!)
        expect(field.maximum === undefined || value <= field.maximum).toBe(true)
      }
    }
  })
})

describe("subagentRow", () => {
  test("renders live, active, and permits as distinct quantities", () => {
    expect(
      subagentRow({
        live: 6,
        active: 4,
        permits: 8,
        liveSessionIDs: ["ses_1", "ses_2", "ses_3", "ses_4", "ses_5", "ses_6"],
        queued: 2,
        max: 8,
        capacity: 8,
      }),
    ).toEqual({
      live: 6,
      active: 4,
      permits: 8,
      queued: 2,
      max: 8,
      capacity: 8,
      label: "6 live · 4 active · 8 permits · 8 permit ceiling · 2 waiting",
    })
  })

  test("shows the host-limited capacity as a permit ceiling below the maximum", () => {
    expect(
      subagentRow({
        live: 2,
        active: 1,
        permits: 3,
        liveSessionIDs: ["ses_1", "ses_2"],
        queued: 1,
        max: 8,
        capacity: 3,
      })?.label,
    ).toBe("2 live · 1 active · 3 permits · 3 of 8 permit ceiling · 1 waiting")
  })

  test("omits the waiting part when nothing waits", () => {
    expect(
      subagentRow({
        live: 8,
        active: 7,
        permits: 8,
        liveSessionIDs: [],
        queued: 0,
        max: 64,
        capacity: 64,
      })?.label,
    ).toBe("8 live · 7 active · 8 permits · 64 permit ceiling")
  })

  test("renders the child count beside a permit ceiling rather than one ratio", async () => {
    // One bound child beside one pending launch: `max` bounds permits, so the
    // label must not render the live count over the ceiling as one ratio.
    const twoPermits = new SubagentGate({ max: 2 })
    const first = await twoPermits.acquire("parent")
    const second = await twoPermits.acquire("parent")
    first.bind("ses_shared")

    expect(subagentRow(twoPermits.status())?.label).toBe(
      "1 live · 0 active · 2 permits · 2 permit ceiling",
    )
    expect(subagentRow(twoPermits.status())?.live).toBe(1)
    expect(subagentRow(twoPermits.status())?.permits).toBe(2)
    expect(subagentRow(twoPermits.status())?.capacity).toBe(2)

    // The host-limited form keeps the `${capacity} of ${max}` ceiling shape.
    const hostLimited = new SubagentGate({
      max: 8,
      hostAware: true,
      probe: () => ({ cores: 4, load1: 1, freeMemoryGB: 10 }),
    })
    const third = await hostLimited.acquire("parent")
    const fourth = await hostLimited.acquire("parent")
    third.bind("ses_shared")
    expect(hostLimited.capacity()).toBe(3)

    expect(subagentRow(hostLimited.status())?.label).toBe(
      "1 live · 0 active · 2 permits · 3 of 8 permit ceiling",
    )

    first.release()
    second.release()
    third.release()
    fourth.release()
  })

  test("is absent when fan-out gating is off", () => {
    expect(subagentRow(undefined)).toBeUndefined()
  })
})

describe("subscribeStatus coalescing and dedupe", () => {
  test("defaults the coalescing window to COALESCE_WINDOW_MS at 500", () => {
    expect(COALESCE_WINDOW_MS).toBe(500)
  })

  test("coalesces a burst into one refetch and refetches again after the window", async () => {
    let calls = 0
    let fire: () => void = () => {}
    const client: StatusClient = {
      status: async () => snapshot(provider({ providerID: "acme", active: ++calls })),
      summary: async () => ({ providers: [] }),
      events: {
        on: (_name, handler) => {
          fire = handler
          return () => {}
        },
      },
    }
    const seen: number[] = []
    const unsubscribe = subscribeStatus(
      () => client,
      (next) => {
        if (next) seen.push(next.providers[0].active)
      },
      { coalesceWindowMs: 20 },
    )
    await tick()
    expect(seen).toEqual([1])

    fire()
    fire()
    fire()
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(seen).toEqual([1, 2])

    fire()
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(seen).toEqual([1, 2, 3])
    unsubscribe()
  })

  test("clears the pending coalescing timer on unsubscribe", async () => {
    let calls = 0
    let fire: () => void = () => {}
    const client: StatusClient = {
      status: async () => snapshot(provider({ providerID: "acme", active: ++calls })),
      summary: async () => ({ providers: [] }),
      events: {
        on: (_name, handler) => {
          fire = handler
          return () => {}
        },
      },
    }
    const unsubscribe = subscribeStatus(() => client, () => {}, { coalesceWindowMs: 20 })
    await tick()
    expect(calls).toBe(1)

    fire()
    unsubscribe()
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(calls).toBe(1)
  })

  test("reads the summary method and skips an unchanged payload", async () => {
    let queued = 0
    let breaker = 1000
    let calls = 0
    let fire: () => void = () => {}
    const client: StatusClient = {
      status: async () => {
        throw new Error("status must not be read")
      },
      summary: async () => {
        calls += 1
        return { providers: [provider({ providerID: "acme", active: 1, queued, breakerRetryAfterMs: breaker })] }
      },
      events: {
        on: (_name, handler) => {
          fire = handler
          return () => {}
        },
      },
    }
    const seen: number[] = []
    const unsubscribe = subscribeStatus(
      () => client,
      (next) => {
        if (next) seen.push(next.providers[0].queued)
      },
      { method: "summary", coalesceWindowMs: 5 },
    )
    await tick()
    expect(seen).toEqual([0])

    breaker = 500
    fire()
    await new Promise((resolve) => setTimeout(resolve, 15))
    expect(seen).toEqual([0])

    queued = 2
    fire()
    await new Promise((resolve) => setTimeout(resolve, 15))
    expect(seen).toEqual([0, 2])
    expect(calls).toBe(3)
    unsubscribe()
  })

  test("delivers a recovery payload equal to the pre-outage one after a null", async () => {
    let fail = false
    const client: StatusClient = {
      status: async () => {
        throw new Error("status must not be read")
      },
      summary: async () => {
        if (fail) throw new Error("down")
        return { providers: [provider({ providerID: "acme", active: 1 })] }
      },
      events: { on: () => () => {} },
    }
    const seen: Array<number | null> = []
    const unsubscribe = subscribeStatus(
      () => client,
      (next) => {
        seen.push(next ? next.providers[0].active : null)
      },
      { method: "summary", refetchIntervalMs: 10 },
    )
    await new Promise((resolve) => setTimeout(resolve, 15))
    fail = true
    await new Promise((resolve) => setTimeout(resolve, 30))
    fail = false
    await new Promise((resolve) => setTimeout(resolve, 30))
    unsubscribe()

    expect(seen[0]).toBe(1)
    expect(seen).toContain(null)
    expect(seen[seen.length - 1]).toBe(1)
    expect(seen.filter((value) => value === 1).length).toBeGreaterThanOrEqual(2)
  })

  test("the status path delivers every equal payload", async () => {
    let fire: () => void = () => {}
    const client: StatusClient = {
      status: async () => snapshot(provider({ providerID: "acme", active: 1 })),
      summary: async () => ({ providers: [] }),
      events: {
        on: (_name, handler) => {
          fire = handler
          return () => {}
        },
      },
    }
    let deliveries = 0
    const unsubscribe = subscribeStatus(
      () => client,
      () => {
        deliveries += 1
      },
      { coalesceWindowMs: 5 },
    )
    await tick()
    expect(deliveries).toBe(1)

    fire()
    await new Promise((resolve) => setTimeout(resolve, 15))
    expect(deliveries).toBe(2)
    unsubscribe()
  })
})

describe("formatTokens", () => {
  test("never renders a rounded thousand as 1000k", () => {
    expect(formatTokens(999_999)).toBe("1m")
    expect(formatTokens(999_500)).toBe("1m")
    expect(formatTokens(999_499)).toBe("999k")
    expect(formatTokens(1_000_000)).toBe("1m")
    expect(formatTokens(1_234_000)).toBe("1.2m")
  })
})

describe("transitionRows' window", () => {
  const record: TransitionRecord = {
    timestamp: Date.UTC(2026, 0, 1, 12, 0, 0),
    providerID: "acme",
    kind: "acquired",
    sessionID: "ses_aaaaaaaa1",
    active: 1,
    queued: 0,
  }

  test("returns no rows for a zero or negative limit", () => {
    const base: StatusSnapshot = { providers: [], transitions: [record] }

    expect(transitionRows(base, 0)).toEqual([])
    expect(transitionRows(base, -1)).toEqual([])
  })
})
