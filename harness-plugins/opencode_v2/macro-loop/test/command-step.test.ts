import { describe, expect, test } from "bun:test"
import {
  TailBuffer,
  COMMAND_OUTPUT_LIMIT_BYTES,
  commandShellPath,
  spawnShellCommand,
} from "../src/command-capture.js"
import { expand } from "../src/expander.js"
import { DEFAULT_BOUND } from "../src/language/ast.js"
import { MacroParseError, parse, validate } from "../src/language/parser.js"
import { render } from "../src/language/render.js"
import { startRun } from "../src/run.js"
import { readLog, readState, writeState, type RunState } from "../src/state.js"
import { aggregateStats, formatStats, summaryLine } from "../src/stats.js"
import { tick } from "../src/tick.js"
import { FakeChild, FakeClock, makeDeps, tempRepo, writeSpec } from "./fake.js"

function parseErrors(source: string): readonly { line: number; message: string }[] {
  try {
    parse(source)
  } catch (error) {
    if (error instanceof MacroParseError) return error.errors
    throw error
  }
  throw new Error("expected a parse error")
}

describe("command statement parser", () => {
  test("parses defaults, every option, and round-trips through render", () => {
    const plain = parse(`macro m
command "echo hi"
`)
    const node = plain.ast.body[0]
    expect(node.kind).toBe("command")
    if (node.kind !== "command") return
    expect(node.id).toBe("s1")
    expect(node.shell).toBe("sh")
    expect(node.cwd).toBeUndefined()
    expect(node.command).toBe("echo hi")
    expect(node.on_error).toBe("stop")
    expect(node.bound).toBe(DEFAULT_BOUND)
    expect(parse(render(plain.ast)).ast).toEqual(plain.ast)

    const full = parse(`macro m
param target default="tasks/a.md"
command shell=bash cwd=sub/dir on_error retry(2) skip bound=5m "echo \\"$target\\" # hi"
`)
    const fullNode = full.ast.body[0]
    if (fullNode.kind !== "command") throw new Error("expected command")
    expect(fullNode.shell).toBe("bash")
    expect(fullNode.cwd).toBe("sub/dir")
    expect(fullNode.on_error).toBe("retry(2) skip")
    expect(fullNode.bound).toBe("5m")
    expect(fullNode.command).toBe('echo "$target" # hi')
    expect(parse(render(full.ast)).ast).toEqual(full.ast)
  })

  test("parses a quoted option-shaped command text as the command with defaults", () => {
    for (const text of ["bound=5m", "shell=bash", "on_error skip", "cwd=sub"]) {
      const parsed = parse(`macro m
command "${text}"
`)
      const node = parsed.ast.body[0]
      if (node.kind !== "command") throw new Error("expected command")
      expect(node.command).toBe(text)
      expect(node.shell).toBe("sh")
      expect(node.cwd).toBeUndefined()
      expect(node.on_error).toBe("stop")
      expect(node.bound).toBe(DEFAULT_BOUND)
      expect(parse(render(parsed.ast)).ast).toEqual(parsed.ast)
    }
  })

  test("a command text ending in a backslash round-trips through render", () => {
    const parsed = parse(`macro m
command "echo \\\\"
`)
    const node = parsed.ast.body[0]
    if (node.kind !== "command") throw new Error("expected command")
    expect(node.command).toBe("echo \\")
    expect(parse(render(parsed.ast)).ast).toEqual(parsed.ast)
  })

  test("parses a compound retry(n) skip policy", () => {
    const parsed = parse(`macro m
command on_error retry(2) skip "echo hi"
`)
    const node = parsed.ast.body[0]
    if (node.kind !== "command") throw new Error("expected command")
    expect(node.on_error).toBe("retry(2) skip")
  })

  test("a spec of only command statements parses at top level and inside every block", () => {
    for (const source of [
      `macro only\ncommand "true"\n`,
      `macro only\nforeach tasks(status=open) as task\n  command "echo $task"\nend\n`,
      `macro only\nrepeat max_rounds=1 on_unmet skip\n  command "true"\nuntil status_is(ok)\n`,
      `macro only\ndo tasks(status=open) as task\n  command "echo $task"\nuntil no_work_left\n`,
      `macro only\nworktree feature-a\n  command "true"\nend\n`,
    ]) {
      expect(validate(source)).toEqual([])
      const parsed = parse(source)
      expect(parsed.ast.body.length).toBeGreaterThan(0)
    }
  })

  test("rejects every invalid case with a line-numbered error", () => {
    const cases: Array<[string, string, RegExp]> = [
      ["shell outside the set", `macro m\ncommand shell=fish "true"\n`, /shell/],
      ["missing command", `macro m\ncommand\n`, /command/],
      ["option-only line", `macro m\ncommand shell=bash\n`, /command/],
      ["empty command", `macro m\ncommand ""\n`, /empty|command/],
      ["whitespace command", `macro m\ncommand "   "\n`, /empty|command/],
      ["absolute cwd", `macro m\ncommand cwd=/tmp "true"\n`, /cwd/],
      ["empty cwd", `macro m\ncommand cwd= "true"\n`, /cwd/],
      ["escaping cwd", `macro m\ncommand cwd=../outside "true"\n`, /cwd/],
      ["nested escaping cwd", `macro m\ncommand cwd=a/../../outside "true"\n`, /cwd/],
      ["NUL in cwd", `macro m\ncommand cwd=a\0b "true"\n`, /NUL/],
      ["NUL in command", `macro m\ncommand "echo \0 hi"\n`, /NUL/],
      ["invalid bound", `macro m\ncommand bound=soon "true"\n`, /bound/],
      ["unknown on_error", `macro m\ncommand on_error maybe "true"\n`, /on_error/],
      ["unknown option", `macro m\ncommand color=red "true"\n`, /option/],
      ["trailing token", `macro m\ncommand "bound=5m" extra\n`, /trailing/],
      ["undeclared placeholder", `macro m\ncommand "echo $missing"\n`, /\$missing/],
      ["undeclared cwd placeholder", `macro m\ncommand cwd=$missing "true"\n`, /\$missing/],
    ]
    for (const [name, source, pattern] of cases) {
      const errors = parseErrors(source)
      expect({ name, count: errors.length > 0 }).toEqual({ name, count: true })
      expect({ name, line: errors[0].line }).toEqual({ name, line: 2 })
      expect({ name, match: pattern.test(errors[0].message) }).toEqual({ name, match: true })
      expect(validate(source)).toEqual(errors)
    }
  })

  test("an escaped dollar is a literal shell variable and is accepted", () => {
    const parsed = parse(`macro m
command "echo \\$HOME"
`)
    const node = parsed.ast.body[0]
    if (node.kind !== "command") throw new Error("expected command")
    expect(node.command).toBe("echo \\$HOME")
    const expansion = expand(parsed.ast, "/tmp/repo")
    expect(expansion.instances[0].commandText).toBe("echo $HOME")
  })
})

