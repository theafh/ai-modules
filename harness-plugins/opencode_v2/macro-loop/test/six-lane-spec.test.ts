import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { expand } from "../src/expander.js"
import type { MacroNode, RepeatNode, StepNode } from "../src/language/ast.js"
import { parse } from "../src/language/parser.js"
import { globToRegExp, parseSelector, resolveSelector } from "../src/language/selector.js"
import { startRun } from "../src/run.js"
import { readLog, readState, runRootOf, type RunState } from "../src/state.js"
import { tick } from "../src/tick.js"
import { FakeChild, FakeClock, makeDeps, tempRepo, writeSpec } from "./fake.js"

const REPO = join(import.meta.dir, "..", "..", "..", "..")
const MACRO = join(REPO, ".opencode", "macros", "six-lane-slice-ship.macro")
const GUARD = "Do not edit the macro spec file."

function walkSteps(nodes: readonly MacroNode[]): StepNode[] {
  const out: StepNode[] = []
  for (const node of nodes) {
    if (node.kind === "step") out.push(node)
    else if (
      node.kind === "foreach" ||
      node.kind === "repeat" ||
      node.kind === "do" ||
      node.kind === "worktree"
    ) {
      out.push(...walkSteps(node.body))
    }
  }
  return out
}

function nodeLabel(node: MacroNode): string {
  if (node.kind === "step") {
    return node.verb === "custom" ? `custom:${node.skill ?? ""}` : node.verb
  }
  if (node.kind === "repeat") {
    return `repeat:${node.until}:${node.body.map(nodeLabel).join(",")}`
  }
  if (node.kind === "foreach") {
    return `foreach:${node.var}:${node.body.map(nodeLabel).join(",")}`
  }
  if (node.kind === "do") {
    return `do:${node.var}:${node.body.map(nodeLabel).join(",")}`
  }
  return node.kind
}

function collapsed(text: string): string {
  return text.replace(/\s+/g, " ")
}

function parseSelectorOrThrow(raw: string) {
  const selector = parseSelector(raw)
  if (!selector) throw new Error(`bad selector ${raw}`)
  return selector
}

function taskBody(scope: string, status = "ready"): string {
  return `---\nstatus: ${status}\nscope: ${scope}\ndescription: fixture\n---\n\n# Fixture\n`
}

function writeLaneMarkers(repo: string, names: string[] = ["plugin-skills", "macro-loop"]): void {
  mkdirSync(join(repo, ".opencode", "lanes"), { recursive: true })
  for (const name of names) {
    writeFileSync(join(repo, ".opencode", "lanes", `${name}.lane`), "# lane marker\n")
  }
}

async function boot(source: string, repo: string) {
  const clock = new FakeClock()
  const child = new FakeChild()
  const deps = makeDeps(clock, child)
  const specPath = writeSpec(repo, source)
  const started = await startRun({
    specPath,
    repo,
    agent: "build",
    originSessionID: "origin-1",
    deps,
  })
  return { repo, clock, child, deps, specPath, ...started }
}

async function drive(runDir: string, deps: ReturnType<typeof makeDeps>, limit = 80): Promise<RunState> {
  for (let i = 0; i < limit; i++) {
    const state = readState(runDir) as RunState
    if (state.run.status === "done" || state.run.status === "stopped" || state.run.status === "failed") {
      return state
    }
    await tick(runDir, deps)
  }
  return readState(runDir) as RunState
}

const LANE_FIXTURE = `macro lanes
foreach files(glob=.opencode/lanes/plugin-skills.lane) as lane_1 parallel 2
  do tasks(scope_glob=plugins/*/skills/**) as task
    step implement $task
  until no_work_left
end
foreach files(glob=.opencode/lanes/macro-loop.lane) as lane_2 parallel 2
  do tasks(scope_exact=harness-plugins/opencode_v2/macro-loop) as task
    step implement $task
  until no_work_left
end
`

function laneFixtureRepo(): string {
  return tempRepo({
    "plugin_task.md": taskBody("plugins/ai_dev/skills/git_auto_review"),
    "macro_task.md": taskBody("harness-plugins/opencode_v2/macro-loop"),
  })
}

