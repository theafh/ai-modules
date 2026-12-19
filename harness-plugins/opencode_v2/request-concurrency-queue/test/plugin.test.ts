import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import plugin, { configSnapshot, loadConfigFile, resolveProviderLimits, saveConfig } from "../src/index.js"
import type { StatusSnapshot, Summary, TransitionRecord } from "../src/rpc.js"
import { adoptStore, clearGlobalStore, globalStore } from "../src/store.js"
import { PANEL_TRANSITION_LIMIT } from "../src/status.js"

process.env.OPENCODE_REQUEST_CONCURRENCY_CONFIG = "/nonexistent/request-concurrency-queue.json"

type Hook = (event: any) => Promise<void> | void

/** Resolves after the microtask queue drains, so chained promises settle. */
function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitFor(check: () => boolean, timeoutMs = 1_500): Promise<void> {
  const started = Date.now()
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error("condition not met in time")
    await wait(5)
  }
}

/**
 * A push-driven async iterable standing in for the server's event
 * subscription. The plugin reads it with `for await`, so a test pushes one
 * event and the loop body runs as if the server had emitted it.
 */
interface EventStream {
  push(type: string, sessionID: string): void
  close(): void
  iterator: AsyncIterableIterator<unknown>
}

function makeEventStream(): EventStream {
  const queue: unknown[] = []
  const waiters: Array<(result: IteratorResult<unknown>) => void> = []
  let closed = false

  function close(): void {
    closed = true
    while (waiters.length > 0) {
      const waiter = waiters.shift()
      waiter?.({ value: undefined, done: true })
    }
  }

  function push(type: string, sessionID: string): void {
    if (closed) return
    const event = { type, data: { sessionID } }
    const waiter = waiters.shift()
    if (waiter) waiter({ value: event, done: false })
    else queue.push(event)
  }

  const iterator: AsyncIterableIterator<unknown> = {
    next() {
      const queued = queue.shift()
      if (queued !== undefined) return Promise.resolve({ value: queued, done: false })
      if (closed) return Promise.resolve({ value: undefined, done: true })
      return new Promise((resolve) => waiters.push(resolve))
    },
    return() {
      close()
      return Promise.resolve({ value: undefined, done: true })
    },
    [Symbol.asyncIterator]() {
      return iterator
    },
  }

  return { push, close, iterator }
}

interface TestRpc {
  definition: () => any
  handlers: () => any
  registration: () => any
  /** How many `changed` events the registration has emitted. */
  emitCount: () => number
}

interface TestSessionOverride {
  parentID?: string | null
  outcome?: "succeeded" | "failed" | "interrupted" | null
  time?: { busy?: number | null; idle?: number | null; archived?: number | null }
  location?: { directory?: string }
}

interface TestSessions {
  overrides: Map<string, TestSessionOverride>
  children: Map<string, any[]>
  listCalls: Array<{ parentID?: string; directory?: string; cursor?: string }>
  setList: (impl: ((input: any) => Promise<any> | any) | undefined) => void
  setGet: (impl: ((input: any) => Promise<any> | any) | undefined) => void
}

interface TestContext {
  hooks: Map<string, Hook>
  tools: Map<string, any>
  /** Emits one server event, as the real subscription would deliver it. */
  emit: (type: string, sessionID: string) => Promise<void>
  /** The type filter and abort signal the plugin passed to `subscribe`. */
  subscriptions: Array<{ types: readonly string[]; signal?: AbortSignal }>
  /** Session IDs the plugin asked the runtime to resolve. */
  sessionGets: string[]
  sessions: TestSessions
  rpc: TestRpc
  cleanup: () => Promise<void>
}

function makeContext(options: Record<string, unknown>): any {
  const hooks = new Map<string, Hook>()
  const tools = new Map<string, any>()
  const stream = makeEventStream()
  const subscriptions: Array<{ types: readonly string[]; signal?: AbortSignal }> = []
  const emits: Array<{ name: string; data: unknown }> = []
  const sessionGets: string[] = []
  const overrides = new Map<string, TestSessionOverride>()
  const children = new Map<string, any[]>()
  const listCalls: Array<{ parentID?: string; directory?: string; cursor?: string }> = []
  let listImpl: ((input: any) => Promise<any> | any) | undefined
  let getImpl: ((input: any) => Promise<any> | any) | undefined
  const sessions: TestSessions = {
    overrides,
    children,
    listCalls,
    setList: (impl) => {
      listImpl = impl
    },
    setGet: (impl) => {
      getImpl = impl
    },
  }
  let definition: unknown
  let handlers: unknown
  let registration: unknown
  const rpc = {
    register: async (nextDefinition: unknown, nextHandlers: unknown) => {
      definition = nextDefinition
      handlers = nextHandlers
      registration = {
        events: {
          emit: async (name: string, data: unknown) => {
            emits.push({ name, data })
          },
        },
        dispose: async () => {},
      }
      return registration
    },
  }
  return {
    options,
    hooks,
    tools,
    subscriptions,
    sessionGets,
    sessions,
    rpc: {
      register: rpc.register,
      definition: () => definition,
      handlers: () => handlers,
      registration: () => registration,
      emitCount: () => emits.length,
    },
    emit: (type: string, sessionID: string) => stream.push(type, sessionID),
    session: {
      hook: async (name: string, callback: Hook) => {
        hooks.set(name, callback)
        return { dispose: async () => {} }
      },
      get: async ({ sessionID }: { sessionID: string }) => {
        sessionGets.push(sessionID)
        if (getImpl) return await getImpl({ sessionID })
        const override = overrides.get(sessionID)
        return {
          id: sessionID,
          title: `Work in ${sessionID}`,
          agent: "build",
          parentID: override && "parentID" in override ? override.parentID : "parent",
          outcome: override?.outcome ?? null,
          location: override?.location ?? { directory: `/work/${sessionID}` },
          time: override?.time ?? { created: 0, updated: 0, busy: 2, idle: 1 },
        }
      },
      list: async (input: { parentID?: string; directory?: string; cursor?: string }) => {
        listCalls.push({ ...input })
        if (listImpl) return await listImpl(input)
        return { data: children.get(input.parentID ?? "") ?? [], cursor: { next: null } }
      },
    },
    tool: {
      transform: async (callback: (editor: any) => void) => {
        const editor = {
          list: () => [...tools.values()],
          get: (id: string) => tools.get(id),
          add: (tool: any) => tools.set(tool.name, tool),
          update: (id: string, update: (tool: any) => void) => {
            const tool = tools.get(id)
            if (tool) update(tool)
          },
          remove: (id: string) => tools.delete(id),
        }
        callback(editor)
        return { dispose: async () => {} }
      },
    },
    event: {
      subscribe: ({ types, signal }: { types: readonly string[]; signal?: AbortSignal }) => {
        subscriptions.push({ types, signal })
        // End the stream when the plugin aborts, so its dispose path settles
        // exactly as it does against the real subscription.
        if (signal) {
          if (signal.aborted) stream.close()
          else signal.addEventListener("abort", () => stream.close(), { once: true })
        }
        return stream.iterator
      },
    },
  }
}

async function setup(
  options: Record<string, unknown>,
  seedTools?: (tools: Map<string, any>) => void,
): Promise<TestContext> {
  // Tests dispose and re-create quickly, so they opt out of the reload grace.
  const ctx = makeContext({ reloadGraceMs: 0, ...options })
  seedTools?.(ctx.tools)
  const cleanup = await plugin.setup(ctx)
  return {
    hooks: ctx.hooks,
    tools: ctx.tools,
    subscriptions: ctx.subscriptions,
    sessionGets: ctx.sessionGets,
    sessions: ctx.sessions,
    rpc: ctx.rpc,
    emit: async (type: string, sessionID: string) => {
      ctx.emit(type, sessionID)
      // The plugin's loop body runs on the microtask queue after the value is
      // delivered, so a test must yield before asserting on released state.
      await tick()
    },
    cleanup: async () => {
      await cleanup?.()
    },
  }
}

function request(url: string, signal?: AbortSignal): Request {
  return new Request(url, { signal })
}

/**
 * Sets up the plugin with a temporary config file carrying the given relay
 * block, so gateway mode is enabled through the file exactly as a deployed
 * directory install enables it. Cleanup restores the config path and removes
 * the temporary directory.
 */
async function setupRelay(
  relay: Record<string, unknown>,
  options: Record<string, unknown> = {},
  extraFile: Record<string, unknown> = {},
  seedTools?: (tools: Map<string, any>) => void,
): Promise<TestContext> {
  const dir = mkdtempSync(join(tmpdir(), "rcq-relay-"))
  const file = join(dir, "request-concurrency-queue.json")
  writeFileSync(file, JSON.stringify({ ...extraFile, relay }))
  const previous = process.env.OPENCODE_REQUEST_CONCURRENCY_CONFIG
  process.env.OPENCODE_REQUEST_CONCURRENCY_CONFIG = file
  let ctx: TestContext
  try {
    ctx = await setup(options, seedTools)
  } catch (error) {
    process.env.OPENCODE_REQUEST_CONCURRENCY_CONFIG = previous
    rmSync(dir, { recursive: true, force: true })
    throw error
  }
  const innerCleanup = ctx.cleanup
  return {
    ...ctx,
    cleanup: async () => {
      try {
        await innerCleanup()
      } finally {
        process.env.OPENCODE_REQUEST_CONCURRENCY_CONFIG = previous
        rmSync(dir, { recursive: true, force: true })
      }
    },
  }
}

/** A body request with headers a relay-bound request would carry. */
function relayRequest(
  url: string,
  body: string,
  headers: Record<string, string> = { authorization: "Bearer test-client-key" },
): Request {
  return new Request(url, { method: "POST", headers, body })
}

/**
 * Adopts the process-wide store with a scheduler lease shorter than the
 * operator floor, so a test can watch the admission lease fire. The plugin's
 * `resolveScheduler` rejects a below-floor lease from the config file and the
 * plugin options alike, so a release-path test builds the store directly and
 * `setup` then adopts it.
 */
function adoptShortLease(leaseMs: number, maxConcurrency = 1, providerID = "acme"): void {
  adoptStore(new Map([[providerID, maxConcurrency]]), new Map(), {
    contextCapacity: 0,
    auxiliaryLeaseMs: leaseMs,
  })
}

async function requestHook(
  hooks: Map<string, Hook>,
  sessionID: string,
  req: Request,
  providerID = "acme",
  kind = "primary",
  agent?: string,
): Promise<void> {
  const hook = hooks.get("http.request")
  if (!hook) throw new Error("missing http.request hook")
  await hook({
    sessionID,
    model: { providerID, id: "test" },
    kind,
    request: req,
    ...(agent !== undefined ? { agent } : {}),
  })
}

async function responseHook(
  hooks: Map<string, Hook>,
  sessionID: string,
  req: Request,
  body: string,
  providerID = "acme",
  kind = "primary",
): Promise<Response> {
  const hook = hooks.get("http.response")
  if (!hook) throw new Error("missing http.response hook")
  const event = {
    sessionID,
    model: { providerID, id: "test" },
    kind,
    request: req,
    response: new Response(body),
  }
  await hook(event)
  return event.response
}

async function statusSnapshot(
  rpc: TestRpc,
  options?: { location?: { directory: string } },
): Promise<StatusSnapshot> {
  const handlers = rpc.handlers()
  if (!handlers?.status) throw new Error("missing status handler")
  return handlers.status({}, options)
}

async function summaryPayload(
  rpc: TestRpc,
  options?: { location?: { directory: string } },
): Promise<Summary> {
  const handlers = rpc.handlers()
  if (!handlers?.summary) throw new Error("missing summary handler")
  return handlers.summary({}, options)
}

// Every test must start and end with no process-wide store, so one test's
// shared state cannot decide another's result.
afterEach(() => {
  clearGlobalStore()
})

