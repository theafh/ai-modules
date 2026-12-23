import { describe, expect, test } from "bun:test"
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { writeJsonAtomic } from "../src/atomic.js"
import { writeControl } from "../src/control.js"
import { expand } from "../src/expander.js"
import { writeAnswer } from "../src/inbox.js"
import { MacroParseError, parse } from "../src/language/parser.js"
import { render } from "../src/language/render.js"
import { startRun } from "../src/run.js"
import { formatSnapshot, snapshotOf } from "../src/snapshot.js"
import {
  STATE_VERSION,
  readLog,
  readState,
  statePath,
  type RunState,
} from "../src/state.js"
import { tick } from "../src/tick.js"
import { FakeChild, FakeClock, makeDeps, tempRepo, writeSpec } from "./fake.js"

const SINGLE = `macro one
step implement tasks/alpha.md
`

const DO_SINGLE = `macro live
do tasks(status=open) as task
  step implement $task
until no_work_left
`

function task(name: string): string {
  return `---\nstatus: open\ndescription: ${name}\n---\n\n# ${name}\n`
}

async function boot(source: string, repo = tempRepo()) {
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
  return { repo, clock, child, deps, ...started }
}

async function settle(runDir: string, deps: ReturnType<typeof makeDeps>, limit = 50) {
  for (let i = 0; i < limit; i++) {
    const state = readState(runDir) as RunState
    if (state.run.status !== "running") return state
    await tick(runDir, deps)
  }
  return readState(runDir) as RunState
}

function expectParseError(source: string): void {
  expect(() => parse(source)).toThrow(MacroParseError)
}

describe("do grammar", () => {
  test("parses a do loop with its selector, variable, cap, and policy", () => {
    const { ast } = parse(`macro live
do tasks(status=open) as task max_rounds=200 on_unmet stop
  step implement $task
until no_work_left
`)
    const node = ast.body[0]
    expect(node.kind).toBe("do")
    if (node.kind !== "do") return
    expect(node.selector).toEqual({ kind: "tasks", args: { status: "open" } })
    expect(node.var).toBe("task")
    expect(node.max_rounds).toBe(200)
    expect(node.on_unmet).toBe("stop")
    expect(node.until).toBe("no_work_left")
    expect(node.body.map((child) => child.kind === "step" && child.verb)).toEqual(["implement"])
  })

  test("a do written with no options carries no cap and defaults on_unmet to stop", () => {
    const { ast } = parse(`macro live
do tasks(status=open) as task
  step implement $task
until no_work_left
`)
    const node = ast.body[0]
    expect(node.kind).toBe("do")
    if (node.kind !== "do") return
    expect(node.max_rounds).toBeUndefined()
    expect(node.on_unmet).toBe("stop")
    expect(ast.budget.iterations).toBe(200)
  })

  test("rejects a top-tested predicate on a repeat and a return-tested one on a do", () => {
    expectParseError(`macro bad
repeat max_rounds=2 on_unmet stop
  step audit
until no_work_left
`)
    expectParseError(`macro bad
do tasks(status=open) as task
  step audit
until audit_stamped
`)
  })

  test("renders a do back to source that re-parses to an equal AST", () => {
    const { ast } = parse(`macro live
do tasks(status=open) as task max_rounds=4 on_unmet skip
  step implement $task
until no_work_left
`)
    expect(parse(render(ast)).ast).toEqual(ast)
  })
})

describe("do expansion", () => {
  test("does not pre-expand the body: one placeholder, not one body per item", () => {
    const repo = tempRepo({ "a.md": task("a"), "b.md": task("b") })
    const { ast } = parse(`macro live
do tasks(status=open) as task
  step select
  step implement $task
  step audit
until no_work_left
`)
    const { instances } = expand(ast, repo)
    expect(instances).toHaveLength(1)
    expect(instances[0].verb).toBe("do")
    expect(instances[0].workItem).toBeNull()
    expect(instances[0].do?.selector).toEqual({ kind: "tasks", args: { status: "open" } })
  })
})

