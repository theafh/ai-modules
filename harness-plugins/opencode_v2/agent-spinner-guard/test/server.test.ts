import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import plugin from "../server.js"
import { skillLoadStorageKey } from "../src/guard.js"

const created: string[] = []

afterEach(() => {
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true })
})

interface HookedEvent {
  action: string
  agent?: string
  sessionID?: string
  resources: string[]
  effect: string
  message?: string
}

interface ToolCallEvent {
  tool: string
  sessionID: string
  agent: string
  input: unknown
}

interface FakeStorage {
  readonly get: (key: string) => Promise<unknown>
  readonly set: (key: string, value: unknown) => Promise<void>
}

interface Mounted {
  readonly evaluate: (event: HookedEvent) => Promise<void>
  readonly toolBefore: (event: ToolCallEvent) => Promise<void>
  readonly storage: FakeStorage
}

/** Creates an in-memory storage map so a remount can model a plugin restart. */
function makeStorage(seed: Map<string, unknown> = new Map()): FakeStorage {
  return {
    get: async (key) => seed.get(key),
    set: async (key, value) => {
      seed.set(key, value)
    },
  }
}

/** Mounts the plugin on a minimal fake context and returns its hooks. */
async function mount(cwd: string, storage: FakeStorage = makeStorage()): Promise<Mounted> {
  const hooks = new Map<string, (event: never) => Promise<void> | void>()
  const context = {
    location: { directory: cwd },
    storage,
    permission: {
      hook: async (name: string, callback: (event: never) => Promise<void> | void) => {
        hooks.set(`permission.${name}`, callback)
        return { dispose: async () => {} }
      },
    },
    tool: {
      hook: async (name: string, callback: (event: never) => Promise<void> | void) => {
        hooks.set(`tool.${name}`, callback)
        return { dispose: async () => {} }
      },
    },
  }
  await plugin.setup(context as never)
  const evaluate = hooks.get("permission.evaluate")
  if (!evaluate) throw new Error("the plugin registered no permission.evaluate hook")
  const toolBefore = hooks.get("tool.execute.before")
  if (!toolBefore) throw new Error("the plugin registered no tool.execute.before hook")
  return {
    evaluate: async (event) => {
      await evaluate(event as never)
    },
    toolBefore: async (event) => {
      await toolBefore(event as never)
    },
    storage,
  }
}

/** Creates an isolated temporary repository root. */
function makeTree(): string {
  const root = mkdtempSync(join(tmpdir(), "agent-spinner-guard-plugin-"))
  created.push(root)
  return root
}

/** Writes `.agent_spinner/run.json` with the given closed flag. */
function writeRun(root: string, closed: boolean): void {
  mkdirSync(join(root, ".agent_spinner"), { recursive: true })
  writeFileSync(
    join(root, ".agent_spinner", "run.json"),
    JSON.stringify({ run_id: "run-1", closed }),
  )
}

/** Writes a roster carrying one pending `probe:*` row. */
function writePendingProbe(root: string): void {
  mkdirSync(join(root, ".agent_spinner"), { recursive: true })
  const columns = new Array<string>(23).fill("")
  columns[0] = "probe:general"
  columns[1] = "probe"
  columns[2] = "probe"
  columns[6] = "pending"
  writeFileSync(join(root, ".agent_spinner", "roster.tsv"), `${columns.join("\t")}\n`)
}

/** Records an `agent_spinner` skill load for a session through the tool hook. */
async function loadSkill(mounted: Mounted, sessionID: string, agent = "build"): Promise<void> {
  await mounted.toolBefore({
    tool: "skill",
    sessionID,
    agent,
    input: { id: "agent_spinner" },
  })
}

