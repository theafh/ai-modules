import { describe, expect, setDefaultTimeout, test } from "bun:test"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expand } from "../src/expander.js"
import { readQuestion } from "../src/inbox.js"
import { parse } from "../src/language/parser.js"
import { promptHash, renderPrompt, resolveArgs } from "../src/prompt.js"
import { createService } from "../src/service.js"
import { rpcHandlers } from "../src/rpc.js"
import { macroTools, type MacroToolContext } from "../src/tool.js"
import { defaultMacroRoots } from "../src/macros.js"
import { dryRun, startRun } from "../src/run.js"
import { readState, statePath, type RunState } from "../src/state.js"
import { tick } from "../src/tick.js"
import { FakeChild, FakeClock, makeDeps, makeService, tempRepo, writeSpec } from "./fake.js"

// These tests launch the CLI as a subprocess, and its startup alone can pass
// Bun's five-second default while the machine is busy.
setDefaultTimeout(30_000)

const BIN = join(import.meta.dir, "..", "bin", "macro.ts")
const SHIPPED = join(import.meta.dir, "..", "specs", "single-task-implement-audit.macro")

function cli(args: string[], cwd: string) {
  const registry = mkdtempSync(join(tmpdir(), "macro-loop-params-registry-"))
  const result = Bun.spawnSync(["bun", BIN, ...args], {
    cwd,
    env: { ...process.env, MACRO_LOOP_REGISTRY_DIR: registry },
    stdout: "pipe",
    stderr: "pipe",
  })
  return {
    code: result.exitCode ?? 1,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  }
}

async function start(
  repo: string,
  source: string,
  params?: Record<string, string>,
  name = "run.macro",
) {
  const clock = new FakeClock()
  const child = new FakeChild()
  const deps = makeDeps(clock, child)
  const specPath = writeSpec(repo, source, name)
  const started = await startRun({
    specPath,
    repo,
    agent: "build",
    originSessionID: "origin-1",
    deps,
    ...(params !== undefined ? { params } : {}),
  })
  return { repo, clock, child, deps, specPath, ...started }
}

describe("parameterized selectors", () => {
  test("a selector placeholder resolves to the supplied value, not a literal $ glob", () => {
    const repo = tempRepo({ "foo.md": "---\nstatus: open\ndescription: f\n---\n\n# F\n" })
    const { ast } = parse(`macro one
param task_file
foreach files(glob=tasks/$task_file.md) as target
  step implement
end
`)
    const expansion = expand(ast, repo, { task_file: "foo" })
    expect(expansion.workSet.map((item) => item.id)).toEqual(["tasks/foo.md"])
    const foreach = ast.body[0]
    if (foreach.kind !== "foreach") throw new Error("expected foreach")
    expect(expansion.workSets[foreach.id].map((item) => item.id)).toEqual(["tasks/foo.md"])
  })
})

describe("foreach variable substitution", () => {
  test("an enclosing foreach variable resolves in a nested selector and an ask text", () => {
    const repo = tempRepo({ "alpha.md": "---\nstatus: open\ndescription: a\n---\n" })
    const { ast } = parse(`macro one
foreach files(glob=tasks/*.md) as outer
  foreach files(glob=$outer) as inner
    step implement $inner
  end
  ask "work on $outer"
end
`)
    const expansion = expand(ast, repo)
    expect(expansion.workSet.map((item) => item.id)).toEqual(["tasks/alpha.md"])

    const outer = ast.body[0]
    if (outer.kind !== "foreach") throw new Error("expected foreach")
    const inner = outer.body[0]
    if (inner.kind !== "foreach") throw new Error("expected nested foreach")
    // The inner selector sees the outer item, not a literal `$outer` glob.
    expect(expansion.workSets[inner.id].map((item) => item.id)).toEqual(["tasks/alpha.md"])

    const ask = expansion.instances.find((instance) => instance.verb === "ask")
    expect(ask?.askText).toBe("work on tasks/alpha.md")
    const implement = expansion.instances.find((instance) => instance.verb === "implement")
    expect(resolveArgs(implement!, {})).toEqual(["tasks/alpha.md"])
  })
})