describe("command expansion", () => {
  test("resolves loop variables and parameters in command text and cwd", () => {
    const repo = tempRepo({ "a.md": "---\nstatus: open\ndescription: a\n---\n" })
    const parsed = parse(`macro m
param dir default="sub"
foreach files(glob=tasks/*.md) as file
  command shell=bash cwd=$dir "echo \\"$file\\" $dir"
end
`)
    const expansion = expand(parsed.ast, repo, { dir: "work/dir" })
    const instance = expansion.instances[0]
    expect(instance.verb).toBe("command")
    expect(instance.commandShell).toBe("bash")
    expect(instance.commandCwd).toBe("work/dir")
    expect(instance.commandText).toBe('echo "tasks/a.md" work/dir')
  })
})

describe("command hot swap", () => {
  const ONE_HOUR = 60 * 60_000

  test("a pending command edit applies while an executed or in-flight command edit is refused", async () => {
    const repo = tempRepo()
    const clock = new FakeClock()
    const child = new FakeChild()
    const deps = makeDeps(clock, child)
    const source = `macro m
command "echo one"
command "echo two"
`
    const specPath = writeSpec(repo, source)
    const { runDir } = await startRun({
      specPath,
      repo,
      agent: "build",
      originSessionID: "origin",
      deps,
    })
    // Mark the first command executed and the second in flight.
    const state = readState(runDir) as RunState
    state.steps.s1.status = "done"
    state.steps.s2.status = "dispatched"
    state.steps.s2.attempts = 1
    writeState(runDir, state)

    // Executed command rewrite is refused.
    writeSpec(repo, source.replace("echo one", "echo changed-one"))
    const { hotSwap } = await import("../src/hot-swap.js")
    hotSwap(readState(runDir) as RunState, runDir, clock.now())
    expect((readState(runDir) as RunState).instances[0].commandText).toBe("echo one")
    const rejected = readLog(runDir, 0)
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((entry) => entry.event === "hot_swap_rejected")
    expect(rejected[0]).toEqual(expect.objectContaining({ reason: "frozen", step: "s1" }))

    // In-flight command rewrite is refused too.
    writeSpec(repo, source.replace("echo two", "echo changed-two"))
    hotSwap(readState(runDir) as RunState, runDir, clock.now())
    expect((readState(runDir) as RunState).instances[1].commandText).toBe("echo two")

    // A pending command edit applies.
    const pending = readState(runDir) as RunState
    pending.steps.s2.status = "pending"
    writeState(runDir, pending)
    hotSwap(readState(runDir) as RunState, runDir, clock.now())
    expect((readState(runDir) as RunState).instances[1].commandText).toBe("echo changed-two")
  })

  test("a bounds-only edit to a command inside a do body applies to a carried iteration and the next splice", async () => {
    const repo = tempRepo({
      "a.md": "---\nstatus: open\ndescription: a\n---\n",
      "b.md": "---\nstatus: open\ndescription: b\n---\n",
    })
    const clock = new FakeClock()
    const child = new FakeChild()
    const deps = makeDeps(clock, child)
    const source = `macro live
budget iterations=10
do tasks(status=open) as item max_rounds=5 on_unmet stop
  command bound=5m "sleep 30"
until no_work_left
`
    const specPath = writeSpec(repo, source)
    const { runDir } = await startRun({
      specPath,
      repo,
      agent: "build",
      originSessionID: "origin",
      deps,
    })
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    const carried = state.instances.find((instance) => instance.doIteration !== undefined)
    expect(carried?.id).toBe("s2@w1")
    expect(carried?.boundMs).toBe(5 * 60_000)
    const placeholder = state.instances.find((instance) => instance.id === "s1")
    const bodyCommand = placeholder?.do?.body[0]
    expect(bodyCommand?.kind).toBe("command")
    if (bodyCommand?.kind === "command") expect(bodyCommand.bound).toBe("5m")

    writeSpec(repo, source.replace("bound=5m", "bound=1h"))
    clock.advance(60_000)
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.instances.find((instance) => instance.id === "s2@w1")?.boundMs).toBe(ONE_HOUR)
    const updated = state.instances.find((instance) => instance.id === "s1")?.do?.body[0]
    if (updated?.kind === "command") expect(updated.bound).toBe("1h")
    expect(state.steps["s2@w1"].status).toBe("dispatched")
    expect(
      readLog(runDir, 0)
        .map((line) => JSON.parse(line) as Record<string, unknown>)
        .filter((entry) => entry.event === "hot_swap_rejected"),
    ).toHaveLength(0)
    const started = readLog(runDir, 0)
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .find((entry) => entry.event === "command_start")
    if (typeof started?.pid === "number") {
      try {
        process.kill(-started.pid, "SIGKILL")
      } catch {
        // The test command already exited.
      }
    }
  })
})

