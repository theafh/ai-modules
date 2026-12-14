import { describe, expect, test } from "bun:test"
import os from "node:os"
import {
  SubagentGate,
  extractSessionID,
  freeMemoryGBFromVmStat,
  hostCapacity,
  readFreeMemoryGB,
  type HostMetrics,
} from "../src/subagents.js"

function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitFor(check: () => boolean, timeoutMs = 1_000): Promise<void> {
  const started = Date.now()
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error("condition not met in time")
    await wait(5)
  }
}

const idleHost: HostMetrics = { cores: 14, load1: 2, freeMemoryGB: 10 }

describe("hostCapacity", () => {
  test("allows the full ceiling on an idle host", () => {
    expect(hostCapacity(8, idleHost)).toBe(8)
  })

  test("drops to one when the load meets the core count", () => {
    expect(hostCapacity(8, { cores: 14, load1: 21.8, freeMemoryGB: 3.8 })).toBe(1)
  })

  test("subtracts load from cores", () => {
    expect(hostCapacity(8, { cores: 14, load1: 7, freeMemoryGB: 10 })).toBe(7)
    expect(hostCapacity(8, { cores: 14, load1: 6, freeMemoryGB: 10 })).toBe(8)
  })

  test("keeps a floor of one even when the host is short of memory", () => {
    expect(hostCapacity(8, { cores: 14, load1: 0, freeMemoryGB: 0.4 })).toBe(1)
  })

  test("never exceeds the configured ceiling", () => {
    expect(hostCapacity(4, { cores: 64, load1: 0, freeMemoryGB: 100 })).toBe(4)
  })
})

const APPLE_SILICON_VM_STAT = [
  "Mach Virtual Memory Statistics: (page size of 16384 bytes)",
  "Pages free:                                    100.",
  "Pages active:                                  500.",
  "Pages inactive:                                200.",
  "Pages wired down:                              300.",
  "",
].join("\n")

const FOUR_KIB_VM_STAT = [
  "Mach Virtual Memory Statistics: (page size of 4096 bytes)",
  "Pages free:                                    100.",
  "Pages inactive:                                200.",
  "",
].join("\n")

const HEADERLESS_VM_STAT = [
  "Pages free:                                    100.",
  "Pages inactive:                                200.",
  "",
].join("\n")

describe("freeMemoryGBFromVmStat", () => {
  test("uses the 16384-byte page size the capture header reports", () => {
    expect(freeMemoryGBFromVmStat(APPLE_SILICON_VM_STAT, 4096)).toBe((300 * 16384) / 1024 ** 3)
  })

  test("uses the 4096-byte page size the capture header reports", () => {
    expect(freeMemoryGBFromVmStat(FOUR_KIB_VM_STAT, 16384)).toBe((300 * 4096) / 1024 ** 3)
  })

  test("uses the injected fallback rather than assuming 4096 when the header is absent", () => {
    expect(freeMemoryGBFromVmStat(HEADERLESS_VM_STAT, 65536)).toBe((300 * 65536) / 1024 ** 3)
  })
})

describe("readFreeMemoryGB", () => {
  test("reads the page size from the vm_stat header", () => {
    const calls: string[] = []
    const value = readFreeMemoryGB({
      platform: "darwin",
      run: (file) => {
        calls.push(file)
        return APPLE_SILICON_VM_STAT
      },
    })

    expect(value).toBe((300 * 16384) / 1024 ** 3)
    // The header answered, so sysctl was never needed.
    expect(calls).toEqual(["vm_stat"])
  })

  test("asks sysctl for the page size when the capture has no header", () => {
    const value = readFreeMemoryGB({
      platform: "darwin",
      run: (file, args) => {
        if (file === "vm_stat") return HEADERLESS_VM_STAT
        expect(file).toBe("sysctl")
        expect(args).toEqual(["-n", "hw.pagesize"])
        return "16384\n"
      },
    })

    expect(value).toBe((300 * 16384) / 1024 ** 3)
  })

  test("falls back to os.freemem() when vm_stat throws", () => {
    const expected = os.freemem() / 1024 ** 3
    const value = readFreeMemoryGB({
      platform: "darwin",
      run: () => {
        throw new Error("vm_stat is unavailable")
      },
    })

    expect(value).toBeCloseTo(expected, 1)
  })

  test("falls back to os.freemem() when the capture carries no page lines", () => {
    const headerOnly = "Mach Virtual Memory Statistics: (page size of 16384 bytes)\n"
    // The helper alone measures nothing here, and a 0 GiB reading would pin
    // `hostCapacity` to a single child session on a healthy host.
    expect(freeMemoryGBFromVmStat(headerOnly, 16384)).toBe(0)

    const expected = os.freemem() / 1024 ** 3
    const value = readFreeMemoryGB({ platform: "darwin", run: () => headerOnly })

    expect(value).toBeGreaterThan(0)
    expect(Math.abs(value - expected)).toBeLessThan(1)
  })

  test("falls back to os.freemem() when a page line carries no parseable count", () => {
    // The page line is present but its count is missing, so the guard's value
    // is 0 and a line-presence test alone would return it.
    const unparseable = [
      "Mach Virtual Memory Statistics: (page size of 16384 bytes)",
      "Pages free: .",
      "",
    ].join("\n")
    expect(freeMemoryGBFromVmStat(unparseable, 16384)).toBe(0)

    const expected = os.freemem() / 1024 ** 3
    const value = readFreeMemoryGB({ platform: "darwin", run: () => unparseable })

    expect(value).toBeGreaterThan(0)
    expect(Math.abs(value - expected)).toBeLessThan(1)
  })
})

