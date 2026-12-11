import { describe, expect, test } from "bun:test"
import type { StatusSnapshot, TransitionRecord } from "../src/rpc.js"
import {
  createSessionDescriber,
  DEFAULT_SESSION_LOOKUP_TIMEOUT_MS,
  type SessionInfoLike,
} from "../src/sessions.js"
import { DEFAULT_REFETCH_INTERVAL_MS, PANEL_TRANSITION_LIMIT } from "../src/status.js"

function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

function transition(sessionID: string): TransitionRecord {
  return { timestamp: 1, providerID: "acme", kind: "acquired", sessionID, active: 1, queued: 0 }
}

function snapshot(activeSessionIDs: string[], feed: string[] = activeSessionIDs): StatusSnapshot {
  return {
    providers: [
      {
        providerID: "acme",
        active: activeSessionIDs.length,
        queued: 0,
        max: 8,
        ceiling: 8,
        sessions: activeSessionIDs.length,
        activeSessionIDs,
        utilization: 0,
        demand: 0,
        tokensAvailable: 0,
        tokensCapacity: 0,
        tokensPausedUntil: 0,
        blocked: { slots: 0, context: 0, budget: 0, breaker: 0, draining: 0 },
        breaker: "closed",
        breakerRetryAfterMs: 0,
        stalls: 0,
      },
    ],
    transitions: feed.map(transition),
  }
}

function info(overrides: Partial<SessionInfoLike> = {}): SessionInfoLike {
  return {
    title: "Implement http response contract",
    agent: "general",
    location: { directory: "/work/no-cms" },
    ...overrides,
  }
}