describe("do runtime", () => {
  test("re-resolves the selector each iteration and runs an item created mid-run", async () => {
    const repo = tempRepo({ "a.md": task("a"), "b.md": task("b"), "c.md": task("c") })
    const { runDir, deps, child } = await boot(DO_SINGLE, repo)

    await tick(runDir, deps) // dispatch a
    await tick(runDir, deps) // settle a, back-edge, dispatch b
    await tick(runDir, deps) // settle b, back-edge, dispatch c
    writeFileSync(join(repo, "tasks", "d.md"), task("d"))
    await tick(runDir, deps) // settle c, back-edge, dispatch d
    await tick(runDir, deps) // settle d, back-edge, no work left

    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("done")
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toEqual([
      "s2@w1",
      "s2@w2",
      "s2@w3",
      "s2@w4",
    ])
    expect(child.dispatches[3].text).toContain("Work item: d")
    expect(state.doLoops?.s1.resolved).toEqual([
      ["tasks/a.md", "tasks/b.md", "tasks/c.md"],
      ["tasks/a.md", "tasks/b.md", "tasks/c.md"],
      ["tasks/a.md", "tasks/b.md", "tasks/c.md"],
      ["tasks/a.md", "tasks/b.md", "tasks/c.md", "tasks/d.md"],
    ])
    expect(state.doLoops?.s1.iterations).toBe(4)
  })

  test("does not reselect an archived item while an in-flight iteration keeps its snapshot", async () => {
    const repo = tempRepo({ "a.md": task("a"), "b.md": task("b") })
    const { runDir, deps, child } = await boot(DO_SINGLE, repo)

    await tick(runDir, deps) // dispatch a
    await tick(runDir, deps) // settle a, back-edge, dispatch b
    expect(child.dispatches[1].text).toContain("Work item: b")

    // Archive both files while b's iteration is in flight. b still completes
    // against its frozen WorkItem snapshot, and a is never reselected.
    rmSync(join(repo, "tasks", "a.md"))
    rmSync(join(repo, "tasks", "b.md"))
    const state = await settle(runDir, deps)

    expect(state.run.status).toBe("done")
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toEqual(["s2@w1", "s2@w2"])
    expect(state.doLoops?.s1.handled).toEqual(["tasks/a.md", "tasks/b.md"])
  })

  test("a restart mid-iteration reuses the persisted set and never runs an item twice", async () => {
    const repo = tempRepo({ "a.md": task("a"), "b.md": task("b") })
    const { runDir, deps, child, clock } = await boot(DO_SINGLE, repo)

    child.reply = () => null
    await tick(runDir, deps) // dispatch a and withhold its return
    let state = readState(runDir) as RunState
    expect(state.doLoops?.s1.resolved[0]).toEqual(["tasks/a.md", "tasks/b.md"])

    // A new item appears, and the plugin restarts between ticks.
    writeFileSync(join(repo, "tasks", "c.md"), task("c"))
    const restarted = makeDeps(new FakeClock(clock.now()), child)
    await tick(runDir, restarted)
    expect(child.dispatches).toHaveLength(1)
    state = readState(runDir) as RunState
    expect(state.doLoops?.s1.resolved[0]).toEqual(["tasks/a.md", "tasks/b.md"])

    // The withheld child returns; the iteration continues, then the live set
    // adds c on the next resolution without re-running a or b.
    child.reply = () => ({ status: "ok", summary: "ok" })
    const dispatch = child.dispatches[0]
    writeJsonAtomic(dispatch.mailboxPath, {
      step: dispatch.stepId,
      session: dispatch.sessionID,
      status: "ok",
      summary: "ok",
      artifacts: [],
    })
    state = await settle(runDir, restarted)
    expect(state.run.status).toBe("done")
    expect(child.dispatches.filter((entry) => entry.text.includes("Work item: a"))).toHaveLength(1)
    expect(child.dispatches.filter((entry) => entry.text.includes("Work item: b"))).toHaveLength(1)
    expect(child.dispatches.filter((entry) => entry.text.includes("Work item: c"))).toHaveLength(1)
  })

  test("a skip back-edges to the placeholder and never reselects the skipped item", async () => {
    const repo = tempRepo({ "a.md": task("a"), "b.md": task("b") })
    const { runDir, deps, child } = await boot(
      `macro skip
do tasks(status=open) as task
  step implement $task on_error skip
  step commit on_error stop
until no_work_left
`,
      repo,
    )
    child.reply = (context) =>
      context.text.includes("Work item: a") && context.text.includes("Verb: implement")
        ? { status: "failed", summary: "cannot implement" }
        : { status: "ok", summary: "ok" }

    const state = await settle(runDir, deps)
    expect(state.run.status).toBe("done")
    // a's commit never runs; b runs both steps.
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toEqual([
      "s2@w1",
      "s2@w2",
      "s3@w2",
    ])
    expect(state.steps["s2@w1"]?.status).toBe("skipped")
    expect(state.steps["s3@w1"]?.status).toBe("skipped")
    expect(state.doLoops?.s1.handled).toEqual(["tasks/a.md", "tasks/b.md"])
  })

  test("a do round cap applies on_unmet when work remains", async () => {
    const repo = tempRepo({ "a.md": task("a"), "b.md": task("b"), "c.md": task("c") })
    const { runDir, deps, child } = await boot(
      `macro capped
do tasks(status=open) as task max_rounds=2 on_unmet stop
  step implement $task
until no_work_left
`,
      repo,
    )
    const state = await settle(runDir, deps)
    expect(child.dispatches).toHaveLength(2)
    expect(state.run.status).toBe("stopped")
    expect(state.run.stopReason).toBe("on_unmet")
  })

  test("an unmet repeat inside a do body abandons the iteration like a step-level skip", async () => {
    const repo = tempRepo({ "a.md": task("a"), "b.md": task("b") })
    const { runDir, deps, child } = await boot(
      `macro live
do tasks(status=open) as task max_rounds=10
  repeat max_rounds=2 on_unmet abandon
    step audit
  until audit_stamped
  step finish
until no_work_left
`,
      repo,
    )
    child.reply = (context) => {
      if (context.text.includes("Verb: audit")) return { status: "ok", summary: "gaps remain" }
      return { status: "ok", summary: "ok" }
    }
    const state = await settle(runDir, deps, 200)
    const verbs = child.dispatches.map((dispatch) => /Verb: (\w+)/.exec(dispatch.text)?.[1] ?? "?")
    // Two audit rounds per item, and neither iteration reaches finish.
    expect(verbs).toEqual(["audit", "audit", "audit", "audit"])
    expect(state.run.status).toBe("done")
  })

  test("a skipped step inside a do iteration decides its repeat's later rounds", async () => {
    const repo = tempRepo({ "a.md": task("a"), "b.md": task("b") })
    const { runDir, deps, child } = await boot(
      `macro live
do tasks(status=open) as task max_rounds=10
  repeat max_rounds=3 on_unmet stop
    step implement on_error skip
    step audit on_error skip
  until audit_stamped
until no_work_left
`,
      repo,
    )
    let implementCalls = 0
    child.reply = (context) => {
      if (context.text.includes("Verb: implement")) {
        implementCalls += 1
        if (implementCalls === 1) return { status: "failed", summary: "boom" }
        return { status: "ok", summary: "ok" }
      }
      return { status: "ok", summary: "audited" }
    }
    const state = await settle(runDir, deps, 200)
    expect(state.run.status).toBe("done")
    // The abandoned iteration's later repeat rounds are decided, so the repeat's
    // on_unmet stop is never applied to work already left behind.
    const repeatKey = state.instances.find((instance) => instance.repeat)?.repeat?.key ?? ""
    expect(repeatKey).not.toBe("")
    expect(state.decidedRounds).toContain(`${repeatKey}#2`)
    expect(state.decidedRounds).toContain(`${repeatKey}#3`)
    const events = readLog(runDir, 0).map((line) => JSON.parse(line) as { event?: string })
    expect(events.some((record) => record.event === "repeat_unmet")).toBe(false)
    expect(events.some((record) => record.event === "stop")).toBe(false)
  })

  test("a skipped step in a nested lane of a do iteration decides the iteration's repeat rounds", async () => {
    const repo = tempRepo({ "a.md": task("a"), "b.md": task("b") })
    const { runDir, deps, child } = await boot(
      `macro live
do tasks(status=open) as task max_rounds=10
  repeat max_rounds=3 on_unmet stop
    step implement on_error skip
    foreach tasks(status=open) as inner
      step audit $inner on_error skip
    end
  until audit_stamped
until no_work_left
`,
      repo,
    )
    let auditCalls = 0
    child.reply = (context) => {
      if (context.text.includes("Verb: audit")) {
        auditCalls += 1
        if (auditCalls === 1) return { status: "failed", summary: "boom" }
        return { status: "ok", summary: "audited" }
      }
      return { status: "ok", summary: "ok" }
    }
    const state = await settle(runDir, deps, 200)
    expect(state.run.status).toBe("done")
    // The skipped step sits in a nested foreach lane, so the repeat at the
    // iteration's own lane must still have its later rounds decided.
    const repeatKey = state.instances.find((instance) => instance.repeat)?.repeat?.key ?? ""
    expect(repeatKey).not.toBe("")
    expect(state.decidedRounds).toContain(`${repeatKey}#2`)
    expect(state.decidedRounds).toContain(`${repeatKey}#3`)
    const events = readLog(runDir, 0).map((line) => JSON.parse(line) as { event?: string })
    expect(events.some((record) => record.event === "repeat_unmet")).toBe(false)
    expect(events.some((record) => record.event === "stop")).toBe(false)
  })

  test("a repeat that encloses a do still decides its own round exit", async () => {
    const repo = tempRepo({ "a.md": task("a"), "b.md": task("b") })
    const { runDir, deps, child } = await boot(
      `macro nested
repeat max_rounds=3 on_unmet stop
  do tasks(status=open) as task max_rounds=10
    step audit
  until no_work_left
until audit_stamped
step push
`,
      repo,
    )
    child.reply = (context) => {
      if (context.text.includes("Verb: audit")) return { status: "ok", summary: "audited, all good" }
      return { status: "ok", summary: "ok" }
    }
    const state = await settle(runDir, deps, 200)
    const verbs = child.dispatches.map((dispatch) => /Verb: (\w+)/.exec(dispatch.text)?.[1] ?? "?")
    expect(verbs).toEqual(["audit", "audit", "push"])
    expect(state.run.status).toBe("done")
  })

  test("an unmet repeat that encloses a do applies its on_unmet stop", async () => {
    const repo = tempRepo({ "a.md": task("a"), "b.md": task("b") })
    const { runDir, deps, child } = await boot(
      `macro nested
repeat max_rounds=3 on_unmet stop
  do tasks(status=open) as task max_rounds=10
    step audit
  until no_work_left
until audit_stamped
step push
`,
      repo,
    )
    child.reply = (context) => {
      if (context.text.includes("Verb: audit")) return { status: "ok", summary: "gaps remain" }
      return { status: "ok", summary: "ok" }
    }
    const state = await settle(runDir, deps, 400)
    const verbs = child.dispatches.map((dispatch) => /Verb: (\w+)/.exec(dispatch.text)?.[1] ?? "?")
    expect(verbs).not.toContain("push")
    expect(state.run.status).toBe("stopped")
    expect(state.run.stopReason).toBe("on_unmet")
  })

  test("an abandoning repeat that encloses a do exits its own end instead of livelocking", async () => {
    const repo = tempRepo({ "a.md": task("a"), "b.md": task("b") })
    const { runDir, deps, child } = await boot(
      `macro nested
repeat max_rounds=3 on_unmet abandon
  do tasks(status=open) as task max_rounds=10
    step audit
  until no_work_left
until audit_stamped
step push
`,
      repo,
    )
    child.reply = (context) => {
      if (context.text.includes("Verb: audit")) return { status: "ok", summary: "gaps remain" }
      return { status: "ok", summary: "ok" }
    }
    const state = await settle(runDir, deps, 200)
    const verbs = child.dispatches.map((dispatch) => /Verb: (\w+)/.exec(dispatch.text)?.[1] ?? "?")
    // The enclosing repeat has no work item to abandon, so it runs its three
    // rounds and leaves the loop; the step after it runs and the run ends.
    expect(verbs).toEqual(["audit", "audit", "audit", "audit", "audit", "audit", "push"])
    expect(state.run.status).toBe("done")
  })

  test("an escalated do that closes its repeat round applies that round's exit once answered", async () => {
    const repo = tempRepo({ "a.md": task("a"), "b.md": task("b") })
    const { runDir, deps, child, clock } = await boot(
      `macro nested
repeat max_rounds=1 on_unmet stop
  do tasks(status=open) as task max_rounds=1 on_unmet escalate
    foreach files(glob=nothing/*.md) as f
      step implement $f
    end
  until no_work_left
until audit_stamped
`,
      repo,
    )

    // The cap is reached with work left while the body expanded to nothing, so
    // the placeholder is the round's only instance and parks on escalate.
    let state = await settle(runDir, deps)
    expect(state.run.status).toBe("awaiting_operator")
    expect(child.dispatches).toHaveLength(0)
    const placeholder = state.instances.find((instance) => instance.verb === "do")
    expect(placeholder).toBeDefined()
    if (!placeholder) return
    const doneBefore = readLog(runDir, 0)
      .map((line) => JSON.parse(line))
      .filter((record) => record.event === "done" && record.step === placeholder.id).length
    expect(doneBefore).toBe(0)

    clock.advance(1000)
    writeAnswer(runDir, {
      id: placeholder.id,
      answer: "stop the loop",
      by: "operator",
      at: new Date(clock.now()).toISOString(),
    })
    // `settle` only ticks a running run, so drive the tick that consumes it.
    await tick(runDir, deps)
    const doneAfter = readLog(runDir, 0)
      .map((line) => JSON.parse(line))
      .filter((record) => record.event === "done" && record.step === placeholder.id).length
    expect(doneAfter).toBe(1)
    state = await settle(runDir, deps)
    expect(state.run.status).toBe("stopped")
    expect(state.run.stopReason).toBe("on_unmet")
    expect(child.dispatches).toHaveLength(0)
  })

  test("a do whose every iteration expanded to nothing still applies its repeat round's exit", async () => {
    const repo = tempRepo({ "a.md": task("a"), "b.md": task("b") })
    const { runDir, deps, child } = await boot(
      `macro nested
repeat max_rounds=1 on_unmet stop
  do tasks(status=open) as task max_rounds=1 on_unmet skip
    foreach files(glob=nothing/*.md) as f
      step implement $f
    end
  until no_work_left
until audit_stamped
`,
      repo,
    )

    const state = await settle(runDir, deps)

    // Nothing dispatched, the cap was reached, and the round's on_unmet fired.
    expect(child.dispatches).toHaveLength(0)
    expect(state.run.status).toBe("stopped")
    expect(state.run.stopReason).toBe("on_unmet")
    const placeholder = state.instances.find((instance) => instance.verb === "do")
    expect(placeholder ? state.doLoops?.[placeholder.id]?.iterations : undefined).toBe(1)
  })

  test("the iteration brief renders $task and a Work item line", async () => {
    const repo = tempRepo({ "a_task.md": task("a_task") })
    const { runDir, deps, child } = await boot(DO_SINGLE, repo)
    await tick(runDir, deps)
    const text = child.dispatches[0].text
    expect(text).toContain("Arguments: a_task")
    expect(text).toContain("Work item: a_task")
    expect(text).not.toContain("$task")
  })
})