describe("SubagentGate", () => {
  test("admits up to the ceiling and queues the rest in FIFO order", async () => {
    const gate = new SubagentGate({ max: 1 })

    const first = await gate.acquire("parent")
    first.bind("ses_a")

    let secondAdmitted = false
    const second = gate.acquire("parent").then((permit) => {
      secondAdmitted = true
      return permit
    })
    await tick()
    expect(secondAdmitted).toBe(false)
    expect(gate.status()).toEqual({
      live: 1,
      permits: 1,
      liveSessionIDs: ["ses_a"],
      queued: 1,
      max: 1,
      capacity: 1,
    })

    gate.releaseSession("ses_a")
    const secondPermit = await second
    expect(secondAdmitted).toBe(true)
    secondPermit.release()
  })

  test("releasing an unbound permit serves the queue", async () => {
    const gate = new SubagentGate({ max: 1 })
    const pending = await gate.acquire("parent")

    let nextAdmitted = false
    const next = gate.acquire("parent").then((permit) => {
      nextAdmitted = true
      return permit
    })
    await tick()
    expect(nextAdmitted).toBe(false)

    pending.release()
    const permit = await next
    expect(nextAdmitted).toBe(true)
    permit.release()
  })

  test("a bound permit is freed only by its child session", async () => {
    const gate = new SubagentGate({ max: 1 })
    const permit = await gate.acquire("parent")
    permit.bind("ses_a")

    gate.releaseSession("ses_other")
    expect(gate.liveCount).toBe(1)

    gate.releaseSession("ses_a")
    expect(gate.liveCount).toBe(0)
  })

  test("release is idempotent", async () => {
    const gate = new SubagentGate({ max: 2 })
    const permit = await gate.acquire("parent")
    permit.bind("ses_a")
    permit.release()
    permit.release()
    expect(gate.liveCount).toBe(0)
  })

  test("cancelAll rejects waiters and frees permits", async () => {
    const gate = new SubagentGate({ max: 1 })
    const held = await gate.acquire("parent")
    held.bind("ses_a")

    let rejected = false
    const waiting = gate.acquire("parent").catch(() => {
      rejected = true
    })
    await tick()

    gate.cancelAll()
    await waiting
    expect(rejected).toBe(true)
    expect(gate.liveCount).toBe(0)
    expect(gate.queuedCount).toBe(0)
  })

  test("hostAware lowers the effective ceiling", async () => {
    const gate = new SubagentGate({
      max: 8,
      hostAware: true,
      probe: () => ({ cores: 14, load1: 12, freeMemoryGB: 8 }),
    })
    expect(gate.capacity()).toBe(2)
  })

  test("hostAware off always uses the ceiling", () => {
    const gate = new SubagentGate({
      max: 8,
      hostAware: false,
      probe: () => ({ cores: 14, load1: 100, freeMemoryGB: 0.1 }),
    })
    expect(gate.capacity()).toBe(8)
  })

  test("rejects a ceiling below one", () => {
    expect(() => new SubagentGate({ max: 0 })).toThrow("positive integer")
  })
})

describe("extractSessionID", () => {
  test("reads a top-level session ID", () => {
    expect(extractSessionID({ sessionID: "ses_a" })).toBe("ses_a")
  })

  test("reads a metadata session ID", () => {
    expect(extractSessionID({ content: [], metadata: { sessionID: "ses_b" } })).toBe("ses_b")
  })

  test("finds a session ID that is a whole nested value", () => {
    expect(extractSessionID({ content: [{ type: "text", text: "ses_c" }] })).toBe("ses_c")
  })

  test("ignores a session ID merely mentioned in prose", () => {
    // Binding to a mentioned ID would hold a slot for the wrong child.
    expect(extractSessionID({ content: [{ type: "text", text: "started ses_c" }] })).toBeUndefined()
  })

  test("prefers an explicit sessionID key over a parent ID found by the walk", () => {
    // A result may carry the parent session alongside the child's own ID, and
    // the walk follows insertion order, so the explicit key must decide.
    expect(extractSessionID({ parentID: "ses_parent", sessionID: "ses_child" })).toBe("ses_child")
    expect(extractSessionID({ parentID: "ses_parent", metadata: { sessionID: "ses_child" } })).toBe(
      "ses_child",
    )
  })

  test("prefers an id key over an earlier parent ID at each object level", () => {
    // Insertion order reaches the parent key first, so only the per-level
    // preference for `id`/`sessionID` returns the child.
    expect(extractSessionID({ parent: "ses_parent", id: "ses_child" })).toBe("ses_child")
    expect(extractSessionID({ outer: { parent: "ses_parent", id: "ses_child" } })).toBe("ses_child")
  })

  test("returns undefined when no session ID is present", () => {
    expect(extractSessionID({ ok: true })).toBeUndefined()
    expect(extractSessionID("plain")).toBeUndefined()
    expect(extractSessionID(null)).toBeUndefined()
  })
})