describe("escapes", () => {
  test("\\$ renders a literal $ in ask text and a selector value", () => {
    const repo = tempRepo()
    writeFileSync(join(repo, "$x"), "literal\n")
    const { ast } = parse(`macro one
ask "keep \\$HOME in mind"
foreach files(glob=\\$x) as target
  step implement
end
`)
    const expansion = expand(ast, repo)
    const ask = expansion.instances[0]
    expect(ask.askText).toBe("keep $HOME in mind")
    const foreach = ast.body[1]
    if (foreach.kind !== "foreach") throw new Error("expected foreach")
    expect(expansion.workSets[foreach.id].map((item) => item.path)).toEqual(["$x"])
  })
})

describe("ask text substitution", () => {
  test("expands $task_file in an ask text and parks the resolved question", async () => {
    const { ast } = parse(`macro one
param task_file
ask "implement $task_file"
step implement
`)
    const expanded = expand(ast, tempRepo(), { task_file: "foo" })
    expect(expanded.instances[0].askText).toBe("implement foo")

    const { runDir, deps } = await start(
      tempRepo(),
      `macro one
param task_file
ask "implement $task_file"
step implement
`,
      { task_file: "foo" },
    )
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("awaiting_operator")
    const question = readQuestion(runDir, "s1")
    expect(question?.question).toBe("implement foo")
    expect(question?.question).not.toContain("$task_file")
  })
})

describe("persisted parameter values", () => {
  test("startRun persists paramValues on state.json and spec.json beside params", async () => {
    const { runDir } = await start(
      tempRepo(),
      `macro one
param task_file
foreach files(glob=tasks/$task_file.md) as target
  step implement $task_file
end
`,
      { task_file: "foo" },
    )
    const state = JSON.parse(readFileSync(statePath(runDir), "utf8")) as RunState
    expect(state.run.paramValues).toEqual({ task_file: "foo" })
    const spec = JSON.parse(readFileSync(join(runDir, "spec.json"), "utf8")) as {
      params: unknown
      paramValues: unknown
    }
    expect(spec.paramValues).toEqual({ task_file: "foo" })
    expect(spec.params).toEqual([{ name: "task_file" }])
  })

  test("a resume re-renders the same brief from the persisted value", async () => {
    const { runDir, deps, child, repo } = await start(
      tempRepo(),
      `macro one
param task_file
step implement $task_file
`,
      { task_file: "foo" },
    )
    await tick(runDir, deps)
    const first = child.last()
    if (!first) throw new Error("no dispatch")
    expect(first.text).toContain("Arguments: foo")
    const hash = (readState(runDir) as RunState).steps.s1.promptHash

    // A plugin restart ticks the same run directory with the same child set.
    const restarted = makeDeps(new FakeClock(deps.clock.now()), child)
    await tick(runDir, restarted)
    expect(child.dispatches).toHaveLength(1)

    const state = readState(runDir) as RunState
    expect(state.run.paramValues).toEqual({ task_file: "foo" })
    const instance = state.instances[0]
    expect(resolveArgs(instance, state.run.paramValues ?? {})).toEqual(["foo"])
    expect(promptHash(instance, state.run.paramValues ?? {})).toBe(hash as string)
    expect(repo).toBeDefined()
  })
})

