import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { writeJsonAtomic } from "../src/atomic.js"
import { writeControl } from "../src/control.js"
import { writeAnswer } from "../src/inbox.js"
import { MacroParseError, parse } from "../src/language/parser.js"
import { render } from "../src/language/render.js"
import { startRun } from "../src/run.js"
import { createService } from "../src/service.js"
import { snapshotOf, type RunSnapshot } from "../src/snapshot.js"
import {
  mailboxPath,
  positionOf,
  readLog,
  readState,
  statePath,
  type RunState,
  type StepRecord,
} from "../src/state.js"
import { createTicker } from "../src/ticker.js"
import { tick } from "../src/tick.js"
import { FakeChild, FakeClock, makeDeps, makeService, tempRepo, writeSpec } from "./fake.js"

function task(name: string): string {
  return `---\nstatus: open\ndescription: ${name}\n---\n\n# ${name}\n`
}

function tree(names: string[], prefix = ""): Record<string, string> {
  return Object.fromEntries(
    names.map((name) => [prefix === "" ? `${name}.md` : `${prefix}/${name}.md`, task(name)]),
  )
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

/** Keep every child in flight until the test writes its mailbox by hand. */
function withhold(child: FakeChild): void {
  child.reply = () => null
}

function dispatchOf(child: FakeChild, stepId: string) {
  return child.dispatches.find((dispatch) => dispatch.stepId === stepId)
}

/** Write a mailbox return for a dispatched step, matching its session. */
function settle(
  runDir: string,
  child: FakeChild,
  stepId: string,
  summary = "ok",
  status: "ok" | "failed" = "ok",
): void {
  const dispatch = dispatchOf(child, stepId)
  if (!dispatch) throw new Error(`no dispatch for ${stepId}`)
  writeJsonAtomic(mailboxPath(runDir, stepId), {
    step: stepId,
    session: dispatch.sessionID,
    status,
    summary,
    artifacts: [],
  })
}

async function drive(
  runDir: string,
  deps: ReturnType<typeof makeDeps>,
  limit = 200,
): Promise<RunState> {
  for (let i = 0; i < limit; i++) {
    const state = readState(runDir) as RunState
    if (state.run.status === "done" || state.run.status === "stopped" || state.run.status === "failed") {
      return state
    }
    if (state.run.status === "awaiting_operator" || state.run.status === "paused") return state
    await tick(runDir, deps)
  }
  return readState(runDir) as RunState
}

describe("parallel grammar", () => {
  test("accepts parallel N and defaults to 1", () => {
    const three = parse(`macro p
foreach tasks(status=open) as task parallel 3
  step implement $task
end
`)
    const node = three.ast.body[0]
    expect(node.kind).toBe("foreach")
    if (node.kind === "foreach") expect(node.parallel).toBe(3)

    const plain = parse(`macro p
foreach tasks(status=open) as task
  step implement $task
end
`)
    const plainNode = plain.ast.body[0]
    if (plainNode.kind === "foreach") expect(plainNode.parallel).toBeUndefined()
  })

  test("rejects every invalid parallel form", () => {
    const bad = (line: string) =>
      expect(() =>
        parse(`macro p
${line}
  step implement tasks/a.md
end
`),
      ).toThrow(MacroParseError)
    bad("foreach tasks(status=open) as task parallel 0")
    bad("foreach tasks(status=open) as task parallel -2")
    bad("foreach tasks(status=open) as task parallel 2.5")
    bad("foreach tasks(status=open) as task parallel abc")
    bad("foreach tasks(status=open) as task parallel")
    bad("foreach tasks(status=open) as task parallel 2 extra")
    expect(() => parse("macro p\nstep implement tasks/a.md parallel 2\n")).toThrow(MacroParseError)
    expect(() =>
      parse(`macro p
repeat max_rounds=2 on_unmet stop
  step audit
until audit_stamped
`),
    ).not.toThrow()
    expect(() =>
      parse(`macro p
repeat max_rounds=2 on_unmet stop parallel 2
  step audit
until audit_stamped
`),
    ).toThrow(MacroParseError)
  })

  test("a foreach without as is an error while a do without as still defaults to task", () => {
    expect(() =>
      parse(`macro p
foreach tasks(status=open)
  step implement tasks/a.md
end
`),
    ).toThrow(MacroParseError)
    const doSpec = parse(`macro p
do tasks(status=open)
  step implement $task
until no_work_left
`)
    const node = doSpec.ast.body[0]
    if (node.kind === "do") expect(node.var).toBe("task")
  })

  test("round-trips parallel 3 and omits a width-1 clause", () => {
    const { ast } = parse(`macro p
foreach tasks(status=open) as task parallel 3
  step implement $task
end
`)
    expect(parse(render(ast)).ast).toEqual(ast)
    expect(render(ast)).toContain("parallel 3")

    const plain = parse(`macro p
foreach tasks(status=open) as task
  step implement $task
end
`)
    expect(render(plain.ast)).not.toContain("parallel")
  })
})

describe("bounded pool", () => {
  test("keeps three children in flight and dispatches the fourth on a return", async () => {
    const repo = tempRepo(tree(["a", "b", "c", "d"]))
    const { runDir, deps, child } = await boot(
      `macro pool
foreach tasks(status=open) as task parallel 3
  step implement $task
end
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toEqual(["s2@t1", "s2@t2", "s2@t3"])

    settle(runDir, child, "s2@t2")
    await tick(runDir, deps)
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toContain("s2@t4")
  })

  test("two sibling blocks of parallel 3 keep six in flight and refill per block", async () => {
    const repo = tempRepo()
    mkdirSync(join(repo, "tasks", "one"), { recursive: true })
    mkdirSync(join(repo, "tasks", "two"), { recursive: true })
    for (const name of ["a", "b", "c", "d"]) {
      writeFileSync(join(repo, "tasks", "one", `${name}.md`), task(name))
    }
    for (const name of ["e", "f", "g", "h"]) {
      writeFileSync(join(repo, "tasks", "two", `${name}.md`), task(name))
    }
    const { runDir, deps, child } = await boot(
      `macro pool
foreach files(glob=tasks/one/*.md) as f parallel 3
  step implement $f
end
foreach files(glob=tasks/two/*.md) as f parallel 3
  step implement $f
end
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    const ids = child.dispatches.map((dispatch) => dispatch.stepId)
    expect(ids).toEqual(["s2@t1", "s2@t2", "s2@t3", "s4@t1", "s4@t2", "s4@t3"])

    // The fourth item of the first block is dispatched only after that block
    // returns an instance, not after the second block's.
    settle(runDir, child, "s4@t1")
    await tick(runDir, deps)
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toContain("s4@t4")
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).not.toContain("s2@t4")
  })

  test("two sibling blocks with no parallel clause stay serial", async () => {
    const repo = tempRepo()
    mkdirSync(join(repo, "tasks", "one"), { recursive: true })
    mkdirSync(join(repo, "tasks", "two"), { recursive: true })
    for (const name of ["a", "b"]) writeFileSync(join(repo, "tasks", "one", `${name}.md`), task(name))
    for (const name of ["c", "d"]) writeFileSync(join(repo, "tasks", "two", `${name}.md`), task(name))
    const { runDir, deps, child } = await boot(
      `macro pool
foreach files(glob=tasks/one/*.md) as f
  step implement $f
end
foreach files(glob=tasks/two/*.md) as f
  step implement $f
end
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toEqual(["s2@t1"])
  })

  test("a step after a parallel foreach waits for every block instance", async () => {
    const repo = tempRepo(tree(["a", "b"]))
    const { runDir, deps, child } = await boot(
      `macro pool
foreach tasks(status=open) as task parallel 2
  step implement $task
end
step push
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toEqual(["s2@t1", "s2@t2"])
    settle(runDir, child, "s2@t1")
    await tick(runDir, deps)
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).not.toContain("s3")
    settle(runDir, child, "s2@t2")
    await tick(runDir, deps)
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toContain("s3")
  })

  test("a step before a nested foreach gates the nested block's first instance", async () => {
    const repo = tempRepo(tree(["a"]))
    mkdirSync(join(repo, "specs"), { recursive: true })
    writeFileSync(join(repo, "specs", "x.md"), "# x\n")
    const { runDir, deps, child } = await boot(
      `macro pool
foreach tasks(status=open) as task
  step implement $task
  foreach files(glob=specs/*.md) as f
    step review $f
  end
end
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    const ids = child.dispatches.map((dispatch) => dispatch.stepId)
    expect(ids).toEqual(["s2@t1"])
  })
})

describe("lane ordering and repeat rounds", () => {
  test("a repeat's rounds stay in order and its predicate reads document order, not arrival", async () => {
    const repo = tempRepo(tree(["a", "b"]))
    const { runDir, deps, child } = await boot(
      `macro pool
repeat max_rounds=2 on_unmet stop
  foreach tasks(status=open) as task parallel 2
    step audit $task
  end
until audit_stamped
step push
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toEqual(["s3@r1.t1", "s3@r1.t2"])

    // t2 (later document order) returns first, t1 later: the predicate must
    // read t2's "audited" as the round's last return, not t1's late arrival.
    settle(runDir, child, "s3@r1.t2", "audited")
    await tick(runDir, deps)
    settle(runDir, child, "s3@r1.t1", "pending review")
    await tick(runDir, deps)
    // The round met on t2's document-order return, so the step after the repeat
    // dispatches; a last-arrival predicate would read t1's "pending review".
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toContain("s4")
    settle(runDir, child, "s4")
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")
    // The exit at the deciding round records its not-run round-2 remainder.
    expect(state.steps["s3@r2.t1"].status).toBe("skipped")
    expect(state.steps["s3@r2.t2"].status).toBe("skipped")
  })

  test("a repeat over a parallel foreach dispatches no round-2 instance while round 1 is in flight", async () => {
    const repo = tempRepo(tree(["a", "b"]))
    const { runDir, deps, child } = await boot(
      `macro pool
repeat max_rounds=3 on_unmet stop
  foreach tasks(status=open) as task parallel 2
    step audit $task
  end
until audit_stamped
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toEqual(["s3@r1.t1", "s3@r1.t2"])
    settle(runDir, child, "s3@r1.t1", "pending review")
    await tick(runDir, deps)
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).not.toContain("s3@r2.t1")
  })

  test("a met repeat round exits before its sibling dispatches the next round", async () => {
    const repo = tempRepo(tree(["a", "b"]))
    const { runDir, deps, child } = await boot(
      `macro pool
foreach tasks(status=open) as task parallel 2
  repeat max_rounds=3 on_unmet stop
    step audit $task
  until audit_stamped
end
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toEqual(["s3@t1.r1", "s3@t2.r1"])
    settle(runDir, child, "s3@t1.r1", "audited")
    settle(runDir, child, "s3@t2.r1", "audited")
    await tick(runDir, deps)
    // t2's reset waits on the ordered-action gate that t1's just-exited repeat
    // opened; its met round must be decided anyway, so round two never runs.
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toEqual(["s3@t1.r1", "s3@t2.r1"])
    const state = readState(runDir) as RunState
    expect(state.decidedRounds).toContain("s2|t1#1")
    expect(state.decidedRounds).toContain("s2|t2#1")
  })

  test("a sibling's pending round never releases a met round's successor", async () => {
    const repo = tempRepo(tree(["a", "b"]))
    const { runDir, deps, child } = await boot(
      `macro pool
foreach tasks(status=open) as task parallel 2
  repeat max_rounds=3 on_unmet stop
    step audit $task
  until audit_stamped
end
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toEqual(["s3@t1.r1", "s3@t2.r1"])
    // The earlier item stays in flight across several ticks and keeps the
    // ordered-action gate closed while the later item's round already met.
    settle(runDir, child, "s3@t2.r1", "audited")
    for (let i = 0; i < 3; i++) await tick(runDir, deps)
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toEqual(["s3@t1.r1", "s3@t2.r1"])
    const state = readState(runDir) as RunState
    expect(state.decidedRounds).toContain("s2|t2#1")
    expect(state.steps["s3@t2.r2"].status).toBe("skipped")
    expect(state.steps["s3@t2.r3"].status).toBe("skipped")
  })

  test("a retrying failure holds its repeat round undecided and runs no next round", async () => {
    const repo = tempRepo(tree(["a", "b"]))
    const { runDir, deps, child, clock } = await boot(
      `macro pool
foreach tasks(status=open) as task parallel 2
  repeat max_rounds=2 on_unmet stop
    step audit $task on_error retry(1)
  until audit_stamped
end
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toEqual(["s3@t1.r1", "s3@t2.r1"])
    // t1 stays in flight, so t2's failure action waits on the ordered gate and
    // its record keeps `owedAction: "failure"` unsettled.
    settle(runDir, child, "s3@t2.r1", "boom", "failed")
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.steps["s3@t2.r1"].owedAction).toBe("failure")
    expect(state.steps["s3@t2.r1"].settledActionApplied).toBe(false)
    expect(state.decidedRounds ?? []).not.toContain("s2|t2#1")
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).not.toContain("s3@t2.r2")

    // Opening the gate applies the retry, which re-runs the same round's step
    // instead of releasing the next round.
    settle(runDir, child, "s3@t1.r1", "audited")
    await tick(runDir, deps)
    clock.advance(60_000)
    await tick(runDir, deps)
    const ids = child.dispatches.map((dispatch) => dispatch.stepId)
    expect(ids.filter((id) => id === "s3@t2.r1")).toHaveLength(2)
    expect(ids).not.toContain("s3@t2.r2")
  })

  test("an undecided round never dispatches its successor beside a gated skip", async () => {
    const repo = tempRepo(tree(["a", "b"]))
    const { runDir, deps, child } = await boot(
      `macro pool
foreach tasks(status=open) as task parallel 2
  repeat max_rounds=2 on_unmet stop
    step audit $task on_error skip
  until audit_stamped
end
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toEqual(["s3@t1.r1", "s3@t2.r1"])
    // t1 stays in flight, so t2's skip waits on the ordered gate: its round is
    // not decided, and round two must not dispatch ahead of the skip that will
    // abandon the rest of t2's work item.
    settle(runDir, child, "s3@t2.r1", "boom", "failed")
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.steps["s3@t2.r1"].owedAction).toBe("failure")
    expect(state.decidedRounds ?? []).not.toContain("s2|t2#1")
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).not.toContain("s3@t2.r2")

    // Opening the gate applies the skip, which abandons t2's round two.
    settle(runDir, child, "s3@t1.r1", "audited")
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.steps["s3@t2.r1"].status).toBe("skipped")
    expect(state.steps["s3@t2.r2"].status).toBe("skipped")
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).not.toContain("s3@t2.r2")
  })

  test("a gated skip holds a failing item's later steps until the sibling settles", async () => {
    const repo = tempRepo(tree(["a", "b"]))
    const { runDir, deps, child } = await boot(
      `macro pool
foreach tasks(status=open) as task parallel 2
  step select $task on_error skip
  step implement $task
  step audit $task
end
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toEqual(["s2@t1", "s2@t2"])
    // The later item fails its first step while the earlier item's step stays
    // dispatched, so the ordered-action gate keeps the skip unapplied.
    settle(runDir, child, "s2@t2", "boom", "failed")
    for (let i = 0; i < 3; i++) await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.steps["s2@t2"].owedAction).toBe("failure")
    expect(state.steps["s2@t2"].settledActionApplied).toBe(false)
    let ids = child.dispatches.map((dispatch) => dispatch.stepId)
    expect(ids).not.toContain("s3@t2")
    expect(ids).not.toContain("s4@t2")
    expect(ids).toEqual(["s2@t1", "s2@t2"])

    // Once the sibling's steps settle and the gate opens, the skip applies to
    // the failing item's remaining steps and the run continues.
    settle(runDir, child, "s2@t1", "selected")
    await tick(runDir, deps)
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).not.toContain("s3@t2")
    settle(runDir, child, "s3@t1", "implemented")
    await tick(runDir, deps)
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).not.toContain("s3@t2")
    settle(runDir, child, "s4@t1", "audited")
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.steps["s2@t2"].status).toBe("skipped")
    expect(state.steps["s3@t2"].status).toBe("skipped")
    expect(state.steps["s4@t2"].status).toBe("skipped")
    ids = child.dispatches.map((dispatch) => dispatch.stepId)
    expect(ids).not.toContain("s3@t2")
    expect(ids).not.toContain("s4@t2")
    expect(ids).toContain("s3@t1")
    expect(ids).toContain("s4@t1")
    expect(state.run.status).toBe("done")
  })

  test("a serial item's skip still skips its remaining steps in the same tick", async () => {
    const repo = tempRepo(tree(["a", "b"]))
    const { runDir, deps, child } = await boot(
      `macro pool
foreach tasks(status=open) as task
  step select $task on_error skip
  step implement $task
end
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toEqual(["s2@t1"])
    settle(runDir, child, "s2@t1", "boom", "failed")
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps["s2@t1"].status).toBe("skipped")
    expect(state.steps["s3@t1"].status).toBe("skipped")
    const ids = child.dispatches.map((dispatch) => dispatch.stepId)
    expect(ids).not.toContain("s3@t1")
    expect(ids).toContain("s2@t2")
  })

  test("a gated retry-skip holds the item's later steps until the retry re-pends", async () => {
    const repo = tempRepo(tree(["a", "b"]))
    const { runDir, deps, child, clock } = await boot(
      `macro pool
foreach tasks(status=open) as task parallel 2
  step select $task on_error retry(1) skip
  step implement $task
end
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toEqual(["s2@t1", "s2@t2"])
    settle(runDir, child, "s2@t2", "boom", "failed")
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.steps["s2@t2"].owedAction).toBe("failure")
    expect(state.steps["s2@t2"].settledActionApplied).toBe(false)
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).not.toContain("s3@t2")

    // Settling the sibling's steps opens the gate; the retry re-pends the
    // failing step and its later step stays held behind the retry.
    settle(runDir, child, "s2@t1", "selected")
    await tick(runDir, deps)
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).not.toContain("s3@t2")
    settle(runDir, child, "s3@t1", "implemented")
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.steps["s2@t2"].status).toBe("pending")
    expect(state.steps["s2@t2"].retries).toBe(1)
    expect(state.steps["s2@t2"].settledActionApplied).toBe(true)
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).not.toContain("s3@t2")

    clock.advance(60_000)
    await tick(runDir, deps)
    const ids = child.dispatches.map((dispatch) => dispatch.stepId)
    expect(ids.filter((id) => id === "s2@t2")).toHaveLength(2)
    expect(ids).not.toContain("s3@t2")
  })

  test("a gated stop holds the item's later steps and stops the run once the gate opens", async () => {
    const repo = tempRepo(tree(["a", "b"]))
    const { runDir, deps, child } = await boot(
      `macro pool
foreach tasks(status=open) as task parallel 2
  step select $task on_error stop
  step implement $task
end
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toEqual(["s2@t1", "s2@t2"])
    settle(runDir, child, "s2@t2", "boom", "failed")
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.run.status).toBe("running")
    expect(state.steps["s2@t2"].owedAction).toBe("failure")
    expect(state.steps["s2@t2"].settledActionApplied).toBe(false)
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).not.toContain("s3@t2")

    settle(runDir, child, "s2@t1", "selected")
    await tick(runDir, deps)
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).not.toContain("s3@t2")
    settle(runDir, child, "s3@t1", "implemented")
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.run.status).toBe("stopped")
    expect(state.run.stopReason).toBe("on_error")
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).not.toContain("s3@t2")
  })

  test("a top-level repeat runs its rounds one at a time", async () => {
    const { runDir, deps, child } = await boot(`macro pool
repeat max_rounds=3 on_unmet stop
  step audit
until audit_stamped
`)
    withhold(child)
    await tick(runDir, deps)
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toEqual(["s2@r1"])
    settle(runDir, child, "s2@r1", "pending review")
    await tick(runDir, deps)
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toEqual(["s2@r1", "s2@r2"])
  })

  test("an outer parallel block caps a nested parallel block at its own width", async () => {
    const repo = tempRepo(tree(["a", "b", "c"]))
    mkdirSync(join(repo, "specs"), { recursive: true })
    for (const name of ["x", "y", "z"]) writeFileSync(join(repo, "specs", `${name}.md`), "# s\n")
    const { runDir, deps, child } = await boot(
      `macro pool
foreach tasks(status=open) as task parallel 4
  foreach files(glob=specs/*.md) as f parallel 2
    step review $f
  end
end
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    const ids = child.dispatches.map((dispatch) => dispatch.stepId)
    // Two items of the first outer item's inner block, and no more than two of
    // that one inner instantiation, while the outer subtree never exceeds four.
    expect(ids.filter((id) => id.startsWith("s3@t1"))).toHaveLength(2)
    expect(ids.length).toBeLessThanOrEqual(4)
  })

  test("a serial outer block caps a nested parallel block to one item at a time", async () => {
    const repo = tempRepo(tree(["a", "b"]))
    mkdirSync(join(repo, "specs"), { recursive: true })
    for (const name of ["x", "y", "z"]) writeFileSync(join(repo, "specs", `${name}.md`), "# s\n")
    const { runDir, deps, child } = await boot(
      `macro pool
foreach tasks(status=open) as task
  foreach files(glob=specs/*.md) as f parallel 3
    step review $f
  end
end
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    // The outer block's default width 1 caps everything it encloses, so only
    // one child of the first item's inner parallel block is in flight at a time.
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toEqual(["s3@t1.t1"])

    settle(runDir, child, "s3@t1.t1")
    await tick(runDir, deps)
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toEqual(["s3@t1.t1", "s3@t1.t2"])

    settle(runDir, child, "s3@t1.t2")
    await tick(runDir, deps)
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toEqual([
      "s3@t1.t1",
      "s3@t1.t2",
      "s3@t1.t3",
    ])

    settle(runDir, child, "s3@t1.t3")
    await tick(runDir, deps)
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toContain("s3@t2.t1")
  })

  test("a do body's parallel foreach keeps two of its children in flight", async () => {
    const repo = tempRepo(tree(["a", "b", "c"]))
    const { runDir, deps, child } = await boot(
      `macro pool
do files(glob=tasks/*.md) as group
  foreach tasks(status=open) as task parallel 2
    step implement $task
  end
until no_work_left
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toEqual(["s3@w1.t1", "s3@w1.t2"])
  })
})

describe("budget, counters, and completion", () => {
  test("iterations never exceed the budget at any dispatch", async () => {
    const repo = tempRepo(tree(["a", "b", "c", "d"]))
    const { runDir, deps, child } = await boot(
      `macro pool
budget iterations=2
foreach tasks(status=open) as task parallel 3
  step implement $task
end
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(child.dispatches).toHaveLength(2)
    expect(state.consumed.iterations).toBe(2)
    expect(state.run.status).toBe("paused")
    expect(state.run.stopReason).toBe("budget")
    const events = readFileSync(join(runDir, "log.jsonl"), "utf8")
    expect(events).toContain('"event":"budget_stop"')
  })

  test("completeRun waits for the last in-flight child", async () => {
    const repo = tempRepo(tree(["a", "b"]))
    const { runDir, deps, child } = await boot(
      `macro pool
foreach tasks(status=open) as task parallel 2
  step implement $task
end
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    settle(runDir, child, "s2@t1")
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.run.status).toBe("running")
    expect(positionOf(state)).toBe(1)
    settle(runDir, child, "s2@t2")
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.run.status).toBe("done")
  })

  test("a pending record in backoff keeps the run open", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, deps, child } = await boot(
      `macro pool
step implement tasks/a.md on_error retry(1) stop
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    settle(runDir, child, "s1", "boom", "failed")
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("running")
    expect(state.steps.s1.status).toBe("pending")
  })
})

describe("stop, pause, and park with children in flight", () => {
  test("an operator stop abandons and interrupts the dispatched children with no written return", async () => {
    const repo = tempRepo(tree(["a", "b", "c"]))
    const { runDir, deps, child, clock } = await boot(
      `macro pool
foreach tasks(status=open) as task parallel 3
  step implement $task
end
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    writeControl(runDir, "stop", clock.now())
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("stopped")
    for (const id of ["s2@t1", "s2@t2", "s2@t3"]) {
      expect(state.steps[id].status).toBe("abandoned")
    }
    expect(child.interrupted.sort()).toEqual(["child-1", "child-2", "child-3"])
  })

  test("a pause lets in-flight returns land and settles them to done", async () => {
    const repo = tempRepo(tree(["a", "b"]))
    const { runDir, deps, child, clock } = await boot(
      `macro pool
foreach tasks(status=open) as task parallel 2
  step implement $task
end
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    writeControl(runDir, "pause", clock.now())
    await tick(runDir, deps)
    expect((readState(runDir) as RunState).run.status).toBe("paused")
    settle(runDir, child, "s2@t1")
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps["s2@t1"].status).toBe("done")
    expect(child.dispatches).toHaveLength(2)
  })

  test("a parked lane still settles another lane's return and holds new dispatch", async () => {
    const repo = tempRepo(tree(["a", "b"]))
    const { runDir, deps, child } = await boot(
      `macro pool
foreach tasks(status=open) as task parallel 2
  step implement $task on_error stop
end
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    // t1 returns a question; t2 returns a failure in the same tick.
    const d1 = dispatchOf(child, "s2@t1")
    const d2 = dispatchOf(child, "s2@t2")
    if (!d1 || !d2) throw new Error("missing dispatch")
    writeJsonAtomic(mailboxPath(runDir, "s2@t1"), {
      step: "s2@t1",
      session: d1.sessionID,
      status: "ok",
      summary: "need a decision",
      artifacts: [],
      question: { text: "Which?" },
    })
    writeJsonAtomic(mailboxPath(runDir, "s2@t2"), {
      step: "s2@t2",
      session: d2.sessionID,
      status: "failed",
      summary: "boom",
      artifacts: [],
    })
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps["s2@t1"].status).toBe("parked")
    expect(state.steps["s2@t2"].status).toBe("failed")
    expect(state.run.status).toBe("stopped")
    expect(child.dispatches).toHaveLength(2)
  })
})

describe("bound clock across a parked lane", () => {
  const POOL = `macro pool
foreach tasks(status=open) as task parallel 2
  step implement $task bound=1s
end
`

  /** Dispatch both lanes, then park t1 on a question with t2 still in flight. */
  async function parkedWithSibling() {
    const repo = tempRepo(tree(["a", "b"]))
    const booted = await boot(POOL, repo)
    withhold(booted.child)
    await tick(booted.runDir, booted.deps)
    expect(booted.child.dispatches.map((dispatch) => dispatch.stepId)).toEqual([
      "s2@t1",
      "s2@t2",
    ])
    const dispatch = dispatchOf(booted.child, "s2@t1")
    if (!dispatch) throw new Error("no dispatch for s2@t1")
    writeJsonAtomic(mailboxPath(booted.runDir, "s2@t1"), {
      step: "s2@t1",
      session: dispatch.sessionID,
      status: "ok",
      summary: "need a decision",
      artifacts: [],
      question: { text: "Which?" },
    })
    await tick(booted.runDir, booted.deps)
    const state = readState(booted.runDir) as RunState
    expect(state.run.status).toBe("awaiting_operator")
    expect(state.steps["s2@t1"].status).toBe("parked")
    expect(state.steps["s2@t2"].status).toBe("dispatched")
    return booted
  }

  test("the park instant opens the sibling's excluded interval", async () => {
    const { runDir, deps, clock } = await parkedWithSibling()

    // The sibling's raw age is now well past its bound, but the park instant
    // already opened its interval, so the bound never fires.
    clock.advance(5_000)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps["s2@t2"].status).toBe("dispatched")
    const lost = readLog(runDir, 0)
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((entry) => entry.event === "bound_overrun" && entry.step === "s2@t2")
    expect(lost).toHaveLength(0)
  })

  test("the sibling's interval closes when the answered run resumes, then its bound applies", async () => {
    const { runDir, deps, child, clock } = await parkedWithSibling()
    clock.advance(5_000)
    await tick(runDir, deps)

    clock.advance(1_000)
    writeAnswer(runDir, {
      id: "s2@t1",
      answer: "go",
      by: "operator",
      at: new Date(clock.now()).toISOString(),
    })
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.run.status).toBe("running")
    expect(state.steps["s2@t2"].status).toBe("dispatched")

    // The next tick observes no wait and closes the sibling's interval.
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.steps["s2@t2"].boundPausedAt).toBeUndefined()

    clock.advance(2_000)
    await tick(runDir, deps)
    const lost = readLog(runDir, 0)
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((entry) => entry.event === "bound_overrun" && entry.step === "s2@t2")
    expect(lost).toHaveLength(1)
    // The bound kill re-dispatched the sibling once, as any overrun does.
    expect(child.dispatches.filter((dispatch) => dispatch.stepId === "s2@t2")).toHaveLength(2)
  })
})

describe("v1 migration and derived position", () => {
  test("a v1 state backfills jumped-over records skipped and the cursor record pending", async () => {
    const repo = tempRepo(tree(["a", "b", "c"]))
    const spec = `macro pool
foreach tasks(status=open) as task
  step implement $task
end
`
    const started = await startRun({
      specPath: writeSpec(repo, spec),
      repo,
      agent: "build",
      originSessionID: "o",
      deps: makeDeps(new FakeClock(), new FakeChild()),
    })
    const raw = JSON.parse(readFileSync(statePath(started.runDir), "utf8")) as Record<string, unknown>
    raw.version = 1
    raw.cursor = 2
    raw.steps = {}
    writeJsonAtomic(statePath(started.runDir), raw)
    const before = readFileSync(statePath(started.runDir))
    const loaded = readState(started.runDir) as RunState
    expect(loaded.steps["s2@t1"].status).toBe("skipped")
    expect(loaded.steps["s2@t2"].status).toBe("skipped")
    expect(loaded.steps["s2@t3"].status).toBe("pending")
    // A read is not a write: the on-disk document keeps its legacy cursor.
    expect(readFileSync(statePath(started.runDir))).toEqual(before)
  })

  test("status and snapshot read a v1 state's backfilled records without writing it", async () => {
    const repo = tempRepo(tree(["a", "b", "c"]))
    const { runDir, runId, deps } = await boot(
      `macro pool
foreach tasks(status=open) as task
  step implement $task
end
`,
      repo,
    )
    const raw = JSON.parse(readFileSync(statePath(runDir), "utf8")) as Record<string, unknown>
    raw.version = 1
    raw.cursor = 2
    raw.steps = {}
    writeJsonAtomic(statePath(runDir), raw)
    const before = readFileSync(statePath(runDir))

    const service = makeService(deps, repo)
    const status = service.status({ run: runId, repo })
    expect("error" in status).toBe(false)
    expect((status as RunSnapshot).stepIndex).toBe(2)
    expect((status as RunSnapshot).currentStep?.id).toBe("s2@t3")
    const direct = snapshotOf(readState(runDir) as RunState, runDir, deps.clock.now())
    expect(direct.stepIndex).toBe(2)
    expect(direct.currentStep?.id).toBe("s2@t3")
    // Both reads backfill in memory only; the on-disk document is untouched.
    expect(readFileSync(statePath(runDir))).toEqual(before)

    await tick(runDir, deps)
    const upgraded = JSON.parse(readFileSync(statePath(runDir), "utf8")) as Record<string, unknown>
    expect(upgraded.cursor).toBeUndefined()
    expect(upgraded.stepIndex).toBeUndefined()
    expect(upgraded.position).toBeUndefined()
  })

  test("a resumed v1 run with no width keeps at most one child in flight", async () => {
    const repo = tempRepo(tree(["a", "b"]))
    const { runDir, deps, child } = await boot(
      `macro pool
foreach tasks(status=open) as task
  step implement $task
end
`,
      repo,
    )
    const raw = JSON.parse(readFileSync(statePath(runDir), "utf8")) as Record<string, unknown>
    raw.version = 1
    raw.cursor = 0
    raw.steps = {}
    raw.instances = (raw.instances as Array<Record<string, unknown>>).map((instance) => {
      const { parallel: _p, ...rest } = instance
      return rest
    })
    writeJsonAtomic(statePath(runDir), raw)
    withhold(child)
    await tick(runDir, deps)
    expect(child.dispatches).toHaveLength(1)
  })

  test("the upgraded state.json carries no cursor or other stored position", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, deps } = await boot(`macro pool
step implement tasks/a.md
`, repo)
    await tick(runDir, deps)
    const raw = JSON.parse(readFileSync(statePath(runDir), "utf8")) as Record<string, unknown>
    expect(raw.cursor).toBeUndefined()
    expect(raw.decidedRounds).toBeDefined()
  })

  test("a new run writes a record for every instance and a splice adds its records", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, deps, expansion } = await boot(`macro pool
step implement tasks/a.md
`, repo)
    const state = readState(runDir) as RunState
    for (const instance of expansion.instances) expect(state.steps[instance.id]).toBeDefined()
    await tick(runDir, deps)
  })
})