describe("request-concurrency-queue plugin", () => {
  test("limits concurrent requests and releases when the response body ends", async () => {
    const { hooks, cleanup } = await setup({ maxConcurrency: 1, providers: ["acme"] })
    const a = request("https://example.test/a")
    const b = request("https://example.test/b")
    const c = request("https://example.test/c")

    await requestHook(hooks, "a", a)

    let bAcquired = false
    const bPromise = requestHook(hooks, "b", b).then(() => {
      bAcquired = true
    })
    let cAcquired = false
    const cPromise = requestHook(hooks, "c", c).then(() => {
      cAcquired = true
    })

    await Promise.resolve()
    expect(bAcquired).toBe(false)
    expect(cAcquired).toBe(false)

    const aResponse = await responseHook(hooks, "a", a, "a-body")
    expect(await aResponse.text()).toBe("a-body")
    await bPromise
    expect(bAcquired).toBe(true)
    expect(cAcquired).toBe(false)

    const bResponse = await responseHook(hooks, "b", b, "b-body")
    expect(await bResponse.text()).toBe("b-body")
    await cPromise
    expect(cAcquired).toBe(true)

    const cResponse = await responseHook(hooks, "c", c, "c-body")
    expect(await cResponse.text()).toBe("c-body")

    await cleanup()
  })

  test("the status snapshot follows acquire, queue, and release", async () => {
    const { hooks, rpc, cleanup } = await setup({ maxConcurrency: 1, providers: ["acme"] })

    expect(await statusSnapshot(rpc)).toEqual({
      providers: [{ providerID: "acme", active: 0, queued: 0, max: 1, ceiling: 1, sessions: 0, activeSessionIDs: [], utilization: 0, demand: 0, tokensAvailable: 0, tokensCapacity: 0, tokensPausedUntil: 0, blocked: { slots: 0, context: 0, budget: 0, breaker: 0, draining: 0 }, breaker: "closed", breakerRetryAfterMs: 0, stalls: 0 }],
      transitions: [],
    })

    const a = request("https://example.test/a")
    await requestHook(hooks, "a", a)
    expect((await statusSnapshot(rpc)).providers[0]).toMatchObject({
      active: 1,
      queued: 0,
      max: 1,
      utilization: 1,
      demand: 1,
    })

    const b = request("https://example.test/b")
    let bAcquired = false
    const bPromise = requestHook(hooks, "b", b).then(() => {
      bAcquired = true
    })
    await tick()
    expect((await statusSnapshot(rpc)).providers[0]).toMatchObject({
      active: 1,
      queued: 1,
      max: 1,
      utilization: 1,
      demand: 2,
    })

    const aResponse = await responseHook(hooks, "a", a, "a-body")
    await aResponse.text()
    await bPromise
    expect(bAcquired).toBe(true)
    expect((await statusSnapshot(rpc)).providers[0]).toMatchObject({ active: 1, queued: 0 })

    const bResponse = await responseHook(hooks, "b", b, "b-body")
    await bResponse.text()
    expect((await statusSnapshot(rpc)).providers[0]).toMatchObject({ active: 0, queued: 0 })

    await cleanup()
  })

  test("the status snapshot resolves a session from the rendered feed", async () => {
    const { hooks, rpc, sessionGets, cleanup } = await setup({ maxConcurrency: 2, providers: ["acme"] })

    await requestHook(hooks, "a", request("https://example.test/a"))

    const snapshot = await statusSnapshot(rpc)
    expect(snapshot.providers[0]).toMatchObject({ active: 1, sessions: 1, activeSessionIDs: ["a"] })
    expect(snapshot.transitions.map((transition) => transition.sessionID)).toContain("a")
    expect(snapshot.sessionDetails).toEqual([
      { sessionID: "a", title: "Work in a", agent: "build", directory: "/work/a", parentID: "parent" },
    ])
    expect(sessionGets).toEqual(["a"])

    await cleanup()
  })

  test("a slot holder outside the rendered window stays detail-less", async () => {
    const { hooks, rpc, sessionGets, cleanup } = await setup({ maxConcurrency: 2, providers: ["acme"] })
    await requestHook(hooks, "slot", request("https://example.test/slot"))
    const store = globalStore()!
    for (let index = 0; index < PANEL_TRANSITION_LIMIT; index += 1) {
      store.transitions.append({
        timestamp: Date.now(),
        providerID: "acme",
        kind: "released",
        sessionID: `synthetic-${index}`,
        active: 1,
        queued: 0,
      } satisfies TransitionRecord)
    }

    const snapshot = await statusSnapshot(rpc)
    expect(sessionGets).not.toContain("slot")
    expect(snapshot.sessionDetails?.map((detail) => detail.sessionID)).not.toContain("slot")

    await cleanup()
  })

  test("the summary performs no session lookup and carries no feed", async () => {
    const { hooks, rpc, sessionGets, cleanup } = await setup({ maxConcurrency: 1, providers: ["acme"] })
    await requestHook(hooks, "a", request("https://example.test/a"))

    const summary = await summaryPayload(rpc)
    expect(sessionGets).toEqual([])
    expect(summary).not.toHaveProperty("transitions")
    expect(summary).not.toHaveProperty("sessionDetails")
    expect(Object.keys(summary).sort()).toEqual(["providers"])
    expect(summary.providers[0]).toMatchObject({ providerID: "acme", sessions: 1, active: 1 })

    await cleanup()
  })

  test("the summary does not copy the retained transition buffer", async () => {
    const { hooks, rpc, cleanup } = await setup({ maxConcurrency: 1, providers: ["acme"] })
    await requestHook(hooks, "a", request("https://example.test/a"))
    const store = globalStore()!
    const original = store.transitions.recent.bind(store.transitions)
    let recentCalls = 0
    store.transitions.recent = () => {
      recentCalls += 1
      return original()
    }
    try {
      await summaryPayload(rpc)
      expect(recentCalls).toBe(0)
    } finally {
      store.transitions.recent = original
    }
    await cleanup()
  })

  test("the summary RPC output schema is the summary shape", async () => {
    const { rpc, cleanup } = await setup({ maxConcurrency: 1, providers: ["acme"] })
    try {
      const method = rpc.definition().methods.summary
      expect(method.input).toEqual({ type: "object", properties: {}, additionalProperties: false })
      expect(method.output.required).toEqual(["providers"])
      expect(method.output.properties.providers.items.properties.providerID).toEqual({ type: "string" })
      expect(method.output.properties.subagents).toBeDefined()
      expect(method.output.properties.transitions).toBeUndefined()
    } finally {
      await cleanup()
    }
  })

  test("the subagent block schema requires live, active, permits, queued, max, capacity and carries liveSessionIDs", async () => {
    const { rpc, cleanup } = await setup({ maxConcurrency: 1, providers: ["acme"] })
    try {
      const schema = rpc.definition().methods.status.output.properties.subagents
      expect(schema.required).toEqual(["live", "active", "permits", "queued", "max", "capacity"])
      expect(schema.properties.live).toEqual({ type: "integer", minimum: 0 })
      expect(schema.properties.active).toEqual({ type: "integer", minimum: 0 })
      expect(schema.properties.permits).toEqual({ type: "integer", minimum: 0 })
      expect(schema.properties.liveSessionIDs).toEqual({
        type: "array",
        items: { type: "string" },
      })
      expect(schema.properties.calling).toBeUndefined()
      expect(schema.properties).not.toHaveProperty("calling")
    } finally {
      await cleanup()
    }
  })

  test("the status snapshot omits providers with no configured limit", async () => {
    const { hooks, rpc, cleanup } = await setup({ maxConcurrency: 1, providers: ["acme"] })

    await requestHook(hooks, "a", request("https://example.test/a"))
    await requestHook(hooks, "other", request("https://example.test/other"), "other")

    const snapshot = await statusSnapshot(rpc)
    expect(snapshot.providers.map((provider) => provider.providerID)).toEqual(["acme"])

    await cleanup()
  })

  test("emits changed exactly once per count-changing transition", async () => {
    const { hooks, rpc, cleanup } = await setup({ maxConcurrency: 1, providers: ["acme"] })
    const assertOneEmit = (step: string, previous: number): number => {
      const current = rpc.emitCount()
      expect({ step, emits: current - previous }).toEqual({ step, emits: 1 })
      return current
    }

    let count = rpc.emitCount()

    const a = request("https://example.test/a")
    await requestHook(hooks, "a", a)
    count = assertOneEmit("free-slot acquire", count)

    const bController = new AbortController()
    const b = request("https://example.test/b", bController.signal)
    const bPromise = requestHook(hooks, "b", b)
    await tick()
    count = assertOneEmit("join wait queue", count)

    bController.abort()
    await expect(bPromise).rejects.toThrow("aborted")
    count = assertOneEmit("queued-request abort", count)

    const c = request("https://example.test/c")
    const cPromise = requestHook(hooks, "c", c)
    await tick()
    count = assertOneEmit("third request queues", count)

    const aResponse = await responseHook(hooks, "a", a, "a-body")
    await aResponse.text()
    await cPromise
    count = assertOneEmit("release hands off to the waiter", count)

    const cResponse = await responseHook(hooks, "c", c, "c-body")
    await cResponse.text()
    assertOneEmit("release frees a slot with no waiter", count)

    await cleanup()
  })

  test("records each count-changing transition with the mapped kind and one changed emit", async () => {
    const { hooks, rpc, cleanup } = await setup({ maxConcurrency: 1, providers: ["acme"] })
    const entries = async (): Promise<string[]> =>
      (await statusSnapshot(rpc)).transitions.map((transition) => `${transition.kind}:${transition.sessionID}`)

    let before = rpc.emitCount()
    const a = request("https://example.test/a")
    await requestHook(hooks, "a", a)
    expect(await entries()).toEqual(["acquired:a"])
    expect(rpc.emitCount() - before).toBe(1)

    before = rpc.emitCount()
    const controller = new AbortController()
    const b = request("https://example.test/b", controller.signal)
    const bPromise = requestHook(hooks, "b", b)
    await tick()
    expect(await entries()).toEqual(["acquired:a", "queued:b"])
    expect(rpc.emitCount() - before).toBe(1)

    // A queued-request abort is `dequeued`, never `released` or `acquired`.
    before = rpc.emitCount()
    controller.abort()
    await expect(bPromise).rejects.toThrow("aborted")
    expect(await entries()).toEqual(["acquired:a", "queued:b", "dequeued:b"])
    expect(rpc.emitCount() - before).toBe(1)

    before = rpc.emitCount()
    const c = request("https://example.test/c")
    const cPromise = requestHook(hooks, "c", c)
    await tick()
    expect(await entries()).toEqual(["acquired:a", "queued:b", "dequeued:b", "queued:c"])
    expect(rpc.emitCount() - before).toBe(1)

    // Handoff stays one transition site: one changed emit, two buffer entries.
    before = rpc.emitCount()
    const aResponse = await responseHook(hooks, "a", a, "a-body")
    await aResponse.text()
    await cPromise
    expect(await entries()).toEqual([
      "acquired:a",
      "queued:b",
      "dequeued:b",
      "queued:c",
      "released:a",
      "acquired:c",
    ])
    expect(rpc.emitCount() - before).toBe(1)

    before = rpc.emitCount()
    const cResponse = await responseHook(hooks, "c", c, "c-body")
    await cResponse.text()
    expect((await entries()).at(-1)).toBe("released:c")
    expect(rpc.emitCount() - before).toBe(1)

    await cleanup()
  })

  test("each retained transition carries provider, counts, and session alongside its kind", async () => {
    const { hooks, rpc, cleanup } = await setup({ maxConcurrency: 1, providers: ["acme"] })

    const a = request("https://example.test/a")
    await requestHook(hooks, "a", a)
    const controller = new AbortController()
    const bPromise = requestHook(hooks, "b", request("https://example.test/b", controller.signal))
    await tick()
    controller.abort()
    await expect(bPromise).rejects.toThrow("aborted")

    const c = request("https://example.test/c")
    const cPromise = requestHook(hooks, "c", c)
    await tick()
    const aResponse = await responseHook(hooks, "a", a, "a-body")
    await aResponse.text()
    await cPromise
    const cResponse = await responseHook(hooks, "c", c, "c-body")
    await cResponse.text()

    const transitions = (await statusSnapshot(rpc)).transitions
    expect(new Set(transitions.map((transition) => transition.kind))).toEqual(
      new Set(["acquired", "queued", "released", "dequeued"]),
    )
    for (const transition of transitions) {
      const baseKeys = ["active", "kind", "providerID", "queued", "sessionID", "timestamp"]
      expect(Object.keys(transition).sort()).toEqual(
        transition.reason === undefined ? baseKeys : [...baseKeys, "reason"].sort(),
      )
      if (transition.kind === "queued") {
        expect(["slots", "context", "budget", "breaker", "draining"]).toContain(transition.reason ?? "")
      } else {
        expect(transition.reason).toBeUndefined()
      }
      expect(transition.providerID).toBe("acme")
      expect(transition.sessionID.length).toBeGreaterThan(0)
      expect(Number.isInteger(transition.active)).toBe(true)
      expect(Number.isInteger(transition.queued)).toBe(true)
      expect(Number.isInteger(transition.timestamp)).toBe(true)
    }

    await cleanup()
  })

  test("the status snapshot holds only identifiers, display metadata, and counts", async () => {
    const { hooks, rpc, cleanup } = await setup({ maxConcurrency: 1, providers: ["acme"] })
    await requestHook(hooks, "a", request("https://example.test/a"))

    const snapshot = await statusSnapshot(rpc)
    expect(Object.keys(snapshot).sort()).toEqual(["providers", "sessionDetails", "transitions"])
    for (const transition of snapshot.transitions) {
      const baseKeys = ["active", "kind", "providerID", "queued", "sessionID", "timestamp"]
      expect(Object.keys(transition).sort()).toEqual(
        transition.reason === undefined ? baseKeys : [...baseKeys, "reason"].sort(),
      )
    }
    // A session detail may carry the session record's own display metadata, and
    // nothing from the conversation: no prompt, message, or tool payload field.
    for (const detail of snapshot.sessionDetails ?? []) {
      for (const key of Object.keys(detail)) {
        expect(["sessionID", "title", "agent", "directory", "parentID"]).toContain(key)
      }
    }
    const feed = JSON.stringify(snapshot.transitions).toLowerCase()
    for (const forbidden of ["prompt", "message", "content", "tool", "arguments"]) {
      expect(feed).not.toContain(forbidden)
    }

    await cleanup()
  })

  test("the status RPC output schema carries the transition array", async () => {
    const { rpc, cleanup } = await setup({ maxConcurrency: 1, providers: ["acme"] })
    try {
      const output = rpc.definition().methods.status.output
      expect(output.required).toEqual(["providers", "transitions"])
      expect(output.properties.transitions).toMatchObject({ type: "array" })
      expect(output.properties.transitions.items.properties.kind.enum).toEqual([
        "acquired",
        "queued",
        "released",
        "dequeued",
      ])
      expect(output.properties.transitions.items.properties.reason.enum).toEqual([
        "slots",
        "context",
        "budget",
        "breaker",
        "draining",
      ])
      expect(output.properties.transitions.items.required).not.toContain("reason")
    } finally {
      await cleanup()
    }
  })

  test("does not gate providers outside the filter", async () => {
    const { hooks, cleanup } = await setup({ maxConcurrency: 1, providers: ["acme"] })
    const a = request("https://example.test/a")

    await requestHook(hooks, "a", a)
    await requestHook(hooks, "other", request("https://example.test/other"), "other")

    const aResponse = await responseHook(hooks, "a", a, "body")
    await aResponse.text()
    await cleanup()
  })

  test("retry releases the slot", async () => {
    const { hooks, cleanup } = await setup({ maxConcurrency: 1, providers: ["acme"] })
    const a = request("https://example.test/a")
    const b = request("https://example.test/b")

    await requestHook(hooks, "a", a)

    const retry = hooks.get("retry")
    if (!retry) throw new Error("missing retry hook")
    await retry({
      sessionID: "a",
      model: { providerID: "acme", id: "test" },
      error: {},
      attempt: 2,
      decision: { retry: true, delay: 1 },
    })

    await requestHook(hooks, "b", b)
    const bResponse = await responseHook(hooks, "b", b, "body")
    await bResponse.text()
    await cleanup()
  })

  test("a retry releases only the retrying session's slot", async () => {
    const { hooks, cleanup } = await setup({ maxConcurrency: 2, providers: ["acme"] })
    const a = request("https://example.test/a")
    const b = request("https://example.test/b")
    const c = request("https://example.test/c")
    const d = request("https://example.test/d")

    // Two sessions hold the provider's two slots.
    await requestHook(hooks, "a", a)
    await requestHook(hooks, "b", b)

    const retry = hooks.get("retry")
    if (!retry) throw new Error("missing retry hook")
    await retry({
      sessionID: "a",
      model: { providerID: "acme", id: "test" },
      error: {},
      attempt: 2,
      decision: { retry: true, delay: 1 },
    })

    // The retry frees session A's slot, so a new request acquires.
    let cAcquired = false
    const cPromise = requestHook(hooks, "c", c).then(() => {
      cAcquired = true
    })
    await tick()
    expect(cAcquired).toBe(true)

    // Session B's slot stays held, so a further request still waits.
    let dAcquired = false
    const dPromise = requestHook(hooks, "d", d).then(() => {
      dAcquired = true
    })
    await tick()
    expect(dAcquired).toBe(false)

    const bResponse = await responseHook(hooks, "b", b, "b-body")
    await bResponse.text()
    await dPromise
    expect(dAcquired).toBe(true)

    await cPromise
    await cleanup()
  })

  test("a retry releases the attempt it replaces, not an older one", async () => {
    const { hooks, cleanup } = await setup({ maxConcurrency: 2, providers: ["acme"] })
    const first = request("https://example.test/first")
    const second = request("https://example.test/second")
    const other = request("https://example.test/other")
    const further = request("https://example.test/further")

    // One session's two primary entries hold both slots. The second is the
    // attempt a retry would replace.
    await requestHook(hooks, "a", first)
    await requestHook(hooks, "a", second)

    const retry = hooks.get("retry")
    if (!retry) throw new Error("missing retry hook")
    await retry({
      sessionID: "a",
      model: { providerID: "acme", id: "test" },
      error: {},
      attempt: 2,
      decision: { retry: true, delay: 1 },
    })

    // The retry frees the attempt it replaces, so another session's request
    // acquires that slot.
    let otherAcquired = false
    const otherPromise = requestHook(hooks, "b", other).then(() => {
      otherAcquired = true
    })
    await otherPromise
    expect(otherAcquired).toBe(true)

    // The older entry stays held, so a further request waits until its response
    // ends.
    let furtherAcquired = false
    const furtherPromise = requestHook(hooks, "c", further).then(() => {
      furtherAcquired = true
    })
    await tick()
    expect(furtherAcquired).toBe(false)

    const firstResponse = await responseHook(hooks, "a", first, "first-body")
    await firstResponse.text()
    await furtherPromise
    expect(furtherAcquired).toBe(true)

    await cleanup()
  })

  test("an auxiliary retry releases its own slot and leaves a primary request's slot held", async () => {
    const { hooks, rpc, cleanup } = await setup({ maxConcurrency: 2, providers: ["acme"] })

    // Both requests hold a slot while a background compaction attempt is
    // retried.
    const primary = request("https://example.test/primary")
    await requestHook(hooks, "a", primary)
    await requestHook(hooks, "a", request("https://example.test/compact"), "acme", "compaction")
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(2)

    const retry = hooks.get("retry")
    if (!retry) throw new Error("missing retry hook")
    await retry({
      sessionID: "a",
      model: { providerID: "acme", id: "test" },
      error: { type: "provider.transport", message: "boom" },
      attempt: 2,
      decision: { retry: true, delay: 1 },
    })

    // The retry consumed the auxiliary record and released the compaction's own
    // slot, while the primary request still holds its slot.
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(1)
    let extraAcquired = false
    const extra = requestHook(hooks, "b", request("https://example.test/extra")).then(() => {
      extraAcquired = true
    })
    await extra
    expect(extraAcquired).toBe(true)

    const response = await responseHook(hooks, "a", primary, "body")
    await response.text()
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(1)
    await cleanup()
  })

  test("an auxiliary retry releases its own slot and leaves the primary record for a later retry", async () => {
    const { hooks, rpc, cleanup } = await setup({ maxConcurrency: 2, providers: ["acme"] })

    const primary = request("https://example.test/primary")
    await requestHook(hooks, "a", primary)
    await requestHook(hooks, "a", request("https://example.test/compact"), "acme", "compaction")
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(2)

    const retry = hooks.get("retry")
    if (!retry) throw new Error("missing retry hook")
    const event = {
      sessionID: "a",
      model: { providerID: "acme", id: "test" },
      error: {},
      attempt: 2,
      decision: { retry: true, delay: 1 },
    }

    // The first retry consumes the auxiliary record and releases its own slot.
    await retry(event)
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(1)

    // The primary record survived the auxiliary attempt, so the next retry
    // finds it newest and releases it.
    await retry(event)
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(0)

    await cleanup()
  })

  test("an auxiliary retry frees its slot immediately while a concurrent primary stays held", async () => {
    adoptShortLease(5_000, 2)
    const { hooks, rpc, cleanup } = await setup({ maxConcurrency: 2, providers: ["acme"] })

    // The auxiliary attempt is newest, so the retry releases its own slot
    // immediately rather than waiting for the 5 s admission lease.
    const primary = request("https://example.test/primary")
    await requestHook(hooks, "a", primary)
    await requestHook(hooks, "a", request("https://example.test/title"), "acme", "title")
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(2)

    const retry = hooks.get("retry")
    if (!retry) throw new Error("missing retry hook")
    const event = {
      sessionID: "a",
      model: { providerID: "acme", id: "test" },
      error: { type: "provider.transport", message: "Timed out waiting for response headers" },
      attempt: 2,
      decision: { retry: true, delay: 1 },
    }
    await retry(event)
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(1)

    // The freed auxiliary slot admits a third request at once, proving the
    // release did not wait for the lease.
    let extraAcquired = false
    const extra = requestHook(hooks, "b", request("https://example.test/extra")).then(() => {
      extraAcquired = true
    })
    await extra
    expect(extraAcquired).toBe(true)

    // The primary record survived, so its own retry still releases its slot.
    await retry(event)
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(1)

    await cleanup()
  })

  test("a retry after a later primary attempt releases the primary slot and keeps the older auxiliary held", async () => {
    adoptShortLease(5_000, 2)
    const { hooks, rpc, cleanup } = await setup({ maxConcurrency: 2, providers: ["acme"] })

    // The auxiliary attempt is recorded first, the primary attempt after it.
    const title = request("https://example.test/title")
    await requestHook(hooks, "a", title, "acme", "title")
    await requestHook(hooks, "a", request("https://example.test/primary"))
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(2)

    const retry = hooks.get("retry")
    if (!retry) throw new Error("missing retry hook")
    await retry({
      sessionID: "a",
      model: { providerID: "acme", id: "test" },
      error: { type: "provider.transport", message: "stalled" },
      attempt: 2,
      decision: { retry: true, delay: 1 },
    })

    // The newest attempt is the primary's, so its slot is freed while the older
    // auxiliary slot stays held.
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(1)

    // The older auxiliary slot is freed by its own response, not by the retry.
    const titleResponse = await responseHook(hooks, "a", title, "ok", "acme", "title")
    await titleResponse.text()
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(0)

    await cleanup()
  })

  test("a shadowed primary is released by idle and leaves no attempt record", async () => {
    const { hooks, rpc, emit, cleanup } = await setup({ maxConcurrency: 2, providers: ["acme"] })

    const primary = request("https://example.test/primary")
    await requestHook(hooks, "a", primary)
    await requestHook(hooks, "a", request("https://example.test/compact"), "acme", "compaction")
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(2)

    // Both entries outlive the auxiliary attempt, and the idle path frees them.
    await emit("session.idle", "a")
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(0)

    // No attempt record survives the session, so the retry after idle consumes
    // nothing and cannot count a stall.
    const retry = hooks.get("retry")
    if (!retry) throw new Error("missing retry hook")
    await retry({
      sessionID: "a",
      model: { providerID: "acme", id: "test" },
      error: { type: "provider.transport", message: "stalled" },
      attempt: 2,
      decision: { retry: true, delay: 1 },
    })
    const provider = (await statusSnapshot(rpc)).providers[0]
    expect(provider.active).toBe(0)
    expect(provider.stalls).toBe(0)

    // The freed slot admits the next request normally.
    await requestHook(hooks, "b", request("https://example.test/b"))
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(1)

    await cleanup()
  })

  test("a failed auxiliary response keeps its record so its retry cannot free the primary", async () => {
    const { hooks, rpc, cleanup } = await setup({ maxConcurrency: 2, providers: ["acme"] })

    const primary = request("https://example.test/primary")
    await requestHook(hooks, "a", primary)
    const compact = request("https://example.test/compact")
    await requestHook(hooks, "a", compact, "acme", "compaction")
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(2)

    // A 429 is an error status, so the auxiliary's record must survive it. Its
    // body ending still frees its own slot.
    const failed = await responseHookWith(
      hooks,
      "a",
      compact,
      { status: 429, headers: { "retry-after": "30" } },
      "acme",
      JSON.stringify({ error: { code: "rate_limit_exceeded" } }),
      "compaction",
    )
    await failed.text()
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(1)

    const retry = hooks.get("retry")
    if (!retry) throw new Error("missing retry hook")
    await retry({
      sessionID: "a",
      model: { providerID: "acme", id: "test" },
      error: { status: 429 },
      attempt: 2,
      decision: { retry: true, delay: 1 },
    })

    // The auxiliary retry consumed its own record and left the streaming
    // primary's slot held.
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(1)

    // A later retry then finds the primary record newest and releases it.
    await retry({
      sessionID: "a",
      model: { providerID: "acme", id: "test" },
      error: {},
      attempt: 3,
      decision: { retry: true, delay: 1 },
    })
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(0)

    await cleanup()
  })

  test("a completed 2xx auxiliary response prunes its record", async () => {
    const { hooks, rpc, cleanup } = await setup({ maxConcurrency: 2, providers: ["acme"] })

    const primary = request("https://example.test/primary")
    await requestHook(hooks, "a", primary)
    const title = request("https://example.test/title")
    await requestHook(hooks, "a", title, "acme", "title")
    const completed = await responseHook(hooks, "a", title, "title-body", "acme", "title")
    expect(await completed.text()).toBe("title-body")

    // The completed title cannot be retried, so its record is gone and its slot
    // is free; the retry consumes the primary record instead.
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(1)
    const retry = hooks.get("retry")
    if (!retry) throw new Error("missing retry hook")
    await retry({
      sessionID: "a",
      model: { providerID: "acme", id: "test" },
      error: {},
      attempt: 2,
      decision: { retry: true, delay: 1 },
    })
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(0)

    await cleanup()
  })

  test("a 2xx auxiliary response whose body fails keeps its record for its retry", async () => {
    const { hooks, rpc, cleanup } = await setup({ maxConcurrency: 2, providers: ["acme"] })

    const primary = request("https://example.test/primary")
    await requestHook(hooks, "a", primary)
    const compact = request("https://example.test/compact")
    await requestHook(hooks, "a", compact, "acme", "compaction")

    // The headers arrive with a 2xx status, then the body fails mid-stream, the
    // ordinary shape of a network failure after the headers.
    const responseHook = hooks.get("http.response")
    if (!responseHook) throw new Error("missing http.response hook")
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new Error("reset after headers"))
      },
    })
    const event = {
      sessionID: "a",
      model: { providerID: "acme", id: "test" },
      kind: "compaction",
      request: compact,
      response: new Response(body, { status: 200 }),
    }
    await responseHook(event)
    await expect(event.response.text()).rejects.toThrow("reset after headers")

    // The failed body keeps the auxiliary's record, so the retry that follows
    // it consumes that record and leaves the streaming primary's slot held.
    const retry = hooks.get("retry")
    if (!retry) throw new Error("missing retry hook")
    await retry({
      sessionID: "a",
      model: { providerID: "acme", id: "test" },
      error: { type: "provider.transport", message: "reset after headers" },
      attempt: 2,
      decision: { retry: true, delay: 1 },
    })
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(1)

    // A later retry then finds the primary record newest and releases it.
    await retry({
      sessionID: "a",
      model: { providerID: "acme", id: "test" },
      error: {},
      attempt: 3,
      decision: { retry: true, delay: 1 },
    })
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(0)

    await cleanup()
  })

  test("a released primary leaves no attempt record for a later retry", async () => {
    const { hooks, rpc, cleanup } = await setup({ maxConcurrency: 1, providers: ["acme"] })

    const primary = request("https://example.test/primary")
    await requestHook(hooks, "a", primary)
    const response = await responseHook(hooks, "a", primary, "body")
    await response.text()
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(0)

    // The completed request's record is spent, so a retry releases nothing and
    // counts no stall.
    const retry = hooks.get("retry")
    if (!retry) throw new Error("missing retry hook")
    await retry({
      sessionID: "a",
      model: { providerID: "acme", id: "test" },
      error: { type: "provider.transport", message: "stalled" },
      attempt: 2,
      decision: { retry: true, delay: 1 },
    })
    const provider = (await statusSnapshot(rpc)).providers[0]
    expect(provider.active).toBe(0)
    expect(provider.stalls).toBe(0)

    // The next request is admitted normally.
    await requestHook(hooks, "b", request("https://example.test/b"))
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(1)

    await cleanup()
  })

  test("a recorded attempt still counts a transport stall and an unrecorded retry does not", async () => {
    const { hooks, rpc, cleanup } = await setup({ maxConcurrency: 4, providers: ["acme"], adaptive: true })

    await requestHook(hooks, "a", request("https://example.test/a"))

    const retry = hooks.get("retry")
    if (!retry) throw new Error("missing retry hook")
    const stalled = {
      error: { type: "provider.transport", message: "Timed out waiting for response headers" },
      attempt: 2,
      decision: { retry: true, delay: 1 },
    }

    // A recorded attempt was dispatched, so its transport failure is a stall.
    await retry({ sessionID: "a", model: { providerID: "acme", id: "test" }, ...stalled })
    expect((await statusSnapshot(rpc)).providers[0].stalls).toBe(1)

    // A retry with no recorded attempt was never dispatched, so it is not.
    await retry({ sessionID: "b", model: { providerID: "acme", id: "test" }, ...stalled })
    expect((await statusSnapshot(rpc)).providers[0].stalls).toBe(1)

    await cleanup()
  })

  test("a title request acquires a slot and holds it while its response streams", async () => {
    const { hooks, rpc, cleanup } = await setup({ maxConcurrency: 1, providers: ["acme"] })

    const title = request("https://example.test/title")
    await requestHook(hooks, "a", title, "acme", "title")
    expect((await statusSnapshot(rpc)).providers[0]).toMatchObject({ active: 1, queued: 0 })

    // The title holds the only slot, so a primary request waits.
    let primaryAcquired = false
    const primary = requestHook(hooks, "b", request("https://example.test/primary")).then(() => {
      primaryAcquired = true
    })
    await tick()
    expect(primaryAcquired).toBe(false)

    // The title's body ends and frees the slot for the primary.
    const response = await responseHook(hooks, "a", title, "title-body", "acme", "title")
    expect(await response.text()).toBe("title-body")
    await primary
    expect(primaryAcquired).toBe(true)
    await cleanup()
  })

  test("a title request that fails before its response headers frees its slot when the admission lease expires", async () => {
    adoptShortLease(20)
    const { hooks, rpc, cleanup } = await setup({ maxConcurrency: 1, providers: ["acme"] })

    // A title request that dies before its response headers fires neither
    // `http.response` nor `retry`, so its slot is held until the lease expires.
    await requestHook(hooks, "a", request("https://example.test/title"), "acme", "title")
    expect((await statusSnapshot(rpc)).providers[0]).toMatchObject({ active: 1 })

    // A primary request waits behind the title's slot.
    let primaryAcquired = false
    const primary = requestHook(hooks, "a", request("https://example.test/primary")).then(() => {
      primaryAcquired = true
    })
    await tick()
    expect(primaryAcquired).toBe(false)

    // The admission lease frees the slot once the client has abandoned it.
    await new Promise((resolve) => setTimeout(resolve, 60))
    await primary
    expect(primaryAcquired).toBe(true)
    await cleanup()
  })

  test("a title response leaves the primary slot held", async () => {
    const { hooks, cleanup } = await setup({ maxConcurrency: 1, providers: ["acme"] })
    const primary = request("https://example.test/primary")
    const other = request("https://example.test/other")

    await requestHook(hooks, "a", primary)

    // The title response arrives for the same session while the primary body
    // is still streaming, and must not release the primary's slot.
    const titleResponse = await responseHook(
      hooks,
      "a",
      request("https://example.test/title"),
      "title-body",
      "acme",
      "title",
    )
    expect(await titleResponse.text()).toBe("title-body")

    let otherAcquired = false
    const otherPromise = requestHook(hooks, "b", other).then(() => {
      otherAcquired = true
    })
    await tick()
    expect(otherAcquired).toBe(false)

    const primaryResponse = await responseHook(hooks, "a", primary, "primary-body")
    await primaryResponse.text()
    await otherPromise
    expect(otherAcquired).toBe(true)

    await cleanup()
  })

  test("cancels a queued request", async () => {
    const { hooks, cleanup } = await setup({ maxConcurrency: 1, providers: ["acme"] })
    const a = request("https://example.test/a")
    await requestHook(hooks, "a", a)

    const controller = new AbortController()
    const b = request("https://example.test/b", controller.signal)
    const bPromise = requestHook(hooks, "b", b)

    controller.abort()
    await expect(bPromise).rejects.toThrow("aborted")

    const aResponse = await responseHook(hooks, "a", a, "body")
    await aResponse.text()
    await cleanup()
  })

  test("cancelling the response body after a chunk closes the circuit", async () => {
    const { hooks, rpc, cleanup } = await setup({
      maxConcurrency: 1,
      providers: ["acme"],
      scheduler: { contextCapacity: 0, breaker: { threshold: 1, cooldownMs: 50, mode: "wait" } },
    })

    // A stalled retry opens the circuit; the cooldown then elapses.
    await requestHook(hooks, "seed", request("https://example.test/seed"))
    const retry = hooks.get("retry")
    if (!retry) throw new Error("missing retry hook")
    await retry({
      sessionID: "seed",
      model: { providerID: "acme", id: "test" },
      error: { type: "provider.transport", message: "stalled" },
      attempt: 2,
      decision: { retry: true, delay: 1 },
    })
    expect((await statusSnapshot(rpc)).providers[0].breaker).toBe("open")
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect((await statusSnapshot(rpc)).providers[0].breaker).toBe("half-open")

    // The next request becomes the probe; a request behind it queues.
    const a = request("https://example.test/a")
    await requestHook(hooks, "a", a)
    const b = request("https://example.test/b")
    let bAcquired = false
    const bPromise = requestHook(hooks, "b", b).then(() => {
      bAcquired = true
    })
    await tick()
    expect(bAcquired).toBe(false)

    // One chunk arrives and the runtime cancels the body: the served response
    // is recovery evidence, so the circuit closes and admits the queued request.
    const aResponse = await responseHook(hooks, "a", a, "body")
    const reader = aResponse.body?.getReader()
    if (!reader) throw new Error("missing response body")
    expect((await reader.read()).done).toBe(false)
    await reader.cancel()

    await bPromise
    expect(bAcquired).toBe(true)
    const provider = (await statusSnapshot(rpc)).providers[0]
    expect(provider.breaker).toBe("closed")
    expect(provider.stalls).toBe(0)

    await cleanup()
  })

  test("a pending primary reader cancel keeps the slot held until the upstream cancel resolves", async () => {
    const { hooks, rpc, cleanup } = await setup({ maxConcurrency: 1, providers: ["acme"] })
    const a = request("https://example.test/a")
    await requestHook(hooks, "a", a)

    let resolveCancel!: () => void
    const cancelGate = new Promise<void>((resolve) => {
      resolveCancel = resolve
    })
    let sent = false
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (!sent) {
          sent = true
          controller.enqueue(new Uint8Array([1]))
          return
        }
        return new Promise<void>(() => {})
      },
      cancel() {
        return cancelGate
      },
    })
    const responseHook = hooks.get("http.response")
    if (!responseHook) throw new Error("missing http.response hook")
    const event = {
      sessionID: "a",
      model: { providerID: "acme", id: "test" },
      kind: "primary",
      request: a,
      response: new Response(body, { status: 200 }),
    }
    await responseHook(event)

    let bAcquired = false
    const bPromise = requestHook(hooks, "b", request("https://example.test/b")).then(() => {
      bAcquired = true
    })
    await tick()
    expect(bAcquired).toBe(false)

    const reader = event.response.body?.getReader()
    if (!reader) throw new Error("missing response body")
    expect((await reader.read()).done).toBe(false)

    const cancelPromise = reader.cancel("cancelled")
    await tick()
    expect(bAcquired).toBe(false)
    expect((await statusSnapshot(rpc)).providers[0]).toMatchObject({ active: 1, queued: 1 })

    resolveCancel()
    await cancelPromise
    await bPromise
    expect(bAcquired).toBe(true)
    expect((await statusSnapshot(rpc)).providers[0]).toMatchObject({ active: 1, queued: 0 })

    await cleanup()
  })

  test("a pending auxiliary reader cancel keeps the slot held until the upstream cancel resolves", async () => {
    const { hooks, rpc, cleanup } = await setup({ maxConcurrency: 1, providers: ["acme"] })
    const title = request("https://example.test/title")
    await requestHook(hooks, "a", title, "acme", "title")

    let resolveCancel!: () => void
    const cancelGate = new Promise<void>((resolve) => {
      resolveCancel = resolve
    })
    let sent = false
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (!sent) {
          sent = true
          controller.enqueue(new Uint8Array([1]))
          return
        }
        return new Promise<void>(() => {})
      },
      cancel() {
        return cancelGate
      },
    })
    const responseHook = hooks.get("http.response")
    if (!responseHook) throw new Error("missing http.response hook")
    const event = {
      sessionID: "a",
      model: { providerID: "acme", id: "test" },
      kind: "title",
      request: title,
      response: new Response(body, { status: 200 }),
    }
    await responseHook(event)

    let primaryAcquired = false
    const primary = requestHook(hooks, "b", request("https://example.test/primary")).then(() => {
      primaryAcquired = true
    })
    await tick()
    expect(primaryAcquired).toBe(false)

    const reader = event.response.body?.getReader()
    if (!reader) throw new Error("missing response body")
    expect((await reader.read()).done).toBe(false)

    const cancelPromise = reader.cancel("cancelled")
    await tick()
    expect(primaryAcquired).toBe(false)
    expect((await statusSnapshot(rpc)).providers[0]).toMatchObject({ active: 1, queued: 1 })

    resolveCancel()
    await cancelPromise
    await primary
    expect(primaryAcquired).toBe(true)
    expect((await statusSnapshot(rpc)).providers[0]).toMatchObject({ active: 1, queued: 0 })

    await cleanup()
  })

  test("a cancel while a primary read is pending keeps the slot held until the upstream cancel settles", async () => {
    const { hooks, rpc, cleanup } = await setup({ maxConcurrency: 1, providers: ["acme"] })
    const a = request("https://example.test/a")
    await requestHook(hooks, "a", a)

    let resolveCancel!: () => void
    const cancelGate = new Promise<void>((resolve) => {
      resolveCancel = resolve
    })
    const body = new ReadableStream<Uint8Array>({
      pull() {
        return new Promise<void>(() => {})
      },
      cancel() {
        return cancelGate
      },
    })
    const responseHook = hooks.get("http.response")
    if (!responseHook) throw new Error("missing http.response hook")
    const event = {
      sessionID: "a",
      model: { providerID: "acme", id: "test" },
      kind: "primary",
      request: a,
      response: new Response(body, { status: 200 }),
    }
    await responseHook(event)

    let bAcquired = false
    const bPromise = requestHook(hooks, "b", request("https://example.test/b")).then(() => {
      bAcquired = true
    })
    await tick()
    expect(bAcquired).toBe(false)

    const reader = event.response.body?.getReader()
    if (!reader) throw new Error("missing response body")
    const pendingRead = reader.read()
    await tick()

    const cancelPromise = reader.cancel("cancelled")
    await tick()
    expect(bAcquired).toBe(false)
    expect((await statusSnapshot(rpc)).providers[0]).toMatchObject({ active: 1, queued: 1 })

    resolveCancel()
    await cancelPromise
    expect((await pendingRead).done).toBe(true)
    await bPromise
    expect(bAcquired).toBe(true)
    expect((await statusSnapshot(rpc)).providers[0]).toMatchObject({ active: 1, queued: 0 })

    await cleanup()
  })

  test("a cancel while an auxiliary read is pending keeps the slot held until the upstream cancel settles", async () => {
    const { hooks, rpc, cleanup } = await setup({ maxConcurrency: 1, providers: ["acme"] })
    const title = request("https://example.test/title")
    await requestHook(hooks, "a", title, "acme", "title")

    let resolveCancel!: () => void
    const cancelGate = new Promise<void>((resolve) => {
      resolveCancel = resolve
    })
    const body = new ReadableStream<Uint8Array>({
      pull() {
        return new Promise<void>(() => {})
      },
      cancel() {
        return cancelGate
      },
    })
    const responseHook = hooks.get("http.response")
    if (!responseHook) throw new Error("missing http.response hook")
    const event = {
      sessionID: "a",
      model: { providerID: "acme", id: "test" },
      kind: "title",
      request: title,
      response: new Response(body, { status: 200 }),
    }
    await responseHook(event)

    let primaryAcquired = false
    const primary = requestHook(hooks, "b", request("https://example.test/primary")).then(() => {
      primaryAcquired = true
    })
    await tick()
    expect(primaryAcquired).toBe(false)

    const reader = event.response.body?.getReader()
    if (!reader) throw new Error("missing response body")
    const pendingRead = reader.read()
    await tick()

    const cancelPromise = reader.cancel("cancelled")
    await tick()
    expect(primaryAcquired).toBe(false)
    expect((await statusSnapshot(rpc)).providers[0]).toMatchObject({ active: 1, queued: 1 })

    resolveCancel()
    await cancelPromise
    expect((await pendingRead).done).toBe(true)
    await primary
    expect(primaryAcquired).toBe(true)
    expect((await statusSnapshot(rpc)).providers[0]).toMatchObject({ active: 1, queued: 0 })

    await cleanup()
  })

  test("a rejected primary reader cancel releases the slot once without recording success", async () => {
    const { hooks, rpc, cleanup } = await setup({
      maxConcurrency: 1,
      providers: ["acme"],
      scheduler: { contextCapacity: 0, breaker: { threshold: 1, cooldownMs: 50, mode: "wait" } },
    })

    // Open the circuit and let the cooldown end so the next request is a probe.
    await requestHook(hooks, "seed", request("https://example.test/seed"))
    const retry = hooks.get("retry")
    if (!retry) throw new Error("missing retry hook")
    await retry({
      sessionID: "seed",
      model: { providerID: "acme", id: "test" },
      error: { type: "provider.transport", message: "stalled" },
      attempt: 2,
      decision: { retry: true, delay: 1 },
    })
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect((await statusSnapshot(rpc)).providers[0].breaker).toBe("half-open")

    const a = request("https://example.test/a")
    await requestHook(hooks, "a", a)
    let bAcquired = false
    const bPromise = requestHook(hooks, "b", request("https://example.test/b")).then(() => {
      bAcquired = true
    })
    await tick()
    expect(bAcquired).toBe(false)

    let rejectCancel!: (error: unknown) => void
    const cancelGate = new Promise<void>((_, reject) => {
      rejectCancel = reject
    })
    let sent = false
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (!sent) {
          sent = true
          controller.enqueue(new Uint8Array([1]))
          return
        }
        return new Promise<void>(() => {})
      },
      cancel() {
        return cancelGate
      },
    })
    const responseHook = hooks.get("http.response")
    if (!responseHook) throw new Error("missing http.response hook")
    const event = {
      sessionID: "a",
      model: { providerID: "acme", id: "test" },
      kind: "primary",
      request: a,
      response: new Response(body, { status: 200 }),
    }
    await responseHook(event)

    const reader = event.response.body?.getReader()
    if (!reader) throw new Error("missing response body")
    expect((await reader.read()).done).toBe(false)

    const cancelPromise = reader.cancel("cancelled")
    await tick()
    rejectCancel(new Error("upstream cancel failed"))
    await expect(cancelPromise).rejects.toThrow("upstream cancel failed")

    await bPromise
    expect(bAcquired).toBe(true)
    const snapshot = await statusSnapshot(rpc)
    expect(snapshot.providers[0]).toMatchObject({ active: 1, queued: 0, breaker: "half-open", stalls: 1 })
    const releases = snapshot.transitions.filter(
      (transition: TransitionRecord) => transition.sessionID === "a" && transition.kind === "released",
    )
    expect(releases).toHaveLength(1)

    await cleanup()
  })

  test("a rejected auxiliary reader cancel releases the slot once without recording success", async () => {
    const { hooks, rpc, cleanup } = await setup({
      maxConcurrency: 1,
      providers: ["acme"],
      scheduler: { contextCapacity: 0, breaker: { threshold: 1, cooldownMs: 50, mode: "wait" } },
    })

    // Open the circuit and let the cooldown end so the auxiliary request is a probe.
    await requestHook(hooks, "seed", request("https://example.test/seed"))
    const retry = hooks.get("retry")
    if (!retry) throw new Error("missing retry hook")
    await retry({
      sessionID: "seed",
      model: { providerID: "acme", id: "test" },
      error: { type: "provider.transport", message: "stalled" },
      attempt: 2,
      decision: { retry: true, delay: 1 },
    })
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect((await statusSnapshot(rpc)).providers[0].breaker).toBe("half-open")

    const title = request("https://example.test/title")
    await requestHook(hooks, "a", title, "acme", "title")
    let primaryAcquired = false
    const primary = requestHook(hooks, "b", request("https://example.test/primary")).then(() => {
      primaryAcquired = true
    })
    await tick()
    expect(primaryAcquired).toBe(false)

    let rejectCancel!: (error: unknown) => void
    const cancelGate = new Promise<void>((_, reject) => {
      rejectCancel = reject
    })
    let sent = false
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (!sent) {
          sent = true
          controller.enqueue(new Uint8Array([1]))
          return
        }
        return new Promise<void>(() => {})
      },
      cancel() {
        return cancelGate
      },
    })
    const responseHook = hooks.get("http.response")
    if (!responseHook) throw new Error("missing http.response hook")
    const event = {
      sessionID: "a",
      model: { providerID: "acme", id: "test" },
      kind: "title",
      request: title,
      response: new Response(body, { status: 200 }),
    }
    await responseHook(event)

    const reader = event.response.body?.getReader()
    if (!reader) throw new Error("missing response body")
    expect((await reader.read()).done).toBe(false)

    const cancelPromise = reader.cancel("cancelled")
    await tick()
    rejectCancel(new Error("upstream cancel failed"))
    await expect(cancelPromise).rejects.toThrow("upstream cancel failed")

    await primary
    expect(primaryAcquired).toBe(true)
    const snapshot = await statusSnapshot(rpc)
    expect(snapshot.providers[0]).toMatchObject({ active: 1, queued: 0, breaker: "half-open", stalls: 1 })
    const releases = snapshot.transitions.filter(
      (transition: TransitionRecord) => transition.sessionID === "a" && transition.kind === "released",
    )
    expect(releases).toHaveLength(1)

    await cleanup()
  })

  test("uses a separate max for each provider", async () => {
    const { hooks, cleanup } = await setup({ providers: { acme: 1, other: 2 } })
    const a1 = request("https://example.test/a1")
    const a2 = request("https://example.test/a2")
    const b1 = request("https://example.test/b1")
    const b2 = request("https://example.test/b2")
    const b3 = request("https://example.test/b3")

    await requestHook(hooks, "a1", a1, "acme")
    let a2Acquired = false
    const a2Promise = requestHook(hooks, "a2", a2, "acme").then(() => {
      a2Acquired = true
    })

    await requestHook(hooks, "b1", b1, "other")
    await requestHook(hooks, "b2", b2, "other")
    let b3Acquired = false
    const b3Promise = requestHook(hooks, "b3", b3, "other").then(() => {
      b3Acquired = true
    })

    await Promise.resolve()
    expect(a2Acquired).toBe(false)
    expect(b3Acquired).toBe(false)

    const a1Response = await responseHook(hooks, "a1", a1, "a1", "acme")
    await a1Response.text()
    await a2Promise
    expect(a2Acquired).toBe(true)

    const b1Response = await responseHook(hooks, "b1", b1, "b1", "other")
    await b1Response.text()
    await b3Promise
    expect(b3Acquired).toBe(true)

    const b2Response = await responseHook(hooks, "b2", b2, "b2", "other")
    await b2Response.text()
    const a2Response = await responseHook(hooks, "a2", a2, "a2", "acme")
    await a2Response.text()
    const b3Response = await responseHook(hooks, "b3", b3, "b3", "other")
    await b3Response.text()

    await cleanup()
  })

  test("stays inactive when no providers are configured", async () => {
    const { hooks, cleanup } = await setup({ providers: [] })
    await requestHook(hooks, "a", request("https://example.test/a"))
    await cleanup()
  })

  test("subscribes to the release-bearing server event types", async () => {
    const { subscriptions, cleanup } = await setup({ providers: ["acme"] })
    expect(subscriptions).toHaveLength(1)
    expect([...subscriptions[0].types].sort()).toEqual([
      "session.deleted",
      "session.execution.failed",
      "session.execution.interrupted",
      "session.idle",
    ])
    await cleanup()
  })

  // Each server event that can end a session must release that session's held
  // slots, or the queue stalls behind a request that will never complete.
  for (const type of [
    "session.idle",
    "session.deleted",
    "session.execution.failed",
    "session.execution.interrupted",
  ]) {
    test(`${type} releases every held slot for the session`, async () => {
      const { hooks, emit, cleanup } = await setup({ maxConcurrency: 2, providers: ["acme"] })

      // Two in-flight requests for one session fill the provider's limit.
      await requestHook(hooks, "a", request("https://example.test/a1"))
      await requestHook(hooks, "a", request("https://example.test/a2"))

      // A third request queues behind them.
      let queuedAcquired = false
      const queued = requestHook(hooks, "b", request("https://example.test/b")).then(() => {
        queuedAcquired = true
      })
      await tick()
      expect(queuedAcquired).toBe(false)

      await emit(type, "a")

      // Both held slots released, so the queued request is served.
      await queued
      expect(queuedAcquired).toBe(true)

      await cleanup()
    })
  }

  test("a session event does not release another session's slots", async () => {
    const { hooks, emit, cleanup } = await setup({ maxConcurrency: 1, providers: ["acme"] })

    await requestHook(hooks, "a", request("https://example.test/a"))

    let bAcquired = false
    const bPromise = requestHook(hooks, "b", request("https://example.test/b")).then(() => {
      bAcquired = true
    })
    await tick()
    expect(bAcquired).toBe(false)

    // An event for an unrelated session leaves `a`'s slot held.
    await emit("session.idle", "unrelated")
    await tick()
    expect(bAcquired).toBe(false)

    // Releasing `a` by its own response body serves `b`.
    const aResponse = await responseHook(hooks, "a", request("https://example.test/a"), "a-body")
    await aResponse.text()
    await bPromise
    expect(bAcquired).toBe(true)

    await cleanup()
  })

  test("experimental.idle releases the session's slots", async () => {
    const { hooks, cleanup } = await setup({ maxConcurrency: 1, providers: ["acme"] })

    await requestHook(hooks, "a", request("https://example.test/a"))

    let bAcquired = false
    const bPromise = requestHook(hooks, "b", request("https://example.test/b")).then(() => {
      bAcquired = true
    })
    await tick()
    expect(bAcquired).toBe(false)

    const idle = hooks.get("experimental.idle")
    if (!idle) throw new Error("missing experimental.idle hook")
    await idle({ sessionID: "a" })

    await bPromise
    expect(bAcquired).toBe(true)

    await cleanup()
  })

  test("disposal releases every held slot", async () => {
    const { hooks, cleanup } = await setup({ maxConcurrency: 2, providers: ["acme"] })

    // Two slots held, with a waiter queued behind them.
    await requestHook(hooks, "a", request("https://example.test/a1"))
    await requestHook(hooks, "a", request("https://example.test/a2"))

    let queuedAcquired = false
    let queuedRejected = false
    const queued = requestHook(hooks, "b", request("https://example.test/b")).then(
      () => {
        queuedAcquired = true
      },
      () => {
        queuedRejected = true
      },
    )
    await tick()
    expect(queuedAcquired).toBe(false)

    // Disposal must not leave a waiter hanging, and must not dispatch work the
    // unloaded plugin would no longer gate.
    await cleanup()
    await queued
    expect(queuedAcquired).toBe(false)
    expect(queuedRejected).toBe(true)
  })

  test("disposal aborts the event subscription", async () => {
    const { subscriptions, cleanup } = await setup({ providers: ["acme"] })
    const signal = subscriptions[0].signal
    expect(signal?.aborted).toBe(false)

    await cleanup()

    expect(signal?.aborted).toBe(true)
  })
})

