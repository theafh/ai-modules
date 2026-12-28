import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import plugin from "../server.js"

const created: string[] = []

afterEach(() => {
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true })
})

interface HookedEvent {
  action: string
  agent?: string
  resources: string[]
  effect: string
  message?: string
}

/** Mounts the plugin on a minimal fake context and returns its evaluate hook. */
async function mount(cwd: string): Promise<(event: HookedEvent) => Promise<void>> {
  const hooks = new Map<string, (event: HookedEvent) => Promise<void> | void>()
  const context = {
    location: { directory: cwd },
    permission: {
      hook: async (name: string, callback: (event: HookedEvent) => Promise<void> | void) => {
        hooks.set(name, callback)
        return { dispose: async () => {} }
      },
    },
  }
  await plugin.setup(context as never)
  const evaluate = hooks.get("evaluate")
  if (!evaluate) throw new Error("the plugin registered no permission.evaluate hook")
  return async (event) => {
    await evaluate(event)
  }
}

describe("agent-spinner-guard plugin", () => {
  test("denies a spin subagent call while no open run exists", async () => {
    const root = mkdtempSync(join(tmpdir(), "agent-spinner-guard-plugin-"))
    created.push(root)
    const evaluate = await mount(root)
    const event: HookedEvent = { action: "subagent", agent: "spin", resources: [], effect: "allow" }

    await evaluate(event)

    expect(event.effect).toBe("deny")
    expect(event.message).toContain("agent_spinner")
    expect(event.message).toContain("init")
  })

  test("leaves a non-spin subagent call untouched", async () => {
    const root = mkdtempSync(join(tmpdir(), "agent-spinner-guard-plugin-"))
    created.push(root)
    const evaluate = await mount(root)
    const event: HookedEvent = { action: "subagent", agent: "build", resources: [], effect: "ask" }

    await evaluate(event)

    expect(event.effect).toBe("ask")
    expect(event.message).toBeUndefined()
  })
})