describe("ticker gate", () => {
  /** A promise a test resolves by hand, plus the signal that it was entered. */
  function hold(): { release: () => void; entered: Promise<void>; signalEntered: () => void } {
    let release: () => void = () => {}
    let signalEntered: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const entered = new Promise<void>((resolve) => {
      signalEntered = resolve
    })
    return {
      release,
      entered,
      signalEntered,
    }
  }

  test("a ticker tick overlapping a service resume on the same run dispatches no second copy", async () => {
    const repo = tempRepo(tree(["a", "b", "c"]))
    const clock = new FakeClock()
    const child = new FakeChild()
    const deps = makeDeps(clock, child)
    const started = await startRun({
      specPath: writeSpec(repo, `macro pool
foreach tasks(status=open) as task parallel 2
  step implement $task
end
`),
      repo,
      agent: "build",
      originSessionID: "origin-1",
      deps,
    })
    const { runDir, runId } = started
    withhold(child)
    await tick(runDir, deps)
    // Pause with two in flight, let one return, so a resume has one free slot.
    writeControl(runDir, "pause", clock.now())
    await tick(runDir, deps)
    settle(runDir, child, "s2@t1")
    await tick(runDir, deps)
    expect((readState(runDir) as RunState).steps["s2@t1"].status).toBe("done")

    const gate = hold()
    const original = child.create.bind(child)
    let first = true
    // Hold the resume's single dispatch until the overlapping calls have landed.
    let unblock: () => void = () => {}
    const blocked = new Promise<void>((resolve) => {
      unblock = resolve
    })
    child.create = async (input) => {
      if (first) {
        first = false
        gate.signalEntered()
        await blocked
      }
      return original(input)
    }

    writeControl(runDir, "resume", clock.now())
    const gated = createTicker(() => [runDir], deps)
    const service = createService(deps, repo, gated.tickOne)
    const ticking = gated.tick()
    await gate.entered
    const resumed = service.resume({ run: runId, repo })
    unblock()
    await ticking
    expect(await resumed).toEqual({ ok: true })

    const state = readState(runDir) as RunState
    expect(state.steps["s2@t3"].status).toBe("dispatched")
    expect(state.consumed.iterations).toBe(3)
    expect(child.dispatches.filter((dispatch) => dispatch.stepId === "s2@t3")).toHaveLength(1)
  })

  test("a ticker tick overlapping a newly started run's first dispatch dispatches no second copy", async () => {
    const repo = tempRepo(tree(["a", "b"]))
    const clock = new FakeClock()
    const child = new FakeChild()
    const deps = makeDeps(clock, child)
    const specPath = writeSpec(repo, `macro pool
foreach tasks(status=open) as task parallel 2
  step implement $task
end
`)
    const gate = hold()
    const original = child.create.bind(child)
    let first = true
    let unblock: () => void = () => {}
    const blocked = new Promise<void>((resolve) => {
      unblock = resolve
    })
    child.create = async (input) => {
      if (first) {
        first = false
        gate.signalEntered()
        await blocked
      }
      return original(input)
    }
    // The interval ticker discovers every run directory, including the one the
    // service just created before its own gated tick dispatches the first child.
    const listRuns = (): string[] => {
      try {
        return readdirSync(join(repo, ".macro-loop"))
          .filter((name) => name.startsWith("run-"))
          .map((name) => join(repo, ".macro-loop", name))
      } catch {
        return []
      }
    }
    const gated = createTicker(listRuns, deps)
    const service = createService(deps, repo, gated.tickOne)

    const running = service.run({ spec: specPath, agent: "build" })
    await gate.entered
    const overlapped = await gated.tick()
    unblock()
    await running

    expect(overlapped).toBe(false)
    const runDir = listRuns()[0]
    const state = readState(runDir) as RunState
    expect(state.consumed.iterations).toBe(2)
    expect(child.dispatches).toHaveLength(2)
    for (const id of ["s2@t1", "s2@t2"]) {
      expect(child.dispatches.filter((dispatch) => dispatch.stepId === id)).toHaveLength(1)
    }
  })

  test("the CLI and the shared test service build the service with the injected gate", () => {
    const cli = readFileSync(join(import.meta.dir, "..", "src", "cli.ts"), "utf8")
    expect(cli).toContain("createTicker")
    expect(cli).toMatch(/createService\(deps, repo, tickOne\)/)
    // The named test suites build their service through `makeService`, which is
    // the one helper that wires `createTicker`'s per-run gate into `createService`.
    const fake = readFileSync(join(import.meta.dir, "fake.ts"), "utf8")
    expect(fake).toContain("createTicker")
    expect(fake).toMatch(/createService\(deps, repo, tickOne\)/)
    for (const name of ["cli.test.ts", "params.test.ts", "run-scope.test.ts"]) {
      expect(readFileSync(join(import.meta.dir, name), "utf8")).toContain("makeService")
    }
  })
})

