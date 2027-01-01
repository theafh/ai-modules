import plugin from "../src/index.js"

type Hook = (event: any) => Promise<void> | void

/** Resolves after the microtask queue and one macrotask drain. */
export function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/**
 * A push-driven async iterable standing in for the server's event
 * subscription. The plugin reads it with `for await`, so a test pushes one
 * event and the loop body runs as if the server had emitted it.
 */
export interface EventStream {
  push(type: string, sessionID: string, data?: Record<string, unknown>): void
  close(): void
  iterator: AsyncIterableIterator<unknown>
}

export function makeEventStream(): EventStream {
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

  function push(type: string, sessionID: string, data?: Record<string, unknown>): void {
    if (closed) return
    const event = { type, data: { sessionID, ...(data ?? {}) } }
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

export interface GenerateInput {
  prompt: string
  model?: unknown
}

export interface InstructionEntryWrite {
  sessionID: string
  key: string
  value: unknown
}

export interface TestContextExtras {
  directory?: string
  storage?: Map<string, unknown>
  /** When set, the fake `storage.scan` serves at most this many entries per page. */
  scanPageSize?: number
  sessionMessages?: Map<string, any[]>
  generate?: (input: GenerateInput) => Promise<{ text: string }> | { text: string }
  agentGet?: (input: { agentID: string }) => Promise<any> | any
}

export interface TestContext {
  hooks: Map<string, Hook>
  subscriptions: Array<{ types: readonly string[]; signal?: AbortSignal }>
  storageMap: Map<string, unknown>
  sessionMessages: Map<string, any[]>
  instructionEntries: InstructionEntryWrite[]
  generateCalls: GenerateInput[]
  agentGets: string[]
  ctx: any
  emit: (type: string, sessionID: string, data?: Record<string, unknown>) => Promise<void>
  cleanup: () => Promise<void>
}

/**
 * The sibling plugin's fake context, extended with the domains this plugin
 * calls: in-memory storage, session.context, experimental.generate.text,
 * agent.get, session.instructions.entry.put, and location.directory.
 */
export function makeContext(
  options: Record<string, unknown> | undefined,
  extras: TestContextExtras = {},
): TestContext {
  const hooks = new Map<string, Hook>()
  const stream = makeEventStream()
  const subscriptions: Array<{ types: readonly string[]; signal?: AbortSignal }> = []
  const storageMap = extras.storage ?? new Map<string, unknown>()
  const sessionMessages = extras.sessionMessages ?? new Map<string, any[]>()
  const instructionEntries: InstructionEntryWrite[] = []
  const generateCalls: GenerateInput[] = []
  const agentGets: string[] = []

  const generate =
    extras.generate ?? (() => ({ text: "CANNED SUMMARY" }))

  const storage = {
    get: async (key: string) => storageMap.get(key),
    set: async (key: string, value: unknown) => {
      storageMap.set(key, value)
    },
    remove: async (key: string) => {
      storageMap.delete(key)
    },
    scan: async ({ prefix, after }: { prefix: string; after?: string }) => {
      const matching = [...storageMap.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, value]) => ({ key, value }))
      const pageSize = extras.scanPageSize
      if (pageSize === undefined) return { entries: matching }
      const start = after === undefined ? 0 : matching.findIndex((entry) => entry.key === after) + 1
      const page = matching.slice(start, start + pageSize)
      const hasMore = start + page.length < matching.length
      return {
        entries: page,
        ...(hasMore ? { next: page[page.length - 1]?.key } : {}),
      }
    },
  }

  const tools = new Map<string, any>()
  let definition: unknown
  let handlers: unknown
  const registration = {
    events: { emit: async () => {} },
    dispose: async () => {},
  }
  const ctx = {
    options,
    location: { directory: extras.directory ?? "/work" },
    hooks,
    subscriptions,
    storage,
    sessionMessages,
    instructionEntries,
    generateCalls,
    agentGets,
    storageMap,
    emit: (type: string, sessionID: string, data?: Record<string, unknown>) =>
      stream.push(type, sessionID, data),
    rpc: {
      register: async (nextDefinition: unknown, nextHandlers: unknown) => {
        definition = nextDefinition
        handlers = nextHandlers
        return registration
      },
      definition: () => definition,
      handlers: () => handlers,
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
    session: {
      hook: async (name: string, callback: Hook) => {
        hooks.set(name, callback)
        return { dispose: async () => {} }
      },
      get: async ({ sessionID }: { sessionID: string }) => ({
        id: sessionID,
        title: `Work in ${sessionID}`,
        agent: "build",
        location: { directory: `/work/${sessionID}` },
      }),
      context: async ({ sessionID }: { sessionID: string }) => [
        ...(sessionMessages.get(sessionID) ?? []),
      ],
      instructions: {
        entry: {
          put: async (input: InstructionEntryWrite) => {
            instructionEntries.push(input)
          },
        },
      },
    },
    experimental: {
      generate: {
        text: async (input: GenerateInput) => {
          generateCalls.push(input)
          return await generate(input)
        },
      },
    },
    agent: {
      get: async (input: { agentID: string }) => {
        agentGets.push(input.agentID)
        if (extras.agentGet) return await extras.agentGet(input)
        return undefined
      },
    },
    event: {
      subscribe: ({ types, signal }: { types: readonly string[]; signal?: AbortSignal }) => {
        subscriptions.push({ types, signal })
        if (signal) {
          if (signal.aborted) stream.close()
          else signal.addEventListener("abort", () => stream.close(), { once: true })
        }
        return stream.iterator
      },
    },
  }

  let cleanupFn: () => Promise<void> = async () => {}
  const result: TestContext = {
    hooks,
    subscriptions,
    storageMap,
    sessionMessages,
    instructionEntries,
    generateCalls,
    agentGets,
    ctx,
    emit: async (type: string, sessionID: string, data?: Record<string, unknown>) => {
      stream.push(type, sessionID, data)
      await tick()
      await tick()
    },
    cleanup: async () => {
      await cleanupFn()
    },
  }
  ;(result as any).setCleanup = (fn: () => Promise<void>) => {
    cleanupFn = fn
  }
  return result
}

export async function setup(
  options: Record<string, unknown> | undefined,
  extras: TestContextExtras = {},
): Promise<TestContext> {
  const context = makeContext(options, extras)
  const cleanup = await plugin.setup(context.ctx)
  ;(context as any).setCleanup(async () => {
    await cleanup?.()
  })
  return context
}

export function textMessage(role: string, text: string, id?: string): any {
  return {
    ...(id ? { id } : {}),
    role,
    content: [{ type: "text", text }],
  }
}

export function userMessage(text: string, id?: string): any {
  return textMessage("user", text, id)
}

export function assistantMessage(text: string, id?: string): any {
  return textMessage("assistant", text, id)
}

export function assistantToolCall(name: string, input: unknown, id?: string): any {
  return {
    ...(id ? { id } : {}),
    role: "assistant",
    content: [{ type: "tool-call", id: `call-${name}`, name, input }],
  }
}

export function toolResultMessage(name: string, value: unknown, id?: string): any {
  return {
    ...(id ? { id } : {}),
    role: "tool",
    content: [
      {
        type: "tool-result",
        id: `call-${name}`,
        name,
        result: { type: "text", value },
      },
    ],
  }
}

/** Text of a given UTF-8 byte size using ASCII characters. */
export function asciiText(bytes: number): string {
  return "a".repeat(bytes)
}

export function contextEvent(input: {
  sessionID: string
  model?: any
  system?: any[]
  tools?: Record<string, unknown>
  messages: any[]
}): any {
  return {
    sessionID: input.sessionID,
    model: input.model ?? { providerID: "gateway", id: "model-a" },
    system: input.system ?? [{ type: "text", text: "BASE SYSTEM" }],
    tools: input.tools ?? {},
    messages: input.messages,
    options: {},
    agent: "build",
  }
}

export async function callContextHook(context: TestContext, event: any): Promise<any> {
  const hook = context.hooks.get("context")
  if (!hook) throw new Error("missing context hook")
  await hook(event)
  return event
}