describe("SubagentGate.setMax", () => {
  test("raising the ceiling serves a waiting launch", async () => {
    const gate = new SubagentGate({ max: 1 })
    const held = await gate.acquire("parent")
    held.bind("ses_a")

    let admitted = false
    const waiting = gate.acquire("parent").then((permit) => {
      admitted = true
      return permit
    })
    await tick()
    expect(admitted).toBe(false)

    gate.setMax(2)
    const permit = await waiting
    expect(admitted).toBe(true)
    expect(gate.capacity()).toBe(2)
    permit.release()
  })

  test("rejects a ceiling below one", () => {
    const gate = new SubagentGate({ max: 1 })
    expect(() => gate.setMax(0)).toThrow("positive integer")
  })
})

describe("SubagentGate fairness and recheck", () => {
  const RECHECK_WAIT_MS = 2_500

  function wait(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms))
  }

  test("a launch behind a waiter joins the queue while the older waiter is served", async () => {
    let metrics: HostMetrics = { cores: 4, load1: 3, freeMemoryGB: 10 }
    const gate = new SubagentGate({ max: 2, hostAware: true, probe: () => metrics })

    const held = await gate.acquire("parent")
    held.bind("ses_a")
    expect(gate.capacity()).toBe(1)

    let olderAdmitted = false
    const older = gate.acquire("parent").then((permit) => {
      olderAdmitted = true
      return permit
    })
    await tick()
    expect(olderAdmitted).toBe(false)
    expect(gate.status()).toEqual({
      live: 1,
      permits: 1,
      liveSessionIDs: ["ses_a"],
      queued: 1,
      max: 2,
      capacity: 1,
    })

    // One slot frees on the host while a new launch arrives. The new launch
    // must queue behind the older waiter rather than overtake it.
    metrics = { cores: 4, load1: 2, freeMemoryGB: 10 }
    let newerAdmitted = false
    const newer = gate.acquire("parent").then((permit) => {
      newerAdmitted = true
      return permit
    })
    await tick()

    expect(olderAdmitted).toBe(true)
    expect(newerAdmitted).toBe(false)
    expect(gate.liveCount).toBe(2)

    const olderPermit = await older
    expect(olderPermit).toBeDefined()
    gate.cancelAll()
    await newer.catch(() => undefined)
    olderPermit.release()
    held.release()
  })

  test("the recheck admits a queued launch when host capacity rises", async () => {
    let metrics: HostMetrics = { cores: 4, load1: 3, freeMemoryGB: 10 }
    const gate = new SubagentGate({ max: 4, hostAware: true, probe: () => metrics })

    const held = await gate.acquire("parent")
    held.bind("ses_a")

    const queued = gate.acquire("parent")
    await tick()
    expect(gate.queuedCount).toBe(1)
    expect(gate.recheckArmed).toBe(true)

    // No permit is released; only the host frees capacity.
    metrics = { cores: 4, load1: 0, freeMemoryGB: 10 }
    const permit = await Promise.race([
      queued,
      wait(RECHECK_WAIT_MS).then(() => {
        throw new Error("the recheck did not admit the queued launch")
      }),
    ])

    expect(gate.liveCount).toBe(2)
    expect(gate.queuedCount).toBe(0)
    expect(gate.recheckArmed).toBe(false)

    permit.release()
    held.release()
    expect(gate.liveCount).toBe(0)
  })

  test("a drain queues a launch that capacity would otherwise admit", async () => {
    const gate = new SubagentGate({ max: 2 })
    gate.beginDrain()

    let admitted = false
    const queued = gate.acquire("parent").then((permit) => {
      admitted = true
      return permit
    })
    await tick()
    expect(admitted).toBe(false)
    expect(gate.queuedCount).toBe(1)
    expect(gate.liveCount).toBe(0)

    gate.endDrain()
    const permit = await queued
    expect(admitted).toBe(true)
    expect(gate.liveCount).toBe(1)
    permit.release()
  })

  test("a post-cancel launch settles instead of queueing on the torn-down drain", async () => {
    const gate = new SubagentGate({ max: 2, hostAware: true, probe: () => idleHost })
    gate.beginDrain()

    const queued = gate.acquire("parent")
    await tick()
    expect(gate.queuedCount).toBe(1)

    gate.cancelAll()
    await queued.catch(() => undefined)
    expect(gate.recheckArmed).toBe(false)

    const permit = await Promise.race([
      gate.acquire("parent"),
      wait(RECHECK_WAIT_MS).then(() => {
        throw new Error("the post-cancel launch hung")
      }),
    ])
    expect(gate.liveCount).toBe(1)
    expect(gate.recheckArmed).toBe(false)
    permit.release()
  })

  test("the last waiter's abort clears the recheck timer", async () => {
    const gate = new SubagentGate({
      max: 1,
      hostAware: true,
      probe: () => ({ cores: 4, load1: 3, freeMemoryGB: 10 }),
    })
    const held = await gate.acquire("parent")
    held.bind("ses_a")

    const controller = new AbortController()
    const queued = gate.acquire("parent", controller.signal).catch((error: unknown) => error)
    await tick()
    expect(gate.queuedCount).toBe(1)
    expect(gate.recheckArmed).toBe(true)

    controller.abort()
    const error = await queued
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).name).toBe("AbortError")
    expect(gate.queuedCount).toBe(0)
    expect(gate.recheckArmed).toBe(false)
    held.release()
  })
})