describe("resume, park, and nested lanes", () => {
  test("a restart re-spawns none of three in-flight children and continues the pool", async () => {
    const repo = tempRepo(tree(["a", "b", "c", "d"]))
    const { runDir, deps, child, clock } = await boot(
      `macro pool
foreach tasks(status=open) as task parallel 3
  step implement $task
end
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    const before = child.dispatches.length
    for (const id of ["s2@t1", "s2@t2", "s2@t3"]) settle(runDir, child, id)

    // A fresh engine reads the same directory; every child has its own mailbox.
    const restarted = makeDeps(new FakeClock(clock.now()), child)
    await tick(runDir, restarted)
    const state = readState(runDir) as RunState
    for (const id of ["s2@t1", "s2@t2", "s2@t3"]) expect(state.steps[id].status).toBe("done")
    expect(state.steps["s2@t4"].status).toBe("dispatched")
    expect(child.dispatches).toHaveLength(before + 1)
  })

  test("answering a later lane first keeps the run awaiting; the last answer resumes it", async () => {
    const repo = tempRepo(tree(["a", "b"]))
    const { runDir, deps, child, clock } = await boot(
      `macro pool
foreach tasks(status=open) as task parallel 2
  step implement $task
end
`,
      repo,
    )
    child.reply = () => ({ status: "ok", summary: "question", question: { text: "Which?" } })
    await tick(runDir, deps)
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.run.status).toBe("awaiting_operator")
    expect(state.steps["s2@t1"].status).toBe("parked")
    expect(state.steps["s2@t2"].status).toBe("parked")

    clock.advance(1000)
    writeAnswer(runDir, {
      id: "s2@t2",
      answer: "later",
      by: "operator",
      at: new Date(clock.now()).toISOString(),
    })
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.run.status).toBe("awaiting_operator")
    expect(state.steps["s2@t1"].status).toBe("parked")

    clock.advance(1000)
    writeAnswer(runDir, {
      id: "s2@t1",
      answer: "earlier",
      by: "operator",
      at: new Date(clock.now()).toISOString(),
    })
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.run.status).not.toBe("awaiting_operator")
  })

  test("a run_backoff and a recover_fresh each let a sibling dispatch while they wait", async () => {
    const repo = tempRepo(tree(["a", "b"]))
    const { runDir, deps, child, clock } = await boot(
      `macro pool
foreach tasks(status=open) as task parallel 2
  step implement $task
end
`,
      repo,
    )
    child.failCreate = "provider circuit open"
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    // The first child backed off; the second still dispatched.
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toEqual(["s2@t2"])
    expect(state.steps["s2@t1"].status).toBe("pending")

    clock.advance(60 * 60 * 1000)
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.steps["s2@t1"].status).toBe("dispatched")
  })

  test("a higher-index failure waits for a lower in-flight sibling before it stops the run", async () => {
    const repo = tempRepo(tree(["a", "b"]))
    const { runDir, deps, child } = await boot(
      `macro pool
foreach tasks(status=open) as task parallel 2
  step implement $task on_error stop
end
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    settle(runDir, child, "s2@t2", "boom", "failed")
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.run.status).toBe("running")
    expect(state.steps["s2@t2"].status).toBe("failed")
    expect(state.steps["s2@t2"].settledActionApplied).toBe(false)

    settle(runDir, child, "s2@t1")
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.run.status).toBe("stopped")
    expect(state.run.stopReason).toBe("on_error")
  })

  test("a higher-index stop applies without waiting for an independent lower lane", async () => {
    const repo = tempRepo({ "a-1.md": task("a1"), "b-1.md": task("b1") })
    const { runDir, deps, child } = await boot(
      `macro overlap
foreach tasks(path=tasks/a-*.md) as a parallel 2
  step implement $a
  step commit $a
end
foreach tasks(path=tasks/b-*.md) as b parallel 2
  step implement $b on_error stop
end
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    // The lower lane's first step and the higher stop step both dispatch; the
    // lower lane's second step is lane-ordered behind its first.
    expect(dispatchOf(child, "s2@t1")).toBeDefined()
    expect(dispatchOf(child, "s5@t1")).toBeDefined()

    // The two blocks are independent parallel families, so the higher block's
    // stop settles now rather than waiting for the lower lane to drain, which
    // is what turned one lane's failure into a multi-hour stall.
    settle(runDir, child, "s5@t1", "boom", "failed")
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("stopped")
    expect(state.run.stopReason).toBe("on_error")
    expect(state.steps["s2@t1"].status).toBe("abandoned")
  })

  test("a skipped implement abandons its task without stopping on the review repeat", async () => {
    const ready = (name: string) => `---\nstatus: ready\ndescription: ${name}\n---\n\n# ${name}\n`
    const repo = tempRepo({ "a.md": ready("a"), "b.md": ready("b") })
    const { runDir, deps, child } = await boot(
      `macro tasks
foreach tasks(status=ready) as task
  step select on_error skip bound=30m
  repeat max_rounds=3 on_unmet abandon
    step implement on_error skip bound=3h
    step audit on_error skip bound=3h
  until audit_stamped
  step finish on_error skip bound=30m
  step commit on_error stop bound=30m
  repeat max_rounds=5 on_unmet stop
    step review on_error retry(1) bound=4h
    step commit on_error stop bound=30m
  until review_clean
end
`,
      repo,
    )
    child.reply = (context) => {
      const abandonedTask =
        context.stepId.includes("@t1") &&
        (context.stepId.startsWith("s4") || context.stepId.startsWith("s5"))
      if (abandonedTask) return { status: "failed", summary: "boom" }
      if (context.stepId.startsWith("s5")) return { status: "ok", summary: "audited clean" }
      if (context.stepId.startsWith("s9")) return { status: "ok", summary: "clean" }
      return { status: "ok", summary: "ok" }
    }
    const state = await drive(runDir, deps)
    expect(state.run.status).toBe("done")
    // Task 1 failed its implement/audit repeat and was abandoned. Its review
    // repeat must be skipped, not evaluated as an unmet round that stops the run.
    expect(state.steps["s4@t1.r1"].status).toBe("skipped")
    expect(state.steps["s9@t1.r1"]?.status).toBe("skipped")
    // Task 2 completed through review and commit.
    expect(state.steps["s4@t2.r1"].status).toBe("done")
    expect(state.steps["s9@t2.r1"].status).toBe("done")
  })

  test("a resume re-dispatches the failed record and preserves iterations and origin", async () => {
    const repo = tempRepo(tree(["a", "b"]))
    const { runDir, deps, child, clock } = await boot(
      `macro pool
foreach tasks(status=open) as task parallel 2
  step implement $task on_error stop
end
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    settle(runDir, child, "s2@t1", "ok")
    settle(runDir, child, "s2@t2", "boom", "failed")
    await tick(runDir, deps)
    const stopped = readState(runDir) as RunState
    expect(stopped.run.status).toBe("stopped")
    const origin = stopped.budgetOrigin
    const iterations = stopped.consumed.iterations
    const spent = stopped.spentTokens

    writeControl(runDir, "resume", clock.now())
    await tick(runDir, deps)
    const resumed = readState(runDir) as RunState
    expect(resumed.run.status).toBe("running")
    expect(resumed.consumed.consecutive_errors).toBe(0)
    // The resume keeps the prior count and adds exactly one re-dispatch.
    expect(resumed.consumed.iterations).toBe(iterations + 1)
    expect(resumed.spentTokens).toBe(spent)
    expect(resumed.budgetOrigin).toBe(origin)
    expect(resumed.steps["s2@t2"].status).toBe("dispatched")
  })

  test("a pooled on_unmet stop resume skips the repeat remainder and keeps its counters", async () => {
    const repo = tempRepo(tree(["a", "b"]))
    const { runDir, deps, child, clock } = await boot(
      `macro pool
repeat max_rounds=2 on_unmet stop
  foreach tasks(status=open) as task parallel 2
    step audit $task
  end
  repeat max_rounds=1 on_unmet stop
    step review
  until review_clean
until audit_stamped
step push
`,
      repo,
    )
    child.reply = (context) =>
      context.text.includes("Verb: audit")
        ? { status: "ok", summary: "audited" }
        : { status: "ok", summary: "pending review" }
    // Round 1 audits run together, then the inner review stops the run unmet.
    for (let i = 0; i < 6; i++) {
      const current = readState(runDir) as RunState
      if (current.run.status === "stopped") break
      await tick(runDir, deps)
    }
    const stopped = readState(runDir) as RunState
    expect(stopped.run.status).toBe("stopped")
    expect(stopped.run.stopReason).toBe("on_unmet")
    expect(stopped.steps["s3@r1.t1"].status).toBe("done")
    expect(stopped.steps["s3@r1.t2"].status).toBe("done")
    const origin = stopped.budgetOrigin
    const iterations = stopped.consumed.iterations
    const spent = stopped.spentTokens

    writeControl(runDir, "resume", clock.now())
    await tick(runDir, deps)
    const resumed = readState(runDir) as RunState
    // The outer repeat exits at its deciding round, so round 2 never runs.
    expect(resumed.steps["s3@r2.t1"].status).toBe("skipped")
    expect(resumed.steps["s3@r2.t2"].status).toBe("skipped")
    expect(resumed.consumed.consecutive_errors).toBe(0)
    expect(resumed.consumed.iterations).toBe(iterations + 1)
    expect(resumed.spentTokens).toBe(spent)
    expect(resumed.budgetOrigin).toBe(origin)
    // The step after the exited repeat becomes eligible.
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toContain("s6")
  })

  test("an answered repeat escalation leaves its remainder skipped and the next step eligible", async () => {
    const { runDir, deps, child, clock } = await boot(`macro pool
repeat max_rounds=2 on_unmet escalate
  step audit
until audit_stamped
step push
`)
    child.reply = () => ({ status: "ok", summary: "pending review" })
    await tick(runDir, deps)
    await tick(runDir, deps)
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.run.status).toBe("awaiting_operator")
    const parked = Object.values(state.steps).find((record) => record.status === "parked")
    if (!parked) throw new Error("no parked record")

    clock.advance(1000)
    writeAnswer(runDir, {
      id: parked.id,
      answer: "stop",
      by: "operator",
      at: new Date(clock.now()).toISOString(),
    })
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    // The answer ends the repeat; the step after it is eligible and dispatches.
    expect(state.steps["s2@r2"].status).toBe("done")
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toContain("s3")
  })

  test("a do body inside a parallel foreach respects the block width and keeps sibling do lanes distinct", async () => {
    const repo = tempRepo(tree(["a", "b"]))
    mkdirSync(join(repo, "specs"), { recursive: true })
    for (const name of ["x", "y"]) writeFileSync(join(repo, "specs", `${name}.md`), "# s\n")
    const { runDir, deps, child } = await boot(
      `macro pool
foreach tasks(status=open) as task parallel 2
  do files(glob=specs/*.md) as f
    step review $f
  until no_work_left
end
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    const ids = child.dispatches.map((dispatch) => dispatch.stepId)
    // Both outer items spliced their own `do` iteration, so two lanes run.
    expect(ids.filter((id) => id.startsWith("s3@t1.w1"))).toHaveLength(1)
    expect(ids.filter((id) => id.startsWith("s3@t2.w1"))).toHaveLength(1)
  })

  test("two sibling foreach blocks that each hold a do body keep distinct do lanes", async () => {
    const repo = tempRepo(tree(["a"]))
    mkdirSync(join(repo, "specs", "one"), { recursive: true })
    mkdirSync(join(repo, "specs", "two"), { recursive: true })
    for (const name of ["x", "y"]) writeFileSync(join(repo, "specs", "one", `${name}.md`), "# s\n")
    writeFileSync(join(repo, "specs", "two", "z.md"), "# s\n")
    const { runDir, deps, child } = await boot(
      `macro pool
foreach tasks(status=open) as task parallel 2
  do files(glob=specs/one/*.md) as f
    step review $f
  until no_work_left
end
foreach tasks(status=open) as task parallel 2
  do files(glob=specs/two/*.md) as f
    step review $f
  until no_work_left
end
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    const reviews = state.instances.filter((instance) => instance.verb === "review")
    // Each spliced review carries its own do frame's node id and `w` frame in the
    // lane key, so the two sibling blocks never share a lane.
    const first = reviews.find((instance) => instance.lane.includes("/s2/"))
    const second = reviews.find((instance) => instance.lane.includes("/s5/"))
    expect(first?.lane).toBe("s1/t1/s2/w1")
    expect(second?.lane).toBe("s4/t1/s5/w1")
    expect(new Set(reviews.map((instance) => instance.lane)).size).toBe(reviews.length)
  })

  test("a pause interrupted by a park answers back to paused, then a resume returns it to running", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, deps, child, clock } = await boot(
      `macro pool
step implement tasks/a.md
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    writeControl(runDir, "pause", clock.now())
    await tick(runDir, deps)
    expect((readState(runDir) as RunState).run.status).toBe("paused")

    // A return carrying a question parks the paused run.
    settle(runDir, child, "s1")
    const dispatch = dispatchOf(child, "s1")
    if (!dispatch) throw new Error("no dispatch")
    writeJsonAtomic(mailboxPath(runDir, "s1"), {
      step: "s1",
      session: dispatch.sessionID,
      status: "ok",
      summary: "question",
      artifacts: [],
      question: { text: "?" },
    })
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.run.status).toBe("awaiting_operator")

    clock.advance(1000)
    writeAnswer(runDir, {
      id: "s1",
      answer: "go",
      by: "operator",
      at: new Date(clock.now()).toISOString(),
    })
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.run.status).toBe("paused")
    expect(child.dispatches).toHaveLength(1)

    writeControl(runDir, "resume", clock.now())
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.run.status).toBe("running")
  })
})

describe("docs and module shape", () => {
  test("afterWorkItem is gone and the engine no longer describes a single-child step machine", () => {
    const tick = readFileSync(join(import.meta.dir, "..", "src", "tick.ts"), "utf8")
    expect(tick).not.toContain("afterWorkItem")
    expect(tick).not.toContain("advance the step machine by at most one child dispatch")
    expect(tick).toContain("settleAll")
    expect(tick).toContain("schedule")
  })
})

describe("sibling blocks with a nested block", () => {
  test("a sibling parallel block dispatches while the first block's nested instances run", async () => {
    const repo = tempRepo(tree(["a", "b"]))
    mkdirSync(join(repo, "specs"), { recursive: true })
    for (const name of ["x", "y"]) writeFileSync(join(repo, "specs", `${name}.md`), "# s\n")
    const { runDir, deps, child } = await boot(
      `macro pool
foreach tasks(status=open) as task parallel 3
  foreach files(glob=specs/*.md) as f
    step review $f
  end
end
foreach tasks(status=open) as task parallel 3
  step implement $task
end
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    const ids = child.dispatches.map((dispatch) => dispatch.stepId)
    expect(ids.some((id) => id.startsWith("s3@t1"))).toBe(true)
    expect(ids.some((id) => id.startsWith("s5@t1"))).toBe(true)
  })

  test("a sibling inner block dispatches when its item name matches a repeat-bearing sibling", async () => {
    const repo = tempRepo(tree(["a"]))
    mkdirSync(join(repo, "specs"), { recursive: true })
    writeFileSync(join(repo, "specs", "run.md"), "# s\n")
    const { runDir, deps, child } = await boot(
      `macro pool
foreach files(glob=specs/*.md) as scope parallel 3
  foreach tasks(status=open) as task
    repeat max_rounds=2 on_unmet abandon
      step implement $task
    until audit_stamped
  end
  foreach tasks(status=open) as task
    step review $task
  end
end
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    const ids = child.dispatches.map((dispatch) => dispatch.stepId)
    // Both inner blocks hold the same task `a`; the repeat-bearing block's
    // round frame must not make the second block look nested inside it.
    expect(ids.some((id) => id.startsWith("s4@t1"))).toBe(true)
    expect(ids.some((id) => id.startsWith("s6@t1"))).toBe(true)
  })
})

describe("document-order error streak", () => {
  async function twoLanes(first: "ok" | "failed", second: "ok" | "failed") {
    const repo = tempRepo(tree(["a", "b"]))
    const { runDir, deps, child } = await boot(
      `macro pool
foreach tasks(status=open) as task parallel 2
  step implement $task on_error retry(2)
end
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    settle(runDir, child, "s2@t1", first === "ok" ? "ok" : "boom", first === "ok" ? "ok" : "failed")
    settle(runDir, child, "s2@t2", second === "ok" ? "ok" : "boom", second === "ok" ? "ok" : "failed")
    await tick(runDir, deps)
    return readState(runDir) as RunState
  }

  test("a lower success then a higher failure counts one error", async () => {
    const state = await twoLanes("ok", "failed")
    expect(state.consumed.consecutive_errors).toBe(1)
  })

  test("a lower failure then a higher success resets the streak", async () => {
    const state = await twoLanes("failed", "ok")
    expect(state.consumed.consecutive_errors).toBe(0)
  })

  test("a skip resets the streak in document order", async () => {
    const repo = tempRepo(tree(["a", "b"]))
    const { runDir, deps, child } = await boot(
      `macro pool
foreach tasks(status=open) as task parallel 2
  step implement $task on_error skip
end
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    settle(runDir, child, "s2@t1", "boom", "failed")
    settle(runDir, child, "s2@t2", "boom", "failed")
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.consumed.consecutive_errors).toBe(0)
  })
})

describe("derived position surfaces", () => {
  test("snapshot and control report the derived position with N in flight", async () => {
    const repo = tempRepo(tree(["a", "b"]))
    const { runDir, deps, child } = await boot(
      `macro pool
foreach tasks(status=open) as task parallel 2
  step implement $task
end
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    const { snapshotOf } = await import("../src/snapshot.js")
    const { nextStepOf } = await import("../src/control.js")
    const snapshot = snapshotOf(state, runDir, deps.clock.now())
    expect(snapshot.stepIndex).toBe(0)
    expect(snapshot.currentStep?.id).toBe("s2@t1")
    expect(nextStepOf(state)?.id).toBe("s2@t1")
  })

  test("a v2 state carrying a legacy cursor backfills and re-dispatches from the cursor", async () => {
    const repo = tempRepo(tree(["a", "b", "c"]))
    const { runDir, deps, child } = await boot(
      `macro pool
foreach tasks(status=open) as task
  step implement $task
end
`,
      repo,
    )
    const raw = JSON.parse(readFileSync(statePath(runDir), "utf8")) as Record<string, unknown>
    raw.version = 2
    raw.cursor = 1
    raw.steps = {}
    writeJsonAtomic(statePath(runDir), raw)
    withhold(child)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps["s2@t1"].status).toBe("skipped")
    expect(state.steps["s2@t2"].status).toBe("dispatched")
    expect(state.steps["s2@t3"].status).toBe("pending")
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toEqual(["s2@t2"])
  })

  test("a skip marks the lane's remainder skipped and a lane-less skip marks only itself", async () => {
    const repo = tempRepo(tree(["a", "b"]))
    const { runDir, deps, child } = await boot(
      `macro pool
foreach tasks(status=open) as task
  step implement $task on_error skip
  step commit $task
end
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    settle(runDir, child, "s2@t1", "boom", "failed")
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps["s2@t1"].status).toBe("skipped")
    expect(state.steps["s3@t1"].status).toBe("skipped")
    expect(state.steps["s2@t2"].status).toBe("dispatched")

    const single = await boot(`macro one
step implement tasks/a.md on_error skip
`)
    withhold(single.child)
    await tick(single.runDir, single.deps)
    settle(single.runDir, single.child, "s1", "boom", "failed")
    await tick(single.runDir, single.deps)
    const singleState = readState(single.runDir) as RunState
    expect(singleState.steps.s1.status).toBe("skipped")
  })

  test("a step after a nested foreach in one item waits for the nested block", async () => {
    const repo = tempRepo(tree(["a"]))
    mkdirSync(join(repo, "specs"), { recursive: true })
    for (const name of ["x", "y"]) writeFileSync(join(repo, "specs", `${name}.md`), "# s\n")
    const { runDir, deps, child } = await boot(
      `macro pool
foreach tasks(status=open) as task
  foreach files(glob=specs/*.md) as f
    step review $f
  end
  step commit $task
end
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toEqual(["s3@t1.t1"])
    settle(runDir, child, "s3@t1.t1")
    await tick(runDir, deps)
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toEqual(["s3@t1.t1", "s3@t1.t2"])
    settle(runDir, child, "s3@t1.t2")
    await tick(runDir, deps)
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toContain("s4@t1")
  })
})

describe("policy stop and splice records", () => {
  test("a policy stop abandons and interrupts the other dispatched children", async () => {
    const repo = tempRepo(tree(["a", "b", "c"]))
    const { runDir, deps, child } = await boot(
      `macro pool
foreach tasks(status=open) as task parallel 3
  step implement $task on_error stop
end
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toEqual(["s2@t1", "s2@t2", "s2@t3"])

    settle(runDir, child, "s2@t2", "boom", "failed")
    await tick(runDir, deps)
    // The failure is gated behind t1, so nothing stops yet.
    let state = readState(runDir) as RunState
    expect(state.run.status).toBe("running")

    settle(runDir, child, "s2@t1")
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.run.status).toBe("stopped")
    expect(state.steps["s2@t3"].status).toBe("abandoned")
    expect(child.interrupted).toContain(dispatchOf(child, "s2@t3")?.sessionID as string)
  })

  test("a stop in one family applies while a sibling family still runs", async () => {
    const repo = tempRepo(tree(["a"]))
    mkdirSync(join(repo, "specs"), { recursive: true })
    writeFileSync(join(repo, "specs", "scope.md"), "# s\n")
    const { runDir, deps, child } = await boot(
      `macro pool
foreach files(glob=specs/*.md) as scope parallel 3
  foreach tasks(status=open) as task
    step review $task
  end
  foreach tasks(status=open) as task
    step implement $task on_error stop
  end
end
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    const ids = child.dispatches.map((dispatch) => dispatch.stepId)
    expect(ids).toHaveLength(2)

    // The second family's item fails while the first family's item is still
    // running. The two families are independent, so the stop applies now
    // instead of waiting for the other lane to drain.
    settle(runDir, child, ids[1], "boom", "failed")
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("stopped")
    expect(state.steps[ids[0]].status).toBe("abandoned")
  })

  test("a recover_fresh beside an eligible sibling lets the sibling dispatch", async () => {
    const repo = tempRepo(tree(["a", "b"]))
    const { runDir, deps, child } = await boot(
      `macro pool
foreach tasks(status=open) as task parallel 2
  step implement $task
end
`,
      repo,
    )
    child.failCreate = "session context limit exceeded"
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toEqual(["s2@t2"])
    expect(state.steps["s2@t1"].recoverFresh).toBe(true)
  })

  test("a spliced do iteration's instances get records when the splice lands", async () => {
    const repo = tempRepo(tree(["a"]))
    const { runDir, deps, child } = await boot(
      `macro pool
do tasks(status=open) as task
  step implement $task
until no_work_left
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps["s2@w1"]).toBeDefined()
    expect(state.steps["s2@w1"].status).toBe("dispatched")
  })
})

describe("one item's steps stay ordered inside a pool", () => {
  test("two items run concurrently while one item's implement, commit, and audit never overlap", async () => {
    const repo = tempRepo(tree(["a", "b"]))
    const { runDir, deps, child } = await boot(
      `macro pool
foreach tasks(status=open) as task parallel 2
  step implement $task
  step commit $task
  step audit $task
end
`,
      repo,
    )
    withhold(child)
    await tick(runDir, deps)
    // Both items start their implement together.
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toEqual(["s2@t1", "s2@t2"])

    settle(runDir, child, "s2@t1")
    settle(runDir, child, "s2@t2")
    await tick(runDir, deps)
    // Each item advances to its own commit; no audit before a commit.
    const ids = child.dispatches.map((dispatch) => dispatch.stepId)
    expect(ids).toContain("s3@t1")
    expect(ids).toContain("s3@t2")
    expect(ids).not.toContain("s4@t1")

    settle(runDir, child, "s3@t1")
    await tick(runDir, deps)
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).toContain("s4@t1")
    expect(child.dispatches.map((dispatch) => dispatch.stepId)).not.toContain("s4@t2")
  })
})