describe("do defaults and ceilings", () => {
  test("a defaulted do runs every item, proving repeat's three-round default does not cap it", async () => {
    const repo = tempRepo({
      "a.md": task("a"),
      "b.md": task("b"),
      "c.md": task("c"),
      "d.md": task("d"),
      "e.md": task("e"),
    })
    const { runDir, deps, child } = await boot(DO_SINGLE, repo)
    const state = await settle(runDir, deps)
    expect(state.run.status).toBe("done")
    expect(child.dispatches).toHaveLength(5)
    expect(state.doLoops?.s1.iterations).toBe(5)
  })

  test("budget.iterations is the only ceiling a defaulted do meets", async () => {
    const repo = tempRepo({
      "a.md": task("a"),
      "b.md": task("b"),
      "c.md": task("c"),
      "d.md": task("d"),
      "e.md": task("e"),
    })
    const { runDir, deps, child } = await boot(`macro live
budget iterations=3
do tasks(status=open) as task
  step implement $task
until no_work_left
`, repo)
    const state = await settle(runDir, deps)
    expect(state.run.status).toBe("paused")
    expect(state.run.stopReason).toBe("budget")
    expect(child.dispatches).toHaveLength(3)
  })
})

describe("resume a capped do loop", () => {
  test("each resume grants one more round at the cap, then re-evaluates the cap", async () => {
    const repo = tempRepo({
      "a.md": task("a"),
      "b.md": task("b"),
      "c.md": task("c"),
      "d.md": task("d"),
    })
    const { runDir, deps, child, clock } = await boot(
      `macro capped
do tasks(status=open) as task max_rounds=1 on_unmet stop
  step implement $task
until no_work_left
`,
      repo,
    )

    let state = await settle(runDir, deps)
    expect(state.run.status).toBe("stopped")
    expect(state.run.stopReason).toBe("on_unmet")
    expect(child.dispatches).toHaveLength(1)

    writeControl(runDir, "resume", clock.now())
    await tick(runDir, deps)

    state = readState(runDir) as RunState
    expect(state.run.status).toBe("running")
    expect(child.dispatches).toHaveLength(2)
    expect(child.dispatches[1].text).toContain("Work item: b")

    // The grant is one round: the cap re-evaluates after it and stops again.
    state = await settle(runDir, deps)
    expect(state.run.status).toBe("stopped")
    expect(state.run.stopReason).toBe("on_unmet")
    expect(child.dispatches).toHaveLength(2)

    // A second resume grants the next round on the same rule: the third item
    // runs and the cap re-evaluates after it.
    writeControl(runDir, "resume", clock.now())
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.run.status).toBe("running")
    expect(child.dispatches).toHaveLength(3)
    expect(child.dispatches[2].text).toContain("Work item: c")

    state = await settle(runDir, deps)
    expect(state.run.status).toBe("stopped")
    expect(state.run.stopReason).toBe("on_unmet")
    expect(child.dispatches).toHaveLength(3)

    // A third resume grants one round more, still one round per resume.
    writeControl(runDir, "resume", clock.now())
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.run.status).toBe("running")
    expect(child.dispatches).toHaveLength(4)
    expect(child.dispatches[3].text).toContain("Work item: d")
  })

  test("a budget pause at the cap grants the extra round on resume", async () => {
    const repo = tempRepo({ "a.md": task("a"), "b.md": task("b"), "c.md": task("c") })
    const { runDir, deps, child, clock } = await boot(
      `macro capped-budget
budget iterations=1
do tasks(status=open) as task max_rounds=1 on_unmet stop
  step implement $task
until no_work_left
`,
      repo,
    )

    // The budget spends itself on the first item, so the pause lands on the
    // placeholder while the loop already sits at its cap.
    let state = await settle(runDir, deps)
    expect(state.run.status).toBe("paused")
    expect(state.run.stopReason).toBe("budget")
    expect(child.dispatches).toHaveLength(1)
    expect(state.doLoops?.s1.iterations).toBe(1)

    // The paused resume path grants the same one round a stopped resume does.
    writeControl(runDir, "resume", clock.now())
    await tick(runDir, deps)

    state = readState(runDir) as RunState
    expect(state.run.status).toBe("running")
    expect(child.dispatches).toHaveLength(2)
    expect(child.dispatches[1].text).toContain("Work item: b")
  })
})