describe("process-wide store", () => {
  test("two setups with the same config share one limiter per provider", async () => {
    const first = await setup({ maxConcurrency: 2, providers: ["acme"] })
    const second = await setup({ maxConcurrency: 2, providers: ["acme"] })
    try {
      const a = request("https://example.test/a")
      await requestHook(first.hooks, "a", a)

      // The slot acquired through the first instance is visible in the
      // second instance's snapshot, because both read the same limiter.
      expect((await statusSnapshot(second.rpc)).providers[0]).toMatchObject({
        providerID: "acme",
        active: 1,
        queued: 0,
        max: 2,
      })

      const b = request("https://example.test/b")
      await requestHook(first.hooks, "b", b)

      // At the shared maximum, a request through the other instance queues
      // instead of taking the combined active count past the configured cap.
      let cAcquired = false
      const cPromise = requestHook(second.hooks, "c", request("https://example.test/c")).then(() => {
        cAcquired = true
      })
      await tick()
      expect(cAcquired).toBe(false)
      expect((await statusSnapshot(second.rpc)).providers[0]).toMatchObject({ active: 2, queued: 1, max: 2 })

      // A release through the first instance serves the second's waiter.
      const aResponse = await responseHook(first.hooks, "a", a, "a-body")
      await aResponse.text()
      await cPromise
      expect(cAcquired).toBe(true)
    } finally {
      await first.cleanup()
      await second.cleanup()
    }
  })

  test("a status call with no location and one with a location return the same snapshot", async () => {
    const first = await setup({ maxConcurrency: 2, providers: ["acme"] })
    const second = await setup({ maxConcurrency: 2, providers: ["acme"] })
    try {
      await requestHook(first.hooks, "a", request("https://example.test/a"))

      const noLocation = await statusSnapshot(second.rpc)
      const withLocation = await statusSnapshot(first.rpc, { location: { directory: "/work/other-project" } })

      expect(noLocation).toEqual(withLocation)
      expect(noLocation.providers[0]).toMatchObject({ active: 1 })
    } finally {
      await first.cleanup()
      await second.cleanup()
    }
  })

  test("keeps the status RPC input as the empty object", async () => {
    const { rpc, cleanup } = await setup({ maxConcurrency: 1, providers: ["acme"] })
    try {
      expect(rpc.definition().methods.status.input).toEqual({
        type: "object",
        properties: {},
        additionalProperties: false,
      })
    } finally {
      await cleanup()
    }
  })

  test("a later setup with a different config keeps the registry and logs the mismatch", async () => {
    const messages: string[] = []
    const original = console.log
    console.log = (...args: unknown[]) => {
      messages.push(args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg))).join(" "))
    }
    try {
      const first = await setup({ maxConcurrency: 1, providers: ["acme"], log: true })
      const second = await setup({ maxConcurrency: 2, providers: ["acme", "other"], log: true })
      try {
        // The first instance's provider set and maximum stay authoritative.
        expect((await statusSnapshot(second.rpc)).providers).toEqual([
          { providerID: "acme", active: 0, queued: 0, max: 1, ceiling: 1, sessions: 0, activeSessionIDs: [], utilization: 0, demand: 0, tokensAvailable: 0, tokensCapacity: 0, tokensPausedUntil: 0, blocked: { slots: 0, context: 0, budget: 0, breaker: 0, draining: 0 }, breaker: "closed", breakerRetryAfterMs: 0, stalls: 0 },
        ])
        expect(messages.some((message) => message.includes("config mismatch"))).toBe(true)
      } finally {
        await first.cleanup()
        await second.cleanup()
      }
    } finally {
      console.log = original
    }
  })

  test("disposing one instance leaves the shared limiters for the other, and the last clears the registry", async () => {
    const first = await setup({ maxConcurrency: 1, providers: ["acme"] })
    const second = await setup({ maxConcurrency: 1, providers: ["acme"] })

    await requestHook(first.hooks, "a", request("https://example.test/a"))
    await first.cleanup()

    // The surviving instance still gates through the shared limiter.
    expect(globalStore()).toBeDefined()
    await requestHook(second.hooks, "b", request("https://example.test/b"))
    expect((await statusSnapshot(second.rpc)).providers[0]).toMatchObject({ active: 1, max: 1 })

    await second.cleanup()
    expect(globalStore()).toBeUndefined()
  })

  test("a transition under one instance notifies the other instance's changed subscribers", async () => {
    const first = await setup({ maxConcurrency: 1, providers: ["acme"] })
    const second = await setup({ maxConcurrency: 1, providers: ["acme"] })
    try {
      const before = second.rpc.emitCount()
      await requestHook(first.hooks, "a", request("https://example.test/a"))
      expect(second.rpc.emitCount()).toBe(before + 1)
    } finally {
      await first.cleanup()
      await second.cleanup()
    }
  })
})

describe("resolveProviderLimits", () => {
  test("supports a provider list with a shared default", () => {
    expect([...resolveProviderLimits({ maxConcurrency: 2, providers: ["a", "b"] })]).toEqual([
      ["a", 2],
      ["b", 2],
    ])
  })

  test("supports a per-provider number map", () => {
    expect([...resolveProviderLimits({ providers: { a: 1, b: 3 } })]).toEqual([
      ["a", 1],
      ["b", 3],
    ])
  })

  test("returns no limits when no providers are configured", () => {
    expect(resolveProviderLimits({ providers: [] }).size).toBe(0)
  })

  test("reads per-provider limits from the environment", () => {
    const previous = process.env.OPENCODE_REQUEST_CONCURRENCY_PROVIDERS
    process.env.OPENCODE_REQUEST_CONCURRENCY_PROVIDERS = "a=1,b=3"
    try {
      expect([...resolveProviderLimits({})]).toEqual([
        ["a", 1],
        ["b", 3],
      ])
    } finally {
      if (previous === undefined) delete process.env.OPENCODE_REQUEST_CONCURRENCY_PROVIDERS
      else process.env.OPENCODE_REQUEST_CONCURRENCY_PROVIDERS = previous
    }
  })

  test("reads a JSON provider map from the environment", () => {
    const previous = process.env.OPENCODE_REQUEST_CONCURRENCY_PROVIDERS
    process.env.OPENCODE_REQUEST_CONCURRENCY_PROVIDERS = '{"a":2,"b":4}'
    try {
      expect([...resolveProviderLimits({})]).toEqual([
        ["a", 2],
        ["b", 4],
      ])
    } finally {
      if (previous === undefined) delete process.env.OPENCODE_REQUEST_CONCURRENCY_PROVIDERS
      else process.env.OPENCODE_REQUEST_CONCURRENCY_PROVIDERS = previous
    }
  })

  test("rejects an invalid max", () => {
    expect(() => resolveProviderLimits({ providers: { a: 0 } })).toThrow("positive integer")
  })

  test("rejects a providers value that is neither a list nor a map", () => {
    expect(() =>
      resolveProviderLimits({ providers: "acme" as unknown as Record<string, number> }),
    ).toThrow(/providers must be a provider list or a provider map/)
  })
})