describe("permit lifecycle", () => {
  test("a child that ends before its permit binds does not leak the slot", async () => {
    const gate = new SubagentGate({ max: 1 })
    const permit = await gate.acquire("parent")

    // The child goes idle before the launch returns and binds.
    gate.releaseSession("ses_fast")
    permit.bind("ses_fast")

    expect(gate.liveCount).toBe(0)
  })

  test("an early idle followed by the bind frees the permit, and a later bind keeps its own", async () => {
    const gate = new SubagentGate({ max: 1 })
    const permit = await gate.acquire("parent")

    // The child went idle while its launch was still pending, so its bind must
    // free the permit instead of holding a slot for a finished session.
    gate.releaseSession("ses_fast")
    permit.bind("ses_fast")
    expect(gate.liveCount).toBe(0)

    // A later launch that binds the same ID is a fresh child and keeps it.
    const later = await gate.acquire("parent")
    later.bind("ses_fast")
    expect(gate.liveCount).toBe(1)
    later.release()
    expect(gate.liveCount).toBe(0)
  })

  test("a release that leaves no launch pending clears the early-idle bookkeeping", async () => {
    const gate = new SubagentGate({ max: 1 })
    const permit = await gate.acquire("parent")

    // The idle event is recorded while the launch is pending, and nothing is
    // bound to consume it.
    gate.releaseSession("ses_late")
    expect(gate.endedEarlyCount).toBe(1)

    // The launch gives up its pending permit, so the recorded entry no longer
    // belongs to an outstanding bind and must not free a later child.
    permit.release()
    expect(gate.endedEarlyCount).toBe(0)

    const later = await gate.acquire("parent")
    later.bind("ses_late")
    expect(gate.liveCount).toBe(1)
    later.release()
  })

  test("a bind that drains the pending launches clears a stale early-idle entry", async () => {
    const gate = new SubagentGate({ max: 2 })
    const first = await gate.acquire("parent")
    const second = await gate.acquire("parent")

    // The child goes idle before its launch binds, while two launches are still
    // outstanding, so the entry is recorded for whichever bind it belongs to.
    gate.releaseSession("ses_stale")
    expect(gate.endedEarlyCount).toBe(1)

    // Both launches bind their own IDs, draining `pending`. The entry now
    // belongs to no bind, so it must not free a later child that reuses the ID.
    first.bind("ses_a")
    second.bind("ses_b")
    expect(gate.endedEarlyCount).toBe(0)

    first.release()
    const later = await gate.acquire("parent")
    later.bind("ses_stale")
    expect(gate.liveCount).toBe(2)
    expect(gate.status().live).toBe(2)

    later.release()
    second.release()
    expect(gate.liveCount).toBe(0)
  })

  test("more than 256 unrelated idle events keep endedEarly bounded, oldest evicted first", async () => {
    const gate = new SubagentGate({ max: 1 })
    const permit = await gate.acquire("parent")

    gate.releaseSession("ses_oldest")
    for (let index = 0; index < 256; index += 1) gate.releaseSession(`ses_${index}`)

    expect(gate.endedEarlyCount).toBe(256)
    // The oldest entry was evicted, so its bind holds the permit rather than
    // freeing it, which is the documented consequence of the cap.
    permit.bind("ses_oldest")
    expect(gate.liveCount).toBe(1)
    gate.releaseSession("ses_oldest")
    expect(gate.liveCount).toBe(0)
  })

  test("a session whose early-idle entry was evicted is dropped at the next reconciliation round", async () => {
    const gate = new SubagentGate({ max: 1, reconcileIntervalMs: 20 })
    const permit = await gate.acquire("parent")

    gate.releaseSession("ses_evicted")
    for (let index = 0; index < 256; index += 1) gate.releaseSession(`ses_filler_${index}`)
    expect(gate.endedEarlyCount).toBe(256)

    // The evicted entry no longer frees the bind, so the permit stays live.
    permit.bind("ses_evicted")
    expect(gate.liveCount).toBe(1)

    // The reconciler sees the session stopped and drops it without an idle event.
    gate.setLivenessProbe({
      get: async ({ sessionID }) =>
        sessionID === "parent"
          ? { id: "parent", location: { directory: "/work/parent" }, time: { busy: 1, idle: 2 } }
          : { id: sessionID, parentID: "parent", time: { busy: 1, idle: 2 } },
      list: async () => ({
        data: [{ id: "ses_evicted", parentID: "parent", time: { busy: 1, idle: 2 } }],
        cursor: { next: null },
      }),
    })
    await waitFor(() => gate.liveCount === 0)
    expect(gate.status().live).toBe(0)
  })

  test("permits handed out before cancelAll cannot corrupt the count", async () => {
    const gate = new SubagentGate({ max: 2 })
    const permit = await gate.acquire("parent")

    gate.cancelAll()
    permit.release()
    permit.bind("ses_late")

    expect(gate.liveCount).toBe(0)
  })
})

