import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { writeControl } from "../src/control.js"
import plugin, { withChangeDetection } from "../src/index.js"
import { readState, runRootOf } from "../src/state.js"
import { tempRepo, writeSpec } from "./fake.js"

const SINGLE = `macro one
step implement tasks/alpha.md
`

/**
 * A setup fake whose RPC registration records the handlers and event emissions.
 * Each call points the registry at a fresh directory, so the interval tick
 * cannot adopt a stranded run another test left in the shared temp registry.
 */
function setupFake(repo: string, onEmit?: (count: number) => void) {
  const emits: Array<{ event: string; payload: unknown }> = []
  const handlers: Record<string, (input: unknown) => Promise<unknown>> = {}
  const noop = async () => {}
  const previousRegistryDir = process.env.MACRO_LOOP_REGISTRY_DIR
  const registryDir = mkdtempSync(join(tmpdir(), "macro-loop-changed-"))
  process.env.MACRO_LOOP_REGISTRY_DIR = registryDir
  const restoreRegistry = () => {
    if (previousRegistryDir === undefined) delete process.env.MACRO_LOOP_REGISTRY_DIR
    else process.env.MACRO_LOOP_REGISTRY_DIR = previousRegistryDir
    rmSync(registryDir, { recursive: true, force: true })
  }
  const ctx = {
    location: { directory: repo },
    session: {
      create: async () => ({ id: "child-1" }),
      prompt: noop,
      interrupt: noop,
      get: async () => ({
        outcome: null,
        tokens: {},
        time: { busy: null, idle: null },
      }),
      context: async () => ({}),
      list: async () => ({ data: [] }),
      update: noop,
      remove: noop,
      hook: async () => ({ dispose: noop }),
    },
    agent: { get: async () => ({ data: { id: "build" } }) },
    permission: { list: async () => [] },
    command: {
      list: async () => ({ location: {}, data: [] }),
      transform: async () => ({ dispose: noop }),
    },
    tool: { transform: async () => ({ dispose: noop }) },
    rpc: {
      register: async (_definition: unknown, registered: typeof handlers) => {
        Object.assign(handlers, registered)
        return {
          events: {
            emit: async (event: string, payload: unknown) => {
              emits.push({ event, payload })
              onEmit?.(emits.length)
            },
          },
          dispose: noop,
        }
      },
    },
  }
  return { ctx, emits, handlers, restoreRegistry }
}

async function flush(): Promise<void> {
  for (let turn = 0; turn < 10; turn += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve))
    for (let index = 0; index < 20; index += 1) await Promise.resolve()
  }
}

describe("the changed event", () => {
  afterEach(() => {
    // Bun restores spies after each test.
  })

  test("emits changed when an RPC mutator changes the summary and stays silent when unchanged", async () => {
    const setSpy = spyOn(globalThis, "setInterval").mockImplementation((() => 1) as never)
    const clearSpy = spyOn(globalThis, "clearInterval").mockImplementation((() => {}) as never)
    try {
      const repo = tempRepo()
      const spec = writeSpec(repo, SINGLE)
      const { ctx, emits, handlers, restoreRegistry } = setupFake(repo)
      try {
        const cleanup = await plugin.setup(ctx as never)
        try {
          const started = (await handlers.run({ spec, agent: "build", repo })) as { runId: string }
          expect(emits).toEqual([{ event: "changed", payload: {} }])

          await handlers.status({ run: started.runId, repo })
          expect(emits).toHaveLength(1)

          await handlers.pause({ run: started.runId, repo })
          expect(emits).toHaveLength(1)
        } finally {
          if (typeof cleanup === "function") await cleanup()
        }
      } finally {
        restoreRegistry()
      }
    } finally {
      setSpy.mockRestore()
      clearSpy.mockRestore()
    }
  })

  test("emits changed after the interval tick changes the summary", async () => {
    const timer: { fn: (() => void) | null } = { fn: null }
    const setSpy = spyOn(globalThis, "setInterval").mockImplementation(((callback: () => void) => {
      timer.fn = callback
      return 1
    }) as never)
    const clearSpy = spyOn(globalThis, "clearInterval").mockImplementation((() => {}) as never)
    try {
      const repo = tempRepo()
      const spec = writeSpec(repo, SINGLE)
      let resolveSecondEmit: () => void = () => {}
      const secondEmit = new Promise<void>((resolve) => {
        resolveSecondEmit = resolve
      })
      const { ctx, emits, handlers, restoreRegistry } = setupFake(repo, (count) => {
        if (count === 2) resolveSecondEmit()
      })
      try {
        const cleanup = await plugin.setup(ctx as never)
        try {
          const started = (await handlers.run({ spec, agent: "build", repo })) as { runId: string }
          expect(emits).toHaveLength(1)

          writeControl(join(runRootOf(repo), started.runId), "stop", Date.now())
          const fire = timer.fn
          if (!fire) throw new Error("no interval timer registered")
          fire()
          let timeout: ReturnType<typeof setTimeout> | undefined
          try {
            await Promise.race([
              secondEmit,
              new Promise<void>((_, reject) => {
                timeout = setTimeout(() => reject(new Error("changed event was not emitted")), 5000)
              }),
            ])
          } finally {
            if (timeout !== undefined) clearTimeout(timeout)
          }

          expect(readState(join(runRootOf(repo), started.runId))?.run.status).toBe("stopped")
          expect(emits).toHaveLength(2)
          expect(emits[1]).toEqual({ event: "changed", payload: {} })

          fire()
          await flush()
          expect(emits).toHaveLength(2)
        } finally {
          if (typeof cleanup === "function") await cleanup()
        }
      } finally {
        restoreRegistry()
      }
    } finally {
      setSpy.mockRestore()
      clearSpy.mockRestore()
    }
  })

  test("wraps message and budget mutators and leaves read-only methods untouched", async () => {
    const after: string[] = []
    const wrapped = withChangeDetection(
      {
        status: async (_input: unknown) => "read",
        message: async (input: unknown) => `message:${String(input)}`,
        budget: async (input: unknown) => `budget:${String(input)}`,
      },
      () => after.push("checked"),
    )

    await wrapped.status({})
    expect(after).toEqual([])
    expect(await wrapped.message("hi")).toBe("message:hi")
    expect(await wrapped.budget(1)).toBe("budget:1")
    expect(after).toEqual(["checked", "checked"])
  })
})