describe("config load at setup", () => {
  test("a malformed config file leaves the plugin loaded with defaults and logs the failure", async () => {
    const directory = mkdtempSync(join(tmpdir(), "rcq-setup-"))
    const file = join(directory, "config.json")
    writeFileSync(file, "{")
    const previousPath = process.env.OPENCODE_REQUEST_CONCURRENCY_CONFIG
    process.env.OPENCODE_REQUEST_CONCURRENCY_CONFIG = file
    const warnings: string[] = []
    const originalWarn = console.warn
    console.warn = (...args: unknown[]) => {
      warnings.push(args.map((arg) => String(arg)).join(" "))
    }
    try {
      const { rpc, cleanup } = await setup({ maxConcurrency: 2, providers: ["acme"] })
      try {
        // The options still configure the plugin, so a broken file costs the file
        // settings only, never the load.
        expect((await statusSnapshot(rpc)).providers[0].max).toBe(2)
        expect(warnings.some((message) => message.includes("config load failed"))).toBe(true)
      } finally {
        await cleanup()
      }
    } finally {
      console.warn = originalWarn
      if (previousPath === undefined) delete process.env.OPENCODE_REQUEST_CONCURRENCY_CONFIG
      else process.env.OPENCODE_REQUEST_CONCURRENCY_CONFIG = previousPath
      rmSync(directory, { recursive: true, force: true })
    }
  })

  test("a file that turns logging on enables the plugin log", async () => {
    const directory = mkdtempSync(join(tmpdir(), "rcq-setup-"))
    const file = join(directory, "config.json")
    writeFileSync(file, JSON.stringify({ providers: ["acme"], maxConcurrency: 1, log: true }))
    const previousPath = process.env.OPENCODE_REQUEST_CONCURRENCY_CONFIG
    process.env.OPENCODE_REQUEST_CONCURRENCY_CONFIG = file
    const messages: string[] = []
    const original = console.log
    console.log = (...args: unknown[]) => {
      messages.push(args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg))).join(" "))
    }
    try {
      const { cleanup } = await setup({})
      try {
        expect(messages.some((message) => message.includes("[request-concurrency-queue]"))).toBe(true)
        expect(messages.some((message) => message.includes("initialized"))).toBe(true)
      } finally {
        await cleanup()
      }
    } finally {
      console.log = original
      if (previousPath === undefined) delete process.env.OPENCODE_REQUEST_CONCURRENCY_CONFIG
      else process.env.OPENCODE_REQUEST_CONCURRENCY_CONFIG = previousPath
      rmSync(directory, { recursive: true, force: true })
    }
  })
})

describe("config file", () => {
  test("loads providers from a JSON file", () => {
    const directory = mkdtempSync(join(tmpdir(), "rcq-"))
    const file = join(directory, "config.json")
    writeFileSync(file, JSON.stringify({ providers: { a: 2 }, log: true }))
    expect(loadConfigFile(file)).toEqual({ providers: { a: 2 }, log: true })
  })

  test("returns undefined for a missing file", () => {
    expect(loadConfigFile("/nonexistent/request-concurrency-queue.json")).toBeUndefined()
  })

  test("throws on invalid JSON", () => {
    const directory = mkdtempSync(join(tmpdir(), "rcq-"))
    const file = join(directory, "config.json")
    writeFileSync(file, "{")
    expect(() => loadConfigFile(file)).toThrow("Failed to read")
  })

  test("uses file config when options omit providers", () => {
    expect([...resolveProviderLimits({}, { providers: { a: 2 } })]).toEqual([["a", 2]])
  })

  test("options override file config", () => {
    expect([...resolveProviderLimits({ providers: { a: 3 } }, { providers: { a: 2 } })]).toEqual([["a", 3]])
  })
})

/** A response hook call with a custom status and headers. */
/** Runs the request hook and returns the request the runtime would send. */
async function gatewayRequestHook(
  hooks: Map<string, Hook>,
  sessionID: string,
  req: Request,
  providerID = "stub",
  kind = "primary",
  agent?: string,
): Promise<Request> {
  const hook = hooks.get("http.request")
  if (!hook) throw new Error("missing http.request hook")
  const event: any = {
    sessionID,
    model: { providerID, id: "test" },
    kind,
    request: req,
    ...(agent !== undefined ? { agent } : {}),
  }
  await hook(event)
  return event.request
}

async function responseHookWith(
  hooks: Map<string, Hook>,
  sessionID: string,
  req: Request,
  init: ResponseInit,
  providerID = "acme",
  body = "ok",
  kind = "primary",
): Promise<Response> {
  const hook = hooks.get("http.response")
  if (!hook) throw new Error("missing http.response hook")
  const event = {
    sessionID,
    model: { providerID, id: "test" },
    kind,
    request: req,
    response: new Response(body, init),
  }
  await hook(event)
  return event.response
}

function bodyRequest(url: string, bytes: number): Request {
  return new Request(url, { method: "POST", body: "x".repeat(bytes) })
}

describe("queued waiter cancellation", () => {
  test("a session that ends while its request waits is never dispatched", async () => {
    const { hooks, emit, cleanup } = await setup({ maxConcurrency: 1, providers: ["acme"] })

    const a = request("https://example.test/a")
    await requestHook(hooks, "a", a)

    let rejected = false
    const b = request("https://example.test/b")
    const bPromise = requestHook(hooks, "b", b).catch(() => {
      rejected = true
    })
    await tick()
    expect(rejected).toBe(false)

    await emit("session.idle", "b")
    await bPromise
    expect(rejected).toBe(true)

    // Releasing the held slot must not dispatch the cancelled waiter.
    const aResponse = await responseHook(hooks, "a", a, "a-body")
    await aResponse.text()
    await tick()
    expect(rejected).toBe(true)

    await cleanup()
  })

  test("dispose cancels a waiter that never got a slot", async () => {
    const { hooks, cleanup } = await setup({ maxConcurrency: 1, providers: ["acme"] })

    const a = request("https://example.test/a")
    await requestHook(hooks, "a", a)

    let rejected = false
    const bPromise = requestHook(hooks, "b", request("https://example.test/b")).catch(() => {
      rejected = true
    })
    await tick()

    await cleanup()
    await bPromise
    expect(rejected).toBe(true)
  })
})

describe("token budget gate", () => {
  test("waits for the bucket and reports the remaining budget", async () => {
    // A tenth of a token per millisecond: slow enough that the bucket is still
    // drained when the snapshot is read, so the assertions do not race the
    // refill the way a one-token-per-millisecond rate did.
    const { hooks, rpc, cleanup } = await setup({
      maxConcurrency: 2,
      providers: ["acme"],
      tokens: { acme: { capacity: 10, refillPerMinute: 6_000 } },
    })

    const before = (await statusSnapshot(rpc)).providers[0]
    expect(before.tokensCapacity).toBe(10)
    expect(before.tokensAvailable).toBe(10)

    // 35 bytes at 3.5 bytes per token is 10 tokens: the whole bucket.
    const a = bodyRequest("https://example.test/a", 35)
    await requestHook(hooks, "a", a)
    expect((await statusSnapshot(rpc)).providers[0].tokensAvailable).toBeLessThan(1)

    // A second session must wait for the refill before it is dispatched.
    const b = bodyRequest("https://example.test/b", 35)
    await requestHook(hooks, "b", b)
    expect((await statusSnapshot(rpc)).providers[0].tokensAvailable).toBeLessThan(1)

    await cleanup()
  })

  test("a burst-protection 429 pauses the bucket for the stated wait", async () => {
    const { hooks, rpc, cleanup } = await setup({
      maxConcurrency: 4,
      providers: ["acme"],
      tokens: { acme: { capacity: 1000, refillPerMinute: 60_000 } },
      adaptive: true,
    })

    const a = request("https://example.test/a")
    await requestHook(hooks, "a", a)
    const response = await responseHookWith(
      hooks,
      "a",
      a,
      { status: 429, headers: { "retry-after": "30" } },
      "acme",
      JSON.stringify({ error: { code: "burst_protection" } }),
    )
    await response.text()

    const provider = (await statusSnapshot(rpc)).providers[0]
    // The bucket is what ran out, so the width stays put and the pause is the
    // provider's own Retry-After.
    expect(provider.max).toBe(4)
    const pauseMs = provider.tokensPausedUntil - Date.now()
    expect(pauseMs).toBeGreaterThan(25_000)
    expect(pauseMs).toBeLessThanOrEqual(30_000)

    await cleanup()
  })

  test("a capacity 429 halves the width without pausing the bucket", async () => {
    const { hooks, rpc, cleanup } = await setup({
      maxConcurrency: 4,
      providers: ["acme"],
      tokens: { acme: { capacity: 1000, refillPerMinute: 60_000 } },
      adaptive: true,
    })

    const a = request("https://example.test/a")
    await requestHook(hooks, "a", a)
    const response = await responseHookWith(
      hooks,
      "a",
      a,
      { status: 429, headers: { "retry-after": "30" } },
      "acme",
      JSON.stringify({ error: { code: "rate_limit_exceeded" } }),
    )
    await response.text()

    const provider = (await statusSnapshot(rpc)).providers[0]
    expect(provider.max).toBe(2)
    expect(provider.ceiling).toBe(4)
    expect(provider.tokensPausedUntil).toBe(0)

    await cleanup()
  })

  test("a 429 with no Retry-After waits one second, not a minute", async () => {
    const { hooks, rpc, cleanup } = await setup({
      maxConcurrency: 4,
      providers: ["acme"],
      tokens: { acme: { capacity: 1000, refillPerMinute: 60_000 } },
    })

    const a = request("https://example.test/a")
    await requestHook(hooks, "a", a)
    const response = await responseHookWith(
      hooks,
      "a",
      a,
      { status: 429 },
      "acme",
      JSON.stringify({ error: { code: "burst_protection" } }),
    )
    await response.text()

    const provider = (await statusSnapshot(rpc)).providers[0]
    const pauseMs = provider.tokensPausedUntil - Date.now()
    expect(pauseMs).toBeGreaterThan(0)
    expect(pauseMs).toBeLessThanOrEqual(1_000)

    await cleanup()
  })

  test("clean completions raise the width back toward the ceiling", async () => {
    const { hooks, rpc, cleanup } = await setup({
      maxConcurrency: 4,
      providers: ["acme"],
      adaptive: true,
    })

    const fail = request("https://example.test/fail")
    await requestHook(hooks, "a", fail)
    const failed = await responseHookWith(hooks, "a", fail, {
      status: 429,
      headers: { "retry-after": "1" },
    })
    await failed.text()
    expect((await statusSnapshot(rpc)).providers[0].max).toBe(2)

    for (let index = 0; index < 4; index += 1) {
      const ok = request(`https://example.test/ok-${index}`)
      await requestHook(hooks, "a", ok)
      const response = await responseHook(hooks, "a", ok, "ok-body")
      await response.text()
    }

    expect((await statusSnapshot(rpc)).providers[0].max).toBe(3)
    await cleanup()
  })
})

describe("relay headers, usage reconcile and refund", () => {
  async function available(rpc: TestRpc): Promise<number> {
    return (await statusSnapshot(rpc)).providers[0].tokensAvailable
  }

  test("a primary and an auxiliary request carry the hook's identity headers", async () => {
    const { hooks, cleanup } = await setupRelay(
      { baseURL: "https://example.test/v1", compression: "off" },
      { maxConcurrency: 2, providers: ["acme"] },
    )

    const primary = bodyRequest("https://example.test/v1/a", 700)
    await requestHook(hooks, "ses-1", primary, "acme", "primary", "build")
    expect(primary.headers.get("x-relay-session")).toBe("ses-1")
    expect(primary.headers.get("x-relay-kind")).toBe("primary")
    expect(primary.headers.get("x-relay-agent")).toBe("build")

    const compact = bodyRequest("https://example.test/v1/compact", 700)
    await requestHook(hooks, "ses-1", compact, "acme", "compaction", "plan")
    expect(compact.headers.get("x-relay-session")).toBe("ses-1")
    expect(compact.headers.get("x-relay-kind")).toBe("compaction")
    expect(compact.headers.get("x-relay-agent")).toBe("plan")

    await cleanup()
  })

  test("headers are sent when no budget and zero context capacity need no estimate", async () => {
    const { hooks, cleanup } = await setupRelay(
      { baseURL: "https://example.test/v1", compression: "off" },
      {
        maxConcurrency: 2,
        providers: ["acme"],
        scheduler: { contextCapacity: 0 },
      },
    )

    const req = bodyRequest("https://example.test/v1/a", 700)
    await requestHook(hooks, "ses-2", req, "acme", "title", "build")
    expect(req.headers.get("x-relay-session")).toBe("ses-2")
    expect(req.headers.get("x-relay-kind")).toBe("title")
    expect(req.headers.get("x-relay-agent")).toBe("build")

    await cleanup()
  })

  test("a JSON reply credits an over-estimate to the actual new tokens", async () => {
    const { hooks, rpc, cleanup } = await setup({
      maxConcurrency: 2,
      providers: ["acme"],
      tokens: { acme: { capacity: 100_000, refillPerMinute: 1 } },
    })
    const req = bodyRequest("https://example.test/a", 700)
    await requestHook(hooks, "a", req)
    expect(await available(rpc)).toBe(99_800)

    const response = await responseHookWith(
      hooks,
      "a",
      req,
      { status: 200, headers: { "content-type": "application/json" } },
      "acme",
      JSON.stringify({ usage: { prompt_tokens: 300, prompt_tokens_details: { cached_tokens: 200 } } }),
    )
    await response.text()
    expect(await available(rpc)).toBe(99_900)
    await cleanup()
  })

  test("an SSE reply charges an under-estimate up to the actual new tokens", async () => {
    const { hooks, rpc, cleanup } = await setup({
      maxConcurrency: 2,
      providers: ["acme"],
      tokens: { acme: { capacity: 100_000, refillPerMinute: 1 } },
    })
    const req = bodyRequest("https://example.test/a", 350)
    await requestHook(hooks, "a", req)
    expect(await available(rpc)).toBe(99_900)

    const response = await responseHookWith(
      hooks,
      "a",
      req,
      { status: 200, headers: { "content-type": "text/event-stream" } },
      "acme",
      'data: {"usage":{"prompt_tokens":500,"prompt_tokens_details":{"cached_tokens":200}}}\n\ndata: [DONE]\n\n',
    )
    await response.text()
    expect(await available(rpc)).toBe(99_700)
    await cleanup()
  })

  test("a 429 refunds the request's charge", async () => {
    const { hooks, rpc, cleanup } = await setup({
      maxConcurrency: 2,
      providers: ["acme"],
      tokens: { acme: { capacity: 100_000, refillPerMinute: 1 } },
    })
    const req = bodyRequest("https://example.test/a", 700)
    await requestHook(hooks, "a", req)
    expect(await available(rpc)).toBe(99_800)

    const response = await responseHookWith(
      hooks,
      "a",
      req,
      { status: 429, headers: { "content-type": "application/json", "retry-after": "1" } },
      "acme",
      JSON.stringify({ error: { code: "rate_limit_error" } }),
    )
    await response.text()
    expect(await available(rpc)).toBe(100_000)
    await cleanup()
  })

  test("a primary response whose reconcile throws still releases its slot", async () => {
    const { hooks, cleanup } = await setup({
      maxConcurrency: 2,
      providers: ["acme"],
      tokens: { acme: { capacity: 100_000, refillPerMinute: 1 } },
    })
    const scheduler = globalStore()!.providers.get("acme")!.scheduler
    const before = scheduler.activeCount
    const acquire = scheduler.acquire.bind(scheduler)
    scheduler.acquire = async (...args) => {
      const slot = await acquire(...args)
      return {
        release: () => slot.release(),
        refund: () => slot.refund(),
        reconcile: () => {
          throw new Error("reconcile failed")
        },
      }
    }

    const req = bodyRequest("https://example.test/a", 700)
    await requestHook(hooks, "a", req)
    expect(scheduler.activeCount).toBe(before + 1)

    const response = await responseHookWith(
      hooks,
      "a",
      req,
      { status: 200, headers: { "content-type": "application/json" } },
      "acme",
      JSON.stringify({ usage: { prompt_tokens: 300, prompt_tokens_details: { cached_tokens: 200 } } }),
    )
    await expect(response.text()).rejects.toThrow("reconcile failed")
    expect(scheduler.activeCount).toBe(before)
    await cleanup()
  })

  test("a primary and an auxiliary response release slots that carry only release", async () => {
    const { hooks, cleanup } = await setup({
      maxConcurrency: 3,
      providers: ["acme"],
      tokens: { acme: { capacity: 100_000, refillPerMinute: 1 } },
    })
    const scheduler = globalStore()!.providers.get("acme")!.scheduler
    const acquire = scheduler.acquire.bind(scheduler)
    let released = 0
    scheduler.acquire = async (...args) => {
      const slot = await acquire(...args)
      return {
        release: () => {
          released += 1
          slot.release()
        },
      } as unknown as typeof slot
    }

    const primary = bodyRequest("https://example.test/a", 700)
    await requestHook(hooks, "a", primary)
    const primaryResponse = await responseHookWith(
      hooks,
      "a",
      primary,
      { status: 200, headers: { "content-type": "application/json" } },
      "acme",
      JSON.stringify({ usage: { prompt_tokens: 300, prompt_tokens_details: { cached_tokens: 200 } } }),
    )
    await primaryResponse.text()

    const aux = bodyRequest("https://example.test/title", 350)
    await requestHook(hooks, "a", aux, "acme", "title")
    const auxResponse = await responseHookWith(
      hooks,
      "a",
      aux,
      { status: 200, headers: { "content-type": "application/json" } },
      "acme",
      JSON.stringify({ usage: { prompt_tokens: 200, prompt_tokens_details: { cached_tokens: 100 } } }),
      "title",
    )
    await auxResponse.text()

    expect(released).toBe(2)
    expect(scheduler.activeCount).toBe(0)
    await cleanup()
  })
})