describe("picked loop", () => {
  const PICK_LOOP = `macro picked
step pick on_error stop
do picked() as task
  step pick on_error stop
  step implement $task
until no_work_left
`

  test("runs the task each pick selects and ends when pick returns null", async () => {
    const repo = tempRepo({ "a.md": task("a"), "b.md": task("b") })
    const { runDir, deps, child } = await boot(PICK_LOOP, repo)
    let picks = 0
    child.reply = (context) => {
      if (context.text.includes("Verb: pick")) {
        picks += 1
        const selected = picks === 1 ? "tasks/a.md" : picks === 2 ? "tasks/b.md" : null
        return { status: "ok", summary: `picked ${String(selected)}`, selected }
      }
      return { status: "ok", summary: "ok" }
    }

    const state = await settle(runDir, deps)
    expect(state.run.status).toBe("done")
    expect(state.picked).toBeNull()
    const implemented = child.dispatches.filter((dispatch) =>
      dispatch.text.includes("Verb: implement"),
    )
    expect(implemented.map((dispatch) => /Work item: (\S+)/.exec(dispatch.text)?.[1])).toEqual([
      "a",
      "b",
    ])
    expect(state.doLoops?.s2.handled).toEqual(["tasks/a.md", "tasks/b.md"])
  })

  test("a skipped task still advances to the task the body pick already chose", async () => {
    const repo = tempRepo({ "a.md": task("a"), "b.md": task("b") })
    const { runDir, deps, child } = await boot(`macro picked
step pick on_error stop
do picked() as task
  step pick on_error stop
  step implement $task on_error skip
until no_work_left
`, repo)
    let picks = 0
    child.reply = (context) => {
      if (context.text.includes("Verb: pick")) {
        picks += 1
        const selected = picks === 1 ? "tasks/a.md" : picks === 2 ? "tasks/b.md" : null
        return { status: "ok", summary: "picked", selected }
      }
      if (context.text.includes("Work item: a")) return { status: "failed", summary: "a failed" }
      return { status: "ok", summary: "ok" }
    }

    const state = await settle(runDir, deps)
    expect(state.run.status).toBe("done")
    const implemented = child.dispatches.filter((dispatch) =>
      dispatch.text.includes("Verb: implement"),
    )
    expect(implemented.map((dispatch) => /Work item: (\S+)/.exec(dispatch.text)?.[1])).toEqual([
      "a",
      "b",
    ])
    expect(state.doLoops?.s2.handled).toEqual(["tasks/a.md", "tasks/b.md"])
  })

  test("a picked loop's status filter fails the pick instead of ending the loop silently", async () => {
    const repo = tempRepo({ "a.md": task("a") })
    writeFileSync(
      join(repo, "tasks", "b.md"),
      `---\nstatus: checked\ndescription: b\n---\n\n# b\n`,
    )
    const { runDir, deps, child } = await boot(`macro picked
step pick on_error stop
do picked(status=ready) as task
  step pick on_error stop
  step implement $task
until no_work_left
`, repo)
    child.reply = (context) => {
      if (context.text.includes("Verb: pick")) {
        return { status: "ok", summary: "picked", selected: "tasks/b.md" }
      }
      return { status: "ok", summary: "ok" }
    }

    const state = await settle(runDir, deps)
    // A pick outside the filter fails the pick step, so the loop's `on_error`
    // applies instead of an empty work set ending the run as a success.
    expect(state.run.status).toBe("stopped")
    expect(state.run.stopReason).toBe("on_error")
    expect(state.picked).toBeUndefined()
    expect(child.dispatches.filter((dispatch) => dispatch.text.includes("Verb: implement"))).toHaveLength(
      0,
    )
    expect(
      Object.values(state.steps).some((record) =>
        record.summary?.includes("status filter"),
      ),
    ).toBe(true)
  })

  test("a picked(status=ready) loop implements a ready task the pick selects", async () => {
    const repo = tempRepo({ "a.md": `---\nstatus: ready\ndescription: a\n---\n\n# a\n` })
    const { runDir, deps, child } = await boot(`macro picked
step pick on_error stop
do picked(status=ready) as task
  step pick on_error stop
  step implement $task
until no_work_left
`, repo)
    let picks = 0
    child.reply = (context) => {
      if (context.text.includes("Verb: pick")) {
        picks += 1
        const selected = picks === 1 ? "tasks/a.md" : null
        return { status: "ok", summary: "picked", selected }
      }
      return { status: "ok", summary: "ok" }
    }

    const state = await settle(runDir, deps)
    expect(state.run.status).toBe("done")
    const implemented = child.dispatches.filter((dispatch) =>
      dispatch.text.includes("Verb: implement"),
    )
    expect(implemented.map((dispatch) => /Work item: (\S+)/.exec(dispatch.text)?.[1])).toEqual(["a"])
    expect(state.doLoops?.s2.handled).toEqual(["tasks/a.md"])
  })

  test("a body pick outside its picked loop's status filter fails the step", async () => {
    const repo = tempRepo({ "a.md": `---\nstatus: ready\ndescription: a\n---\n\n# a\n` })
    writeFileSync(
      join(repo, "tasks", "b.md"),
      `---\nstatus: checked\ndescription: b\n---\n\n# b\n`,
    )
    const { runDir, deps, child } = await boot(`macro picked
step pick on_error stop
do picked(status=ready) as task
  step pick on_error stop
  step implement $task
until no_work_left
`, repo)
    // The seeding pick selects a ready task, so the loop body runs and its own
    // pick is the one that has to answer to the loop's filter.
    let picks = 0
    child.reply = (context) => {
      if (context.text.includes("Verb: pick")) {
        picks += 1
        const selected = picks === 1 ? "tasks/a.md" : "tasks/b.md"
        return { status: "ok", summary: "picked", selected }
      }
      return { status: "ok", summary: "ok" }
    }

    const state = await settle(runDir, deps)
    expect(state.run.status).toBe("stopped")
    expect(state.run.stopReason).toBe("on_error")
    expect(child.dispatches.filter((dispatch) => dispatch.text.includes("Verb: implement"))).toHaveLength(
      0,
    )
    const bodyPick = child.dispatches.filter((dispatch) => dispatch.text.includes("Verb: pick"))[1]
    expect(bodyPick.text).toContain("Accepted statuses")
    expect(bodyPick.text).toContain("ready")
    expect(
      Object.values(state.steps).some((record) => record.summary?.includes("status filter")),
    ).toBe(true)
  })

  test("each picked loop validates its pick against its own status filter", async () => {
    // A filtered loop first, an unfiltered one second: the second loop's
    // checked pick must run and its brief must name no status boundary.
    const unfilteredSecond = await boot(`macro picked
step pick on_error stop
do picked(status=ready) as first
  step implement $first
until no_work_left
step pick on_error stop
do picked() as second
  step implement $second
until no_work_left
`, tempRepo({
      "a.md": `---\nstatus: ready\ndescription: a\n---\n\n# a\n`,
      "b.md": `---\nstatus: checked\ndescription: b\n---\n\n# b\n`,
    }))
    let secondPicks = 0
    const secondSelected = ["tasks/a.md", "tasks/b.md"]
    unfilteredSecond.child.reply = (context) => {
      if (context.text.includes("Verb: pick")) {
        const selected = secondSelected[secondPicks] ?? null
        secondPicks += 1
        return { status: "ok", summary: "picked", selected }
      }
      return { status: "ok", summary: "ok" }
    }

    const secondState = await settle(unfilteredSecond.runDir, unfilteredSecond.deps)
    expect(secondState.run.status).toBe("done")
    const secondImplemented = unfilteredSecond.child.dispatches.filter((dispatch) =>
      dispatch.text.includes("Verb: implement"),
    )
    expect(
      secondImplemented.map((dispatch) => /Work item: (\S+)/.exec(dispatch.text)?.[1]),
    ).toEqual(["a", "b"])
    const secondPrompts = unfilteredSecond.child.dispatches
      .filter((dispatch) => dispatch.text.includes("Verb: pick"))
      .map((dispatch) => dispatch.text)
    expect(secondPrompts[1]).not.toContain("Accepted statuses")

    // The order reversed: the second loop's ready filter must fail the checked
    // pick even though the first picked loop declares no filter.
    const filteredSecond = await boot(`macro picked
step pick on_error stop
do picked() as first
  step implement $first
until no_work_left
step pick on_error stop
do picked(status=ready) as second
  step implement $second
until no_work_left
`, tempRepo({
      "a.md": `---\nstatus: ready\ndescription: a\n---\n\n# a\n`,
      "b.md": `---\nstatus: checked\ndescription: b\n---\n\n# b\n`,
    }))
    let firstPicks = 0
    const firstSelected = ["tasks/a.md", "tasks/b.md"]
    filteredSecond.child.reply = (context) => {
      if (context.text.includes("Verb: pick")) {
        const selected = firstSelected[firstPicks] ?? null
        firstPicks += 1
        return { status: "ok", summary: "picked", selected }
      }
      return { status: "ok", summary: "ok" }
    }

    const filteredState = await settle(filteredSecond.runDir, filteredSecond.deps)
    expect(filteredState.run.status).toBe("stopped")
    expect(filteredState.run.stopReason).toBe("on_error")
    const filteredImplemented = filteredSecond.child.dispatches.filter((dispatch) =>
      dispatch.text.includes("Verb: implement"),
    )
    expect(
      filteredImplemented.map((dispatch) => /Work item: (\S+)/.exec(dispatch.text)?.[1]),
    ).toEqual(["a"])
    const filteredPrompts = filteredSecond.child.dispatches
      .filter((dispatch) => dispatch.text.includes("Verb: pick"))
      .map((dispatch) => dispatch.text)
    expect(filteredPrompts[1]).toContain("Accepted statuses")
    expect(filteredPrompts[1]).toContain("ready")
  })

  test("a pick returning an already handled task fails instead of ending the loop silently", async () => {
    const repo = tempRepo({ "a.md": task("a") })
    const { runDir, deps, child } = await boot(PICK_LOOP, repo)
    child.reply = (context) => {
      if (context.text.includes("Verb: pick")) {
        return { status: "ok", summary: "picked", selected: "tasks/a.md" }
      }
      return { status: "ok", summary: "ok" }
    }

    const state = await settle(runDir, deps)
    expect(state.run.status).toBe("stopped")
    expect(state.run.stopReason).toBe("on_error")
    expect(
      Object.values(state.steps).some((record) =>
        record.summary?.includes("already handled"),
      ),
    ).toBe(true)
  })

  test("a pick naming an unknown task fails the step instead of selecting it", async () => {
    const repo = tempRepo({ "a.md": task("a") })
    const { runDir, deps, child } = await boot(`macro bad
step pick on_error stop
`, repo)
    child.reply = () => ({ status: "ok", summary: "picked", selected: "tasks/nope.md" })

    const state = await settle(runDir, deps)
    expect(state.run.status).toBe("stopped")
    expect(state.run.stopReason).toBe("on_error")
    expect(state.picked).toBeUndefined()
    expect(
      Object.values(state.steps).some((record) =>
        record.summary?.includes("unknown task path"),
      ),
    ).toBe(true)
  })
})