describe("zero-item lane anchors", () => {
  test("each lane's do task dispatches when the marker files exist and the anchor task is absent", async () => {
    const repo = laneFixtureRepo()
    writeLaneMarkers(repo)
    const { runDir, deps, child } = await boot(LANE_FIXTURE, repo)
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")
    const implementDispatches = child.dispatches.filter((dispatch) =>
      dispatch.text.includes("Verb: implement"),
    )
    expect(implementDispatches).toHaveLength(2)
    const texts = implementDispatches.map((dispatch) => dispatch.text)
    expect(texts.some((text) => text.includes("Arguments: plugin_task"))).toBe(true)
    expect(texts.some((text) => text.includes("Arguments: macro_task"))).toBe(true)
    expect(texts.some((text) => text.includes("tasks/plugin_task.md"))).toBe(true)
    expect(texts.some((text) => text.includes("tasks/macro_task.md"))).toBe(true)
  })

  test("startRun refuses a missing marker with a zero-item lane message and creates no run directory", async () => {
    const repo = laneFixtureRepo()
    writeLaneMarkers(repo, ["macro-loop"])
    const clock = new FakeClock()
    const child = new FakeChild()
    const deps = makeDeps(clock, child)
    const specPath = writeSpec(repo, LANE_FIXTURE)
    let message = ""
    try {
      await startRun({ specPath, repo, agent: "build", originSessionID: "origin-1", deps })
    } catch (error) {
      message = error instanceof Error ? error.message : String(error)
    }
    expect(message).toContain("lane_1")
    expect(message).toContain("files(glob=.opencode/lanes/plugin-skills.lane)")
    expect(message).toContain("zero items")
    expect(existsSync(runRootOf(repo))).toBe(false)
  })

  test("hotSwap logs zero_item_lane, keeps the prior plan, and leaves the tick not throwing", async () => {
    const repo = laneFixtureRepo()
    writeLaneMarkers(repo)
    const { runDir, deps, specPath } = await boot(LANE_FIXTURE, repo)
    await tick(runDir, deps)
    const before = (readState(runDir) as RunState).instances.map((instance) => instance.id)

    writeFileSync(specPath, LANE_FIXTURE.replace("plugin-skills.lane", "missing.lane"))
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    expect(state.instances.map((instance) => instance.id)).toEqual(before)
    const rejected = readLog(runDir, 0)
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((entry) => entry.event === "hot_swap_rejected")
    expect(rejected).toEqual([
      expect.objectContaining({
        reason: "zero_item_lane",
        error: expect.stringContaining("lane_1"),
      }),
    ])
    expect(String(rejected[0]?.error)).toContain("files(glob=.opencode/lanes/missing.lane)")
  })

  test("a non-lane zero-item foreach still expands with an empty work set", () => {
    const { ast } = parse(`macro empty
foreach files(glob=nothing/*.md) as f
  step implement $f
end
`)
    const repo = tempRepo()
    const expansion = expand(ast, repo)
    expect(expansion.instances).toEqual([])
    expect(expansion.workSet).toEqual([])
  })
})