describe("subagent fan-out gate", () => {
  test("holds the second launch until the first child goes idle", async () => {
    const executed: string[] = []
    const { tools, emit, cleanup } = await setup(
      { maxConcurrency: 1, providers: ["acme"], subagents: { max: 1 } },
      (seed) => {
        seed.set("subagent", {
          name: "subagent",
          execute: async (input: { agent: string }) => {
            executed.push(input.agent)
            return { sessionID: `ses_${input.agent}` }
          },
        })
      },
    )

    const tool = tools.get("subagent")
    const first = tool.execute({ agent: "a" }, { sessionID: "parent" })
    const second = tool.execute({ agent: "b" }, { sessionID: "parent" })
    await tick()
    expect(executed).toEqual(["a"])

    await emit("session.idle", "ses_a")
    await Promise.all([first, second])
    expect(executed).toEqual(["a", "b"])

    await cleanup()
  })

  test("a result without a session ID stays pending until reconciliation binds it", async () => {
    const executed: string[] = []
    const { tools, sessions, emit, rpc, cleanup } = await setup(
      { maxConcurrency: 1, providers: ["acme"], subagents: { max: 2 } },
      (seed) => {
        seed.set("subagent", {
          name: "subagent",
          execute: async (input: { agent: string }) => {
            executed.push(input.agent)
            return { ok: true }
          },
        })
      },
    )
    globalStore()!.subagents!.setReconcileIntervalMs(20)
    const running = (id: string) => ({
      id,
      parentID: "parent",
      time: { busy: 2, idle: 1 },
    })
    sessions.children.set("parent", [running("ses_a"), running("ses_b")])

    const tool = tools.get("subagent")
    await Promise.all([
      tool.execute({ agent: "a" }, { sessionID: "parent" }),
      tool.execute({ agent: "b" }, { sessionID: "parent" }),
    ])
    expect(executed).toEqual(["a", "b"])
    // Neither result named a child, so both launches stay pending permits until
    // the reconciler reads the parent's running children.
    expect((await statusSnapshot(rpc)).subagents).toMatchObject({
      live: 0,
      permits: 2,
      liveSessionIDs: [],
    })
    await waitFor(() => globalStore()!.subagents!.status().live === 2)
    expect([...(await statusSnapshot(rpc)).subagents!.liveSessionIDs].sort()).toEqual([
      "ses_a",
      "ses_b",
    ])

    await emit("session.idle", "ses_a")
    await emit("session.idle", "ses_b")
    expect((await statusSnapshot(rpc)).subagents).toMatchObject({ live: 0, permits: 0 })
    expect(globalStore()!.subagents!.liveCount).toBe(0)
    await cleanup()
  })

  test("a failed launch frees its permit", async () => {
    const { tools, cleanup } = await setup(
      { maxConcurrency: 1, providers: ["acme"], subagents: { max: 1 } },
      (seed) => {
        seed.set("subagent", {
          name: "subagent",
          execute: async () => {
            throw new Error("launch failed")
          },
        })
      },
    )

    const tool = tools.get("subagent")
    await expect(tool.execute({}, { sessionID: "parent" })).rejects.toThrow("launch failed")
    await expect(tool.execute({}, { sessionID: "parent" })).rejects.toThrow("launch failed")

    await cleanup()
  })

  test("stays inactive when the subagent tool is not exposed", async () => {
    const { cleanup } = await setup({ maxConcurrency: 1, providers: ["acme"], subagents: { max: 1 } })
    await cleanup()
  })

  test("reports live and queued children in the status snapshot", async () => {
    const { tools, rpc, cleanup } = await setup(
      { maxConcurrency: 1, providers: ["acme"], subagents: { max: 1 } },
      (seed) => {
        seed.set("subagent", {
          name: "subagent",
          execute: async (input: { agent: string }) => ({ sessionID: `ses_${input.agent}` }),
        })
      },
    )

    const tool = tools.get("subagent")
    await tool.execute({ agent: "a" }, { sessionID: "parent" })
    const queued = tool.execute({ agent: "b" }, { sessionID: "parent" })
    await tick()

    expect((await statusSnapshot(rpc)).subagents).toEqual({
      live: 1,
      active: 0,
      permits: 1,
      liveSessionIDs: ["ses_a"],
      queued: 1,
      max: 1,
      capacity: 1,
    })

    await cleanup()
    await queued.catch(() => {})
  })

  test("two subagent calls returning the same child hold one permit until one idle", async () => {
    const { tools, emit, rpc, cleanup } = await setup(
      { maxConcurrency: 1, providers: ["acme"], subagents: { max: 2 } },
      (seed) => {
        seed.set("subagent", {
          name: "subagent",
          execute: async () => ({ sessionID: "ses_shared" }),
        })
      },
    )

    const tool = tools.get("subagent")
    await Promise.all([
      tool.execute({ agent: "a" }, { sessionID: "parent" }),
      tool.execute({ agent: "b" }, { sessionID: "parent" }),
    ])
    expect((await statusSnapshot(rpc)).subagents).toMatchObject({
      live: 1,
      permits: 1,
      liveSessionIDs: ["ses_shared"],
    })

    await emit("session.idle", "ses_shared")
    expect((await statusSnapshot(rpc)).subagents).toMatchObject({
      live: 0,
      permits: 0,
      liveSessionIDs: [],
    })
    expect(globalStore()!.subagents!.liveCount).toBe(0)
    await cleanup()
  })

  test("a grandchild spawned by a child is counted once and released on its own idle", async () => {
    const { tools, sessions, emit, rpc, cleanup } = await setup(
      { maxConcurrency: 1, providers: ["acme"], subagents: { max: 3 } },
      (seed) => {
        seed.set("subagent", {
          name: "subagent",
          execute: async (input: { agent: string }) =>
            input.agent === "child" ? { sessionID: "ses_child" } : { sessionID: "ses_grand" },
        })
      },
    )
    sessions.overrides.set("ses_grand", { parentID: "ses_child" })

    const tool = tools.get("subagent")
    await tool.execute({ agent: "child" }, { sessionID: "parent" })
    await tool.execute({ agent: "grand" }, { sessionID: "ses_child" })
    expect((await statusSnapshot(rpc)).subagents).toMatchObject({
      live: 2,
      permits: 2,
    })
    expect([...(await statusSnapshot(rpc)).subagents!.liveSessionIDs].sort()).toEqual([
      "ses_child",
      "ses_grand",
    ])

    await emit("session.idle", "ses_grand")
    expect((await statusSnapshot(rpc)).subagents).toMatchObject({
      live: 1,
      liveSessionIDs: ["ses_child"],
    })
    await emit("session.idle", "ses_child")
    expect((await statusSnapshot(rpc)).subagents).toMatchObject({ live: 0, permits: 0 })
    await cleanup()
  })

  test("a result quoting a session whose record names a different parent binds nothing", async () => {
    const { tools, sessions, rpc, cleanup } = await setup(
      { maxConcurrency: 1, providers: ["acme"], subagents: { max: 2 } },
      (seed) => {
        seed.set("subagent", {
          name: "subagent",
          execute: async () => ({ sessionID: "ses_quoted" }),
        })
      },
    )
    sessions.overrides.set("ses_quoted", { parentID: "other_parent" })
    globalStore()!.subagents!.setReconcileIntervalMs(20)

    await tools.get("subagent").execute({}, { sessionID: "parent" })
    expect((await statusSnapshot(rpc)).subagents).toMatchObject({
      live: 0,
      permits: 1,
      liveSessionIDs: [],
    })
    expect((await statusSnapshot(rpc)).subagents?.liveSessionIDs).not.toContain("ses_quoted")

    // The pending permit is attributed to the parent's real running child by reconciliation.
    sessions.children.set("parent", [
      { id: "ses_real", parentID: "parent", time: { busy: 2, idle: 1 } },
    ])
    await waitFor(() => globalStore()!.subagents!.status().live === 1)
    expect((await statusSnapshot(rpc)).subagents?.liveSessionIDs).toEqual(["ses_real"])
    await cleanup()
  })

  test("three concurrent launches without session IDs bind three running children and idle to zero", async () => {
    const { tools, sessions, emit, rpc, cleanup } = await setup(
      { maxConcurrency: 1, providers: ["acme"], subagents: { max: 3 } },
      (seed) => {
        seed.set("subagent", {
          name: "subagent",
          execute: async () => ({ ok: true }),
        })
      },
    )
    globalStore()!.subagents!.setReconcileIntervalMs(20)
    const running = (id: string) => ({ id, parentID: "parent", time: { busy: 2, idle: 1 } })
    sessions.children.set("parent", [running("ses_1"), running("ses_2"), running("ses_3")])

    const tool = tools.get("subagent")
    await Promise.all([
      tool.execute({ agent: "a" }, { sessionID: "parent" }),
      tool.execute({ agent: "b" }, { sessionID: "parent" }),
      tool.execute({ agent: "c" }, { sessionID: "parent" }),
    ])
    await waitFor(() => globalStore()!.subagents!.status().live === 3)
    const bound = (await statusSnapshot(rpc)).subagents!
    expect(bound.permits).toBe(3)
    expect(bound.live).toBe(3)
    expect([...bound.liveSessionIDs].sort()).toEqual(["ses_1", "ses_2", "ses_3"])

    for (const child of ["ses_1", "ses_2", "ses_3"]) await emit("session.idle", child)
    expect((await statusSnapshot(rpc)).subagents).toMatchObject({
      live: 0,
      permits: 0,
      liveSessionIDs: [],
    })
    await cleanup()
  })

  test("a queued launch whose child reports idle before bind releases its permit at bind", async () => {
    let resolveResult: (value: unknown) => void = () => {}
    const { tools, emit, rpc, cleanup } = await setup(
      { maxConcurrency: 1, providers: ["acme"], subagents: { max: 1 } },
      (seed) => {
        seed.set("subagent", {
          name: "subagent",
          execute: async () =>
            await new Promise((resolve) => {
              resolveResult = resolve
            }),
        })
      },
    )

    const launch = tools.get("subagent").execute({}, { sessionID: "parent" })
    await tick()
    // The child goes idle while its launch is still pending.
    await emit("session.idle", "ses_a")
    resolveResult({ sessionID: "ses_a" })
    await launch
    expect((await statusSnapshot(rpc)).subagents).toMatchObject({ live: 0, permits: 0 })
    expect(globalStore()!.subagents!.liveCount).toBe(0)
    await cleanup()
  })

  test("a launch with no context session ID and no result session ID releases its permit", async () => {
    const { tools, rpc, cleanup } = await setup(
      { maxConcurrency: 1, providers: ["acme"], subagents: { max: 1 } },
      (seed) => {
        seed.set("subagent", {
          name: "subagent",
          execute: async () => ({ ok: true }),
        })
      },
    )

    await tools.get("subagent").execute({}, {})
    expect(globalStore()!.subagents!.liveCount).toBe(0)
    expect((await statusSnapshot(rpc)).subagents).toMatchObject({ live: 0, permits: 0 })
    await cleanup()
  })

  for (const eventType of ["session.deleted", "session.execution.failed", "session.execution.interrupted"]) {
    test(`a permit is released on ${eventType}`, async () => {
      const { tools, emit, rpc, cleanup } = await setup(
        { maxConcurrency: 1, providers: ["acme"], subagents: { max: 1 } },
        (seed) => {
          seed.set("subagent", {
            name: "subagent",
            execute: async () => ({ sessionID: "ses_child" }),
          })
        },
      )

      await tools.get("subagent").execute({}, { sessionID: "parent" })
      expect((await statusSnapshot(rpc)).subagents?.live).toBe(1)
      await emit(eventType, "ses_child")
      expect((await statusSnapshot(rpc)).subagents).toMatchObject({ live: 0, permits: 0 })
      await cleanup()
    })
  }

  test("a launch queued behind a full ceiling is admitted once a reconciler drop frees capacity", async () => {
    const executed: string[] = []
    const { tools, sessions, rpc, cleanup } = await setup(
      { maxConcurrency: 1, providers: ["acme"], subagents: { max: 1 } },
      (seed) => {
        seed.set("subagent", {
          name: "subagent",
          execute: async (input: { agent: string }) => {
            executed.push(input.agent)
            return { sessionID: `ses_${input.agent}` }
          },
        })
      },
    )
    sessions.children.set("parent", [
      { id: "ses_b", parentID: "parent", time: { busy: 2, idle: 1 } },
    ])
    globalStore()!.subagents!.setReconcileIntervalMs(20)
    const tool = tools.get("subagent")
    await tool.execute({ agent: "a" }, { sessionID: "parent" })
    const second = tool.execute({ agent: "b" }, { sessionID: "parent" })
    await tick()
    expect(executed).toEqual(["a"])

    await second
    expect(executed).toEqual(["a", "b"])
    await waitFor(() => (globalStore()!.subagents!.status().liveSessionIDs as string[]).includes("ses_b"))
    expect((await statusSnapshot(rpc)).subagents).toMatchObject({ live: 1, permits: 1 })
    await cleanup()
  })
})

describe("failure classification", () => {
  test("a burst-protection 429 pauses the bucket without narrowing the width", async () => {
    const { hooks, rpc, cleanup } = await setup({
      maxConcurrency: 4,
      providers: ["acme"],
      tokens: { acme: { capacity: 1000, refillPerMinute: 60_000 } },
      adaptive: true,
    })

    const a = request("https://example.test/a")
    await requestHook(hooks, "a", a)
    const response = await responseHookWith(
      hooks,
      "a",
      a,
      { status: 429, headers: { "retry-after": "30" } },
      "acme",
      JSON.stringify({ error: { code: "burst_protection" } }),
    )
    await response.text()

    const provider = (await statusSnapshot(rpc)).providers[0]
    expect(provider.max).toBe(4)
    expect(provider.tokensPausedUntil).toBeGreaterThan(Date.now())
    await cleanup()
  })

  test("a concurrency 429 narrows the width", async () => {
    const { hooks, rpc, cleanup } = await setup({ maxConcurrency: 4, providers: ["acme"], adaptive: true })

    const a = request("https://example.test/a")
    await requestHook(hooks, "a", a)
    const response = await responseHookWith(
      hooks,
      "a",
      a,
      { status: 429, headers: { "retry-after": "2" } },
      "acme",
      JSON.stringify({ error: { code: "concurrency_limit" } }),
    )
    await response.text()

    expect((await statusSnapshot(rpc)).providers[0].max).toBe(2)
    await cleanup()
  })

  test("a transport retry narrows the width", async () => {
    const { hooks, rpc, cleanup } = await setup({ maxConcurrency: 4, providers: ["acme"], adaptive: true })
    // A stall only counts for an attempt that was actually dispatched.
    await requestHook(hooks, "a", request("https://example.test/a"))

    const retry = hooks.get("retry")
    if (!retry) throw new Error("missing retry hook")
    await retry({
      sessionID: "a",
      model: { providerID: "acme", id: "test" },
      error: { type: "provider.transport", message: "Timed out waiting for response headers" },
      attempt: 2,
      decision: { retry: true, delay: 1 },
    })

    expect((await statusSnapshot(rpc)).providers[0].max).toBe(2)
    await cleanup()
  })

  test("an invalid-request retry leaves the width alone", async () => {
    const { hooks, rpc, cleanup } = await setup({ maxConcurrency: 4, providers: ["acme"], adaptive: true })

    const retry = hooks.get("retry")
    if (!retry) throw new Error("missing retry hook")
    await retry({
      sessionID: "a",
      model: { providerID: "acme", id: "test" },
      error: { type: "provider.invalid-request", message: "At most 50 images per request.", status: 400 },
      attempt: 2,
      decision: { retry: true, delay: 1 },
    })

    expect((await statusSnapshot(rpc)).providers[0].max).toBe(4)
    await cleanup()
  })

  test("a 429 retry does not narrow the width twice", async () => {
    const { hooks, rpc, cleanup } = await setup({ maxConcurrency: 4, providers: ["acme"], adaptive: true })

    const retry = hooks.get("retry")
    if (!retry) throw new Error("missing retry hook")
    await retry({
      sessionID: "a",
      model: { providerID: "acme", id: "test" },
      error: { type: "provider.rate-limit", message: "rate limited", status: 429 },
      attempt: 2,
      decision: { retry: true, delay: 1 },
    })

    expect((await statusSnapshot(rpc)).providers[0].max).toBe(4)
    await cleanup()
  })
})

describe("provider circuit breaker", () => {
  test("a stalled retry opens the circuit and the next request fails fast", async () => {
    const { hooks, rpc, cleanup } = await setup({
      maxConcurrency: 4,
      providers: ["acme"],
      scheduler: { contextCapacity: 0, breaker: { threshold: 1, cooldownMs: 60_000, mode: "fail" } },
    })
    await requestHook(hooks, "a", request("https://example.test/a"))

    const retry = hooks.get("retry")
    if (!retry) throw new Error("missing retry hook")
    await retry({
      sessionID: "a",
      model: { providerID: "acme", id: "test" },
      error: { type: "provider.transport", message: "Timed out waiting for response headers" },
      attempt: 2,
      decision: { retry: true, delay: 1 },
    })

    expect((await statusSnapshot(rpc)).providers[0].breaker).toBe("open")

    await expect(requestHook(hooks, "b", request("https://example.test/b"))).rejects.toThrow(
      "provider circuit open",
    )

    await cleanup()
  })

  test("a served response closes the circuit", async () => {
    const { hooks, rpc, cleanup } = await setup({
      maxConcurrency: 4,
      providers: ["acme"],
      // The cooldown must outlast the round trip that reads the status, or the
      // snapshot races it and reports `half-open` where the test expects `open`.
      scheduler: { contextCapacity: 0, breaker: { threshold: 1, cooldownMs: 50, mode: "fail" } },
    })
    await requestHook(hooks, "a", request("https://example.test/a"))

    const retry = hooks.get("retry")
    if (!retry) throw new Error("missing retry hook")
    await retry({
      sessionID: "a",
      model: { providerID: "acme", id: "test" },
      error: { type: "provider.transport", message: "stalled" },
      attempt: 2,
      decision: { retry: true, delay: 1 },
    })
    expect((await statusSnapshot(rpc)).providers[0].breaker).toBe("open")

    await new Promise((resolve) => setTimeout(resolve, 60))
    expect((await statusSnapshot(rpc)).providers[0].breaker).toBe("half-open")
    const a = request("https://example.test/a")
    await requestHook(hooks, "a", a)
    const response = await responseHook(hooks, "a", a, "ok")
    await response.text()

    const provider = (await statusSnapshot(rpc)).providers[0]
    expect(provider.breaker).toBe("closed")
    expect(provider.stalls).toBe(0)

    await cleanup()
  })

  test("a 2xx body cancelled before any chunk keeps the circuit half-open and a new probe runs", async () => {
    const { hooks, rpc, cleanup } = await setup({
      maxConcurrency: 1,
      providers: ["acme"],
      scheduler: { contextCapacity: 0, breaker: { threshold: 1, cooldownMs: 50, mode: "wait" } },
    })

    // A stalled retry opens the circuit; the cooldown then elapses.
    await requestHook(hooks, "seed", request("https://example.test/seed"))
    const retry = hooks.get("retry")
    if (!retry) throw new Error("missing retry hook")
    await retry({
      sessionID: "seed",
      model: { providerID: "acme", id: "test" },
      error: { type: "provider.transport", message: "stalled" },
      attempt: 2,
      decision: { retry: true, delay: 1 },
    })
    expect((await statusSnapshot(rpc)).providers[0].breaker).toBe("open")
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect((await statusSnapshot(rpc)).providers[0].breaker).toBe("half-open")

    // The next request takes the probe; a request behind it queues.
    const a = request("https://example.test/a")
    await requestHook(hooks, "a", a)
    let bAcquired = false
    const bPromise = requestHook(hooks, "b", request("https://example.test/b")).then(() => {
      bAcquired = true
    })
    await tick()
    expect(bAcquired).toBe(false)

    // A 2xx body that never delivers a chunk, cancelled before any output, is
    // not recovery evidence.
    const responseHook = hooks.get("http.response")
    if (!responseHook) throw new Error("missing http.response hook")
    const event = {
      sessionID: "a",
      model: { providerID: "acme", id: "test" },
      kind: "primary",
      request: a,
      response: new Response(
        new ReadableStream<Uint8Array>({
          pull() {
            return new Promise<void>(() => {})
          },
        }),
        { status: 200 },
      ),
    }
    await responseHook(event)
    await event.response.body?.cancel("cancelled")

    // The circuit keeps its half-open state and stall count, and the queued
    // request is admitted as the new probe.
    await bPromise
    expect(bAcquired).toBe(true)
    const provider = (await statusSnapshot(rpc)).providers[0]
    expect(provider.breaker).toBe("half-open")
    expect(provider.stalls).toBe(1)

    await cleanup()
  })

  test("a queued request is rejected at the queue deadline", async () => {
    const { hooks, rpc, cleanup } = await setup({
      maxConcurrency: 1,
      providers: ["acme"],
      scheduler: { contextCapacity: 0, queueDeadlineMs: 20 },
    })

    const a = request("https://example.test/a")
    await requestHook(hooks, "a", a)

    await expect(requestHook(hooks, "b", request("https://example.test/b"))).rejects.toThrow(
      "no slot within",
    )
    expect((await statusSnapshot(rpc)).providers[0].queued).toBe(0)

    await cleanup()
  })
})

describe("half-open probe assignment", () => {
  test("an auxiliary request takes the probe, and its 5xx reopens the circuit", async () => {
    const { hooks, rpc, cleanup } = await setup({
      maxConcurrency: 2,
      providers: ["acme"],
      scheduler: { contextCapacity: 0, breaker: { threshold: 1, cooldownMs: 50, mode: "wait" } },
    })

    // Open the circuit with a transport stall on a primary request.
    await requestHook(hooks, "seed", request("https://example.test/seed"))
    const retry = hooks.get("retry")
    if (!retry) throw new Error("missing retry hook")
    await retry({
      sessionID: "seed",
      model: { providerID: "acme", id: "test" },
      error: { type: "provider.transport", message: "stalled" },
      attempt: 2,
      decision: { retry: true, delay: 1 },
    })
    expect((await statusSnapshot(rpc)).providers[0].breaker).toBe("open")

    await new Promise((resolve) => setTimeout(resolve, 60))
    expect((await statusSnapshot(rpc)).providers[0].breaker).toBe("half-open")

    // The auxiliary request arrives first, holds a slot, and becomes the probe.
    const compaction = request("https://example.test/compact")
    await requestHook(hooks, "aux", compaction, "acme", "compaction")
    expect((await statusSnapshot(rpc)).providers[0]).toMatchObject({ active: 1, queued: 0 })

    // A primary behind the probe queues even though a slot is free.
    const behindController = new AbortController()
    let behindAcquired = false
    const behind = requestHook(
      hooks,
      "behind",
      request("https://example.test/behind", behindController.signal),
    ).then(() => {
      behindAcquired = true
    }).catch(() => {})
    await tick()
    expect(behindAcquired).toBe(false)

    // A compaction 5xx is a provider stall on its own path: it reopens the
    // circuit with a fresh cooldown and frees its own slot.
    const response = hooks.get("http.response")
    if (!response) throw new Error("missing http.response hook")
    const event = {
      sessionID: "aux",
      model: { providerID: "acme", id: "test" },
      kind: "compaction",
      request: compaction,
      response: new Response("server error", { status: 500 }),
    }
    await response(event)
    await event.response.text()
    const reopened = (await statusSnapshot(rpc)).providers[0]
    expect(reopened.breaker).toBe("open")
    expect(reopened.breakerRetryAfterMs).toBeGreaterThan(0)
    expect(reopened.active).toBe(0)

    // A further primary is held for the new cooldown instead of taking the free
    // slot.
    const furtherController = new AbortController()
    let furtherAcquired = false
    const further = requestHook(
      hooks,
      "further",
      request("https://example.test/further", furtherController.signal),
    ).then(() => {
      furtherAcquired = true
    }).catch(() => {})
    await tick()
    expect(furtherAcquired).toBe(false)
    expect((await statusSnapshot(rpc)).providers[0].queued).toBe(2)

    behindController.abort()
    furtherController.abort()
    await behind
    await further
    await cleanup()
  })

  test("a compaction first after the cooldown takes the probe as a slot-holding waiter", async () => {
    const { hooks, rpc, cleanup } = await setup({
      maxConcurrency: 2,
      providers: ["acme"],
      scheduler: {
        contextCapacity: 0,
        queueDeadlineMs: 1_000,
        breaker: { threshold: 1, cooldownMs: 50, mode: "wait" },
      },
    })

    // A primary holds one slot while a compaction 5xx opens the circuit.
    const primary = request("https://example.test/primary")
    await requestHook(hooks, "a", primary)
    const first = request("https://example.test/compact-first")
    await requestHook(hooks, "a", first, "acme", "compaction")
    const response = hooks.get("http.response")
    if (!response) throw new Error("missing http.response hook")
    const firstEvent = {
      sessionID: "a",
      model: { providerID: "acme", id: "test" },
      kind: "compaction",
      request: first,
      response: new Response("server error", { status: 500 }),
    }
    await response(firstEvent)
    await firstEvent.response.text()
    expect((await statusSnapshot(rpc)).providers[0].breaker).toBe("open")

    await new Promise((resolve) => setTimeout(resolve, 60))
    expect((await statusSnapshot(rpc)).providers[0].breaker).toBe("half-open")

    // The compaction arrives first after the cooldown, takes the free slot, and
    // becomes the probe.
    const probe = request("https://example.test/compact")
    await requestHook(hooks, "a", probe, "acme", "compaction")
    expect((await statusSnapshot(rpc)).providers[0]).toMatchObject({ active: 2 })

    // The primary queues behind the probe and is admitted within the deadline
    // once the probe's success closes the circuit.
    let admitted = false
    const queuedPromise = requestHook(hooks, "b", request("https://example.test/queued")).then(() => {
      admitted = true
    })
    await tick()
    expect(admitted).toBe(false)
    expect((await statusSnapshot(rpc)).providers[0].queued).toBe(1)

    const probeResponse = await responseHook(hooks, "a", probe, "ok", "acme", "compaction")
    await probeResponse.text()
    const primaryResponse = await responseHook(hooks, "a", primary, "ok")
    await primaryResponse.text()
    await queuedPromise
    expect(admitted).toBe(true)
    expect((await statusSnapshot(rpc)).providers[0].breaker).toBe("closed")

    await cleanup()
  })
})

describe("breaker feedback", () => {
  test("a rejection produced by the plugin is not counted as a provider stall", async () => {
    const { hooks, rpc, cleanup } = await setup({
      maxConcurrency: 2,
      providers: ["acme"],
      scheduler: { contextCapacity: 0, breaker: { threshold: 2, cooldownMs: 60_000, mode: "fail" } },
    })
    await requestHook(hooks, "a", request("https://example.test/a"))

    const retry = hooks.get("retry")
    if (!retry) throw new Error("missing retry hook")

    await retry({
      sessionID: "a",
      model: { providerID: "acme", id: "test" },
      error: { type: "provider.transport", message: "Timed out waiting for response headers" },
      attempt: 2,
      decision: { retry: true, delay: 1 },
    })
    expect((await statusSnapshot(rpc)).providers[0].stalls).toBe(1)

    // The circuit's own rejection comes back through the same hook.
    await retry({
      sessionID: "a",
      model: { providerID: "acme", id: "test" },
      error: {
        type: "provider.transport",
        message: "request-concurrency-queue: provider circuit open after repeated stalls; retry in 57s",
      },
      attempt: 3,
      decision: { retry: true, delay: 1 },
    })

    const provider = (await statusSnapshot(rpc)).providers[0]
    expect(provider.stalls).toBe(1)
    expect(provider.breaker).toBe("closed")

    await cleanup()
  })
})

describe("stall attribution", () => {
  test("a request that died while queued is not counted as a provider stall", async () => {
    const { hooks, rpc, cleanup } = await setup({
      maxConcurrency: 1,
      providers: ["acme"],
      scheduler: { contextCapacity: 0, breaker: { threshold: 1, cooldownMs: 60_000, mode: "fail" } },
    })

    // A holds the only slot; B never leaves the queue.
    await requestHook(hooks, "a", request("https://example.test/a"))
    const b = requestHook(hooks, "b", request("https://example.test/b")).catch(() => {})

    const retry = hooks.get("retry")
    if (!retry) throw new Error("missing retry hook")
    await retry({
      sessionID: "b",
      model: { providerID: "acme", id: "test" },
      error: { type: "provider.transport", message: "Timed out waiting for response headers" },
      attempt: 2,
      decision: { retry: true, delay: 1 },
    })

    const provider = (await statusSnapshot(rpc)).providers[0]
    expect(provider.stalls).toBe(0)
    expect(provider.breaker).toBe("closed")

    await cleanup()
    await b
  })
})