describe("command output capture", () => {
  test("retains only the bounded tail, counts full bytes, and flags truncation", () => {
    const chunkA = Buffer.alloc(6 * 1024 * 1024, "a")
    const chunkB = Buffer.alloc(6 * 1024 * 1024, "b")
    const tail = new TailBuffer(COMMAND_OUTPUT_LIMIT_BYTES)
    tail.append(chunkA)
    expect(tail.retainedBytes).toBeLessThanOrEqual(COMMAND_OUTPUT_LIMIT_BYTES)
    tail.append(chunkB)
    expect(tail.retainedBytes).toBe(COMMAND_OUTPUT_LIMIT_BYTES)
    expect(tail.totalBytes).toBe(12 * 1024 * 1024)
    expect(tail.truncated).toBe(true)
    const kept = tail.toBuffer()
    expect(kept.length).toBe(COMMAND_OUTPUT_LIMIT_BYTES)
    expect(kept[kept.length - 1]).toBe("b".charCodeAt(0))
    expect(kept[0]).toBe("a".charCodeAt(0))
  })

  test("keeps memory bounded chunk by chunk", () => {
    const tail = new TailBuffer(10)
    const maxChunk = 4
    for (let i = 0; i < 20; i++) {
      tail.append(Buffer.from([i % 256, (i + 1) % 256, (i + 2) % 256, (i + 3) % 256]))
      expect(tail.retainedBytes).toBeLessThanOrEqual(10 + maxChunk)
    }
    expect(tail.retainedBytes).toBe(10)
    expect(tail.truncated).toBe(true)
    expect(tail.toBuffer().length).toBe(10)
  })
})

