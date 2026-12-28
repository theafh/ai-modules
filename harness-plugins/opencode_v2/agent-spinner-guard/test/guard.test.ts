import { afterEach, describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  applyDecision,
  evaluateSpinGuard,
  hasAgentSpinnerSkillLoad,
  isAgentSpinnerSkillCall,
  recordAgentSpinnerSkillLoad,
  type GuardEventLike,
  type SkillLoadStore,
} from "../src/guard.js"

const created: string[] = []

afterEach(() => {
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** Creates an isolated temporary tree for one scenario. */
function makeTree(): string {
  const root = mkdtempSync(join(tmpdir(), "agent-spinner-guard-"))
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

/** Builds one TSV roster row in `run_ledger.py`'s COLUMNS order. */
function rosterRow(label: string, state: string): string {
  const columns = new Array<string>(23).fill("")
  columns[0] = label
  columns[1] = "probe"
  columns[2] = "probe"
  columns[6] = state
  return columns.join("\t")
}

/** Writes `.agent_spinner/roster.tsv` with the given rows. */
function writeRoster(root: string, rows: readonly string[]): void {
  mkdirSync(join(root, ".agent_spinner"), { recursive: true })
  writeFileSync(join(root, ".agent_spinner", "roster.tsv"), `${rows.join("\n")}\n`)
}

/** A `subagent` permission event from the given agent (or with none). */
function subagentEvent(agent?: string): GuardEventLike & { effect: string; message?: string } {
  return {
    action: "subagent",
    ...(agent !== undefined ? { agent } : {}),
    resources: [],
    effect: "allow",
  }
}

describe("evaluateSpinGuard", () => {
  test("a spin session with no open run is denied with a message naming agent_spinner and init", () => {
    const root = makeTree()

    const decision = evaluateSpinGuard(subagentEvent("spin"), root)

    expect(decision.denied).toBe(true)
    expect(decision.message).toContain("agent_spinner")
    expect(decision.message).toContain("init")
  })

  test("a spin session with an open run (closed: false) is allowed", () => {
    const root = makeTree()
    writeRun(root, false)

    expect(evaluateSpinGuard(subagentEvent("spin"), root)).toEqual({ denied: false })
  })

  test("another agent with no recorded load is left untouched", () => {
    const root = makeTree()

    expect(evaluateSpinGuard(subagentEvent("build"), root)).toEqual({ denied: false })
  })

  test("a session directory below the repository root allows an open run at the root", () => {
    const root = makeTree()
    execFileSync("git", ["init", "-q", root], { stdio: "ignore" })
    writeRun(root, false)
    const nested = join(root, "packages", "app")
    mkdirSync(nested, { recursive: true })

    expect(evaluateSpinGuard(subagentEvent("spin"), nested)).toEqual({ denied: false })
  })

  test("no open run with a pending probe:* row allows the pre-run probe spawn", () => {
    const root = makeTree()
    writeRoster(root, [rosterRow("probe:general", "pending")])

    expect(evaluateSpinGuard(subagentEvent("spin"), root)).toEqual({ denied: false })
  })

  test("a closed run (closed: true) with no pending probe row denies", () => {
    const root = makeTree()
    writeRun(root, true)

    const decision = evaluateSpinGuard(subagentEvent("spin"), root)

    expect(decision.denied).toBe(true)
    expect(decision.message).toContain("agent_spinner")
    expect(decision.message).toContain("init")
  })

  test("no open run with a non-pending probe:* row denies", () => {
    const root = makeTree()
    writeRoster(root, [rosterRow("probe:general", "accepted")])

    expect(evaluateSpinGuard(subagentEvent("spin"), root).denied).toBe(true)
  })

  test("an absent agent field leaves the event untouched", () => {
    const root = makeTree()

    expect(evaluateSpinGuard(subagentEvent(), root)).toEqual({ denied: false })
  })

  test("a non-subagent action leaves the event untouched", () => {
    const root = makeTree()

    const decision = evaluateSpinGuard({ action: "shell", agent: "spin", resources: ["ls"] }, root)

    expect(decision).toEqual({ denied: false })
  })

  test("applying a denial sets the event effect and message", () => {
    const root = makeTree()
    const event = subagentEvent("spin")

    applyDecision(event, evaluateSpinGuard(event, root))

    expect(event.effect).toBe("deny")
    expect(event.message).toContain("agent_spinner")
    expect(event.message).toContain("init")
  })

  test("applying an allow leaves the configured effect untouched", () => {
    const root = makeTree()
    writeRun(root, false)
    const event = subagentEvent("spin")
    event.effect = "ask"

    applyDecision(event, evaluateSpinGuard(event, root))

    expect(event.effect).toBe("ask")
    expect(event.message).toBeUndefined()
  })
})

describe("evaluateSpinGuard with a recorded skill load", () => {
  test("a non-spin session that loaded agent_spinner with no open run is denied", () => {
    const root = makeTree()

    const decision = evaluateSpinGuard(subagentEvent("build"), root, {
      sessionLoadedAgentSpinner: true,
    })

    expect(decision.denied).toBe(true)
    expect(decision.message).toContain("agent_spinner")
    expect(decision.message).toContain("init")
  })

  test("a non-spin session that loaded agent_spinner with an open run is allowed", () => {
    const root = makeTree()
    writeRun(root, false)

    expect(
      evaluateSpinGuard(subagentEvent("build"), root, { sessionLoadedAgentSpinner: true }),
    ).toEqual({ denied: false })
  })

  test("a non-spin session with no recorded load is untouched", () => {
    const root = makeTree()

    expect(evaluateSpinGuard(subagentEvent("build"), root)).toEqual({ denied: false })
  })

  test("a loaded session gets the pending probe carve-out", () => {
    const root = makeTree()
    writeRoster(root, [rosterRow("probe:general", "pending")])

    expect(
      evaluateSpinGuard(subagentEvent("build"), root, { sessionLoadedAgentSpinner: true }),
    ).toEqual({ denied: false })
  })

  test("a loaded session with a closed run and no pending probe row is denied", () => {
    const root = makeTree()
    writeRun(root, true)

    expect(
      evaluateSpinGuard(subagentEvent("build"), root, { sessionLoadedAgentSpinner: true }).denied,
    ).toBe(true)
  })

  test("a spin session with no skill-load record, no open run, and no probe row is still denied", () => {
    const root = makeTree()

    const decision = evaluateSpinGuard(subagentEvent("spin"), root, {
      sessionLoadedAgentSpinner: false,
    })

    expect(decision.denied).toBe(true)
    expect(decision.message).toContain("agent_spinner")
    expect(decision.message).toContain("init")
  })
})

describe("agent_spinner skill-load tracking", () => {
  function makeStore(): SkillLoadStore & { values: Map<string, unknown> } {
    const values = new Map<string, unknown>()
    return {
      values,
      get: async (key) => values.get(key),
      set: async (key, value) => {
        values.set(key, value)
      },
    }
  }

  test("recognises a skill tool call naming agent_spinner", () => {
    expect(isAgentSpinnerSkillCall("skill", { id: "agent_spinner" })).toBe(true)
    expect(isAgentSpinnerSkillCall("skill", { id: "format_markdown" })).toBe(false)
    expect(isAgentSpinnerSkillCall("subagent", { id: "agent_spinner" })).toBe(false)
  })

  test("records the load per session and reads it back", async () => {
    const store = makeStore()

    const recorded = await recordAgentSpinnerSkillLoad(
      store,
      "skill",
      "ses_loaded",
      { id: "agent_spinner" },
    )

    expect(recorded).toBe(true)
    expect(await hasAgentSpinnerSkillLoad(store, "ses_loaded")).toBe(true)
    expect(await hasAgentSpinnerSkillLoad(store, "ses_other")).toBe(false)
  })

  test("does not record a call for another skill", async () => {
    const store = makeStore()

    const recorded = await recordAgentSpinnerSkillLoad(
      store,
      "skill",
      "ses_other",
      { id: "task" },
    )

    expect(recorded).toBe(false)
    expect(store.values.size).toBe(0)
  })
})
