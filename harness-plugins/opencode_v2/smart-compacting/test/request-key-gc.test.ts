import { describe, expect, test } from "bun:test"
import { requestStorageKey, summaryStorageKey } from "../src/index.js"
import { setup } from "./helpers.js"

const HOUR = 3_600_000

describe("request-key sweep", () => {
  test("removes stale and timestamp-less request keys and keeps active or recently rejected ones", async () => {
    const now = 1_000 * HOUR
    const stalePastRequest = requestStorageKey("stale-past-request")
    const stalePastRejection = requestStorageKey("stale-past-rejection")
    const neitherTimestamp = requestStorageKey("neither-timestamp")
    const recentlyActive = requestStorageKey("recently-active")
    const recentRejection = requestStorageKey("recent-rejection")
    const storage = new Map<string, unknown>([
      [stalePastRequest, { lastRequestAt: now - 169 * HOUR, lastRejectionAt: now - 200 * HOUR }],
      [stalePastRejection, { lastRequestAt: now - 200 * HOUR, lastRejectionAt: now - 169 * HOUR }],
      [neitherTimestamp, { model: "gateway/model-a" }],
      [recentlyActive, { lastRequestAt: now - 1 * HOUR }],
      [recentRejection, { lastRequestAt: now - 200 * HOUR, lastRejectionAt: now - 1 * HOUR }],
    ])

    const context = await setup({ now: () => now }, { storage })
    try {
      expect(storage.has(stalePastRequest)).toBe(false)
      expect(storage.has(stalePastRejection)).toBe(false)
      expect(storage.has(neitherTimestamp)).toBe(false)
      expect(storage.has(recentlyActive)).toBe(true)
      expect(storage.has(recentRejection)).toBe(true)
    } finally {
      await context.cleanup()
    }
  })

  test("setup sweeps a stale seeded request key before resolving", async () => {
    const now = 1_000 * HOUR
    const stale = requestStorageKey("seeded-stale")
    const storage = new Map<string, unknown>([
      [stale, { lastRequestAt: now - 200 * HOUR }],
    ])

    const context = await setup({ now: () => now }, { storage })
    try {
      expect(storage.has(stale)).toBe(false)
    } finally {
      await context.cleanup()
    }
  })

  test("sweeps across scan pages by passing the next cursor as after", async () => {
    const now = 1_000 * HOUR
    const first = requestStorageKey("a-stale")
    const second = requestStorageKey("z-stale")
    const storage = new Map<string, unknown>([
      [first, { lastRequestAt: now - 200 * HOUR }],
      [second, { lastRequestAt: now - 200 * HOUR }],
    ])

    const context = await setup({ now: () => now }, { storage, scanPageSize: 1 })
    try {
      expect(storage.has(first)).toBe(false)
      expect(storage.has(second)).toBe(false)
    } finally {
      await context.cleanup()
    }
  })

  test("leaves the summary key after a sweep while session.deleted still removes both", async () => {
    const now = 1_000 * HOUR
    const sessionID = "s1"
    const requestKey = requestStorageKey(sessionID)
    const summaryKey = summaryStorageKey(sessionID)
    const storage = new Map<string, unknown>([
      [requestKey, { lastRequestAt: now - 200 * HOUR }],
      [
        summaryKey,
        {
          summary: "HELD SUMMARY",
          coveredEnd: 2,
          tailLength: 2,
          model: "gateway/model-a",
          instructionsHash: "h",
          firstMessageKey: "k",
          updatedAt: now - 200 * HOUR,
        },
      ],
    ])

    const context = await setup({ now: () => now }, { storage })
    try {
      expect(storage.has(requestKey)).toBe(false)
      expect(storage.has(summaryKey)).toBe(true)

      storage.set(requestKey, { lastRequestAt: now - 1 * HOUR })
      await context.emit("session.deleted", sessionID)
      expect(storage.has(summaryKey)).toBe(false)
      expect(storage.has(requestKey)).toBe(false)
    } finally {
      await context.cleanup()
    }
  })
})