describe("prompt step brief", () => {
  test("resolves a placeholder in the instruction and emits Instruction with no Arguments line", async () => {
    const repo = tempRepo({ "a.md": "---\nstatus: open\ndescription: a\n---\n\n# A\n" })
    const { runDir, deps, child } = await start(
      repo,
      `macro prompt-brief
param goal default="checks"
foreach tasks(status=open) as task
  step prompt "work on $task for $goal"
end
`,
    )
    await tick(runDir, deps)
    const dispatch = child.last()
    if (!dispatch) throw new Error("no dispatch")
    const brief = dispatch.text
    expect(brief).toContain("Verb: prompt")
    expect(brief).toContain("Instruction: work on a for checks")
    expect(brief.match(/^Instruction:/gm)?.length).toBe(1)
    expect(brief).not.toContain("Arguments:")
    expect(brief).toContain(`Repository: ${dispatch.directory}`)
    expect(brief).toContain("Lane branch: macro-lane/")
    expect(brief).toContain("Bound rule:")
    expect(brief).toContain("Return contract:")
    expect(brief).toContain("macro_return")
    expect(brief).toContain(dispatch.mailboxPath)

    const state = readState(runDir) as RunState
    const instance = state.instances.find((entry) => entry.verb === "prompt")
    if (!instance) throw new Error("no prompt instance")
    const compacted = renderPrompt({
      instance,
      state,
      runDir,
      repo: state.run.repo,
      childSessionID: "child-compacted",
      compacted: true,
    })
    expect(compacted).toContain("Instruction: work on a for checks")
    expect(compacted).toContain("This is a compacted brief")
    expect(compacted).toContain("Return contract:")
    expect(compacted).toContain("macro_return")
  })

  test("other verbs keep the Arguments line", async () => {
    const { runDir, deps, child } = await start(
      tempRepo(),
      `macro implement-brief
param task_file default="tasks/alpha.md"
step implement $task_file
`,
    )
    await tick(runDir, deps)
    const brief = child.last()?.text ?? ""
    expect(brief).toContain("Arguments: tasks/alpha.md")
    expect(brief).not.toContain("Instruction:")
  })

  test("promptHash differs for different instructions and matches for identical ones", () => {
    const repo = tempRepo()
    const first = expand(parse(`macro one
step prompt "first instruction"
`).ast, repo)
    const second = expand(parse(`macro one
step prompt "second instruction"
`).ast, repo)
    const same = expand(parse(`macro one
step prompt "first instruction"
`).ast, repo)
    expect(promptHash(first.instances[0])).not.toBe(promptHash(second.instances[0]))
    expect(promptHash(first.instances[0])).toBe(promptHash(same.instances[0]))
  })
})

describe("archived task path in a brief", () => {
  const SPEC = `macro archived
foreach files(glob=tasks/*.md) as task
  step finish
  step implement $task
end
`

  async function renderImplementBrief(repo: string, move: "archive" | "delete" | "keep") {
    const { runDir } = await start(repo, SPEC)
    if (move === "archive") {
      mkdirSync(join(repo, "tasks", "archive"), { recursive: true })
      renameSync(join(repo, "tasks", "a_task.md"), join(repo, "tasks", "archive", "a_task.md"))
    } else if (move === "delete") {
      rmSync(join(repo, "tasks", "a_task.md"))
    }
    const state = readState(runDir) as RunState
    const instance = state.instances.find((entry) => entry.verb === "implement")
    if (!instance) throw new Error("no implement instance")
    return renderPrompt({
      instance,
      state,
      runDir,
      repo,
      childSessionID: "child-brief",
    })
  }

  test("renders the archived path in the work-item id, work-item path, and resolved argument", async () => {
    const repo = tempRepo({ "a_task.md": "---\nstatus: implemented\n---\n" })
    const brief = await renderImplementBrief(repo, "archive")
    const lines = brief.split("\n")
    const workLine = lines.find((line) => line.startsWith("Work item:")) ?? ""
    const argsLine = lines.find((line) => line.startsWith("Arguments:")) ?? ""
    expect(workLine).toContain("tasks/archive/a_task.md")
    expect(workLine).not.toContain("tasks/a_task.md")
    expect(argsLine).toContain("tasks/archive/a_task.md")
    expect(argsLine).not.toContain("tasks/a_task.md")
    expect(brief).not.toContain("tasks/a_task.md")
  })

  test("keeps the live path when the task file still exists", async () => {
    const repo = tempRepo({ "a_task.md": "---\nstatus: open\n---\n" })
    const brief = await renderImplementBrief(repo, "keep")
    const lines = brief.split("\n")
    const workLine = lines.find((line) => line.startsWith("Work item:")) ?? ""
    const argsLine = lines.find((line) => line.startsWith("Arguments:")) ?? ""
    expect(workLine).toContain("tasks/a_task.md")
    expect(argsLine).toContain("tasks/a_task.md")
    expect(brief).not.toContain("tasks/archive")
  })

  test("renders the recorded path with no archive path or hint when the file exists in neither place", async () => {
    const repo = tempRepo({ "a_task.md": "---\nstatus: open\n---\n" })
    const brief = await renderImplementBrief(repo, "delete")
    const lines = brief.split("\n")
    const workLine = lines.find((line) => line.startsWith("Work item:")) ?? ""
    const argsLine = lines.find((line) => line.startsWith("Arguments:")) ?? ""
    expect(workLine).toContain("tasks/a_task.md")
    expect(argsLine).toContain("tasks/a_task.md")
    expect(brief).not.toContain("tasks/archive")
    expect(brief).not.toMatch(/archive/i)
  })
})