describe("six-lane-slice-ship spec structure", () => {
  const source = readFileSync(MACRO, "utf8")
  const ast = parse(source).ast
  const lanes = ast.body.filter((node) => node.kind === "foreach")

  test("has two lane anchors, each resolving to exactly one marker file", () => {
    expect(ast.name).toBe("six-lane-slice-ship")
    expect(lanes).toHaveLength(2)
    const [lane1, lane2] = lanes
    if (lane1.kind !== "foreach" || lane2.kind !== "foreach") throw new Error("expected foreach")
    expect(lane1.var).toBe("lane_1")
    expect(lane2.var).toBe("lane_2")
    expect(lane1.selector).toEqual({
      kind: "files",
      args: { glob: ".opencode/lanes/plugin-skills.lane" },
    })
    expect(lane2.selector).toEqual({
      kind: "files",
      args: { glob: ".opencode/lanes/macro-loop.lane" },
    })
    expect(resolveSelector(lane1.selector, REPO).map((item) => item.path)).toEqual([
      ".opencode/lanes/plugin-skills.lane",
    ])
    expect(resolveSelector(lane2.selector, REPO).map((item) => item.path)).toEqual([
      ".opencode/lanes/macro-loop.lane",
    ])
  })

  test("the do selectors partition plugin skills into lane 1 and macro-loop into lane 2", () => {
    const [lane1, lane2] = lanes
    if (lane1.kind !== "foreach" || lane2.kind !== "foreach") throw new Error("expected foreach")
    const do1 = lane1.body.find((node) => node.kind === "do")
    const do2 = lane2.body.find((node) => node.kind === "do")
    if (do1?.kind !== "do" || do2?.kind !== "do") throw new Error("expected do")
    expect(do1.selector).toEqual({
      kind: "tasks",
      args: { scope_glob: "plugins/*/skills/**" },
    })
    expect(do2.selector).toEqual({
      kind: "tasks",
      args: { scope_exact: "harness-plugins/opencode_v2/macro-loop" },
    })
  })

  test("the budget carries tokens=250000000 and the header states the same number", () => {
    expect(ast.budget.tokens).toBe(250000000)
    expect(source).toContain("tokens=250000000")
    const header = collapsed(
      source
        .split("\n")
        .filter((line) => line.startsWith("#"))
        .join(" "),
    )
    expect(header).toContain("250000000")
  })

  test("each task runs select, implement/audit, pre-review commit, review/commit, finish, final commit", () => {
    const [lane1, lane2] = lanes
    if (lane1.kind !== "foreach" || lane2.kind !== "foreach") throw new Error("expected foreach")
    const do1 = lane1.body.find((node) => node.kind === "do")
    const do2 = lane2.body.find((node) => node.kind === "do")
    if (do1?.kind !== "do" || do2?.kind !== "do") throw new Error("expected do")
    expect(do1.body.map(nodeLabel)).toEqual([
      "select",
      "repeat:audit_stamped:implement,audit",
      "commit",
      "repeat:review_clean:review,commit",
      "finish",
      "commit",
    ])
    expect(do2.body.map(nodeLabel)).toEqual([
      "select",
      "repeat:status_is(ready):custom:task_auto_check",
      "repeat:audit_stamped:implement,audit",
      "commit",
      "repeat:review_clean:review,commit",
      "finish",
      "commit",
    ])
    const repeats = (nodes: readonly MacroNode[]): RepeatNode[] =>
      nodes.flatMap((node) =>
        node.kind === "repeat" ? [node] : node.kind === "do" ? repeats(node.body) : [],
      )
    const auditRepeat = repeats(do1.body).find((repeat) => repeat.until === "audit_stamped")
    const reviewRepeat = repeats(do1.body).find((repeat) => repeat.until === "review_clean")
    const readyRepeat = repeats(do2.body).find((repeat) => repeat.until === "status_is(ready)")
    expect(auditRepeat?.max_rounds).toBe(5)
    expect(auditRepeat?.on_unmet).toBe("abandon")
    expect(reviewRepeat?.max_rounds).toBe(8)
    expect(reviewRepeat?.on_unmet).toBe("abandon")
    expect(readyRepeat?.max_rounds).toBe(3)
    expect(readyRepeat?.on_unmet).toBe("abandon")
  })

  test("every step carries the macro spec-edit guard, including select, audit, review, finish, commit, and custom", () => {
    const steps = walkSteps(ast.body)
    const missing = steps.filter((step) => !step.args.join(" ").includes(GUARD))
    expect(missing.map((step) => `${step.verb}:${step.id}`)).toEqual([])
    const verbs = new Set(steps.map((step) => step.verb))
    for (const verb of ["select", "audit", "review", "finish", "commit", "custom"]) {
      expect(verbs.has(verb as StepNode["verb"])).toBe(true)
    }
  })

  test("the audit prompt states ok-with-findings, the gaps remain token, audited, and failed only when blocked", () => {
    const audits = walkSteps(ast.body).filter((step) => step.verb === "audit")
    expect(audits).toHaveLength(2)
    for (const step of audits) {
      const text = collapsed(step.args.join(" ")).toLowerCase()
      expect(text).toContain(
        "return status ok with your findings list and a summary beginning gaps remain",
      )
      expect(text).toContain("summary beginning audited")
      expect(text).toContain("reserve status failed for a blocked audit")
    }
  })

  test("the header names the macro, the two lanes, settled selectors, pipeline order, frozen-edit refusal, and unattended contract", () => {
    const header = collapsed(
      source
        .split("\n")
        .filter((line) => line.startsWith("#"))
        .join(" "),
    )
    expect(header).toContain("six-lane-slice-ship")
    expect(header).toContain("lane_1")
    expect(header).toContain("lane_2")
    expect(header).toContain("files(glob=.opencode/lanes/plugin-skills.lane)")
    expect(header).toContain("files(glob=.opencode/lanes/macro-loop.lane)")
    expect(header).toContain("tasks(scope_glob=plugins/*/skills/**)")
    expect(header).toContain("tasks(scope_exact=harness-plugins/opencode_v2/macro-loop)")
    expect(header).not.toContain("tasks(name=")
    expect(header).toContain("custom task_auto_check")
    expect(header.indexOf("review/commit repeat")).toBeLessThan(header.indexOf("finish"))
    expect(header).toContain("hot_swap_rejected")
    expect(header).toContain("frozen-work")

    const unattendedStart = source.indexOf("# UNATTENDED.")
    const unattendedEnd = source.indexOf("macro six-lane-slice-ship")
    expect(unattendedStart).toBeGreaterThanOrEqual(0)
    const unattended = collapsed(source.slice(unattendedStart, unattendedEnd))
    expect(unattended).toContain("unattended")
    expect(unattended).toContain("question")
    expect(unattended).toContain("parks the run")
    expect(unattended).toContain("runtime")
    expect(unattended).not.toContain("Every prompt forbids asking the operator a question")
  })

  test("the live-task partition places every plugin skill in lane 1, macro-loop in lane 2, and the complement in neither", () => {
    const allLive = resolveSelector(parseSelectorOrThrow("tasks(path=tasks/*.md)"), REPO)
    const lane1 = resolveSelector(parseSelectorOrThrow("tasks(scope_glob=plugins/*/skills/**)"), REPO)
    const lane2 = resolveSelector(
      parseSelectorOrThrow("tasks(scope_exact=harness-plugins/opencode_v2/macro-loop)"),
      REPO,
    )
    const lane1Ids = new Set(lane1.map((item) => item.id))
    const lane2Ids = new Set(lane2.map((item) => item.id))
    expect([...lane1Ids].filter((id) => lane2Ids.has(id))).toEqual([])

    const pluginSkill = globToRegExp("plugins/*/skills/**")
    const expectedLane1 = allLive.filter((item) => pluginSkill.test(item.meta?.scope ?? ""))
    const expectedLane2 = allLive.filter(
      (item) => (item.meta?.scope ?? "") === "harness-plugins/opencode_v2/macro-loop",
    )
    expect(lane1.map((item) => item.id)).toEqual(expectedLane1.map((item) => item.id))
    expect(lane2.map((item) => item.id)).toEqual(expectedLane2.map((item) => item.id))

    const complement = allLive.filter(
      (item) => !lane1Ids.has(item.id) && !lane2Ids.has(item.id),
    )
    for (const item of complement) {
      expect(pluginSkill.test(item.meta?.scope ?? "")).toBe(false)
      expect(item.meta?.scope ?? "").not.toBe("harness-plugins/opencode_v2/macro-loop")
    }
  })
})