describe("command spawn", () => {
  test("the spawned shell command has stdin ignored", async () => {
    const shellPath = commandShellPath("sh")
    expect(shellPath).not.toBeNull()
    const child = spawnShellCommand({
      shellPath: shellPath!,
      command: "cat; echo END",
      cwd: tempRepo(),
    })
    let stdout = ""
    child.stdout?.on("data", (chunk: Buffer | string) => {
      stdout += String(chunk)
    })
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        child.killGroup("SIGKILL")
        reject(new Error("command did not observe ignored stdin"))
      }, 3000)
    })
    try {
      const exit = await Promise.race([child.exited, timeout])
      expect(exit).toEqual(expect.objectContaining({ code: 0, signal: null }))
      expect(stdout).toBe("END\n")
    } finally {
      clearTimeout(timer)
    }
  })
})

describe("command statistics", () => {
  const line = (entry: Record<string, unknown>): string => JSON.stringify(entry)

  test("a completed command contributes duration, a timeout is one lost overrun, and an interrupted command no duration", () => {
    const rows = aggregateStats([
      line({ event: "command_start", step: "s1", verb: "command", attempt: 1, durationMs: 0 }),
      line({ event: "command_result", step: "s1", verb: "command", attempt: 1, durationMs: 1200 }),
      line({ event: "command_start", step: "s2", verb: "command", attempt: 1 }),
      line({ event: "bound_overrun", step: "s2", verb: "command", attempt: 1, durationMs: 5000 }),
      line({ event: "command_start", step: "s3", verb: "command", attempt: 1 }),
      line({ event: "command_interrupted", step: "s3", verb: "command", attempt: 1, durationMs: 900 }),
    ])
    const command = rows.find((row) => row.verb === "command")
    expect(command).toBeDefined()
    expect(command?.count).toBe(1)
    expect(command?.max).toBeCloseTo(1200 / 60_000)
    expect(command?.lost).toBe(1)
    expect(command?.lostDurations).toEqual([5000 / 60_000])
    expect(formatStats("run-1", rows)).toContain("command count 1")
    expect(summaryLine(rows)).toContain("command count 1")
  })

  test("a started-but-unfinished command yields a zero-completed command row", () => {
    const rows = aggregateStats([
      line({ event: "command_start", step: "s1", verb: "command", attempt: 1 }),
    ])
    expect(rows).toEqual([
      expect.objectContaining({ verb: "command", count: 0, p50: null, lost: 0 }),
    ])
  })
})