describe("prompt hash", () => {
  test("two runs with different step-argument values hash differently", async () => {
    const source = `macro one
param task_file
step implement $task_file
`
    const repoA = tempRepo()
    const a = await start(repoA, source, { task_file: "foo" }, "a.macro")
    await tick(a.runDir, a.deps)
    const repoB = tempRepo()
    const b = await start(repoB, source, { task_file: "bar" }, "b.macro")
    await tick(b.runDir, b.deps)
    const hashA = (readState(a.runDir) as RunState).steps.s1.promptHash
    const hashB = (readState(b.runDir) as RunState).steps.s1.promptHash
    expect(hashA).toBeDefined()
    expect(hashB).toBeDefined()
    expect(hashA).not.toBe(hashB)
  })
})

describe("required parameters", () => {
  test("a run of the shipped template with no --param fails naming task_file and creates no run", async () => {
    const repo = tempRepo({ "a_task.md": "---\nstatus: open\n---\n" })
    const deps = makeDeps(new FakeClock(), new FakeChild())
    await expect(
      startRun({ specPath: SHIPPED, repo, agent: "build", originSessionID: null, deps }),
    ).rejects.toThrow(/task_file/)
    expect(existsSync(join(repo, ".macro-loop"))).toBe(false)
  })

  test("a declared default fills an omitted parameter", async () => {
    const { runDir } = await start(
      tempRepo(),
      `macro one
param tag default="all"
step custom task_select $tag
`,
    )
    const state = readState(runDir) as RunState
    expect(state.run.paramValues).toEqual({ tag: "all" })
    expect(resolveArgs(state.instances[0], state.run.paramValues ?? {})).toEqual(["all"])
  })
})

describe("legacy state", () => {
  test("a version 1 state with no paramValues resumes with an empty map", async () => {
    const { runDir } = await start(
      tempRepo(),
      `macro one
step implement tasks/alpha.md
`,
    )
    const raw = JSON.parse(readFileSync(statePath(runDir), "utf8")) as RunState
    raw.version = 1
    delete raw.run.paramValues
    writeFileSync(statePath(runDir), JSON.stringify(raw))

    const state = readState(runDir) as RunState
    expect(state.version).toBe(2)
    expect(state.run.paramValues).toEqual({})
    const text = renderPrompt({
      instance: state.instances[0],
      state,
      runDir,
      repo: state.run.repo,
      childSessionID: "child-x",
    })
    expect(text).toContain("Arguments: tasks/alpha.md")
  })
})