describe("token cursor lifetime", () => {
  test("the cursor survives idle so the next turn is charged only its delta", async () => {
    const { hooks, emit, rpc, cleanup } = await setup({
      maxConcurrency: 2,
      providers: ["acme"],
      tokens: { acme: { capacity: 100_000, refillPerMinute: 1 } },
    })

    // 350 bytes at 3.5 bytes per token is 100 tokens.
    await requestHook(hooks, "a", bodyRequest("https://example.test/a", 350))
    const afterFirst = (await statusSnapshot(rpc)).providers[0].tokensAvailable
    expect(afterFirst).toBe(99_900)

    await emit("session.idle", "a")

    // The next turn's body is 700 bytes: 200 total, but only 350 bytes are new.
    await requestHook(hooks, "a", bodyRequest("https://example.test/a", 700))
    const afterSecond = (await statusSnapshot(rpc)).providers[0].tokensAvailable

    // Charging the delta costs 100 tokens; charging the whole body would cost 200.
    expect(afterFirst - afterSecond).toBe(100)

    await cleanup()
  })
})

describe("token accounting across a compaction", () => {
  /** The provider's whole-token allowance, as the status snapshot reports it. */
  async function available(rpc: TestRpc): Promise<number> {
    return (await statusSnapshot(rpc)).providers[0].tokensAvailable
  }

  test("the first primary after a compaction is charged its whole body", async () => {
    const { hooks, rpc, cleanup } = await setup({
      maxConcurrency: 3,
      providers: ["acme"],
      tokens: { acme: { capacity: 100_000, refillPerMinute: 1 } },
    })

    // 700 bytes is 200 tokens; 350 bytes is 100.
    await requestHook(hooks, "a", bodyRequest("https://example.test/a", 700))
    const afterPrimary = await available(rpc)
    expect(afterPrimary).toBe(99_800)

    await requestHook(hooks, "a", bodyRequest("https://example.test/compact", 350), "acme", "compaction")
    const afterCompaction = await available(rpc)
    expect(afterPrimary - afterCompaction).toBe(100)

    // The post-compaction body is smaller than the pre-compaction one. Measured
    // against the old cursor the delta would be zero; the reset charges all 100.
    await requestHook(hooks, "a", bodyRequest("https://example.test/a2", 350))
    const afterSecond = await available(rpc)
    expect(afterCompaction - afterSecond).toBe(100)

    await cleanup()
  })

  test("a compaction is charged its whole prompt, not a delta", async () => {
    const { hooks, rpc, cleanup } = await setup({
      maxConcurrency: 2,
      providers: ["acme"],
      tokens: { acme: { capacity: 100_000, refillPerMinute: 1 } },
    })

    await requestHook(hooks, "a", bodyRequest("https://example.test/a", 700))
    const afterPrimary = await available(rpc)

    // 1050 bytes is 300 tokens. Charged against the 700-byte cursor the delta
    // would be 100; the zero baseline the compaction keeps charges all 300.
    await requestHook(hooks, "a", bodyRequest("https://example.test/compact", 1050), "acme", "compaction")
    const afterCompaction = await available(rpc)
    expect(afterPrimary - afterCompaction).toBe(300)

    await cleanup()
  })

  test("a title request leaves the cursor so the next primary is charged its delta", async () => {
    const { hooks, rpc, cleanup } = await setup({
      maxConcurrency: 3,
      providers: ["acme"],
      tokens: { acme: { capacity: 100_000, refillPerMinute: 1 } },
    })

    await requestHook(hooks, "a", bodyRequest("https://example.test/a", 700))
    const afterPrimary = await available(rpc)

    // The title's own 350-byte prompt is new context in full.
    await requestHook(hooks, "a", bodyRequest("https://example.test/title", 350), "acme", "title")
    const afterTitle = await available(rpc)
    expect(afterPrimary - afterTitle).toBe(100)

    // 1050 bytes against the 700-byte primary cursor is a 350-byte delta: 100
    // tokens. A cleared cursor would charge all 300.
    await requestHook(hooks, "a", bodyRequest("https://example.test/a2", 1050))
    const afterSecond = await available(rpc)
    expect(afterTitle - afterSecond).toBe(100)

    await cleanup()
  })

  test("a generate request leaves the cursor so the next primary is charged its delta", async () => {
    const { hooks, rpc, cleanup } = await setup({
      maxConcurrency: 3,
      providers: ["acme"],
      tokens: { acme: { capacity: 100_000, refillPerMinute: 1 } },
    })

    await requestHook(hooks, "a", bodyRequest("https://example.test/a", 700))
    const afterPrimary = await available(rpc)

    await requestHook(hooks, "a", bodyRequest("https://example.test/generate", 350), "acme", "generate")
    const afterGenerate = await available(rpc)
    expect(afterPrimary - afterGenerate).toBe(100)

    // 1050 bytes against the 700-byte primary cursor is a 350-byte delta: 100
    // tokens. A cleared cursor would charge all 300.
    await requestHook(hooks, "a", bodyRequest("https://example.test/a2", 1050))
    const afterSecond = await available(rpc)
    expect(afterGenerate - afterSecond).toBe(100)

    await cleanup()
  })

  test("a primary queued across a compaction does not re-write the cursor", async () => {
    const { hooks, rpc, cleanup } = await setup({
      maxConcurrency: 2,
      providers: ["acme"],
      tokens: { acme: { capacity: 100_000, refillPerMinute: 1 } },
      scheduler: { contextCapacity: 100 },
    })

    // The first primary fills the context cap, so the second one queues even
    // though a slot is free.
    const first = bodyRequest("https://example.test/first", 700)
    await requestHook(hooks, "a", first)

    let secondAdmitted = false
    const secondRequest = bodyRequest("https://example.test/second", 350)
    const second = requestHook(hooks, "a", secondRequest).then(() => {
      secondAdmitted = true
    })
    await tick()
    expect(secondAdmitted).toBe(false)

    // The compaction is exempt from the context cap, so it takes the free slot
    // while that primary waits, and it resets the cursor the waiting primary
    // measured against.
    await requestHook(hooks, "a", bodyRequest("https://example.test/compact", 350), "acme", "compaction")
    const afterCompaction = await available(rpc)

    const firstResponse = await responseHook(hooks, "a", first, "first-body")
    await firstResponse.text()
    await second
    expect(secondAdmitted).toBe(true)
    // Its pre-compaction estimate found no new bytes, so admission charges none.
    expect(await available(rpc)).toBe(afterCompaction)

    const secondResponse = await responseHook(hooks, "a", secondRequest, "second-body")
    await secondResponse.text()

    // The admitted primary must not have written its pre-compaction 350 bytes
    // back over the reset: the primary after it is charged its whole body
    // instead of a zero delta against that stale cursor.
    await requestHook(hooks, "a", bodyRequest("https://example.test/third", 350))
    const afterThird = await available(rpc)
    expect(afterCompaction - afterThird).toBe(100)

    await cleanup()
  })

  test("the session-deleted branch drops the reset generation with the cursor", () => {
    const source = readFileSync(join(import.meta.dir, "..", "src", "index.ts"), "utf8")
    const start = source.indexOf('if (reason === "session.deleted")')
    expect(start).toBeGreaterThan(-1)
    const branch = source.slice(start, source.indexOf("}", start) + 1)
    expect(branch).toContain("bodyMeasure.delete(sessionID)")
    expect(branch).toContain("resetGeneration.delete(sessionID)")
  })
})

/** Runs `count` primary request/response pairs to completion, as recovery evidence. */
async function cleanCompletions(
  hooks: Map<string, Hook>,
  count: number,
  prefix: string,
): Promise<void> {
  for (let index = 0; index < count; index += 1) {
    const ok = request(`https://example.test/${prefix}-${index}`)
    await requestHook(hooks, "recovery", ok)
    const response = await responseHook(hooks, "recovery", ok, "ok-body")
    await response.text()
  }
}

describe("adaptive recovery follows the saved ceiling", () => {
  test("a recovery streak climbs back to a raised ceiling", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rcq-recovery-"))
    const filePath = join(dir, "request-concurrency-queue.json")
    const { hooks, rpc, cleanup } = await setup({
      maxConcurrency: 8,
      providers: ["acme"],
      adaptive: true,
    })
    try {
      // A capacity 429 halves the width to 4 under the ceiling of 8.
      const fail = request("https://example.test/fail")
      await requestHook(hooks, "recovery", fail)
      const failed = await responseHookWith(
        hooks,
        "recovery",
        fail,
        { status: 429, headers: { "retry-after": "1" } },
        "acme",
        JSON.stringify({ error: { code: "concurrency_limit" } }),
      )
      await failed.text()
      expect((await statusSnapshot(rpc)).providers[0]).toMatchObject({ max: 4, ceiling: 8 })

      const store = globalStore()
      if (!store) throw new Error("missing process-wide store")
      const snapshot = configSnapshot(store, undefined, {})
      snapshot.providers = { acme: 12 }
      expect(saveConfig(store, snapshot, filePath)).toEqual({
        ok: true,
        errors: [],
        restartRequired: false,
      })
      // The lowered width survives the raise; the ceiling is the saved value.
      expect((await statusSnapshot(rpc)).providers[0]).toMatchObject({ max: 4, ceiling: 12 })

      // Eight recovery steps of four clean completions climb 4 → 12.
      await cleanCompletions(hooks, 32, "climb")
      expect((await statusSnapshot(rpc)).providers[0]).toMatchObject({ max: 12, ceiling: 12 })
    } finally {
      await cleanup()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("a lowered ceiling caps recovery, and a raise lifts the cap", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rcq-recovery-"))
    const filePath = join(dir, "request-concurrency-queue.json")
    const { hooks, rpc, cleanup } = await setup({
      maxConcurrency: 8,
      providers: ["acme"],
      adaptive: true,
    })
    try {
      const store = globalStore()
      if (!store) throw new Error("missing process-wide store")

      const lowered = configSnapshot(store, undefined, {})
      lowered.providers = { acme: 2 }
      expect(saveConfig(store, lowered, filePath).ok).toBe(true)
      expect((await statusSnapshot(rpc)).providers[0]).toMatchObject({ max: 2, ceiling: 2 })

      // Four recovery steps' worth of clean completions cannot pass the ceiling.
      await cleanCompletions(hooks, 16, "capped")
      expect((await statusSnapshot(rpc)).providers[0]).toMatchObject({ max: 2, ceiling: 2 })

      const raised = configSnapshot(store, undefined, {})
      raised.providers = { acme: 8 }
      expect(saveConfig(store, raised, filePath).ok).toBe(true)
      expect((await statusSnapshot(rpc)).providers[0]).toMatchObject({ max: 8, ceiling: 8 })

      // A further streak keeps the width at the new ceiling, never above it.
      await cleanCompletions(hooks, 8, "raised")
      expect((await statusSnapshot(rpc)).providers[0]).toMatchObject({ max: 8, ceiling: 8 })
    } finally {
      await cleanup()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("the config RPC reports the file's pending provider set", () => {
  test("a saved provider addition shows up before the restart adopts it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rcq-config-"))
    const filePath = join(dir, "request-concurrency-queue.json")
    const previous = process.env.OPENCODE_REQUEST_CONCURRENCY_CONFIG
    process.env.OPENCODE_REQUEST_CONCURRENCY_CONFIG = filePath
    writeFileSync(filePath, JSON.stringify({ providers: { acme: 2 } }))
    const { rpc, cleanup } = await setup({ maxConcurrency: 2 })
    try {
      const handlers = rpc.handlers()
      const before = await handlers.config({})
      // The options carry no provider set, so the file's set is what the store
      // loaded and what the dialog shows.
      expect(before.providers).toEqual({ acme: 2 })

      const saved = await handlers.save({ ...before, providers: { acme: 2, beta: 1 } })
      expect(saved.restartRequired).toBe(true)
      expect((await handlers.config({})).providers).toEqual({ acme: 2, beta: 1 })

      // A second save keeps the file's set instead of dropping the new provider.
      expect((await handlers.save(await handlers.config({}))).ok).toBe(true)
      expect(JSON.parse(require("node:fs").readFileSync(filePath, "utf8")).providers).toEqual({
        acme: 2,
        beta: 1,
      })
    } finally {
      await cleanup()
      if (previous === undefined) delete process.env.OPENCODE_REQUEST_CONCURRENCY_CONFIG
      else process.env.OPENCODE_REQUEST_CONCURRENCY_CONFIG = previous
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("the dialog learns when the plugin options own the provider set", async () => {
    const fromFile = await setup({ maxConcurrency: 2 })
    try {
      expect((await fromFile.rpc.handlers().config({})).providerSetEditable).toBe(true)
    } finally {
      await fromFile.cleanup()
    }

    const fromOptions = await setup({ maxConcurrency: 2, providers: { acme: 2 } })
    try {
      const snapshot = await fromOptions.rpc.handlers().config({})
      expect(snapshot.providers).toEqual({ acme: 2 })
      expect(snapshot.providerSetEditable).toBe(false)
    } finally {
      await fromOptions.cleanup()
    }
  })
})

describe("auxiliary slot release paths", () => {
  test("an auxiliary request that receives a 500 releases its slot through http.response", async () => {
    const { hooks, rpc, cleanup } = await setup({ maxConcurrency: 1, providers: ["acme"] })

    const title = request("https://example.test/title")
    await requestHook(hooks, "a", title, "acme", "title")
    expect((await statusSnapshot(rpc)).providers[0]).toMatchObject({ active: 1 })

    const failed = await responseHookWith(hooks, "a", title, { status: 500 }, "acme", "boom", "title")
    await failed.text()
    expect((await statusSnapshot(rpc)).providers[0]).toMatchObject({ active: 0 })

    // The freed slot admits a primary immediately, not at the lease.
    await requestHook(hooks, "b", request("https://example.test/primary"))
    expect((await statusSnapshot(rpc)).providers[0]).toMatchObject({ active: 1 })
    await cleanup()
  })

  test("an auxiliary response body that errors after its headers releases its slot through http.response", async () => {
    adoptShortLease(5_000)
    const { hooks, rpc, cleanup } = await setup({ maxConcurrency: 1, providers: ["acme"] })

    const title = request("https://example.test/title")
    await requestHook(hooks, "a", title, "acme", "title")

    const responseHook = hooks.get("http.response")
    if (!responseHook) throw new Error("missing http.response hook")
    // The body stays open until the test releases it, then fails, so the slot
    // is observably held across the headers.
    let failBody!: () => void
    const gate = new Promise<void>((resolve) => {
      failBody = resolve
    })
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        await gate
        controller.error(new Error("reset after headers"))
      },
    })
    const event = {
      sessionID: "a",
      model: { providerID: "acme", id: "test" },
      kind: "title",
      request: title,
      response: new Response(body, { status: 200 }),
    }
    await responseHook(event)

    // The slot is still held while the body has not settled, so a primary waits.
    let primaryAcquired = false
    const primary = requestHook(hooks, "b", request("https://example.test/primary")).then(() => {
      primaryAcquired = true
    })
    await tick()
    expect(primaryAcquired).toBe(false)

    const bodyText = event.response.text()
    failBody()
    await expect(bodyText).rejects.toThrow("reset after headers")
    await primary
    expect(primaryAcquired).toBe(true)
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(1)
    await cleanup()
  })

  test("an auxiliary response body that is cancelled after its headers releases its slot through http.response", async () => {
    adoptShortLease(5_000)
    const { hooks, rpc, cleanup } = await setup({ maxConcurrency: 1, providers: ["acme"] })

    const title = request("https://example.test/title")
    await requestHook(hooks, "a", title, "acme", "title")

    const responseHook = hooks.get("http.response")
    if (!responseHook) throw new Error("missing http.response hook")
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array([1]))
      },
    })
    const event = {
      sessionID: "a",
      model: { providerID: "acme", id: "test" },
      kind: "title",
      request: title,
      response: new Response(body, { status: 200 }),
    }
    await responseHook(event)

    let primaryAcquired = false
    const primary = requestHook(hooks, "b", request("https://example.test/primary")).then(() => {
      primaryAcquired = true
    })
    await tick()
    expect(primaryAcquired).toBe(false)

    await event.response.body?.cancel("cancelled")
    await primary
    expect(primaryAcquired).toBe(true)
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(1)
    await cleanup()
  })

  test("an auxiliary response that arrives with no body releases its slot through http.response", async () => {
    adoptShortLease(5_000)
    const { hooks, rpc, cleanup } = await setup({ maxConcurrency: 1, providers: ["acme"] })

    const title = request("https://example.test/title")
    await requestHook(hooks, "a", title, "acme", "title")

    const responseHook = hooks.get("http.response")
    if (!responseHook) throw new Error("missing http.response hook")
    await responseHook({
      sessionID: "a",
      model: { providerID: "acme", id: "test" },
      kind: "title",
      request: title,
      response: new Response(null, { status: 200 }),
    })
    expect((await statusSnapshot(rpc)).providers[0]).toMatchObject({ active: 0 })

    // The slot is freed at the response, not at session idle or deletion.
    await requestHook(hooks, "b", request("https://example.test/primary"))
    expect((await statusSnapshot(rpc)).providers[0]).toMatchObject({ active: 1 })
    await cleanup()
  })

  test("a compaction that receives no response and no retry frees its slot when the admission lease expires", async () => {
    adoptShortLease(20)
    const { hooks, rpc, cleanup } = await setup({ maxConcurrency: 1, providers: ["acme"] })

    await requestHook(hooks, "a", request("https://example.test/compact"), "acme", "compaction")
    expect((await statusSnapshot(rpc)).providers[0]).toMatchObject({ active: 1 })

    let primaryAcquired = false
    const primary = requestHook(hooks, "a", request("https://example.test/primary")).then(() => {
      primaryAcquired = true
    })
    await tick()
    expect(primaryAcquired).toBe(false)

    await new Promise((resolve) => setTimeout(resolve, 60))
    await primary
    expect(primaryAcquired).toBe(true)
    await cleanup()
  })
})

describe("auxiliary admission lease bounds", () => {
  test("the lease never frees a slot whose response headers have arrived", async () => {
    adoptShortLease(50, 2)
    const { hooks, rpc, cleanup } = await setup({ maxConcurrency: 2, providers: ["acme"] })

    // Two auxiliary requests receive their headers with a body that never ends.
    const openBody = () =>
      new ReadableStream<Uint8Array>({
        pull() {
          return new Promise<void>(() => {})
        },
      })
    const responseHook = hooks.get("http.response")
    if (!responseHook) throw new Error("missing http.response hook")
    for (const [sessionID, kind] of [
      ["compact", "compaction"],
      ["title", "title"],
    ] as const) {
      const req = request(`https://example.test/${sessionID}`)
      await requestHook(hooks, sessionID, req, "acme", kind)
      await responseHook({
        sessionID,
        model: { providerID: "acme", id: "test" },
        kind,
        request: req,
        response: new Response(openBody(), { status: 200 }),
      })
    }
    expect((await statusSnapshot(rpc)).providers[0]).toMatchObject({ active: 2 })

    // The lease duration elapses, but both streams are still open, so their
    // slots stay held and the waiting primary is not admitted.
    await new Promise((resolve) => setTimeout(resolve, 90))
    expect((await statusSnapshot(rpc)).providers[0]).toMatchObject({ active: 2 })

    let primaryAcquired = false
    const primary = requestHook(hooks, "b", request("https://example.test/primary")).then(() => {
      primaryAcquired = true
    })
    await tick()
    expect(primaryAcquired).toBe(false)
    await cleanup()
    await primary.catch(() => {})
  })

  test("a title whose headers have arrived and whose body then ends releases at body end", async () => {
    adoptShortLease(5_000)
    const { hooks, rpc, cleanup } = await setup({ maxConcurrency: 1, providers: ["acme"] })

    const title = request("https://example.test/title")
    await requestHook(hooks, "a", title, "acme", "title")

    let primaryAcquired = false
    const primary = requestHook(hooks, "b", request("https://example.test/primary")).then(() => {
      primaryAcquired = true
    })
    await tick()
    expect(primaryAcquired).toBe(false)

    // The body ends well before the lease, and the slot is freed then.
    const response = await responseHook(hooks, "a", title, "title-body", "acme", "title")
    await response.text()
    await primary
    expect(primaryAcquired).toBe(true)
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(1)
    await cleanup()
  })
})