describe("duplicate permits", () => {
  test("two binds to one child hold one permit, and one releaseSession returns both counts to zero", async () => {
    const gate = new SubagentGate({ max: 2 })
    const first = await gate.acquire("parent")
    const second = await gate.acquire("parent")

    first.bind("ses_shared")
    second.bind("ses_shared")
    expect(gate.liveCount).toBe(1)
    expect(gate.status().live).toBe(1)
    expect(gate.status().permits).toBe(1)
    expect([...gate.liveSessionIDs()]).toEqual(["ses_shared"])
    expect(gate.status().liveSessionIDs).toEqual(["ses_shared"])

    gate.releaseSession("ses_shared")
    expect(gate.liveCount).toBe(0)
    expect(gate.status().live).toBe(0)
    expect(gate.status().permits).toBe(0)
    expect(gate.status().liveSessionIDs).toEqual([])
  })

  test("a duplicate permit is inert, so its release leaves the child bound until releaseSession", async () => {
    const gate = new SubagentGate({ max: 2 })
    const first = await gate.acquire("parent")
    const second = await gate.acquire("parent")
    first.bind("ses_shared")
    second.bind("ses_shared")

    second.release()
    expect(gate.liveCount).toBe(1)
    expect(gate.status().live).toBe(1)
    expect(gate.status().liveSessionIDs).toEqual(["ses_shared"])
    expect([...gate.liveSessionIDs()]).toEqual(["ses_shared"])

    gate.releaseSession("ses_shared")
    expect(gate.liveCount).toBe(0)
    expect(gate.status().live).toBe(0)
  })

  test("an unbound launch raises permits but not the reported live children", async () => {
    const gate = new SubagentGate({ max: 2 })
    const permit = await gate.acquire("parent")

    expect(gate.liveCount).toBe(1)
    expect(gate.status().live).toBe(0)
    expect(gate.status().permits).toBe(1)
    expect(gate.status().liveSessionIDs).toEqual([])

    permit.release()
    expect(gate.liveCount).toBe(0)
    expect(gate.status().permits).toBe(0)
  })
})