describe("audit gap verdicts advance the repeat", () => {
  test("an ok audit with gaps remain advances to the next implement round carrying the findings", async () => {
    const repo = tempRepo()
    const source = `macro gap
repeat max_rounds=3 on_unmet abandon
  step implement
  step audit
until audit_stamped
`
    const { runDir, deps, child } = await boot(source, repo)
    let audits = 0
    child.reply = (context) => {
      if (context.text.includes("Verb: audit")) {
        audits += 1
        return audits === 1
          ? { status: "ok", summary: "gaps remain", findings: "fix the gap" }
          : { status: "ok", summary: "audited" }
      }
      return { status: "ok", summary: "ok" }
    }
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toEqual([
      "s2@r1",
      "s3@r1",
      "s2@r2",
      "s3@r2",
    ])
    const secondImplement = child.dispatches[2]
    expect(secondImplement?.text).toContain("Carried findings from that return:")
    expect(secondImplement?.text).toContain("fix the gap")
  })

  test("a failed audit return keeps the step's on_error retry policy", async () => {
    const repo = tempRepo()
    const source = `macro blocked
repeat max_rounds=2 on_unmet stop
  step audit on_error retry(1) skip
until audit_stamped
`
    const { runDir, deps, child, clock } = await boot(source, repo)
    child.reply = () => ({ status: "failed", summary: "blocked" })
    for (let i = 0; i < 40; i++) {
      const current = readState(runDir) as RunState
      if (current.run.status === "stopped" || current.run.status === "done") break
      clock.advance(60_000)
      await tick(runDir, deps)
    }
    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("stopped")
    const ids = child.dispatches.map((dispatch) => dispatch.stepId)
    expect(ids.filter((id) => id === "s2@r1")).toHaveLength(2)
    expect(ids.filter((id) => id === "s2@r2")).toHaveLength(2)
  })
})