describe("auxiliary response lookup with a different Request object", () => {
  test("a different Request releases the auxiliary slot on response-end and leaves a primary held", async () => {
    adoptShortLease(5_000, 2)
    const { hooks, rpc, cleanup } = await setup({ maxConcurrency: 2, providers: ["acme"] })

    const primary = request("https://example.test/primary")
    await requestHook(hooks, "a", primary)
    await requestHook(hooks, "a", request("https://example.test/title"), "acme", "title")
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(2)

    const foreign = request("https://example.test/title-different")
    const titleResponse = await responseHook(hooks, "a", foreign, "title-body", "acme", "title")
    expect(await titleResponse.text()).toBe("title-body")

    // The auxiliary slot is freed before its lease, while the concurrent
    // primary entry still holds its own slot.
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(1)

    const primaryResponse = await responseHook(hooks, "a", primary, "primary-body")
    await primaryResponse.text()
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(0)
    await cleanup()
  })

  test("a different Request releases the auxiliary slot on response-error and leaves a primary held", async () => {
    adoptShortLease(5_000, 2)
    const { hooks, rpc, cleanup } = await setup({ maxConcurrency: 2, providers: ["acme"] })

    const primary = request("https://example.test/primary")
    await requestHook(hooks, "a", primary)
    await requestHook(hooks, "a", request("https://example.test/title"), "acme", "title")
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(2)

    const hook = hooks.get("http.response")
    if (!hook) throw new Error("missing http.response hook")
    const event = {
      sessionID: "a",
      model: { providerID: "acme", id: "test" },
      kind: "title",
      request: request("https://example.test/title-different"),
      response: new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            controller.error(new Error("reset after headers"))
          },
        }),
        { status: 200 },
      ),
    }
    await hook(event)
    await expect(event.response.text()).rejects.toThrow("reset after headers")
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(1)

    const primaryResponse = await responseHook(hooks, "a", primary, "primary-body")
    await primaryResponse.text()
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(0)
    await cleanup()
  })

  test("a different Request releases the auxiliary slot on response-cancel and leaves a primary held", async () => {
    adoptShortLease(5_000, 2)
    const { hooks, rpc, cleanup } = await setup({ maxConcurrency: 2, providers: ["acme"] })

    const primary = request("https://example.test/primary")
    await requestHook(hooks, "a", primary)
    await requestHook(hooks, "a", request("https://example.test/title"), "acme", "title")
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(2)

    const hook = hooks.get("http.response")
    if (!hook) throw new Error("missing http.response hook")
    const event = {
      sessionID: "a",
      model: { providerID: "acme", id: "test" },
      kind: "title",
      request: request("https://example.test/title-different"),
      response: new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            controller.enqueue(new Uint8Array([1]))
          },
        }),
        { status: 200 },
      ),
    }
    await hook(event)
    await event.response.body?.cancel("cancelled")
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(1)

    const primaryResponse = await responseHook(hooks, "a", primary, "primary-body")
    await primaryResponse.text()
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(0)
    await cleanup()
  })

  test("a 2xx auxiliary response with a different Request prunes its attempt record", async () => {
    const { hooks, rpc, cleanup } = await setup({ maxConcurrency: 2, providers: ["acme"] })

    const primary = request("https://example.test/primary")
    await requestHook(hooks, "a", primary)
    await requestHook(hooks, "a", request("https://example.test/title"), "acme", "title")

    const foreign = request("https://example.test/title-different")
    const titleResponse = await responseHook(hooks, "a", foreign, "title-body", "acme", "title")
    await titleResponse.text()
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(1)

    // The completed title's record was pruned, so the retry consumes the
    // primary's record and frees the primary slot instead of the title's.
    const retry = hooks.get("retry")
    if (!retry) throw new Error("missing retry hook")
    await retry({
      sessionID: "a",
      model: { providerID: "acme", id: "test" },
      error: {},
      attempt: 2,
      decision: { retry: true, delay: 1 },
    })
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(0)
    await cleanup()
  })

  test("a non-2xx auxiliary response with a different Request keeps its attempt record", async () => {
    const { hooks, rpc, cleanup } = await setup({ maxConcurrency: 2, providers: ["acme"] })

    const primary = request("https://example.test/primary")
    await requestHook(hooks, "a", primary)
    await requestHook(hooks, "a", request("https://example.test/compact"), "acme", "compaction")

    const foreign = request("https://example.test/compact-different")
    const failed = await responseHookWith(
      hooks,
      "a",
      foreign,
      { status: 500 },
      "acme",
      "boom",
      "compaction",
    )
    await failed.text()
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(1)

    const retry = hooks.get("retry")
    if (!retry) throw new Error("missing retry hook")
    await retry({
      sessionID: "a",
      model: { providerID: "acme", id: "test" },
      error: {},
      attempt: 2,
      decision: { retry: true, delay: 1 },
    })
    // The retry consumed the auxiliary record, so the primary stays held.
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(1)

    await retry({
      sessionID: "a",
      model: { providerID: "acme", id: "test" },
      error: {},
      attempt: 3,
      decision: { retry: true, delay: 1 },
    })
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(0)
    await cleanup()
  })

  test("a failed 2xx auxiliary body with a different Request keeps its attempt record", async () => {
    const { hooks, rpc, cleanup } = await setup({ maxConcurrency: 2, providers: ["acme"] })

    const primary = request("https://example.test/primary")
    await requestHook(hooks, "a", primary)
    await requestHook(hooks, "a", request("https://example.test/compact"), "acme", "compaction")

    const hook = hooks.get("http.response")
    if (!hook) throw new Error("missing http.response hook")
    const event = {
      sessionID: "a",
      model: { providerID: "acme", id: "test" },
      kind: "compaction",
      request: request("https://example.test/compact-different"),
      response: new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            controller.error(new Error("reset after headers"))
          },
        }),
        { status: 200 },
      ),
    }
    await hook(event)
    await expect(event.response.text()).rejects.toThrow("reset after headers")
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(1)

    const retry = hooks.get("retry")
    if (!retry) throw new Error("missing retry hook")
    await retry({
      sessionID: "a",
      model: { providerID: "acme", id: "test" },
      error: { type: "provider.transport", message: "reset after headers" },
      attempt: 2,
      decision: { retry: true, delay: 1 },
    })
    // The retry consumed the auxiliary record, so the primary stays held.
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(1)

    await retry({
      sessionID: "a",
      model: { providerID: "acme", id: "test" },
      error: {},
      attempt: 3,
      decision: { retry: true, delay: 1 },
    })
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(0)
    await cleanup()
  })

  test("two concurrent auxiliary entries of the same kind release neither on an ambiguous lookup", async () => {
    adoptShortLease(5_000, 3)
    const { hooks, rpc, cleanup } = await setup({ maxConcurrency: 3, providers: ["acme"] })

    const titleA = request("https://example.test/title-a")
    const titleB = request("https://example.test/title-b")
    await requestHook(hooks, "a", titleA, "acme", "title")
    await requestHook(hooks, "a", titleB, "acme", "title")
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(2)

    const foreign = request("https://example.test/title-different")
    const ambiguous = await responseHook(hooks, "a", foreign, "body", "acme", "title")
    await ambiguous.text()
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(2)

    // Once only one unreleased title remains, a different Request resolves it.
    const firstResponse = await responseHook(hooks, "a", titleA, "body-a", "acme", "title")
    await firstResponse.text()
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(1)

    const remaining = await responseHook(
      hooks,
      "a",
      request("https://example.test/title-other"),
      "body-b",
      "acme",
      "title",
    )
    await remaining.text()
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(0)
    await cleanup()
  })

  test("a missed lookup with no matching auxiliary entry leaves the admission lease armed and a primary held", async () => {
    adoptShortLease(100, 2)
    const { hooks, rpc, cleanup } = await setup({ maxConcurrency: 2, providers: ["acme"] })

    const primary = request("https://example.test/primary")
    await requestHook(hooks, "a", primary)
    await requestHook(hooks, "a", request("https://example.test/compact"), "acme", "compaction")
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(2)

    // No title entry exists in the session, so the lookup resolves nothing and
    // leaves both the compaction's lease and the primary entry in place.
    const foreign = request("https://example.test/title-different")
    const unmatched = await responseHook(hooks, "a", foreign, "body", "acme", "title")
    await unmatched.text()
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(2)

    // The compaction's admission lease still fires as the fallback.
    await wait(180)
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(1)

    const primaryResponse = await responseHook(hooks, "a", primary, "primary-body")
    await primaryResponse.text()
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(0)
    await cleanup()
  })

  test("a foreign auxiliary response on an unconfigured provider leaves the configured provider's entry held", async () => {
    adoptShortLease(5_000, 1)
    const { hooks, rpc, cleanup } = await setup({ maxConcurrency: 1, providers: ["acme"] })

    const title = request("https://example.test/title")
    await requestHook(hooks, "a", title, "acme", "title")
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(1)

    // A title response for another provider that is not configured misses
    // byRequest, and the session fallback must not resolve acme's title entry.
    const foreign = request("https://example.test/title-foreign")
    const foreignResponse = await responseHook(hooks, "a", foreign, "foreign-body", "other", "title")
    expect(await foreignResponse.text()).toBe("foreign-body")
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(1)

    // acme's own title response still releases its slot.
    const ownResponse = await responseHook(hooks, "a", title, "own-body", "acme", "title")
    await ownResponse.text()
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(0)
    await cleanup()
  })
})

describe("auxiliary retry and probe attribution", () => {
  test("a primary transport retry while an auxiliary title holds a slot frees that slot and keeps the primary held", async () => {
    const { hooks, rpc, cleanup } = await setup({ maxConcurrency: 2, providers: ["acme"] })

    const primary = request("https://example.test/primary")
    await requestHook(hooks, "a", primary)
    const title = request("https://example.test/title")
    await requestHook(hooks, "a", title, "acme", "title")
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(2)

    // The retry consumes the newest record, which is the title's; it releases
    // the title's own slot and leaves the streaming primary's slot held.
    const retry = hooks.get("retry")
    if (!retry) throw new Error("missing retry hook")
    await retry({
      sessionID: "a",
      model: { providerID: "acme", id: "test" },
      error: { type: "provider.transport", message: "stalled" },
      attempt: 2,
      decision: { retry: true, delay: 1 },
    })
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(1)

    // The title's response arrives after its retry and changes nothing.
    const titleResponse = await responseHook(hooks, "a", title, "ok", "acme", "title")
    await titleResponse.text()
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(1)

    const primaryResponse = await responseHook(hooks, "a", primary, "ok")
    await primaryResponse.text()
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(0)
    await cleanup()
  })

  test("an auxiliary request takes the probe, and its 2xx closes the circuit", async () => {
    const { hooks, rpc, cleanup } = await setup({
      maxConcurrency: 2,
      providers: ["acme"],
      scheduler: { contextCapacity: 0, breaker: { threshold: 1, cooldownMs: 50, mode: "wait" } },
    })

    // Open the circuit, then let the cooldown end.
    await requestHook(hooks, "seed", request("https://example.test/seed"))
    const retry = hooks.get("retry")
    if (!retry) throw new Error("missing retry hook")
    await retry({
      sessionID: "seed",
      model: { providerID: "acme", id: "test" },
      error: { type: "provider.transport", message: "stalled" },
      attempt: 2,
      decision: { retry: true, delay: 1 },
    })
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect((await statusSnapshot(rpc)).providers[0].breaker).toBe("half-open")

    // The auxiliary request takes the probe and a primary queues behind it.
    const title = request("https://example.test/title")
    await requestHook(hooks, "aux", title, "acme", "title")
    let primaryAcquired = false
    const primary = requestHook(hooks, "b", request("https://example.test/primary")).then(() => {
      primaryAcquired = true
    })
    await tick()
    expect(primaryAcquired).toBe(false)

    // The probe's 2xx body ending closes the circuit and admits the primary as
    // an ordinary request.
    const titleResponse = await responseHook(hooks, "aux", title, "ok", "acme", "title")
    await titleResponse.text()
    await primary
    expect(primaryAcquired).toBe(true)
    expect((await statusSnapshot(rpc)).providers[0].breaker).toBe("closed")

    // A second primary runs alongside the first, so the circuit admits ordinary
    // requests rather than serialising another probe.
    await requestHook(hooks, "c", request("https://example.test/second-primary"))
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(2)
    await cleanup()
  })

  test("an auxiliary 2xx body cancelled after a chunk prunes its record so a retry releases the primary", async () => {
    const { hooks, rpc, cleanup } = await setup({ maxConcurrency: 2, providers: ["acme"] })

    const primary = request("https://example.test/primary")
    await requestHook(hooks, "a", primary)
    const title = request("https://example.test/title")
    await requestHook(hooks, "a", title, "acme", "title")
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(2)

    // The auxiliary 2xx body delivers a chunk and is then cancelled: the
    // attempt counts as completed and its record is pruned.
    const titleResponse = await responseHook(hooks, "a", title, "ok", "acme", "title")
    const reader = titleResponse.body?.getReader()
    if (!reader) throw new Error("missing response body")
    expect((await reader.read()).done).toBe(false)
    await reader.cancel()
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(1)

    // With the auxiliary record gone, the retry consumes the primary's and
    // releases the primary slot.
    const retry = hooks.get("retry")
    if (!retry) throw new Error("missing retry hook")
    await retry({
      sessionID: "a",
      model: { providerID: "acme", id: "test" },
      error: { type: "provider.transport", message: "stalled" },
      attempt: 2,
      decision: { retry: true, delay: 1 },
    })
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(0)

    await cleanup()
  })

  test("an auxiliary 2xx body cancelled before any chunk keeps its record so a retry leaves the primary held", async () => {
    const { hooks, rpc, cleanup } = await setup({ maxConcurrency: 2, providers: ["acme"] })

    const primary = request("https://example.test/primary")
    await requestHook(hooks, "a", primary)
    const title = request("https://example.test/title")
    await requestHook(hooks, "a", title, "acme", "title")

    // A 2xx auxiliary body that never delivers a chunk, cancelled before any
    // output, frees its slot but keeps its record.
    const hook = hooks.get("http.response")
    if (!hook) throw new Error("missing http.response hook")
    const event = {
      sessionID: "a",
      model: { providerID: "acme", id: "test" },
      kind: "title",
      request: title,
      response: new Response(
        new ReadableStream<Uint8Array>({
          pull() {
            return new Promise<void>(() => {})
          },
        }),
        { status: 200 },
      ),
    }
    await hook(event)
    await event.response.body?.cancel("cancelled")
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(1)

    // The retry consumes the auxiliary's own record and releases no slot, so
    // the streaming primary still holds its own.
    const retry = hooks.get("retry")
    if (!retry) throw new Error("missing retry hook")
    await retry({
      sessionID: "a",
      model: { providerID: "acme", id: "test" },
      error: { type: "provider.transport", message: "stalled" },
      attempt: 2,
      decision: { retry: true, delay: 1 },
    })
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(1)

    const primaryResponse = await responseHook(hooks, "a", primary, "ok")
    await primaryResponse.text()
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(0)

    await cleanup()
  })

  test("an auxiliary probe whose 2xx body is cancelled after a chunk closes the circuit", async () => {
    const { hooks, rpc, cleanup } = await setup({
      maxConcurrency: 2,
      providers: ["acme"],
      scheduler: { contextCapacity: 0, breaker: { threshold: 1, cooldownMs: 50, mode: "wait" } },
    })

    // Open the circuit, then let the cooldown end.
    await requestHook(hooks, "seed", request("https://example.test/seed"))
    const retry = hooks.get("retry")
    if (!retry) throw new Error("missing retry hook")
    await retry({
      sessionID: "seed",
      model: { providerID: "acme", id: "test" },
      error: { type: "provider.transport", message: "stalled" },
      attempt: 2,
      decision: { retry: true, delay: 1 },
    })
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect((await statusSnapshot(rpc)).providers[0].breaker).toBe("half-open")

    // The auxiliary request takes the probe and a primary queues behind it.
    const title = request("https://example.test/title")
    await requestHook(hooks, "aux", title, "acme", "title")
    let primaryAcquired = false
    const primary = requestHook(hooks, "b", request("https://example.test/primary")).then(() => {
      primaryAcquired = true
    })
    await tick()
    expect(primaryAcquired).toBe(false)

    // One chunk arrives and the runtime cancels the body: the probe's 2xx is
    // recovery evidence, so the circuit closes and admits the queued primary.
    const titleResponse = await responseHook(hooks, "aux", title, "ok", "acme", "title")
    const reader = titleResponse.body?.getReader()
    if (!reader) throw new Error("missing response body")
    expect((await reader.read()).done).toBe(false)
    await reader.cancel()
    await primary
    expect(primaryAcquired).toBe(true)
    const provider = (await statusSnapshot(rpc)).providers[0]
    expect(provider.breaker).toBe("closed")
    expect(provider.stalls).toBe(0)

    // The admitted primary is an ordinary request: a second primary runs
    // alongside it instead of queueing behind a probe.
    await requestHook(hooks, "c", request("https://example.test/second-primary"))
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(2)

    await cleanup()
  })

  test("experimental.idle and session.deleted release an auxiliary slot", async () => {
    const { hooks, rpc, emit, cleanup } = await setup({ maxConcurrency: 2, providers: ["acme"] })

    await requestHook(hooks, "a", request("https://example.test/title-one"), "acme", "title")
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(1)
    await emit("experimental.idle", "a")
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(0)

    await requestHook(hooks, "b", request("https://example.test/title-two"), "acme", "title")
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(1)
    await emit("session.deleted", "b")
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(0)
    await cleanup()
  })
})

/** Delivers one retry event to the instance that registered `hooks`. */
async function retryHook(hooks: Map<string, Hook>, sessionID: string, providerID = "acme"): Promise<void> {
  const retry = hooks.get("retry")
  if (!retry) throw new Error("missing retry hook")
  await retry({
    sessionID,
    model: { providerID, id: "test" },
    error: {},
    attempt: 2,
    decision: { retry: true, delay: 1 },
  })
}

describe("reload and dispose lifecycle", () => {
  test("a reload's adopting instance releases the entry a resumed waiter creates", async () => {
    const first = await setup({ maxConcurrency: 1, providers: ["acme"], reloadGraceMs: 5_000 })
    const held = request("https://example.test/held")
    await requestHook(first.hooks, "held", held)

    let admitted = false
    const waiting = requestHook(first.hooks, "waiter", request("https://example.test/waiting"))
      .then(() => {
        admitted = true
      })
      .catch(() => {})
    await tick()
    expect(admitted).toBe(false)

    // The disposing instance releases its own held entry but leaves the waiter,
    // which lives in a session that holds no entry, in the store through the
    // grace period.
    await first.cleanup()
    expect(globalStore()).toBeDefined()

    const second = await setup({ maxConcurrency: 1, providers: ["acme"], reloadGraceMs: 5_000 })
    await tick()
    expect(admitted).toBe(true)

    // The waiter's entry was created in the disposing instance's hook frame, so
    // only the adopting instance's idle path can release its slot.
    await second.emit("session.idle", "waiter")
    expect((await statusSnapshot(second.rpc)).providers[0].active).toBe(0)

    await waiting
    await second.cleanup()
  })

  test("a second dispose releases an inherited slot before a further reload", async () => {
    const first = await setup({ maxConcurrency: 1, providers: ["acme"], reloadGraceMs: 5_000 })
    await requestHook(first.hooks, "held", request("https://example.test/held"))

    let admitted = false
    const waiting = requestHook(first.hooks, "waiter", request("https://example.test/waiting"))
      .then(() => {
        admitted = true
      })
      .catch(() => {})
    await tick()

    await first.cleanup()
    const second = await setup({ maxConcurrency: 1, providers: ["acme"], reloadGraceMs: 5_000 })
    await tick()
    expect(admitted).toBe(true)

    // The adopting instance disposes before any idle, delete, or retry event.
    // Its dispose must release the inherited entry, or its slot would stay
    // counted against the next instance's full concurrency.
    await second.cleanup()
    const third = await setup({ maxConcurrency: 1, providers: ["acme"], reloadGraceMs: 5_000 })

    let thirdAdmitted = false
    const thirdWaiting = requestHook(third.hooks, "third", request("https://example.test/third"))
      .then(() => {
        thirdAdmitted = true
      })
      .catch(() => {})
    await tick()
    expect(thirdAdmitted).toBe(true)
    expect((await statusSnapshot(third.rpc)).providers[0].active).toBe(1)

    await waiting
    await third.cleanup()
    await thirdWaiting
  })

  test("a dispose leaves a live location's entry, attempt, and waiter intact", async () => {
    const first = await setup({ maxConcurrency: 2, providers: ["acme"], reloadGraceMs: 5_000 })
    const second = await setup({ maxConcurrency: 2, providers: ["acme"], reloadGraceMs: 5_000 })

    // Both slots are held: one by each location.
    await requestHook(first.hooks, "first-session", request("https://example.test/first"))
    await requestHook(second.hooks, "second-session", request("https://example.test/second"))

    // A waiter queued behind the full width.
    let admitted = false
    const waiting = requestHook(second.hooks, "other", request("https://example.test/other"))
      .then(() => {
        admitted = true
      })
      .catch(() => {})
    await tick()
    expect(admitted).toBe(false)

    // The first location disposes while the second is live, so no drain starts.
    await first.cleanup()
    await tick()

    // The surviving entry's slot stays counted, and its queued waiter was not
    // cancelled: it is admitted as soon as the freed slot arrives.
    expect(admitted).toBe(true)
    expect((await statusSnapshot(second.rpc)).providers[0].active).toBe(2)

    // The surviving location's attempt record was not dropped by the dispose: a
    // retry it handles consumes it and releases its entry.
    await retryHook(second.hooks, "second-session")
    expect((await statusSnapshot(second.rpc)).providers[0].active).toBe(1)

    await waiting
    await second.cleanup()
  })

  test("a dispose releases only its own entry in a session a live location also holds", async () => {
    const first = await setup({ maxConcurrency: 2, providers: ["acme"], reloadGraceMs: 5_000 })
    const second = await setup({ maxConcurrency: 2, providers: ["acme"], reloadGraceMs: 5_000 })

    // One session holds an entry from each location, filling both slots.
    await requestHook(first.hooks, "shared", request("https://example.test/first"))
    const secondEntry = request("https://example.test/second")
    await requestHook(second.hooks, "shared", secondEntry)

    let admitted = false
    const waiting = requestHook(second.hooks, "other", request("https://example.test/other"))
      .then(() => {
        admitted = true
      })
      .catch(() => {})
    await tick()
    expect(admitted).toBe(false)

    await first.cleanup()
    await tick()

    // Only the disposing instance's entry is released. The surviving entry and
    // its attempt record stay, and the queued waiter survives and is admitted
    // into the freed slot instead of being cancelled with the session.
    expect(admitted).toBe(true)
    expect((await statusSnapshot(second.rpc)).providers[0].active).toBe(2)

    // The surviving entry's attempt record was kept: a retry consumes it and
    // frees that entry's slot.
    await retryHook(second.hooks, "shared")
    expect((await statusSnapshot(second.rpc)).providers[0].active).toBe(1)

    await waiting
    await second.cleanup()
  })

  test("an adopting instance frees a child permit left by the disposing instance on idle", async () => {
    const options = {
      maxConcurrency: 1,
      providers: ["acme"],
      subagents: { max: 1 },
      reloadGraceMs: 5_000,
    }
    const seed = (tools: Map<string, any>) => {
      tools.set("subagent", {
        name: "subagent",
        execute: async () => ({ sessionID: "ses_child" }),
      })
    }
    const first = await setup(options, seed)
    await first.tools.get("subagent").execute({}, { sessionID: "parent" })
    expect((await statusSnapshot(first.rpc)).subagents?.live).toBe(1)
    await first.cleanup()
    expect(globalStore()).toBeDefined()

    const second = await setup(options, seed)
    await second.emit("session.idle", "ses_child")
    expect((await statusSnapshot(second.rpc)).subagents).toMatchObject({
      live: 0,
      permits: 0,
      liveSessionIDs: [],
    })
    expect(globalStore()!.subagents!.liveCount).toBe(0)
    expect(globalStore()!.subagents!.status().liveSessionIDs).toEqual([])
    await second.cleanup()
  })

  test("an adopted gate reconciles through the adopting instance's probe", async () => {
    const options = {
      maxConcurrency: 1,
      providers: ["acme"],
      subagents: { max: 1 },
      reloadGraceMs: 5_000,
    }
    const seed = (tools: Map<string, any>) => {
      tools.set("subagent", {
        name: "subagent",
        execute: async () => ({ sessionID: "ses_child" }),
      })
    }
    const first = await setup(options, seed)
    await first.tools.get("subagent").execute({}, { sessionID: "parent" })
    await first.cleanup()
    expect(globalStore()).toBeDefined()

    const second = await setup(options, seed)
    // The adopting instance's probe reports the child stopped; the first
    // instance's probe is gone with its evicted `ctx`.
    second.sessions.children.set("parent", [])
    globalStore()!.subagents!.setReconcileIntervalMs(20)
    await waitFor(() => globalStore()!.subagents!.status().live === 0)
    expect(second.sessions.listCalls.length).toBeGreaterThan(0)
    await second.cleanup()
  })

  test("a shared attempt counter ranks a post-reload record above the earlier frame's", async () => {
    const first = await setup({ maxConcurrency: 2, providers: ["acme"], reloadGraceMs: 5_000 })
    // Two held entries fill both slots, so the queued primary waits.
    await requestHook(first.hooks, "held-one", request("https://example.test/held-one"))
    await requestHook(first.hooks, "held-two", request("https://example.test/held-two"))

    let queuedAdmitted = false
    const queued = requestHook(first.hooks, "shared", request("https://example.test/queued"))
      .then(() => {
        queuedAdmitted = true
      })
      .catch(() => {})
    await tick()
    expect(queuedAdmitted).toBe(false)

    // The first instance disposes; the queued primary's promise stays in its
    // hook frame and is admitted after the reload, recording a primary attempt.
    await first.cleanup()
    const second = await setup({ maxConcurrency: 2, providers: ["acme"], reloadGraceMs: 5_000 })
    await tick()
    expect(queuedAdmitted).toBe(true)

    // The adopting instance records an auxiliary attempt for the same session
    // and provider. It is admitted into the second slot.
    const title = request("https://example.test/aux")
    await requestHook(second.hooks, "shared", title, "acme", "title")

    // A retry handled by the adopting instance must consume its own newer
    // auxiliary record, not the earlier frame's primary one. It releases the
    // auxiliary's own slot and leaves the earlier primary entry held.
    await retryHook(second.hooks, "shared")
    expect((await statusSnapshot(second.rpc)).providers[0].active).toBe(1)

    // The auxiliary's response arrives after its retry and frees nothing more:
    // the held slot is the earlier primary's, proving the retry consumed the
    // newer auxiliary record rather than the earlier frame's.
    const titleResponse = await responseHook(second.hooks, "shared", title, "ok", "acme", "title")
    await titleResponse.text()
    expect((await statusSnapshot(second.rpc)).providers[0].active).toBe(1)

    // A further retry consumes the earlier frame's primary record and releases
    // its slot.
    await retryHook(second.hooks, "shared")
    expect((await statusSnapshot(second.rpc)).providers[0].active).toBe(0)

    await queued
    await second.cleanup()
    clearGlobalStore()
  })
})