describe("agent-spinner-guard plugin", () => {
  test("denies a spin subagent call while no open run exists", async () => {
    const root = makeTree()
    const { evaluate } = await mount(root)
    const event: HookedEvent = {
      action: "subagent",
      agent: "spin",
      sessionID: "ses_spin",
      resources: [],
      effect: "allow",
    }

    await evaluate(event)

    expect(event.effect).toBe("deny")
    expect(event.message).toContain("agent_spinner")
    expect(event.message).toContain("init")
  })

  test("leaves a non-spin subagent call untouched when no skill load is recorded", async () => {
    const root = makeTree()
    const { evaluate } = await mount(root)
    const event: HookedEvent = {
      action: "subagent",
      agent: "build",
      sessionID: "ses_build",
      resources: [],
      effect: "ask",
    }

    await evaluate(event)

    expect(event.effect).toBe("ask")
    expect(event.message).toBeUndefined()
  })

  test("denies a non-spin session that loaded agent_spinner with no open run", async () => {
    const root = makeTree()
    const mounted = await mount(root)
    await loadSkill(mounted, "ses_loaded")
    const event: HookedEvent = {
      action: "subagent",
      agent: "build",
      sessionID: "ses_loaded",
      resources: [],
      effect: "allow",
    }

    await mounted.evaluate(event)

    expect(event.effect).toBe("deny")
    expect(event.message).toContain("agent_spinner")
    expect(event.message).toContain("init")
  })

  test("allows a loaded non-spin session with an open run", async () => {
    const root = makeTree()
    writeRun(root, false)
    const mounted = await mount(root)
    await loadSkill(mounted, "ses_loaded")
    const event: HookedEvent = {
      action: "subagent",
      agent: "build",
      sessionID: "ses_loaded",
      resources: [],
      effect: "allow",
    }

    await mounted.evaluate(event)

    expect(event.effect).toBe("allow")
    expect(event.message).toBeUndefined()
  })

  test("allows the pending probe carve-out for a loaded session", async () => {
    const root = makeTree()
    writePendingProbe(root)
    const mounted = await mount(root)
    await loadSkill(mounted, "ses_loaded")
    const event: HookedEvent = {
      action: "subagent",
      agent: "build",
      sessionID: "ses_loaded",
      resources: [],
      effect: "allow",
    }

    await mounted.evaluate(event)

    expect(event.effect).toBe("allow")
  })

  test("denies a loaded session with a closed run and no pending probe row", async () => {
    const root = makeTree()
    writeRun(root, true)
    const mounted = await mount(root)
    await loadSkill(mounted, "ses_loaded")
    const event: HookedEvent = {
      action: "subagent",
      agent: "build",
      sessionID: "ses_loaded",
      resources: [],
      effect: "allow",
    }

    await mounted.evaluate(event)

    expect(event.effect).toBe("deny")
  })

  test("denies a session whose load record exists only in storage after a restart", async () => {
    const root = makeTree()
    const seed = new Map<string, unknown>([[skillLoadStorageKey("ses_resumed"), true]])
    const mounted = await mount(root, makeStorage(seed))
    const event: HookedEvent = {
      action: "subagent",
      agent: "build",
      sessionID: "ses_resumed",
      resources: [],
      effect: "allow",
    }

    await mounted.evaluate(event)

    expect(event.effect).toBe("deny")
    expect(event.message).toContain("agent_spinner")
    expect(event.message).toContain("init")
  })

  test("leaves a resumed non-spin session with no recorded load untouched", async () => {
    const root = makeTree()
    const mounted = await mount(root)
    const event: HookedEvent = {
      action: "subagent",
      agent: "build",
      sessionID: "ses_before_tracker",
      resources: [],
      effect: "allow",
    }

    await mounted.evaluate(event)

    expect(event.effect).toBe("allow")
    expect(event.message).toBeUndefined()
  })

  test("still denies a spin session with no load record, no open run, and no probe row", async () => {
    const root = makeTree()
    const mounted = await mount(root)
    const event: HookedEvent = {
      action: "subagent",
      agent: "spin",
      sessionID: "ses_spin",
      resources: [],
      effect: "allow",
    }

    await mounted.evaluate(event)

    expect(event.effect).toBe("deny")
    expect(event.message).toContain("agent_spinner")
    expect(event.message).toContain("init")
  })

  test("leaves a non-subagent action untouched even when storage fails", async () => {
    const root = makeTree()
    const failing: FakeStorage = {
      get: async () => {
        throw new Error("storage unavailable")
      },
      set: async () => {
        throw new Error("storage unavailable")
      },
    }
    const { evaluate } = await mount(root, failing)
    const event: HookedEvent = {
      action: "bash",
      agent: "spin",
      sessionID: "ses_spin",
      resources: ["ls"],
      effect: "allow",
    }

    await evaluate(event)

    expect(event.effect).toBe("allow")
    expect(event.message).toBeUndefined()
  })

  test("denies a subagent call when storage cannot be read", async () => {
    const root = makeTree()
    const failing: FakeStorage = {
      get: async () => {
        throw new Error("storage unavailable")
      },
      set: async () => {
        throw new Error("storage unavailable")
      },
    }
    const { evaluate } = await mount(root, failing)
    const event: HookedEvent = {
      action: "subagent",
      agent: "build",
      sessionID: "ses_build",
      resources: [],
      effect: "allow",
    }

    await evaluate(event)

    expect(event.effect).toBe("deny")
    expect(event.message).toContain("agent-spinner-guard")
  })

  test("does not record a skill call for another skill", async () => {
    const root = makeTree()
    const mounted = await mount(root)
    await mounted.toolBefore({
      tool: "skill",
      sessionID: "ses_other",
      agent: "build",
      input: { id: "task" },
    })
    const event: HookedEvent = {
      action: "subagent",
      agent: "build",
      sessionID: "ses_other",
      resources: [],
      effect: "allow",
    }

    await mounted.evaluate(event)

    expect(event.effect).toBe("allow")
  })
})