describe("reconciliation against the session tree", () => {
  const running = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    parentID: "parent",
    time: { busy: 2, idle: 1 },
    ...extra,
  })
  const stopped = (id: string) => ({ id, parentID: "parent", time: { busy: 1, idle: 2 } })
  const parent = (directory: string | null = "/work/parent") => ({
    id: "parent",
    location: directory === null ? {} : { directory },
    time: { busy: 1, idle: 2 },
  })

  test("drops a key the runtime reports stopped within one interval", async () => {
    const gate = new SubagentGate({ max: 2, reconcileIntervalMs: 20 })
    const permit = await gate.acquire("parent")
    permit.bind("ses_child")
    gate.setLivenessProbe({
      get: async ({ sessionID }) => (sessionID === "parent" ? parent() : stopped(sessionID)),
      list: async () => ({ data: [stopped("ses_child")], cursor: { next: null } }),
    })
    await waitFor(() => gate.liveCount === 0)
    expect(gate.status().live).toBe(0)
  })

  test("keeps a key bound less than one interval ago", async () => {
    const gate = new SubagentGate({ max: 2, reconcileIntervalMs: 60 })
    const first = await gate.acquire("parent")
    await wait(30)
    first.bind("ses_young")
    gate.setLivenessProbe({
      get: async ({ sessionID }) => (sessionID === "parent" ? parent() : stopped(sessionID)),
      list: async () => ({ data: [stopped("ses_young")], cursor: { next: null } }),
    })
    // The first round lands less than one interval after the bind, so the key is skipped.
    await wait(50)
    expect(gate.liveCount).toBe(1)
    await waitFor(() => gate.liveCount === 0)
  })

  test("drops a key whose parent's completed listing omits it", async () => {
    const gate = new SubagentGate({ max: 2, reconcileIntervalMs: 20 })
    const permit = await gate.acquire("parent")
    permit.bind("ses_gone")
    gate.setLivenessProbe({
      get: async () => parent(),
      list: async () => ({ data: [], cursor: { next: null } }),
    })
    await waitFor(() => gate.liveCount === 0)
    expect(gate.status().liveSessionIDs).toEqual([])
  })

  test("keeps a key present only on the second page of the listing", async () => {
    const gate = new SubagentGate({ max: 2, reconcileIntervalMs: 20 })
    const permit = await gate.acquire("parent")
    permit.bind("ses_second")
    const calls: Array<{ cursor?: string }> = []
    gate.setLivenessProbe({
      get: async () => parent(),
      list: async (input) => {
        calls.push({ ...(input.cursor !== undefined ? { cursor: input.cursor } : {}) })
        if (input.cursor === undefined) {
          return { data: [running("ses_first")], cursor: { next: "page-2" } }
        }
        return { data: [running("ses_second")], cursor: { next: null } }
      },
    })
    await waitFor(() => calls.length >= 2)
    await wait(50)
    expect(gate.liveCount).toBe(1)
    expect(gate.status().liveSessionIDs).toEqual(["ses_second"])
  })

  test("a list read that throws drops nothing", async () => {
    const gate = new SubagentGate({ max: 2, reconcileIntervalMs: 20 })
    const permit = await gate.acquire("parent")
    permit.bind("ses_child")
    let calls = 0
    gate.setLivenessProbe({
      get: async ({ sessionID }) => (sessionID === "parent" ? parent() : running(sessionID)),
      list: async () => {
        calls += 1
        throw new Error("listing failed")
      },
    })
    await waitFor(() => calls >= 2)
    expect(gate.liveCount).toBe(1)
  })

  test("a list read that times out drops nothing and still arms the next interval", async () => {
    const gate = new SubagentGate({ max: 2, reconcileIntervalMs: 20, lookupTimeoutMs: 25 })
    const permit = await gate.acquire("parent")
    permit.bind("ses_child")
    let calls = 0
    gate.setLivenessProbe({
      get: async ({ sessionID }) => (sessionID === "parent" ? parent() : running(sessionID)),
      list: async () => {
        calls += 1
        return new Promise(() => {})
      },
    })
    await waitFor(() => calls >= 1)
    // The read is abandoned past the lookup timeout; the key stays and the
    // next interval arms.
    await waitFor(() => calls >= 2, 1_500)
    expect(gate.liveCount).toBe(1)
  })

  test("a listing that never reaches a null cursor drops nothing", async () => {
    const gate = new SubagentGate({ max: 2, reconcileIntervalMs: 20, lookupTimeoutMs: 25 })
    const permit = await gate.acquire("parent")
    permit.bind("ses_child")
    let calls = 0
    gate.setLivenessProbe({
      get: async ({ sessionID }) => (sessionID === "parent" ? parent() : running(sessionID)),
      list: async () => {
        calls += 1
        return { data: [], cursor: { next: "again" } }
      },
    })
    await waitFor(() => calls >= 2)
    expect(gate.liveCount).toBe(1)
  })

  test("a get that throws, times out, or yields no record drops nothing", async () => {
    for (const failure of ["throw", "timeout", "none"] as const) {
      const gate = new SubagentGate({ max: 2, reconcileIntervalMs: 20, lookupTimeoutMs: 25 })
      const permit = await gate.acquire("parent")
      permit.bind("ses_child")
      let reads = 0
      gate.setLivenessProbe({
        // An unscoped parent sends the gate to the per-key get fallback.
        get: async () => {
          reads += 1
          if (failure === "throw") throw new Error("read failed")
          if (failure === "timeout") return new Promise(() => {})
          return undefined
        },
        list: async () => ({ data: [], cursor: { next: null } }),
      })
      await waitFor(() => reads >= 2)
      expect(gate.liveCount).toBe(1)
      gate.cancelAll()
    }
  })

  test("an unreadable parent listing whose per-key get reports the child stopped drops the key", async () => {
    const gate = new SubagentGate({ max: 2, reconcileIntervalMs: 20 })
    const permit = await gate.acquire("parent")
    permit.bind("ses_child")
    let listCalls = 0
    gate.setLivenessProbe({
      get: async ({ sessionID }) => (sessionID === "parent" ? parent() : stopped(sessionID)),
      list: async () => {
        listCalls += 1
        throw new Error("listing failed")
      },
    })
    await waitFor(() => gate.liveCount === 0)
    expect(listCalls).toBeGreaterThan(0)
  })

  test("drops a record marked time.archived", async () => {
    const gate = new SubagentGate({ max: 2, reconcileIntervalMs: 20 })
    const permit = await gate.acquire("parent")
    permit.bind("ses_archived")
    gate.setLivenessProbe({
      get: async () => parent(),
      list: async () => ({
        data: [running("ses_archived", { time: { busy: 2, idle: 1, archived: 123 } })],
        cursor: { next: null },
      }),
    })
    await waitFor(() => gate.liveCount === 0)
  })

  test("status and liveCount answer synchronously while a round runs", async () => {
    const gate = new SubagentGate({ max: 2, reconcileIntervalMs: 20, lookupTimeoutMs: 500 })
    const permit = await gate.acquire("parent")
    permit.bind("ses_child")
    let release: () => void = () => {}
    const blocked = new Promise<void>((resolve) => {
      release = resolve
    })
    let listed = false
    gate.setLivenessProbe({
      get: async () => parent(),
      list: async () => {
        listed = true
        await blocked
        return { data: [running("ses_child")], cursor: { next: null } }
      },
    })
    await waitFor(() => listed)
    expect(gate.status().live).toBe(1)
    expect(gate.liveCount).toBe(1)
    release()
    await wait(10)
    gate.cancelAll()
  })

  test("the probe's list receives the recorded parent's location directory", async () => {
    const gate = new SubagentGate({ max: 2, reconcileIntervalMs: 20 })
    const permit = await gate.acquire("parent")
    permit.bind("ses_child")
    const inputs: Array<{ parentID: string; directory?: string }> = []
    gate.setLivenessProbe({
      get: async () => parent("/repo/worktree"),
      list: async (input) => {
        inputs.push({ parentID: input.parentID, ...(input.directory !== undefined ? { directory: input.directory } : {}) })
        return { data: [running("ses_child")], cursor: { next: null } }
      },
    })
    await waitFor(() => inputs.length > 0)
    expect(inputs[0]).toEqual({ parentID: "parent", directory: "/repo/worktree" })
  })

  test("a parent whose record reports no location drops no key when the listing omits it", async () => {
    const gate = new SubagentGate({ max: 2, reconcileIntervalMs: 20 })
    const permit = await gate.acquire("parent")
    permit.bind("ses_child")
    let listCalls = 0
    gate.setLivenessProbe({
      get: async ({ sessionID }) =>
        sessionID === "parent" ? parent(null) : running(sessionID),
      list: async () => {
        listCalls += 1
        return { data: [], cursor: { next: null } }
      },
    })
    await wait(80)
    expect(gate.liveCount).toBe(1)
    expect(listCalls).toBe(0)
  })

  test("a parent with one running unbound child and one pending launch binds that child", async () => {
    const gate = new SubagentGate({ max: 2, reconcileIntervalMs: 20 })
    const permit = await gate.acquire("parent")
    gate.setLivenessProbe({
      get: async () => parent(),
      list: async () => ({ data: [running("ses_running")], cursor: { next: null } }),
    })
    await waitFor(() => gate.liveCount === 1 && gate.status().live === 1)
    expect(gate.status().liveSessionIDs).toEqual(["ses_running"])
    expect(gate.status().permits).toBe(1)
    // The permit object is now bound to the running child.
    gate.releaseSession("ses_running")
    expect(gate.liveCount).toBe(0)
    permit.release()
  })

  test("more pending launches than running children drops the excess past the grace window, oldest first", async () => {
    const gate = new SubagentGate({ max: 3, reconcileIntervalMs: 25 })
    const first = await gate.acquire("parent")
    const second = await gate.acquire("parent")
    const third = await gate.acquire("parent")
    gate.setLivenessProbe({
      get: async () => parent(),
      list: async () => ({ data: [running("ses_run")], cursor: { next: null } }),
    })
    await waitFor(() => gate.status().live === 1 && gate.liveCount === 1, 1_500)
    expect(gate.status().liveSessionIDs).toEqual(["ses_run"])
    // The newest launch bound the running child; the two oldest were dropped,
    // so their release is inert and the newest release frees the key.
    first.release()
    second.release()
    expect(gate.liveCount).toBe(1)
    third.release()
    expect(gate.liveCount).toBe(0)
  })

  test("a launch whose child is not yet in its parent's listing stays pending within one interval of its launch", async () => {
    const gate = new SubagentGate({ max: 3, reconcileIntervalMs: 80 })
    const bound = await gate.acquire("parent")
    bound.bind("ses_keep")
    await wait(30)
    const pending = await gate.acquire("parent")
    let rounds = 0
    gate.setLivenessProbe({
      get: async () => parent(),
      list: async () => {
        rounds += 1
        return { data: [running("ses_keep")], cursor: { next: null } }
      },
    })
    // The round lands less than one interval after the pending launch.
    await waitFor(() => rounds >= 1)
    expect(gate.status().permits).toBe(2)
    expect(gate.status().live).toBe(1)
    pending.release()
    gate.releaseSession("ses_keep")
  })

  test("a pending launch with the unknown launching ID keeps its permit with no listing read", async () => {
    const gate = new SubagentGate({ max: 2, reconcileIntervalMs: 20 })
    const permit = await gate.acquire("unknown")
    let listCalls = 0
    let getCalls = 0
    gate.setLivenessProbe({
      get: async () => {
        getCalls += 1
        return parent()
      },
      list: async () => {
        listCalls += 1
        return { data: [], cursor: { next: null } }
      },
    })
    await wait(80)
    expect(gate.status().permits).toBe(1)
    expect(gate.status().live).toBe(0)
    expect(listCalls).toBe(0)
    expect(getCalls).toBe(0)
    permit.release()
  })

  test("an adopted gate reconciles through the probe the adopting instance supplied", async () => {
    const gate = new SubagentGate({ max: 2, reconcileIntervalMs: 20 })
    const permit = await gate.acquire("parent")
    permit.bind("ses_child")
    let oldCalls = 0
    gate.setLivenessProbe({
      get: async () => {
        oldCalls += 1
        return parent()
      },
      list: async () => ({ data: [running("ses_child")], cursor: { next: null } }),
    })
    await wait(30)
    let newCalls = 0
    gate.setLivenessProbe({
      get: async () => {
        newCalls += 1
        return parent()
      },
      list: async () => {
        newCalls += 1
        return { data: [stopped("ses_child")], cursor: { next: null } }
      },
    })
    await waitFor(() => gate.liveCount === 0)
    expect(newCalls).toBeGreaterThan(0)
  })

  test("the reconciler timer is cleared in cancelAll, unref'd, and re-arms after an abandoned read", async () => {
    const gate = new SubagentGate({ max: 2, reconcileIntervalMs: 20, lookupTimeoutMs: 25 })
    const originalSetTimeout = globalThis.setTimeout
    const armedTimers: Array<{ timer: any; ms: number }> = []
    globalThis.setTimeout = ((fn: any, ms?: number, ...args: any[]) => {
      const timer = originalSetTimeout(fn, ms, ...args)
      if (ms === 20) armedTimers.push({ timer, ms })
      return timer
    }) as typeof setTimeout
    try {
      const permit = await gate.acquire("parent")
      permit.bind("ses_child")
      let listCalls = 0
      gate.setLivenessProbe({
        get: async ({ sessionID }) => (sessionID === "parent" ? parent() : running(sessionID)),
        list: async () => {
          listCalls += 1
          return new Promise(() => {})
        },
      })
      await waitFor(() => armedTimers.length >= 1)
      expect(armedTimers[0].timer.hasRef()).toBe(false)
      await waitFor(() => listCalls >= 2, 1_500)
      // The second round proves the next interval was armed after the first
      // read was abandoned past the lookup timeout.
      expect(armedTimers.length).toBeGreaterThanOrEqual(2)
      gate.cancelAll()
      expect(gate.reconcileArmed).toBe(false)
    } finally {
      globalThis.setTimeout = originalSetTimeout
      gate.cancelAll()
    }
  })

  test("on a fixture child tree liveSessionIDs equals the running children at one instant", async () => {
    const gate = new SubagentGate({ max: 6, reconcileIntervalMs: 20 })
    const a = await gate.acquire("parent")
    const b = await gate.acquire("parent")
    const c = await gate.acquire("parent")
    const pending = await gate.acquire("parent")
    a.bind("ses_run1")
    b.bind("ses_stopped")
    c.bind("ses_archived")
    expect(pending).toBeDefined()
    const tree: Array<{ id: string; parentID: string; time: { busy: number; idle: number; archived?: number } }> = [
      running("ses_run1"),
      running("ses_run2"),
      stopped("ses_stopped"),
      running("ses_archived", { time: { busy: 2, idle: 1, archived: 1 } }),
    ]
    gate.setLivenessProbe({
      get: async () => parent(),
      list: async () => ({ data: tree, cursor: { next: null } }),
    })
    await waitFor(() => gate.liveCount === 2 && gate.status().live === 2)
    const runningIDs = tree
      .filter((record) => record.time.archived === undefined && record.time.busy > record.time.idle)
      .map((record) => record.id)
      .sort()
    expect([...gate.status().liveSessionIDs].sort()).toEqual(runningIDs)
    expect(gate.status().live).toBe(runningIDs.length)
    gate.cancelAll()
  })

  test("a launch whose child is not yet identified shows in permits without a live entry until the next round", async () => {
    const gate = new SubagentGate({ max: 2, reconcileIntervalMs: 30 })
    const permit = await gate.acquire("parent")
    expect(gate.status().permits).toBe(1)
    expect(gate.status().live).toBe(0)
    expect(gate.status().liveSessionIDs).toEqual([])
    gate.setLivenessProbe({
      get: async () => parent(),
      list: async () => ({ data: [running("ses_child")], cursor: { next: null } }),
    })
    await waitFor(() => gate.status().live === 1)
    expect(gate.status().permits).toBe(1)
    expect(gate.status().liveSessionIDs).toEqual(["ses_child"])
    permit.release()
    expect(gate.liveCount).toBe(0)
  })
})