describe("invocation surfaces", () => {
  test("two --param flags both persist", () => {
    const repo = tempRepo()
    const spec = writeSpec(
      repo,
      `macro two
param task_file
param branch
step implement $task_file $branch
`,
    )
    const result = cli(
      [
        "run",
        spec,
        "--agent",
        "build",
        "--repo",
        repo,
        "--server",
        "local",
        "--param",
        "task_file=foo",
        "--param",
        "branch=main",
      ],
      repo,
    )
    expect(result.code).toBe(0)
    const runs = readdirSync(join(repo, ".macro-loop")).filter((name) => name.startsWith("run-"))
    expect(runs).toHaveLength(1)
    const state = JSON.parse(
      readFileSync(join(repo, ".macro-loop", runs[0], "state.json"), "utf8"),
    ) as RunState
    expect(state.run.paramValues).toEqual({ task_file: "foo", branch: "main" })
  })

  test("macro_run and the RPC run method both accept params", async () => {
    const repo = tempRepo()
    const spec = writeSpec(
      repo,
      `macro one
param task_file
step implement $task_file
`,
    )
    const deps = makeDeps(new FakeClock(), new FakeChild())
    const service = makeService(deps, repo)

    const handlers = rpcHandlers(service)
    const rpcRun = (await handlers.run({
      spec,
      agent: "build",
      repo,
      params: { task_file: "rpc" },
    })) as { runId: string }
    const rpcState = readState(join(repo, ".macro-loop", rpcRun.runId)) as RunState
    expect(rpcState.run.paramValues).toEqual({ task_file: "rpc" })

    const context: MacroToolContext = {
      service,
      roots: defaultMacroRoots(repo),
      baseDir: repo,
      repo,
      repoIsGit: false,
      by: "test",
      findReturnTarget: () => null,
      now: () => 1_700_000_000_000,
    }
    const tool = macroTools(context).find((entry) => entry.name === "macro_run")
    if (!tool) throw new Error("macro_run tool missing")
    const output = await tool.execute({ macro: spec, agent: "build", params: { task_file: "tool" } }, "ses-1")
    const toolRunId = output.split("\n")[0]
    const toolState = readState(join(repo, ".macro-loop", toolRunId)) as RunState
    expect(toolState.run.paramValues).toEqual({ task_file: "tool" })
  })

  test("a bare --param is refused instead of silently dropped", () => {
    const repo = tempRepo()
    const spec = writeSpec(
      repo,
      `macro one
param branch default="main"
step implement tasks/alpha.md
`,
    )
    const result = cli(
      ["run", spec, "--agent", "build", "--repo", repo, "--server", "local", "--param"],
      repo,
    )
    expect(result.code).toBe(2)
    expect(result.stderr).toContain("--param '' is not key=value")
    expect(existsSync(join(repo, ".macro-loop"))).toBe(false)
  })

  test("--dry-run refuses a missing required parameter and accepts a supplied one", () => {
    const repo = tempRepo({ "a_task.md": "---\nstatus: open\n---\n" })
    const missing = cli(
      ["run", SHIPPED, "--agent", "build", "--repo", repo, "--dry-run"],
      repo,
    )
    expect(missing.code).not.toBe(0)
    expect(missing.stderr).toContain("task_file")
    expect(existsSync(join(repo, ".macro-loop"))).toBe(false)

    const supplied = cli(
      ["run", SHIPPED, "--agent", "build", "--repo", repo, "--param", "task_file=a_task", "--dry-run"],
      repo,
    )
    expect(supplied.code).toBe(0)
    expect(supplied.stdout).toContain("item a_task")
  })

  test("dryRun refuses a missing required parameter without touching the repo", () => {
    const repo = tempRepo()
    expect(() => dryRun(SHIPPED, repo)).toThrow(/task_file/)
    expect(existsSync(join(repo, ".macro-loop"))).toBe(false)
  })
})