describe("createSessionDescriber", () => {
  test("attaches a title, agent, and project to each in-flight session", async () => {
    const lookups: string[] = []
    const describe = createSessionDescriber(async (sessionID) => {
      lookups.push(sessionID)
      return info()
    })

    const described = await describe(snapshot(["ses_a", "ses_b"]))

    expect(lookups.sort()).toEqual(["ses_a", "ses_b"])
    expect(described.sessionDetails).toEqual([
      { sessionID: "ses_a", title: "Implement http response contract", agent: "general", directory: "/work/no-cms" },
      { sessionID: "ses_b", title: "Implement http response contract", agent: "general", directory: "/work/no-cms" },
    ])
  })

  test("lists a session by its ID when the lookup fails", async () => {
    const errors: string[] = []
    const describe = createSessionDescriber(
      async () => {
        throw new Error("no such session")
      },
      { onError: (sessionID) => errors.push(sessionID) },
    )

    const described = await describe(snapshot(["ses_gone"]))

    expect(described.sessionDetails).toEqual([{ sessionID: "ses_gone" }])
    expect(errors).toEqual(["ses_gone"])
  })

  test("reuses a detail within the refresh window and refetches after it", async () => {
    let clock = 0
    let calls = 0
    const describe = createSessionDescriber(
      async () => {
        calls += 1
        return info({ title: `title ${calls}` })
      },
      { ttlMs: 1_000, now: () => clock },
    )

    await describe(snapshot(["ses_a"]))
    clock = 500
    await describe(snapshot(["ses_a"]))
    expect(calls).toBe(1)

    clock = 1_500
    const refreshed = await describe(snapshot(["ses_a"]))
    expect(calls).toBe(2)
    expect(refreshed.sessionDetails?.[0].title).toBe("title 2")
  })

  test("omits fields the runtime leaves empty", async () => {
    const describe = createSessionDescriber(async () => ({}))

    const described = await describe(snapshot(["ses_a"]))

    expect(described.sessionDetails).toEqual([{ sessionID: "ses_a" }])
  })

  test("describes a session that only appears in the activity feed", async () => {
    const describe = createSessionDescriber(async () => info())
    const withFeed: StatusSnapshot = {
      ...snapshot([]),
      transitions: [
        {
          timestamp: 1,
          providerID: "acme",
          kind: "released",
          sessionID: "ses_old",
          active: 0,
          queued: 0,
        },
      ],
    }

    const described = await describe(withFeed)

    expect(described.sessionDetails).toEqual([
      { sessionID: "ses_old", title: "Implement http response contract", agent: "general", directory: "/work/no-cms" },
    ])
  })

  test("leaves a snapshot with nothing in flight untouched", async () => {
    let calls = 0
    const describe = createSessionDescriber(async () => {
      calls += 1
      return info()
    })

    const empty = snapshot([])
    const described = await describe(empty)

    expect(described).toBe(empty)
    expect(described.sessionDetails).toBeUndefined()
    expect(calls).toBe(0)
  })

  test("ignores a provider slot holder that is absent from the rendered window", async () => {
    const lookups: string[] = []
    const describe = createSessionDescriber(async (sessionID) => {
      lookups.push(sessionID)
      return info()
    })

    const described = await describe(snapshot(["ses_slot"], []))

    expect(lookups).toEqual([])
    expect(described.sessionDetails).toBeUndefined()
  })

  test("resolves only the newest PANEL_TRANSITION_LIMIT sessions", async () => {
    const lookups: string[] = []
    const describe = createSessionDescriber(async (sessionID) => {
      lookups.push(sessionID)
      return info()
    })
    const feed = Array.from({ length: PANEL_TRANSITION_LIMIT + 5 }, (_, index) => `ses_${index}`)

    await describe(snapshot([], feed))

    const rendered = feed.slice(-PANEL_TRANSITION_LIMIT)
    expect(lookups.sort()).toEqual(rendered.sort())
  })

  test("shares one lookup between two overlapping rounds", async () => {
    let calls = 0
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const describe = createSessionDescriber(
      async () => {
        calls += 1
        await gate
        return info()
      },
      { timeoutMs: 1_000 },
    )

    const first = describe(snapshot(["ses_a"]))
    const second = describe(snapshot(["ses_a"]))
    await tick()
    expect(calls).toBe(1)

    release?.()
    const [a, b] = await Promise.all([first, second])

    expect(calls).toBe(1)
    expect(a.sessionDetails).toEqual(b.sessionDetails)
    expect(a.sessionDetails?.[0].title).toBe("Implement http response contract")
  })

  test("falls back to the bare session ID when a lookup never settles", async () => {
    const describe = createSessionDescriber(
      () => new Promise<SessionInfoLike>(() => {}),
      { timeoutMs: 20 },
    )

    const described = await describe(snapshot(["ses_hung"]))

    expect(described.sessionDetails).toEqual([{ sessionID: "ses_hung" }])
  })

  test("retries a timed-out lookup on the next round instead of caching the fallback", async () => {
    let calls = 0
    const describe = createSessionDescriber(
      async () => {
        calls += 1
        if (calls === 1) return new Promise<SessionInfoLike>(() => {})
        return info({ title: "late title" })
      },
      { timeoutMs: 20 },
    )

    const first = await describe(snapshot(["ses_a"]))
    expect(first.sessionDetails).toEqual([{ sessionID: "ses_a" }])

    const second = await describe(snapshot(["ses_a"]))
    expect(calls).toBe(2)
    expect(second.sessionDetails?.[0].title).toBe("late title")
  })

  test("passes a snapshot through without a lookup when the window is zero", async () => {
    let calls = 0
    const describe = createSessionDescriber(
      async () => {
        calls += 1
        return info()
      },
      { limit: 0 },
    )
    const withTransition = snapshot(["ses_a"])

    const described = await describe(withTransition)

    expect(described).toBe(withTransition)
    expect(described.sessionDetails).toBeUndefined()
    expect(calls).toBe(0)
  })

  test("bounds a lookup below the status refetch interval", () => {
    expect(DEFAULT_SESSION_LOOKUP_TIMEOUT_MS).toBe(2000)
    expect(DEFAULT_SESSION_LOOKUP_TIMEOUT_MS).toBeLessThan(DEFAULT_REFETCH_INTERVAL_MS)
  })
})