describe("state version and snapshot", () => {
  test("writes STATE_VERSION 2 and loads every v1 fixture with no do loops", async () => {
    expect(STATE_VERSION).toBe(2)
    const { runDir } = await boot(SINGLE)
    const raw = JSON.parse(readFileSync(statePath(runDir), "utf8")) as { version: number }
    expect(raw.version).toBe(2)

    const fixtures = join(import.meta.dir, "fixtures", "runs")
    const dirs = readdirSync(fixtures)
      .map((name) => join(fixtures, name))
      .filter((dir) => existsSync(join(dir, "state.json")))
    expect(dirs.length).toBeGreaterThan(0)
    for (const dir of dirs) {
      const state = readState(dir) as RunState
      expect(state).not.toBeNull()
      expect(state.version).toBe(2)
      expect(state.doLoops).toEqual({})
      for (const instance of state.instances) {
        expect(instance.do).toBeUndefined()
        expect(instance.doIteration).toBeUndefined()
      }
    }
  })

  test("snapshot reports a handled/iteration line instead of only a growing total", async () => {
    const repo = tempRepo({ "a.md": task("a"), "b.md": task("b") })
    const { runDir, deps } = await boot(DO_SINGLE, repo)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    const snapshot = snapshotOf(state, runDir, deps.clock.now())
    expect(snapshot.loops).toEqual([{ nodeId: "s1", iterations: 1, handled: 1 }])
    const text = formatSnapshot(snapshot)
    expect(text).toContain("loop s1 iterations 1 handled 1")
  })
})
