import { describe, expect, test } from "bun:test"
import { readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { writeControl } from "../src/control.js"
import { startRun } from "../src/run.js"
import { readLog, readState, statePath, type RunState } from "../src/state.js"
import { tick } from "../src/tick.js"
import { FakeChild, FakeClock, makeDeps, tempRepo, writeSpec } from "./fake.js"

const TWO = `macro two
step implement tasks/alpha.md
step implement tasks/beta.md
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
  return { repo, clock, child, deps, specPath, ...started }
}

/** Every log record, in order. */
function events(runDir: string): Array<Record<string, unknown>> {
  return readLog(runDir, 0).map((line) => JSON.parse(line) as Record<string, unknown>)
}

function eventNames(runDir: string): string[] {
  return events(runDir).map((record) => String(record.event))
}

function rejections(runDir: string): Array<Record<string, unknown>> {
  return events(runDir).filter((record) => record.event === "hot_swap_rejected")
}

function instanceIds(runDir: string): string[] {
  return (readState(runDir) as RunState).instances.map((instance) => instance.id)
}

describe("hot swap: unstarted work follows the file", () => {
  test("edits a pending step's args and dispatches it with them", async () => {
    const { repo, runDir, deps, child } = await boot(TWO)
    await tick(runDir, deps)
    expect(child.dispatches).toHaveLength(1)

    writeSpec(repo, TWO.replace("tasks/beta.md", "tasks/gamma.md"))
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("done")
    expect(state.instances).toHaveLength(2)
    expect(child.dispatches).toHaveLength(2)
    expect(child.dispatches[1].text).toContain("tasks/gamma.md")
    expect(eventNames(runDir)).toContain("hot_swap")
  })

  test("appends a step after executed work without touching the executed record", async () => {
    const source = `macro one
step implement tasks/alpha.md
`
    const { repo, runDir, deps, child } = await boot(source)
    await tick(runDir, deps)

    writeSpec(repo, `${source}step implement tasks/beta.md\n`)
    await tick(runDir, deps)

    let state = readState(runDir) as RunState
    // The executed record keeps its id, attempt, and session through the swap.
    expect(state.steps.s1).toEqual(
      expect.objectContaining({
        id: "s1",
        status: "done",
        attempts: 1,
        sessionID: "child-1",
      }),
    )
    expect(state.instances.map((instance) => instance.id)).toEqual(["s1", "s2"])
    expect(child.dispatches[1].stepId).toBe("s2")

    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.run.status).toBe("done")
  })
})

describe("hot swap: frozen work is never rewritten", () => {
  test("refuses a step inserted before executed work and finishes on the old plan", async () => {
    const source = `macro two
budget iterations=1
step implement tasks/alpha.md
step implement tasks/beta.md
`
    const { repo, clock, runDir, deps, child } = await boot(source)
    await tick(runDir, deps)
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.run.status).toBe("paused")
    const before = state.instances.map((instance) => instance.id)

    writeSpec(
      repo,
      `macro two
budget iterations=1
step audit tasks/beta.md
step implement tasks/alpha.md
step implement tasks/beta.md
`,
    )
    await tick(runDir, deps)

    state = readState(runDir) as RunState
    expect(state.instances.map((instance) => instance.id)).toEqual(before)
    expect(rejections(runDir)).toEqual([
      expect.objectContaining({ reason: "frozen", step: "s1" }),
    ])

    // The corrected file keeps the old plan, and the run finishes on it.
    writeSpec(repo, source)
    writeControl(runDir, "resume", clock.now())
    for (let i = 0; i < 6 && (readState(runDir) as RunState).run.status !== "done"; i++) {
      await tick(runDir, deps)
    }
    expect((readState(runDir) as RunState).run.status).toBe("done")
  })

  test("refuses an edit to an executed step and writes no state", async () => {
    const source = `macro two
budget iterations=1
step implement tasks/alpha.md
step implement tasks/beta.md
`
    const { repo, runDir, deps } = await boot(source)
    await tick(runDir, deps)
    await tick(runDir, deps)
    expect((readState(runDir) as RunState).steps.s1.status).toBe("done")
    const before = readFileSync(statePath(runDir))

    writeSpec(repo, source.replace("tasks/alpha.md", "tasks/gamma.md"))
    await tick(runDir, deps)

    expect(readFileSync(statePath(runDir))).toEqual(before)
    expect(rejections(runDir)).toEqual([
      expect.objectContaining({ reason: "frozen", step: "s1" }),
    ])
    expect(eventNames(runDir)).not.toContain("hot_swap")
  })

  test("refuses an edit to an in-flight step's bound and keeps the original bound", async () => {
    const source = `macro one
step implement tasks/alpha.md bound=5m
`
    const { repo, clock, runDir, deps, child } = await boot(source)
    child.reply = () => null
    await tick(runDir, deps)
    const dispatchedAt = clock.now()

    writeSpec(repo, source.replace("bound=5m", "bound=1m"))
    clock.advance(2 * 60_000)
    await tick(runDir, deps)

    let state = readState(runDir) as RunState
    expect(state.instances[0].boundMs).toBe(5 * 60_000)
    expect(state.steps.s1.status).toBe("dispatched")
    expect(rejections(runDir)).toEqual([
      expect.objectContaining({ reason: "frozen", step: "s1" }),
    ])

    // The child is still killed at its original bound, not the edited one.
    clock.value = dispatchedAt + 6 * 60_000
    await tick(runDir, deps)
    expect(eventNames(runDir)).toContain("lost_child")
  })
})

describe("hot swap: foreach work sets", () => {
  const LOOP = `macro files
foreach files(glob=tasks/*.md) as file
  step implement $file
end
`

  test("picks up a matching file that sorts last", async () => {
    const repo = tempRepo({ "a.md": "a", "c.md": "c" })
    const { runDir, deps, child } = await boot(LOOP, repo)
    await tick(runDir, deps)
    expect(child.dispatches[0].text).toContain("tasks/a.md")

    // A comment line changes the spec hash, which is what triggers the reload;
    // the reload re-resolves the selector against the new file.
    writeFileSync(join(repo, "tasks", "z.md"), "z")
    writeSpec(repo, `${LOOP}# pick up the new file\n`)
    await tick(runDir, deps)
    expect(child.dispatches[1].text).toContain("tasks/c.md")

    await tick(runDir, deps)
    expect(child.dispatches[2].text).toContain("tasks/z.md")
    expect(eventNames(runDir)).toContain("hot_swap")
  })

  test("refuses a matching file that sorts before an executed item", async () => {
    const repo = tempRepo({ "a.md": "a", "c.md": "c" })
    const { runDir, deps } = await boot(LOOP, repo)
    await tick(runDir, deps)
    await tick(runDir, deps)
    const before = instanceIds(runDir)

    writeFileSync(join(repo, "tasks", "0.md"), "zero")
    writeSpec(repo, `${LOOP}# pick up the new file\n`)
    await tick(runDir, deps)

    expect(instanceIds(runDir)).toEqual(before)
    expect(rejections(runDir)).toEqual([
      expect.objectContaining({ reason: "frozen", step: "s2@t1" }),
    ])
  })
})

describe("hot swap: do loops", () => {
  const DO = `macro live
budget iterations=1
do tasks(status=open) as item max_rounds=5 on_unmet stop
  step implement $item
until no_work_left
`

  test("edits the body between iterations and the next iteration runs it", async () => {
    const repo = tempRepo({ "a.md": task("a"), "b.md": task("b") })
    const { clock, runDir, deps, child } = await boot(DO, repo)
    await tick(runDir, deps)
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.run.status).toBe("paused")
    expect(state.steps["s2@w1"].status).toBe("done")

    writeSpec(repo, DO.replace("step implement $item", "step audit $item"))
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    // The carried iteration survives and the placeholder is a fresh pending step.
    expect(state.instances.map((instance) => instance.id)).toEqual(["s1", "s2@w1"])
    expect(state.steps.s1.status).toBe("pending")

    writeControl(runDir, "resume", clock.now())
    await tick(runDir, deps)
    expect(child.dispatches).toHaveLength(2)
    expect(child.dispatches[1].text).toContain("Verb: audit")
  })

  test("refuses a body edit while an iteration child is still dispatched", async () => {
    const repo = tempRepo({ "a.md": task("a"), "b.md": task("b") })
    const { runDir, deps, child } = await boot(
      DO.replace("budget iterations=1", "budget iterations=5"),
      repo,
    )
    child.reply = () => null
    await tick(runDir, deps)
    expect(child.dispatches).toHaveLength(1)

    writeSpec(repo, DO.replace("step implement $item", "step audit $item"))
    await tick(runDir, deps)

    expect(child.dispatches).toHaveLength(1)
    expect(rejections(runDir)).toEqual([
      expect.objectContaining({ reason: "frozen", step: "s1" }),
    ])
    expect(eventNames(runDir)).not.toContain("hot_swap")
  })
})

describe("hot swap: repeat exit conditions", () => {
  const REPEAT = `macro loop
budget iterations=1
repeat max_rounds=3 on_unmet stop
  step review
until audit_stamped
`

  test("re-decides a round when the until is edited", async () => {
    const { repo, clock, runDir, deps, child } = await boot(REPEAT)
    child.reply = () => ({ status: "ok", summary: "clean" })
    await tick(runDir, deps)
    await tick(runDir, deps)
    expect((readState(runDir) as RunState).run.status).toBe("paused")

    writeSpec(repo, REPEAT.replace("until audit_stamped", "until review_clean"))
    writeControl(runDir, "resume", clock.now())
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    expect(child.dispatches).toHaveLength(1)
    expect(state.run.status).toBe("done")
    expect(state.decidedRounds).toEqual(["s1|#1", "s1|#2", "s1|#3"])
  })

  test("a lowered max_rounds materializes no further round", async () => {
    const { repo, clock, runDir, deps, child } = await boot(REPEAT)
    child.reply = () => ({ status: "ok", summary: "clean" })
    await tick(runDir, deps)
    await tick(runDir, deps)
    expect((readState(runDir) as RunState).run.status).toBe("paused")

    writeSpec(repo, REPEAT.replace("max_rounds=3", "max_rounds=1"))
    writeControl(runDir, "resume", clock.now())
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    expect(child.dispatches).toHaveLength(1)
    expect(state.instances.map((instance) => instance.id)).toEqual(["s2@r1"])
    expect(state.run.status).toBe("stopped")
    expect(state.run.stopReason).toBe("on_unmet")
  })

  test("an until edit on an exited repeat leaves it exited", async () => {
    // A trailing step keeps the run live at swap time: `settleRounds` only
    // re-decides while the run is running, so a parked run would hide a repeat
    // that lost its exited status.
    const source = `macro loop
repeat max_rounds=3 on_unmet stop
  step review
until review_clean
step implement tasks/alpha.md
`
    const { repo, runDir, deps, child } = await boot(source)
    // Only the review round returns, so the trailing step stays in flight.
    child.reply = (context) =>
      context.stepId === "s2@r1" ? { status: "ok", summary: "clean" } : null
    await tick(runDir, deps)
    await tick(runDir, deps)
    expect((readState(runDir) as RunState).run.status).toBe("running")
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toEqual(["s2@r1", "s3"])

    writeSpec(repo, source.replace("until review_clean", "until audit_stamped"))
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    // The swap is applied, and the repeat stays exited: no round re-decides
    // under the edited predicate and the run neither stops nor dispatches.
    expect(eventNames(runDir)).toContain("hot_swap")
    expect(eventNames(runDir)).not.toContain("repeat_unmet")
    expect(state.run.status).toBe("running")
    expect(state.run.stopReason).toBeUndefined()
    expect(state.instances.find((instance) => instance.id === "s2@r1")?.repeat?.until).toBe(
      "audit_stamped",
    )
    expect(state.steps["s2@r2"].status).toBe("skipped")
    expect(state.steps["s2@r3"].status).toBe("skipped")
    expect(state.decidedRounds).toEqual(["s1|#1", "s1|#2", "s1|#3"])
    expect(child.dispatches).toHaveLength(2)
  })

  test("widening an exited repeat's max_rounds keeps it exited", async () => {
    const source = `macro loop
repeat max_rounds=2 on_unmet stop
  step review
until review_clean
ask "continue?"
`
    const { repo, runDir, deps, child } = await boot(source)
    child.reply = () => ({ status: "ok", summary: "clean" })
    await tick(runDir, deps)
    await tick(runDir, deps)
    expect((readState(runDir) as RunState).run.status).toBe("awaiting_operator")

    writeSpec(repo, source.replace("max_rounds=2", "max_rounds=4"))
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    expect(child.dispatches).toHaveLength(1)
    expect(state.run.status).toBe("awaiting_operator")
    expect(state.steps["s2@r3"].status).toBe("skipped")
    expect(state.steps["s2@r4"].status).toBe("skipped")
    expect(state.decidedRounds).toEqual(["s1|#1", "s1|#2", "s1|#3", "s1|#4"])
  })

  test("a widened max_rounds re-opens an exhausted repeat", async () => {
    const source = `macro loop
repeat max_rounds=1 on_unmet stop
  step review
until audit_stamped
ask "continue?"
`
    const { repo, clock, runDir, deps, child } = await boot(source)
    child.reply = () => ({ status: "ok", summary: "clean" })
    await tick(runDir, deps)
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    // The precondition: one round ran, missed its `until`, and the stop policy
    // exhausted the cap, which records the repeat instead of exiting it.
    expect(state.run.status).toBe("stopped")
    expect(state.run.stopReason).toBe("on_unmet")
    expect(state.decidedRounds).toEqual(["s1|#1"])
    expect(state.exhaustedRepeats).toEqual(["s1|"])

    // A widened cap while the repeat still sits at its cap drops the decided
    // entries and the record, so the new rounds materialize as fresh work.
    writeSpec(repo, source.replace("max_rounds=1", "max_rounds=3"))
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.steps["s2@r2"].status).toBe("pending")
    expect(state.steps["s2@r3"].status).toBe("pending")
    expect(state.exhaustedRepeats).toEqual([])

    // The resume dispatches them, and the widened cap stops the run again.
    writeControl(runDir, "resume", clock.now())
    for (let i = 0; i < 8; i++) {
      await tick(runDir, deps)
      const status = (readState(runDir) as RunState).run.status
      if (status === "stopped" || status === "done") break
    }
    state = readState(runDir) as RunState
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toEqual([
      "s2@r1",
      "s2@r2",
      "s2@r3",
    ])
    expect(state.run.status).toBe("stopped")
    expect(state.run.stopReason).toBe("on_unmet")
    expect(state.decidedRounds).toEqual(["s1|#1", "s1|#2", "s1|#3"])
  })

  test("a resume-then-widen leaves an exited repeat exited", async () => {
    const source = `macro loop
repeat max_rounds=1 on_unmet stop
  step review
until audit_stamped
ask "continue?"
`
    const { repo, clock, runDir, deps, child } = await boot(source)
    child.reply = () => ({ status: "ok", summary: "clean" })
    await tick(runDir, deps)
    await tick(runDir, deps)
    expect((readState(runDir) as RunState).run.status).toBe("stopped")

    // This resume exits the repeat, so the exhaustion record goes with it.
    writeControl(runDir, "resume", clock.now())
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.run.status).toBe("awaiting_operator")
    expect(state.exhaustedRepeats).toEqual([])

    // The later widening therefore takes the ordinary exited-repeat path rather
    // than re-opening rounds the run has already left.
    writeSpec(repo, source.replace("max_rounds=1", "max_rounds=5"))
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(child.dispatches).toHaveLength(1)
    expect(state.run.status).toBe("awaiting_operator")
    expect(state.steps["s2@r2"].status).toBe("skipped")
    expect(state.steps["s2@r5"].status).toBe("skipped")
    expect(state.decidedRounds).toEqual(["s1|#1", "s1|#2", "s1|#3", "s1|#4", "s1|#5"])
  })

  test("a resume exits the enclosing repeat that stopped the run", async () => {
    const source = `macro loop
repeat max_rounds=1 on_unmet stop
  repeat max_rounds=1 on_unmet stop
    step review
  until review_clean
until audit_stamped
ask "continue?"
`
    const { repo, clock, runDir, deps, child } = await boot(source)
    child.reply = () => ({ status: "ok", summary: "clean" })
    await tick(runDir, deps)
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    // The inner repeat meets its `until`, and the outer one stops the run at its
    // own cap, so the exhaustion record belongs to the enclosing repeat.
    expect(state.run.status).toBe("stopped")
    expect(state.run.stopReason).toBe("on_unmet")
    expect(state.decidedRounds).toEqual(["s2|r1#1", "s1|#1"])
    expect(state.exhaustedRepeats).toEqual(["s1|"])

    // The resume exits the enclosing repeat the stop decided, so its record goes
    // with it and the run reaches the step that follows the repeat.
    writeControl(runDir, "resume", clock.now())
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.run.status).toBe("awaiting_operator")
    expect(state.exhaustedRepeats).toEqual([])

    // A later widening of the outer cap therefore takes the exited path: the
    // entries extend and the new rounds are skipped, never dispatched after the
    // ask.
    const widened = source.replace(
      "repeat max_rounds=1 on_unmet stop\n  repeat",
      "repeat max_rounds=3 on_unmet stop\n  repeat",
    )
    writeSpec(repo, widened)
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toEqual(["s3@r1.r1"])
    expect(state.run.status).toBe("awaiting_operator")
    expect(state.steps["s3@r2.r1"].status).toBe("skipped")
    expect(state.steps["s3@r3.r1"].status).toBe("skipped")
    expect(state.decidedRounds).toEqual(["s2|r1#1", "s1|#1", "s1|#2", "s1|#3"])
  })
})

describe("hot swap: rejection and retry", () => {
  test("rejects an unparseable edit and applies the corrected file on a later tick", async () => {
    const { repo, runDir, deps, child } = await boot(TWO)
    await tick(runDir, deps)

    writeSpec(repo, "this is not a macro\n")
    await tick(runDir, deps)
    expect(rejections(runDir)).toEqual([expect.objectContaining({ reason: "parse" })])
    // The run keeps executing its old plan.
    expect(child.dispatches[1].stepId).toBe("s2")

    writeSpec(repo, `${TWO}step implement tasks/gamma.md\n`)
    await tick(runDir, deps)
    expect(child.dispatches[2].text).toContain("tasks/gamma.md")
  })

  test("rejects a newly declared required parameter and takes a new default", async () => {
    const source = `macro p
param tag default="one"
budget iterations=1
step implement tasks/$tag.md
step implement tasks/beta.md
`
    const { repo, clock, runDir, deps, child } = await boot(source)
    await tick(runDir, deps)
    await tick(runDir, deps)
    expect((readState(runDir) as RunState).run.status).toBe("paused")

    writeSpec(
      repo,
      `macro p
param tag default="one"
param extra
budget iterations=1
step implement tasks/$tag.md
step implement tasks/beta.md
`,
    )
    await tick(runDir, deps)
    expect(rejections(runDir)).toEqual([expect.objectContaining({ reason: "params" })])
    expect(child.dispatches).toHaveLength(1)

    writeSpec(
      repo,
      `macro p
param tag default="one"
param extra default="two"
budget iterations=1
step implement tasks/$tag.md
step implement tasks/$tag-$extra.md
`,
    )
    writeControl(runDir, "resume", clock.now())
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.run.paramValues).toEqual({ tag: "one", extra: "two" })
    expect(child.dispatches[1].text).toContain("tasks/one-two.md")
  })

  test("an unreadable spec leaves the plan untouched", async () => {
    const { repo, runDir, deps, child } = await boot(TWO)
    await tick(runDir, deps)
    const before = instanceIds(runDir)

    rmSync(join(repo, "run.macro"))
    await tick(runDir, deps)

    expect(eventNames(runDir)).toContain("hot_swap_unreadable")
    expect(instanceIds(runDir)).toEqual(before)
    expect((readState(runDir) as RunState).steps.s1.status).toBe("done")
    expect(child.dispatches[1].stepId).toBe("s2")
  })
})

describe("hot swap: no-op and budget", () => {
  test("a tick with no file change writes no hot_swap line and leaves state.json byte-identical", async () => {
    const { runDir, deps, child } = await boot(TWO)
    child.reply = () => null
    await tick(runDir, deps)
    const before = readFileSync(statePath(runDir))

    await tick(runDir, deps)

    expect(readFileSync(statePath(runDir))).toEqual(before)
    expect(eventNames(runDir)).not.toContain("hot_swap")
  })

  test("a widened budget lifts a budget pause without resetting the counters", async () => {
    const source = `macro two
budget iterations=1
step implement tasks/alpha.md
step implement tasks/beta.md
`
    const { repo, runDir, deps, child } = await boot(source)
    await tick(runDir, deps)
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.run.status).toBe("paused")
    expect(state.run.stopReason).toBe("budget")
    const origin = state.budgetOrigin
    const budgetStops = eventNames(runDir).filter((name) => name === "budget_stop").length
    expect(budgetStops).toBe(1)

    writeSpec(repo, source.replace("budget iterations=1", "budget iterations=5"))
    await tick(runDir, deps)

    state = readState(runDir) as RunState
    expect(state.run.status).toBe("running")
    expect(state.run.stopReason).toBeUndefined()
    expect(state.budgetOrigin).toBe(origin)
    // Only the newly dispatched step counts; the window was not re-armed.
    expect(state.consumed.iterations).toBe(2)
    expect(eventNames(runDir).filter((name) => name === "budget_stop")).toHaveLength(budgetStops)
    expect(child.dispatches).toHaveLength(2)
    const swap = events(runDir).find((record) => record.event === "hot_swap")
    expect(swap?.iterations).toBe(1)
  })

  test("an unchanged file leaves the run paused and dispatching nothing", async () => {
    const source = `macro two
budget iterations=1
step implement tasks/alpha.md
step implement tasks/beta.md
`
    const { runDir, deps, child } = await boot(source)
    await tick(runDir, deps)
    await tick(runDir, deps)
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("paused")
    expect(state.run.stopReason).toBe("budget")
    expect(child.dispatches).toHaveLength(1)
  })

  test("a widened budget grants the do loop its next round on the same tick", async () => {
    const source = `macro live
budget iterations=1
do tasks(status=open) as item max_rounds=1 on_unmet stop
  step implement $item
until no_work_left
`
    const repo = tempRepo({ "a.md": task("a"), "b.md": task("b") })
    const { runDir, deps, child } = await boot(source, repo)
    await tick(runDir, deps)
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.run.status).toBe("paused")
    expect(state.run.stopReason).toBe("budget")
    expect(state.doLoops?.s1.iterations).toBe(1)

    writeSpec(repo, source.replace("budget iterations=1", "budget iterations=5"))
    await tick(runDir, deps)

    state = readState(runDir) as RunState
    expect(state.run.status).toBe("running")
    expect(state.run.stopReason).toBeUndefined()
    expect(state.doLoops?.s1.iterations).toBe(2)
    expect(state.doLoops?.s1.resumeAllowance).toBe(1)
    expect(eventNames(runDir)).not.toContain("do_unmet")
    expect(child.dispatches).toHaveLength(2)
  })
})