describe("429 body classification bound", () => {
  /** A body that never emits a chunk, as a stalled provider stream. */
  function stalledBody(): ReadableStream<Uint8Array> {
    return new ReadableStream<Uint8Array>({
      start() {},
    })
  }

  test("a 429 whose body never emits settles the hook within the bound and frees the slot", async () => {
    const { hooks, rpc, cleanup } = await setup({
      maxConcurrency: 4,
      providers: ["acme"],
      adaptive: true,
    })
    const a = request("https://example.test/a")
    await requestHook(hooks, "a", a)

    const responseHook = hooks.get("http.response")
    if (!responseHook) throw new Error("missing http.response hook")
    const event = {
      sessionID: "a",
      model: { providerID: "acme", id: "test" },
      kind: "primary",
      request: a,
      response: new Response(stalledBody(), { status: 429 }),
    }

    const started = Date.now()
    await responseHook(event)
    const elapsed = Date.now() - started

    // A quarter-second cut-off with a test tolerance; without it the hook never
    // settles and the request's slot is held for as long as the body stalls.
    expect(elapsed).toBeLessThan(500)

    // An unreadable body is capacity pressure, so the width narrows and the
    // bucket is not paused.
    const provider = (await statusSnapshot(rpc)).providers[0]
    expect(provider.max).toBe(2)
    expect(provider.tokensPausedUntil).toBe(0)
    expect(provider.active).toBe(1)

    // The wrapped body still owns the slot until its terminal event, which the
    // hook can now reach because it is no longer waiting on the stalled clone.
    await event.response.body?.cancel()
    expect((await statusSnapshot(rpc)).providers[0].active).toBe(0)

    await cleanup()
  })

  test("a 429 whose body another consumer holds settles the hook as capacity pressure", async () => {
    const { hooks, rpc, cleanup } = await setup({
      maxConcurrency: 4,
      providers: ["acme"],
      adaptive: true,
    })

    // A body another consumer already holds: the clone `isCapacityPressure`
    // reads shares the locked stream, so `body.getReader()` throws. Reading the
    // held stream first is what puts the guard, rather than a readable body, on
    // the path under test. No slot is acquired, because the hook classifies the
    // 429 before it looks up a session entry; the width narrowing below is the
    // classification's own observable result.
    const held = new Response(JSON.stringify({ error: { code: "rate_limit_exceeded" } }), {
      status: 429,
    })
    const holder = held.body!.getReader()
    await holder.read()
    expect(() => held.clone().body!.getReader()).toThrow()

    const responseHook = hooks.get("http.response")
    if (!responseHook) throw new Error("missing http.response hook")
    const event = {
      sessionID: "a",
      model: { providerID: "acme", id: "test" },
      kind: "primary",
      request: request("https://example.test/a"),
      response: held,
    }

    // Without the guard the locked stream's error rejects the hook instead of
    // classifying the body, so a resolved hook is half of the fix's promise.
    await responseHook(event)

    // An unreadable body is capacity pressure, so the width narrows and the
    // bucket is not paused.
    const provider = (await statusSnapshot(rpc)).providers[0]
    expect(provider.max).toBe(2)
    expect(provider.tokensPausedUntil).toBe(0)

    await cleanup()
  })

  test("a delayed burst_protection body inside the bound still pauses the bucket", async () => {
    const { hooks, rpc, cleanup } = await setup({
      maxConcurrency: 4,
      providers: ["acme"],
      tokens: { acme: { capacity: 1000, refillPerMinute: 60_000 } },
      adaptive: true,
    })
    const a = request("https://example.test/a")
    await requestHook(hooks, "a", a)

    const encoder = new TextEncoder()
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        // Arrives inside the bound, so its code is still read.
        await new Promise((resolve) => setTimeout(resolve, 50))
        controller.enqueue(encoder.encode(JSON.stringify({ error: { code: "burst_protection" } })))
        controller.close()
      },
    })

    const responseHook = hooks.get("http.response")
    if (!responseHook) throw new Error("missing http.response hook")
    const event = {
      sessionID: "a",
      model: { providerID: "acme", id: "test" },
      kind: "primary",
      request: a,
      response: new Response(body, { status: 429, headers: { "retry-after": "30" } }),
    }
    await responseHook(event)

    const provider = (await statusSnapshot(rpc)).providers[0]
    // The bucket is what ran out, so the width stays and the pause applies.
    expect(provider.max).toBe(4)
    const pauseMs = provider.tokensPausedUntil - Date.now()
    expect(pauseMs).toBeGreaterThan(25_000)
    expect(pauseMs).toBeLessThanOrEqual(30_000)

    await event.response.text()
    await cleanup()
  })
})


interface StubRequestRecord {
  method: string
  path: string
  headers: Record<string, string>
  wireBytes: number
  decodedBytes: number
  decodedBody: string
}

interface Stub {
  baseURL: string
  capabilitiesURL: string
  capabilityHits: () => number
  capabilityHeaders: () => Array<Record<string, string>>
  requests: () => StubRequestRecord[]
  close: () => void
}

/**
 * A local stub standing in for the relay: serves the capability document and
 * an OpenAI-compatible streamed chat completion, and records the requests it
 * receives with wire and decoded byte counts.
 */
function startStub(options: {
  capabilities?: () => Response | Promise<Response>
  compression?: string[]
} = {}): Stub {
  let capabilityHits = 0
  const capabilityHeaders: Array<Record<string, string>> = []
  const requests: StubRequestRecord[] = []
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url)
      if (url.pathname === "/v1/relay/capabilities") {
        capabilityHits += 1
        const headers: Record<string, string> = {}
        req.headers.forEach((value, key) => {
          headers[key] = value
        })
        capabilityHeaders.push(headers)
        if (options.capabilities) return await options.capabilities()
        return new Response(
          JSON.stringify({
            version: 1,
            compression: options.compression ?? ["gzip"],
            delta: false,
          }),
          { headers: { "content-type": "application/json" } },
        )
      }
      if (url.pathname === "/v1/chat/completions") {
        const wire = new Uint8Array(await req.arrayBuffer())
        const encoded = req.headers.get("content-encoding")
        const decoded =
          encoded === "gzip" ? new Uint8Array(Bun.gunzipSync(wire)) : wire
        const headers: Record<string, string> = {}
        req.headers.forEach((value, key) => {
          headers[key] = value
        })
        requests.push({
          method: req.method,
          path: url.pathname,
          headers,
          wireBytes: wire.byteLength,
          decodedBytes: decoded.byteLength,
          decodedBody: new TextDecoder().decode(decoded),
        })
        const stream =
          'data: {"id":"chatcmpl-1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":null}]}\n\n' +
          'data: {"id":"chatcmpl-1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":2,"completion_tokens":1,"total_tokens":3}}\n\n' +
          "data: [DONE]\n\n"
        return new Response(stream, {
          headers: { "content-type": "text/event-stream; charset=utf-8" },
        })
      }
      return new Response("not found", { status: 404 })
    },
  })
  const baseURL = `http://127.0.0.1:${server.port}/v1`
  return {
    baseURL,
    capabilitiesURL: `${baseURL}/relay/capabilities`,
    capabilityHits: () => capabilityHits,
    capabilityHeaders: () => capabilityHeaders,
    requests: () => requests,
    close: () => {
      server.stop(true)
    },
  }
}

describe("gateway mode", () => {
  test("gzips a relay-bound body, sends it to a local stub, and records the capture fixture", async () => {
    const stub = startStub()
    try {
      const { hooks, cleanup } = await setupRelay(
        {
          baseURL: stub.baseURL,
          capabilities: stub.capabilitiesURL,
          compression: "gzip",
          minBytes: 64,
        },
        { maxConcurrency: 2, providers: ["stub"] },
      )
      const original = JSON.stringify({
        model: "deepseek-v41-flash",
        stream: true,
        messages: [
          {
            role: "user",
            content: "synthetic gateway capture body ".repeat(8),
          },
        ],
      })
      expect(Buffer.byteLength(original)).toBeGreaterThan(64)
      const req = relayRequest(`${stub.baseURL}/chat/completions`, original)
      const event: any = {
        sessionID: "ses-gateway-test",
        model: { providerID: "stub", id: "deepseek-v41-flash" },
        kind: "primary",
        agent: "build",
        request: req,
      }
      await hooks.get("http.request")!(event)
      const sent: Request = event.request
      expect(sent.headers.get("x-relay-session")).toBe("ses-gateway-test")
      expect(sent.headers.get("x-relay-kind")).toBe("primary")
      expect(sent.headers.get("x-relay-agent")).toBe("build")
      expect(sent.headers.get("content-encoding")).toBe("gzip")
      expect(sent.headers.get("content-length")).toBeNull()
      const wire = new Uint8Array(await sent.clone().arrayBuffer())
      const decoded = new Uint8Array(Bun.gunzipSync(wire))
      expect(new TextDecoder().decode(decoded)).toBe(original)
      expect(wire.byteLength).toBeLessThan(decoded.byteLength)

      const response = await fetch(sent)
      expect(response.status).toBe(200)
      await response.text()
      const [received] = stub.requests()
      expect(received.path).toBe("/v1/chat/completions")
      expect(received.headers["content-encoding"]).toBe("gzip")
      expect(received.headers["x-relay-session"]).toBe("ses-gateway-test")
      expect(received.headers["x-relay-kind"]).toBe("primary")
      expect(received.headers["x-relay-agent"]).toBe("build")
      expect(received.decodedBody).toBe(original)
      expect(received.decodedBytes).toBe(Buffer.byteLength(original))
      expect(received.wireBytes).toBe(wire.byteLength)

      const fixture = {
        note: "Synthetic request captured by test/plugin.test.ts; not a real session.",
        request: {
          method: received.method,
          path: received.path,
          headerNames: Object.keys(received.headers).sort(),
          headers: {
            "content-encoding": received.headers["content-encoding"],
            "x-relay-session": received.headers["x-relay-session"],
            "x-relay-kind": received.headers["x-relay-kind"],
            "x-relay-agent": received.headers["x-relay-agent"],
          },
          wireBytes: received.wireBytes,
          decodedBytes: received.decodedBytes,
          decodedBody: received.decodedBody,
        },
      }
      const fixturesDir = join(import.meta.dir, "fixtures")
      mkdirSync(fixturesDir, { recursive: true })
      writeFileSync(
        join(fixturesDir, "gateway-capture.json"),
        `${JSON.stringify(fixture, null, 2)}\n`,
      )
      const saved = JSON.parse(readFileSync(join(fixturesDir, "gateway-capture.json"), "utf8"))
      expect(saved.request.decodedBody).toBe(original)
      expect(saved.request.wireBytes).toBe(received.wireBytes)

      await cleanup()
    } finally {
      stub.close()
    }
  })

  test("a relay-bound request whose provider is in the map still carries the hook's identity headers", async () => {
    const stub = startStub()
    try {
      const { hooks, cleanup } = await setupRelay(
        { baseURL: stub.baseURL, capabilities: stub.capabilitiesURL, compression: "off" },
        { maxConcurrency: 2, providers: ["stub"] },
      )
      const req = relayRequest(`${stub.baseURL}/chat/completions`, "body")
      await requestHook(hooks, "ses-in-map", req, "stub", "primary", "build")
      expect(req.headers.get("x-relay-session")).toBe("ses-in-map")
      expect(req.headers.get("x-relay-kind")).toBe("primary")
      expect(req.headers.get("x-relay-agent")).toBe("build")
      await cleanup()
    } finally {
      stub.close()
    }
  })

  test("a request for a non-relay provider is forwarded untouched", async () => {
    const stub = startStub()
    try {
      const { hooks, cleanup } = await setupRelay(
        { baseURL: stub.baseURL, capabilities: stub.capabilitiesURL, compression: "gzip", minBytes: 1 },
        { maxConcurrency: 2, providers: ["other"] },
      )
      const body = "x".repeat(500)
      const req = relayRequest("https://other.test/v1/chat/completions", body)
      await requestHook(hooks, "ses-other", req, "other", "primary", "build")
      expect(req.headers.get("x-relay-session")).toBeNull()
      expect(req.headers.get("x-relay-kind")).toBeNull()
      expect(req.headers.get("x-relay-agent")).toBeNull()
      expect(req.headers.get("content-encoding")).toBeNull()
      expect(await req.text()).toBe(body)
      expect(stub.capabilityHits()).toBe(0)
      await cleanup()
    } finally {
      stub.close()
    }
  })

  test("a body below the size floor is sent uncompressed", async () => {
    const stub = startStub()
    try {
      const { hooks, cleanup } = await setupRelay(
        { baseURL: stub.baseURL, capabilities: stub.capabilitiesURL, compression: "gzip", minBytes: 1024 },
        { maxConcurrency: 2, providers: ["stub"] },
      )
      const body = "small-body"
      const req = relayRequest(`${stub.baseURL}/chat/completions`, body)
      await requestHook(hooks, "ses-small", req, "stub", "primary", "build")
      expect(req.headers.get("content-encoding")).toBeNull()
      expect(req.headers.get("x-relay-session")).toBe("ses-small")
      expect(await req.text()).toBe(body)
      await cleanup()
    } finally {
      stub.close()
    }
  })

  test("a probe that does not advertise gzip leaves the body uncompressed", async () => {
    const stub = startStub({ compression: ["br"] })
    try {
      const { hooks, cleanup } = await setupRelay(
        { baseURL: stub.baseURL, capabilities: stub.capabilitiesURL, compression: "gzip", minBytes: 1 },
        { maxConcurrency: 2, providers: ["stub"] },
      )
      const body = "x".repeat(500)
      const req = relayRequest(`${stub.baseURL}/chat/completions`, body)
      await requestHook(hooks, "ses-nogzip", req, "stub", "primary", "build")
      expect(req.headers.get("content-encoding")).toBeNull()
      expect(await req.text()).toBe(body)
      await cleanup()
    } finally {
      stub.close()
    }
  })

  test("an empty relay block is accepted and compresses nothing", async () => {
    const { hooks, cleanup } = await setupRelay({}, { maxConcurrency: 2, providers: ["acme"] })
    const body = "x".repeat(500)
    const req = relayRequest("https://example.test/v1/chat/completions", body)
    await requestHook(hooks, "ses-empty", req, "acme", "primary", "build")
    expect(req.headers.get("x-relay-session")).toBeNull()
    expect(req.headers.get("content-encoding")).toBeNull()
    expect(await req.text()).toBe(body)
    await cleanup()
  })

  test("delta on sends a full body with no delta claim and no byte change", async () => {
    const stub = startStub()
    try {
      const { hooks, cleanup } = await setupRelay(
        {
          baseURL: stub.baseURL,
          capabilities: stub.capabilitiesURL,
          compression: "off",
          delta: "on",
          minBytes: 1,
        },
        { maxConcurrency: 2, providers: ["stub"] },
      )
      const body = "x".repeat(500)
      const req = relayRequest(`${stub.baseURL}/chat/completions`, body)
      await requestHook(hooks, "ses-delta", req, "stub", "primary", "build")
      expect(req.headers.get("content-encoding")).toBeNull()
      const headerNames: string[] = []
      req.headers.forEach((_, name) => headerNames.push(name.toLowerCase()))
      expect(headerNames.some((name) => name.includes("delta"))).toBe(false)
      expect(await req.text()).toBe(body)
      await cleanup()
    } finally {
      stub.close()
    }
  })

  test("with the relay provider in the map, relay-bound traffic queues locally while a non-relay provider uses its own queue", async () => {
    const stub = startStub()
    try {
      const { hooks, rpc, cleanup } = await setupRelay(
        { baseURL: stub.baseURL, capabilities: stub.capabilitiesURL, compression: "off" },
        { providers: { stub: 1, other: 1 } },
      )
      const first = relayRequest(`${stub.baseURL}/chat/completions`, "first")
      await requestHook(hooks, "ses-a", first, "stub", "primary", "build")
      let secondAcquired = false
      const second = relayRequest(`${stub.baseURL}/chat/completions`, "second")
      const secondPromise = requestHook(hooks, "ses-b", second, "stub", "primary", "build").then(() => {
        secondAcquired = true
      })
      await tick()
      expect(secondAcquired).toBe(false)
      let snapshot = await statusSnapshot(rpc)
      let stubRow = snapshot.providers.find((row) => row.providerID === "stub")!
      expect(stubRow.active).toBe(1)
      expect(stubRow.queued).toBe(1)

      const other = relayRequest("https://other.test/v1/chat/completions", "other")
      await requestHook(hooks, "ses-c", other, "other", "primary", "build")
      snapshot = await statusSnapshot(rpc)
      const otherRow = snapshot.providers.find((row) => row.providerID === "other")!
      expect(otherRow.active).toBe(1)
      expect(otherRow.queued).toBe(0)
      expect(await other.text()).toBe("other")

      // Release the relay slot through its response path so the queued
      // request can acquire it, then release both.
      const firstResponse = await responseHookWith(hooks, "ses-a", first, { status: 200 }, "stub")
      await firstResponse.text()
      await secondPromise
      expect(secondAcquired).toBe(true)
      await cleanup()
    } finally {
      stub.close()
    }
  })

  test("a successful capability probe is cached for the server process", async () => {
    const stub = startStub()
    try {
      const { hooks, cleanup } = await setupRelay(
        { baseURL: stub.baseURL, capabilities: stub.capabilitiesURL, compression: "gzip", minBytes: 1 },
        { maxConcurrency: 4, providers: ["stub"] },
      )
      for (const id of ["ses-1", "ses-2"]) {
        const req = relayRequest(`${stub.baseURL}/chat/completions`, "x".repeat(200))
        const sent = await gatewayRequestHook(hooks, id, req, "stub", "primary", "build")
        expect(sent.headers.get("content-encoding")).toBe("gzip")
      }
      expect(stub.capabilityHits()).toBe(1)
      await cleanup()
    } finally {
      stub.close()
    }
  })

  test("a failed capability probe is retried on the next relay-bound request and falls back to raw", async () => {
    let attempts = 0
    const stub = startStub({
      capabilities: () => {
        attempts += 1
        if (attempts === 1) return new Response("unavailable", { status: 503 })
        return new Response(
          JSON.stringify({ version: 1, compression: ["gzip"], delta: false }),
          { headers: { "content-type": "application/json" } },
        )
      },
    })
    try {
      const { hooks, cleanup } = await setupRelay(
        { baseURL: stub.baseURL, capabilities: stub.capabilitiesURL, compression: "gzip", minBytes: 1 },
        { maxConcurrency: 4, providers: ["stub"] },
      )
      const body = "x".repeat(200)
      const first = relayRequest(`${stub.baseURL}/chat/completions`, body)
      const firstSent = await gatewayRequestHook(hooks, "ses-fail", first, "stub", "primary", "build")
      expect(stub.capabilityHits()).toBe(1)
      expect(firstSent.headers.get("content-encoding")).toBeNull()
      expect(await firstSent.text()).toBe(body)

      const second = relayRequest(`${stub.baseURL}/chat/completions`, body)
      const secondSent = await gatewayRequestHook(hooks, "ses-retry", second, "stub", "primary", "build")
      expect(stub.capabilityHits()).toBe(2)
      expect(secondSent.headers.get("content-encoding")).toBe("gzip")

      const third = relayRequest(`${stub.baseURL}/chat/completions`, body)
      const thirdSent = await gatewayRequestHook(hooks, "ses-cached", third, "stub", "primary", "build")
      expect(stub.capabilityHits()).toBe(2)
      expect(thirdSent.headers.get("content-encoding")).toBe("gzip")
      await cleanup()
    } finally {
      stub.close()
    }
  })

  test("the capability probe carries the request's authorization or x-api-key credential", async () => {
    const stub = startStub()
    try {
      const { hooks, cleanup } = await setupRelay(
        { baseURL: stub.baseURL, capabilities: stub.capabilitiesURL, compression: "off" },
        { maxConcurrency: 2, providers: ["stub"] },
      )
      const req = relayRequest(`${stub.baseURL}/chat/completions`, "body", {
        authorization: "Bearer probe-key",
      })
      await requestHook(hooks, "ses-auth", req, "stub", "primary", "build")
      expect(stub.capabilityHeaders()[0].authorization).toBe("Bearer probe-key")
      await cleanup()
    } finally {
      stub.close()
    }

    const apiKeyStub = startStub()
    try {
      const { hooks, cleanup } = await setupRelay(
        { baseURL: apiKeyStub.baseURL, capabilities: apiKeyStub.capabilitiesURL, compression: "off" },
        { maxConcurrency: 2, providers: ["stub"] },
      )
      const req = relayRequest(`${apiKeyStub.baseURL}/chat/completions`, "body", {
        "x-api-key": "api-key-credential",
      })
      await requestHook(hooks, "ses-key", req, "stub", "primary", "build")
      expect(apiKeyStub.capabilityHeaders()[0]["x-api-key"]).toBe("api-key-credential")
      await cleanup()
    } finally {
      apiKeyStub.close()
    }
  })

  test("an immutable event.request falls back to a raw send", async () => {
    const stub = startStub()
    try {
      const { hooks, cleanup } = await setupRelay(
        { baseURL: stub.baseURL, capabilities: stub.capabilitiesURL, compression: "gzip", minBytes: 1 },
        { maxConcurrency: 2, providers: ["stub"] },
      )
      const body = "x".repeat(500)
      const req = relayRequest(`${stub.baseURL}/chat/completions`, body)
      const event: any = {
        sessionID: "ses-frozen",
        model: { providerID: "stub", id: "test" },
        kind: "primary",
        agent: "build",
      }
      Object.defineProperty(event, "request", { value: req, writable: false, configurable: false })
      await hooks.get("http.request")!(event)
      expect(req.headers.get("content-encoding")).toBeNull()
      expect(await req.text()).toBe(body)
      await cleanup()
    } finally {
      stub.close()
    }
  })

  test("a body above maxBodyBytes and above the floor is still compressed when gzip is advertised", async () => {
    const stub = startStub()
    try {
      const { hooks, cleanup } = await setupRelay(
        {
          baseURL: stub.baseURL,
          capabilities: stub.capabilitiesURL,
          compression: "gzip",
          minBytes: 32,
          maxBodyBytes: 64,
        },
        { maxConcurrency: 2, providers: ["stub"] },
      )
      const body = "x".repeat(500)
      expect(body.length).toBeGreaterThan(64)
      const req = relayRequest(`${stub.baseURL}/chat/completions`, body)
      const sent = await gatewayRequestHook(hooks, "ses-cap", req, "stub", "primary", "build")
      expect(sent.headers.get("content-encoding")).toBe("gzip")
      const wire = new Uint8Array(await sent.arrayBuffer())
      expect(new TextDecoder().decode(Bun.gunzipSync(wire))).toBe(body)
      await cleanup()
    } finally {
      stub.close()
    }
  })

  test("the subagent tool transform is still registered after the gateway change", async () => {
    const executed: string[] = []
    const { tools, emit, cleanup } = await setupRelay(
      {},
      { maxConcurrency: 1, providers: ["acme"], subagents: { max: 1 } },
      {},
      (seed) => {
        seed.set("subagent", {
          name: "subagent",
          execute: async (input: { agent: string }) => {
            executed.push(input.agent)
            return { sessionID: `ses_${input.agent}` }
          },
        })
      },
    )
    const tool = tools.get("subagent")
    const first = tool.execute({ agent: "a" }, { sessionID: "parent" })
    const second = tool.execute({ agent: "b" }, { sessionID: "parent" })
    await tick()
    expect(executed).toEqual(["a"])
    await emit("session.idle", "ses_a")
    await Promise.all([first, second])
    expect(executed).toEqual(["a", "b"])
    await cleanup()
  })
})
