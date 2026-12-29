import { describe, expect, test } from "bun:test"
import { execFileSync, spawn } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { PassThrough } from "node:stream"
import { writeJsonAtomic } from "../src/atomic.js"
import { processIdentity } from "../src/background.js"
import {
  COMMAND_OUTPUT_LIMIT_BYTES,
  spawnShellCommand,
  type CommandChild,
  type CommandExit,
} from "../src/command-capture.js"
import { writeControl } from "../src/control.js"
import { startRun } from "../src/run.js"
import {
  commandMarkerPath,
  commandOutputPath,
  readLog,
  readState,
  writeState,
  type RunState,
  type StepRecord,
} from "../src/state.js"
import { createSupervision } from "../src/supervision.js"
import { tick } from "../src/tick.js"
import { FakeChild, FakeClock, makeDeps, tempRepo, writeSpec } from "./fake.js"
import type { RuntimeDeps } from "../src/deps.js"

function task(name: string): string {
  return `---\nstatus: open\ndescription: ${name}\n---\n\n# ${name}\n`
}

function events(runDir: string): Array<Record<string, unknown>> {
  return readLog(runDir, 0).map((line) => JSON.parse(line) as Record<string, unknown>)
}

async function boot(source: string, repo = tempRepo(), extra: Partial<RuntimeDeps> = {}) {
  const clock = new FakeClock()
  const child = new FakeChild()
  const deps: RuntimeDeps = { ...makeDeps(clock, child), ...extra }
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

async function tickUntil(
  runDir: string,
  deps: RuntimeDeps,
  predicate: (state: RunState) => boolean,
  max = 200,
): Promise<RunState> {
  let state = readState(runDir) as RunState
  for (let i = 0; i < max; i++) {
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    if (predicate(state)) return state
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error("tickUntil timed out")
}

function alive(pid: number): boolean {
  try {
    process.kill(-pid, 0)
    return true
  } catch {
    return false
  }
}

async function gone(pid: number): Promise<boolean> {
  for (let i = 0; i < 100; i++) {
    if (!alive(pid)) return true
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  return false
}

function fakeChild(input: {
  pid: number
  stdout?: PassThrough
  stderr?: PassThrough
  exited: Promise<CommandExit>
  onKill?: () => void
}): CommandChild {
  return {
    pid: input.pid,
    stdout: input.stdout ?? null,
    stderr: input.stderr ?? null,
    exited: input.exited,
    killGroup() {
      input.onKill?.()
    },
  }
}

describe("command step execution", () => {
  test("exit 0 settles done, records metadata, writes output files and logs, and creates no child session", async () => {
    const repo = tempRepo()
    writeFileSync(join(repo, "secret.txt"), "SECRET_OUTPUT_XYZ")
    const { runDir, deps, child, clock } = await boot(`macro m
command "cat secret.txt; cat secret.txt >&2"
`, repo)
    deps.processStartTime = async () => 4242
    const state = await tickUntil(runDir, deps, (s) => s.steps.s1.status === "done")
    const record = state.steps.s1
    expect(record.status).toBe("done")
    expect(record.returnStatus).toBe("ok")
    expect(record.summary).toBe("command exited 0")
    expect(record.attempts).toBe(1)
    expect(record.sessionID).toBeUndefined()
    expect(record.command?.shell).toBe("sh")
    expect(record.command?.cwd).toBe(".")
    expect(record.command?.attempt).toBe(1)
    expect(record.command?.exitCode).toBe(0)
    expect(record.command?.signal).toBeNull()
    expect(record.command?.stdoutBytes).toBe("SECRET_OUTPUT_XYZ".length)
    expect(record.command?.stdoutTruncated).toBe(false)
    const stdout = readFileSync(record.command!.stdoutPath, "utf8")
    const stderr = readFileSync(record.command!.stderrPath, "utf8")
    expect(stdout).toBe("SECRET_OUTPUT_XYZ")
    expect(stderr).toBe("SECRET_OUTPUT_XYZ")
    expect(record.command!.stdoutPath).toContain(`command/s1/attempt-1.stdout`)
    expect(record.command!.stderrPath).toContain(`command/s1/attempt-1.stderr`)

    expect(child.dispatches).toHaveLength(0)
    expect(child.prompts).toHaveLength(0)
    const log = events(runDir)
    const start = log.find((entry) => entry.event === "command_start")
    expect(start).toEqual(
      expect.objectContaining({
        step: "s1",
        verb: "command",
        shell: "sh",
        cwd: ".",
        attempt: 1,
      }),
    )
    expect(typeof start?.pid).toBe("number")
    const result = log.find((entry) => entry.event === "command_result")
    expect(result).toEqual(
      expect.objectContaining({
        step: "s1",
        verb: "command",
        attempt: 1,
        exitCode: 0,
        signal: null,
        stdoutBytes: record.command?.stdoutBytes,
        stderrBytes: record.command?.stderrBytes,
        stdoutTruncated: false,
        stderrTruncated: false,
      }),
    )
    expect(typeof result?.durationMs).toBe("number")

    const marker = JSON.parse(
      readFileSync(commandMarkerPath(runDir, "s1", 1), "utf8"),
    ) as Record<string, unknown>
    expect(marker).toEqual(
      expect.objectContaining({
        runtime: processIdentity(),
        child: { pid: start?.pid, startedAt: 4242 },
        shell: "sh",
        cwd: ".",
        attempt: 1,
      }),
    )
    // The raw command output stays out of state.json and log.jsonl.
    expect(readFileSync(join(runDir, "state.json"), "utf8")).not.toContain("SECRET_OUTPUT_XYZ")
    expect(readFileSync(join(runDir, "log.jsonl"), "utf8")).not.toContain("SECRET_OUTPUT_XYZ")
    expect(clock.now()).toBeGreaterThan(0)
  })

  test("a non-zero exit fails with command exited <status> and applies stop, skip, and escalate", async () => {
    const stopped = await boot(`macro m
command "exit 3"
`)
    let state = await tickUntil(stopped.runDir, stopped.deps, (s) => s.steps.s1.status === "failed")
    expect(state.steps.s1.summary).toBe("command exited 3")
    expect(state.run.status).toBe("stopped")
    expect(state.run.stopReason).toBe("on_error")

    const skipped = await boot(`macro m
command on_error skip "exit 4"
`)
    state = await tickUntil(skipped.runDir, skipped.deps, (s) => s.steps.s1.status === "skipped")
    expect(state.steps.s1.summary).toBe("command exited 4")
    expect(state.run.status).toBe("done")

    const escalated = await boot(`macro m
command on_error escalate "exit 5"
`)
    state = await tickUntil(
      escalated.runDir,
      escalated.deps,
      (s) => s.steps.s1.status === "parked",
    )
    expect(state.steps.s1.summary).toBe("command exited 5")
    expect(state.run.status).toBe("awaiting_operator")
  })

  test("retry(n) backs off and a second failed attempt applies its policy and increments consecutive_errors again", async () => {
    const { runDir, deps, clock } = await boot(`macro m
budget consecutive_errors=10
command on_error retry(1) stop "exit 7"
`)
    await tick(runDir, deps)
    let state = await tickUntil(
      runDir,
      deps,
      (s) => s.steps.s1.status === "pending" && s.steps.s1.retries === 1,
    )
    expect(state.steps.s1.attempts).toBe(1)
    expect(state.consumed.consecutive_errors).toBe(1)
    expect(state.steps.s1.backoffUntil).toBeGreaterThan(clock.now())
    // Not yet eligible at the same clock.
    await tick(runDir, deps)
    expect((readState(runDir) as RunState).steps.s1.attempts).toBe(1)
    clock.advance(120_000)
    state = await tickUntil(runDir, deps, (s) => s.steps.s1.status === "failed")
    expect(state.steps.s1.attempts).toBe(2)
    expect(state.steps.s1.retries).toBe(1)
    expect(state.consumed.consecutive_errors).toBe(2)
    expect(state.run.status).toBe("stopped")
    expect(state.run.stopReason).toBe("on_error")
  })

  test("a signal kill records command killed by <signal>", async () => {
    const { runDir, deps } = await boot(`macro m
command "kill -9 \\$\\$"
`)
    const state = await tickUntil(runDir, deps, (s) => s.steps.s1.status === "failed")
    expect(state.steps.s1.summary).toBe("command killed by SIGKILL")
    expect(state.steps.s1.command?.signal).toBe("SIGKILL")
  })

  test("a successful command resets consecutive_errors and consumes one dispatch", async () => {
    const ok = await boot(`macro m
command "exit 0"
`)
    const before = readState(ok.runDir) as RunState
    before.consumed = { ...before.consumed, consecutive_errors: 2 }
    writeState(ok.runDir, before)
    const state = await tickUntil(ok.runDir, ok.deps, (s) => s.steps.s1.status === "done")
    expect(state.consumed.consecutive_errors).toBe(0)
    expect(state.consumed.iterations).toBe(1)
  })
})

describe("command bound, budget, pause, and stop", () => {
  test("a bound overrun kills the process group, fails as command timed out, logs bound_overrun with no command_result, and leaves retries at 0", async () => {
    const { runDir, deps, clock } = await boot(`macro m
command bound=1s on_error stop "sleep 30"
`)
    await tick(runDir, deps)
    const started = events(runDir).find((entry) => entry.event === "command_start")
    const pid = Number(started?.pid)
    expect(pid).toBeGreaterThan(0)
    clock.advance(2_000)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("failed")
    expect(state.steps.s1.summary).toBe("command timed out")
    expect(state.steps.s1.retries).toBe(0)
    expect(state.steps.s1.attempts).toBe(1)
    expect(state.run.status).toBe("stopped")
    const log = events(runDir)
    const overrun = log.find((entry) => entry.event === "bound_overrun")
    expect(overrun).toEqual(expect.objectContaining({ step: "s1", verb: "command", durationMs: 2_000 }))
    expect(log.some((entry) => entry.event === "command_result")).toBe(false)
    expect(await gone(pid)).toBe(true)
  })

  test("a bound kill under retry(1) leaves the full retry cap and retries as a fresh attempt", async () => {
    const repo = tempRepo()
    const { runDir, deps, clock } = await boot(
      `macro m
command bound=1s on_error retry(1) skip "if [ -f flag ]; then exit 0; else sleep 30; fi"
`,
      repo,
    )
    await tick(runDir, deps)
    const first = events(runDir).find((entry) => entry.event === "command_start")
    const firstPid = Number(first?.pid)
    clock.advance(2_000)
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    const overrun = events(runDir).find((entry) => entry.event === "bound_overrun")
    expect(overrun).toEqual(expect.objectContaining({ step: "s1", verb: "command", retries: 0 }))
    expect(state.steps.s1.status).toBe("pending")
    expect(state.steps.s1.retries).toBe(1)
    expect(await gone(firstPid)).toBe(true)
    writeFileSync(join(repo, "flag"), "go")
    clock.advance(120_000)
    state = await tickUntil(runDir, deps, (s) => s.steps.s1.status === "done")
    expect(state.steps.s1.attempts).toBe(2)
    expect(state.steps.s1.retries).toBe(1)
    expect(state.steps.s1.summary).toBe("command exited 0")
  })

  test("a command under budget iterations=1 pauses with stop reason budget after it when a pending step follows", async () => {
    const { runDir, deps } = await boot(`macro m
budget iterations=1
command "exit 0"
checkpoint
`)
    let state = await tickUntil(runDir, deps, (s) => s.steps.s1.status === "done")
    expect(state.consumed.iterations).toBe(1)
    state = await tickUntil(runDir, deps, (s) => s.run.status === "paused")
    expect(state.run.stopReason).toBe("budget")
    expect(state.steps.s2.status).toBe("pending")
  })

  test("a command that exits while the run is paused is observed and settled on the paused tick", async () => {
    const { runDir, deps, clock } = await boot(`macro m
command "sleep 0.2; exit 0"
`)
    await tick(runDir, deps)
    writeControl(runDir, "pause", clock.now())
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.run.status).toBe("paused")
    state = await tickUntil(runDir, deps, (s) => s.steps.s1.status === "done")
    expect(state.run.status).toBe("paused")
    expect(state.steps.s1.summary).toBe("command exited 0")
  })

  test("operator stop kills an in-flight command process group and logs command_interrupted", async () => {
    const { runDir, deps, clock } = await boot(`macro m
command "sleep 30"
`)
    await tick(runDir, deps)
    const started = events(runDir).find((entry) => entry.event === "command_start")
    const pid = Number(started?.pid)
    writeControl(runDir, "stop", clock.now())
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("abandoned")
    expect(state.run.status).toBe("stopped")
    expect(await gone(pid)).toBe(true)
    const log = events(runDir)
    const stopped = log.find((entry) => entry.event === "stop" && entry.step === "s1")
    expect(stopped).toBeDefined()
    expect(stopped?.tokens).toBe(0)
    expect(state.steps.s1.tokens).toBe(stopped?.tokens as number)
    expect(log.find((entry) => entry.event === "command_interrupted")).toEqual(
      expect.objectContaining({ step: "s1", verb: "command", attempt: 1 }),
    )
    const interrupted = state.steps.s1.command!
    expect(interrupted).toEqual(
      expect.objectContaining({ shell: "sh", cwd: ".", attempt: 1, exitCode: null, signal: null }),
    )
    expect(existsSync(interrupted.stdoutPath)).toBe(true)
    expect(existsSync(interrupted.stderrPath)).toBe(true)
  })

  test("operator stop after a restart kills a stranded recorded command group and records its metadata", async () => {
    const repo = tempRepo()
    const { runDir, deps, clock } = await boot(`macro m
command "sleep 30"
`, repo)
    const sleep = spawn("/bin/sleep", ["30"], { detached: true, stdio: "ignore" })
    const sleepPid = sleep.pid as number
    try {
      const state = readState(runDir) as RunState
      state.steps.s1.status = "dispatched"
      state.steps.s1.attempts = 1
      state.steps.s1.dispatchedAt = clock.now()
      writeState(runDir, state)
      writeJsonAtomic(commandMarkerPath(runDir, "s1", 1), {
        runtime: { pid: processIdentity().pid, startedAt: processIdentity().startedAt - 1000 },
        child: { pid: sleepPid, startedAt: 5555 },
        shell: "sh",
        cwd: ".",
        attempt: 1,
      })
      deps.processStartTime = async (pid) => (pid === sleepPid ? 5555 : null)
      writeControl(runDir, "stop", clock.now())
      await tick(runDir, deps)
      const after = readState(runDir) as RunState
      expect(after.run.status).toBe("stopped")
      expect(after.steps.s1.status).toBe("abandoned")
      expect(await gone(sleepPid)).toBe(true)
      const command = after.steps.s1.command!
      expect(command).toEqual(
        expect.objectContaining({ shell: "sh", cwd: ".", attempt: 1, exitCode: null, signal: null }),
      )
      expect(existsSync(command.stdoutPath)).toBe(true)
      expect(existsSync(command.stderrPath)).toBe(true)
      const interrupted = events(runDir).find((entry) => entry.event === "command_interrupted")
      expect(interrupted).toEqual(
        expect.objectContaining({
          step: "s1",
          verb: "command",
          attempt: 1,
          exitCode: null,
          signal: null,
          stdoutPath: command.stdoutPath,
          stderrPath: command.stderrPath,
          stdoutBytes: command.stdoutBytes,
          stderrBytes: command.stderrBytes,
          stdoutTruncated: false,
          stderrTruncated: false,
        }),
      )
    } finally {
      try {
        process.kill(-sleepPid, "SIGKILL")
      } catch {
        // Already killed.
      }
    }
  })

  test("a policy stop kills another lane's in-flight command and logs command_interrupted", async () => {
    const repo = tempRepo({ "a.md": task("a"), "b.md": task("b") })
    const { runDir, deps } = await boot(
      `macro m
foreach files(glob=tasks/*.md) as item parallel 2
  command "if [ \\"$item\\" = \\"tasks/a.md\\" ]; then exit 1; else sleep 30; fi"
end
`,
      repo,
    )
    await tick(runDir, deps)
    const state = await tickUntil(runDir, deps, (s) => s.run.status === "stopped")
    const records = Object.entries(state.steps)
    const failed = records.find(([, record]) => record.status === "failed")
    const abandoned = records.find(([, record]) => record.status === "abandoned")
    expect(failed).toBeDefined()
    expect(abandoned).toBeDefined()
    const abandonedId = abandoned?.[0]
    expect(events(runDir).some((entry) => entry.event === "command_interrupted")).toBe(true)
    const stopped = events(runDir).find(
      (entry) => entry.event === "stop" && entry.step === abandonedId,
    )
    expect(stopped).toEqual(expect.objectContaining({ tokens: 0, tokenSource: "unreadable" }))
    expect(abandoned?.[1].tokens).toBe(stopped?.tokens as number)
  })
})

describe("command shell selection, cwd, and argument passing", () => {
  test("shell=bash and shell=zsh spawn the selected shell with the command as one -c argument", async () => {
    const repo = tempRepo()
    const bin = join(repo, "fake-bin")
    mkdirSync(bin, { recursive: true })
    const argvOut = join(repo, "argv.out")
    const cwdOut = join(repo, "cwd.out")
    for (const shell of ["bash", "zsh"]) {
      writeFileSync(
        join(bin, shell),
        `#!/bin/sh\nprintf '%s\\0' "$@" > ${JSON.stringify(argvOut)}\npwd > ${JSON.stringify(cwdOut)}\n`,
        { mode: 0o755 },
      )
    }
    const previousPath = process.env.PATH
    process.env.PATH = bin
    try {
      for (const shell of ["bash", "zsh"]) {
        const { runDir, deps } = await boot(`macro m
command shell=${shell} "echo hi; touch should-not-run"
`, repo)
        deps.processStartTime = async () => null
        const state = await tickUntil(runDir, deps, (s) => s.steps.s1.status === "done")
        expect(state.steps.s1.status).toBe("done")
        const args = readFileSync(argvOut, "utf8").split("\0").filter((part) => part.length > 0)
        expect(args).toEqual(["-c", "echo hi; touch should-not-run"])
        expect(realpathSync(readFileSync(cwdOut, "utf8").trim())).toBe(realpathSync(repo))
        expect(existsSync(join(repo, "should-not-run"))).toBe(false)
      }
    } finally {
      process.env.PATH = previousPath
    }
  })

  test("a command text and cwd with spaces and shell metacharacters reach the shell un-concatenated", async () => {
    const repo = tempRepo()
    const weird = "dir with space;$x"
    mkdirSync(join(repo, weird), { recursive: true })
    const bin = join(repo, "fake-bin")
    mkdirSync(bin, { recursive: true })
    const argvOut = join(repo, "argv.out")
    const cwdOut = join(repo, "cwd.out")
    writeFileSync(
      join(bin, "bash"),
      `#!/bin/sh\nprintf '%s\\0' "$@" > ${JSON.stringify(argvOut)}\npwd > ${JSON.stringify(cwdOut)}\n`,
      { mode: 0o755 },
    )
    const previousPath = process.env.PATH
    process.env.PATH = bin
    try {
      const clock = new FakeClock()
      const child = new FakeChild()
      const deps: RuntimeDeps = makeDeps(clock, child)
      deps.processStartTime = async () => null
      const specPath = writeSpec(
        repo,
        `macro m
param dir
command shell=bash cwd=$dir "echo hi; touch bad"
`,
      )
      const started = await startRun({
        specPath,
        repo,
        agent: "build",
        originSessionID: "origin-1",
        deps,
        params: { dir: weird },
      })
      const state = await tickUntil(started.runDir, deps, (s) => s.steps.s1.status === "done")
      expect(state.steps.s1.status).toBe("done")
      const args = readFileSync(argvOut, "utf8").split("\0").filter((part) => part.length > 0)
      expect(args).toEqual(["-c", "echo hi; touch bad"])
      expect(realpathSync(readFileSync(cwdOut, "utf8").trim())).toBe(realpathSync(join(repo, weird)))
      expect(existsSync(join(repo, "bad"))).toBe(false)
    } finally {
      process.env.PATH = previousPath
    }
  })

  test("a lane command runs with the lane worktree as its default cwd and resolves relative cwd under it", async () => {
    const repo = tempRepo({ "a.md": task("a") })
    mkdirSync(join(repo, "sub"), { recursive: true })
    writeFileSync(join(repo, "sub", "marker.txt"), "x")
    execFileSync("git", ["add", "-A"], { cwd: repo })
    execFileSync("git", ["commit", "-qm", "add sub"], { cwd: repo })
    const { runDir, deps } = await boot(
      `macro m
foreach files(glob=tasks/*.md) as item
  command "pwd"
  command cwd=sub "pwd"
end
`,
      repo,
    )
    const state = await tickUntil(
      runDir,
      deps,
      (s) => s.steps["s2@t1"].status === "done" && s.steps["s3@t1"].status === "done",
    )
    const first = state.steps["s2@t1"].command!
    const second = state.steps["s3@t1"].command!
    expect(first.cwd).toBe(".")
    expect(second.cwd).toBe("sub")
    const firstDir = readFileSync(first.stdoutPath, "utf8").trim()
    const secondDir = readFileSync(second.stdoutPath, "utf8").trim()
    expect(firstDir).toContain(`${join(".macro-loop", runDir.split("/").pop()!, "lanes")}`)
    expect(firstDir).not.toBe(repo)
    expect(secondDir).toBe(join(firstDir, "sub"))
  })
})

describe("command pre-spawn validation and spawn failure", () => {
  test("a missing or non-directory cwd fails as command cwd unavailable with no dispatch consumed", async () => {
    for (const source of [
      `macro m\ncommand cwd=missing "echo hi"\n`,
      `macro m\ncommand cwd=tasks/a.md "echo hi"\n`,
    ]) {
      const repo = tempRepo({ "a.md": task("a") })
      const { runDir, deps, child } = await boot(source, repo)
      await tick(runDir, deps)
      const state = readState(runDir) as RunState
      expect(state.steps.s1.status).toBe("failed")
      expect(state.steps.s1.summary).toBe("command cwd unavailable")
      expect(state.steps.s1.attempts).toBe(0)
      expect(state.consumed.iterations).toBe(0)
      expect(child.dispatches).toHaveLength(0)
      expect(events(runDir).some((entry) => entry.event === "command_start")).toBe(false)
      expect(existsSync(commandMarkerPath(runDir, "s1", 1))).toBe(false)
      expect(events(runDir).find((entry) => entry.event === "command_failed")).toEqual(
        expect.objectContaining({
          step: "s1",
          verb: "command",
          attempt: 0,
          reason: "command cwd unavailable",
        }),
      )
    }
  })

  test("a cwd escaping the execution root after substitution fails as command cwd outside root with no dispatch consumed", async () => {
    const repo = tempRepo()
    const clock = new FakeClock()
    const child = new FakeChild()
    const deps = makeDeps(clock, child)
    const specPath = writeSpec(
      repo,
      `macro m
param dir
command cwd=$dir "echo hi"
`,
    )
    const { runDir } = await startRun({
      specPath,
      repo,
      agent: "build",
      originSessionID: "origin-1",
      deps,
      params: { dir: "../outside" },
    })
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("failed")
    expect(state.steps.s1.summary).toBe("command cwd outside root")
    expect(state.steps.s1.attempts).toBe(0)
    expect(state.consumed.iterations).toBe(0)
  })

  test("a cwd symlink pointing outside the execution root fails as command cwd outside root", async () => {
    const repo = tempRepo()
    const outside = mkdtempSync(join(tmpdir(), "macro-loop-outside-"))
    symlinkSync(outside, join(repo, "link"))
    const { runDir, deps, child } = await boot(`macro m
command cwd=link "echo hi"
`, repo)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("failed")
    expect(state.steps.s1.summary).toBe("command cwd outside root")
    expect(state.steps.s1.attempts).toBe(0)
    expect(child.dispatches).toHaveLength(0)
    expect(events(runDir).some((entry) => entry.event === "command_start")).toBe(false)
  })

  test("an absent shell fails as command shell unavailable with no dispatch consumed", async () => {
    const repo = tempRepo()
    const bin = join(repo, "empty-bin")
    mkdirSync(bin, { recursive: true })
    const previousPath = process.env.PATH
    process.env.PATH = bin
    try {
      const { runDir, deps, child } = await boot(`macro m
command shell=bash "echo hi"
`, repo)
      deps.processStartTime = async () => null
      await tick(runDir, deps)
      const state = readState(runDir) as RunState
      expect(state.steps.s1.status).toBe("failed")
      expect(state.steps.s1.summary).toBe("command shell unavailable")
      expect(state.steps.s1.attempts).toBe(0)
      expect(state.consumed.iterations).toBe(0)
      expect(child.dispatches).toHaveLength(0)
      expect(events(runDir).some((entry) => entry.event === "command_start")).toBe(false)
    } finally {
      process.env.PATH = previousPath
    }
  })

  test("a preflight failure on a retried command drops the prior attempt's result", async () => {
    const repo = tempRepo()
    const bin = join(repo, "empty-bin")
    mkdirSync(bin, { recursive: true })
    const previousPath = process.env.PATH
    try {
      const { runDir, deps, clock } = await boot(`macro m
command shell=bash on_error retry(1) skip "exit 7"
`, repo)
      await tick(runDir, deps)
      let state = await tickUntil(
        runDir,
        deps,
        (s) => s.steps.s1.status === "pending" && s.steps.s1.retries === 1,
      )
      expect(state.steps.s1.command?.attempt).toBe(1)
      process.env.PATH = bin
      clock.advance(120_000)
      state = await tickUntil(runDir, deps, (s) => s.steps.s1.status === "skipped")
      expect(state.steps.s1.summary).toBe("command shell unavailable")
      expect(state.steps.s1.command).toBeUndefined()
    } finally {
      process.env.PATH = previousPath
    }
  })

  test("a spawn error after the checks settles as command spawn failed", async () => {
    const repo = tempRepo()
    let resolveExit: (exit: CommandExit) => void = () => {}
    const exited = new Promise<CommandExit>((resolve) => {
      resolveExit = resolve
    })
    const { runDir, deps } = await boot(`macro m
command "echo hi"
`, repo, {
      processStartTime: async () => null,
      spawnCommand: () => fakeChild({ pid: 43210, exited }),
    })
    await tick(runDir, deps)
    expect((readState(runDir) as RunState).steps.s1.status).toBe("dispatched")
    resolveExit({ code: null, signal: null, error: new Error("spawn failed") })
    await new Promise((resolve) => setImmediate(resolve))
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("failed")
    expect(state.steps.s1.summary).toBe("command spawn failed")
  })
})

describe("command restart and supervision", () => {
  test("a stranded dispatched command is killed when the marker's child start time matches, then retried after the old group is gone", async () => {
    const repo = tempRepo()
    const clock = new FakeClock()
    const child = new FakeChild()
    const deps: RuntimeDeps = makeDeps(clock, child)
    const specPath = writeSpec(
      repo,
      `macro m
command on_error retry(1) skip "exit 0"
`,
    )
    const { runDir } = await startRun({
      specPath,
      repo,
      agent: "build",
      originSessionID: "origin-1",
      deps,
    })
    const sleep = spawn("/bin/sleep", ["30"], { detached: true, stdio: "ignore" })
    const sleepPid = sleep.pid as number
    try {
      const state = readState(runDir) as RunState
      state.steps.s1.status = "dispatched"
      state.steps.s1.attempts = 1
      state.steps.s1.dispatchedAt = clock.now()
      writeState(runDir, state)
      writeJsonAtomic(commandMarkerPath(runDir, "s1", 1), {
        runtime: { pid: processIdentity().pid, startedAt: processIdentity().startedAt - 1000 },
        child: { pid: sleepPid, startedAt: 5555 },
        shell: "sh",
        cwd: ".",
        attempt: 1,
      })
      deps.processStartTime = async (pid) => (pid === sleepPid ? 5555 : null)
      let oldAliveAtRetry = true
      deps.spawnCommand = (input) => {
        oldAliveAtRetry = alive(sleepPid)
        return spawnShellCommand(input)
      }
      await tick(runDir, deps)
      let after = readState(runDir) as RunState
      expect(after.steps.s1.summary).toBe("command interrupted")
      expect(await gone(sleepPid)).toBe(true)
      const interruptedRecord = after.steps.s1.command!
      expect(interruptedRecord).toEqual(
        expect.objectContaining({ shell: "sh", cwd: ".", attempt: 1, exitCode: null, signal: null }),
      )
      expect(existsSync(interruptedRecord.stdoutPath)).toBe(true)
      expect(existsSync(interruptedRecord.stderrPath)).toBe(true)
      expect(
        events(runDir).find((entry) => entry.event === "command_interrupted"),
      ).toEqual(
        expect.objectContaining({
          step: "s1",
          verb: "command",
          attempt: 1,
          stdoutPath: interruptedRecord.stdoutPath,
          stderrPath: interruptedRecord.stderrPath,
        }),
      )
      clock.advance(120_000)
      after = await tickUntil(runDir, deps, (s) => s.steps.s1.status === "done")
      expect(after.steps.s1.attempts).toBe(2)
      expect(after.steps.s1.summary).toBe("command exited 0")
      expect(oldAliveAtRetry).toBe(false)
    } finally {
      try {
        process.kill(-sleepPid, "SIGKILL")
      } catch {
        // Already killed.
      }
    }
  })

  test("a reused pid with a different start time is not killed on restart", async () => {
    const repo = tempRepo()
    const { runDir, deps, clock } = await boot(`macro m
command on_error skip "exit 0"
`, repo)
    const sleep = spawn("/bin/sleep", ["30"], { detached: true, stdio: "ignore" })
    const sleepPid = sleep.pid as number
    try {
      const state = readState(runDir) as RunState
      state.steps.s1.status = "dispatched"
      state.steps.s1.attempts = 1
      state.steps.s1.dispatchedAt = clock.now()
      writeState(runDir, state)
      writeJsonAtomic(commandMarkerPath(runDir, "s1", 1), {
        runtime: { pid: processIdentity().pid, startedAt: processIdentity().startedAt - 1000 },
        child: { pid: sleepPid, startedAt: 5555 },
        shell: "sh",
        cwd: ".",
        attempt: 1,
      })
      deps.processStartTime = async (pid) => (pid === sleepPid ? 9999 : null)
      await tick(runDir, deps)
      const after = readState(runDir) as RunState
      expect(after.steps.s1.summary).toBe("command interrupted")
      expect(alive(sleepPid)).toBe(true)
    } finally {
      try {
        process.kill(-sleepPid, "SIGKILL")
      } catch {
        // Already gone.
      }
    }
  })

  test("an owned-marker stranded command with no handle is killed while still dispatched, then fails", async () => {
    const repo = tempRepo()
    const { runDir, deps, clock } = await boot(`macro m
command "exit 0"
`, repo)
    const state = readState(runDir) as RunState
    state.steps.s1.status = "dispatched"
    state.steps.s1.attempts = 1
    state.steps.s1.dispatchedAt = clock.now()
    writeState(runDir, state)
    writeJsonAtomic(commandMarkerPath(runDir, "s1", 1), {
      runtime: processIdentity(),
      child: { pid: 43210, startedAt: 5555 },
      shell: "sh",
      cwd: ".",
      attempt: 1,
    })
    deps.processStartTime = async (pid) => (pid === 43210 ? 5555 : null)
    const kills: Array<{ pid: number; signal: NodeJS.Signals; status: string }> = []
    deps.killProcessGroup = (pid, signal) => {
      const during = readState(runDir) as RunState
      kills.push({ pid, signal, status: during.steps.s1.status })
    }
    await tick(runDir, deps)
    expect(kills).toEqual([{ pid: 43210, signal: "SIGKILL", status: "dispatched" }])
    const after = readState(runDir) as RunState
    expect(after.steps.s1.status).toBe("failed")
    expect(after.steps.s1.summary).toBe("command interrupted")
  })

  test("an owned-marker stranded command whose kill raises EPERM records command kill failed and logs the error code", async () => {
    const repo = tempRepo()
    const { runDir, deps, clock } = await boot(`macro m
command "exit 0"
`, repo)
    const state = readState(runDir) as RunState
    state.steps.s1.status = "dispatched"
    state.steps.s1.attempts = 1
    state.steps.s1.dispatchedAt = clock.now()
    writeState(runDir, state)
    writeJsonAtomic(commandMarkerPath(runDir, "s1", 1), {
      runtime: processIdentity(),
      child: { pid: 43210, startedAt: 5555 },
      shell: "sh",
      cwd: ".",
      attempt: 1,
    })
    deps.processStartTime = async (pid) => (pid === 43210 ? 5555 : null)
    deps.killProcessGroup = () => {
      throw Object.assign(new Error("not permitted"), { code: "EPERM" })
    }
    await tick(runDir, deps)
    const after = readState(runDir) as RunState
    expect(after.steps.s1.status).toBe("failed")
    expect(after.steps.s1.summary).toBe("command kill failed")
    expect(after.steps.s1.summary).not.toBe("command interrupted")
    expect(events(runDir).find((entry) => entry.event === "command_kill_failed")).toEqual(
      expect.objectContaining({
        step: "s1",
        verb: "command",
        attempt: 1,
        code: "EPERM",
      }),
    )
  })

  test("an owned-marker stranded command with retry(1) re-dispatches only after the recorded group is gone", async () => {
    const repo = tempRepo()
    const clock = new FakeClock()
    const child = new FakeChild()
    const deps: RuntimeDeps = makeDeps(clock, child)
    const specPath = writeSpec(
      repo,
      `macro m
command on_error retry(1) skip "exit 0"
`,
    )
    const { runDir } = await startRun({
      specPath,
      repo,
      agent: "build",
      originSessionID: "origin-1",
      deps,
    })
    const sleep = spawn("/bin/sleep", ["30"], { detached: true, stdio: "ignore" })
    const sleepPid = sleep.pid as number
    try {
      const state = readState(runDir) as RunState
      state.steps.s1.status = "dispatched"
      state.steps.s1.attempts = 1
      state.steps.s1.dispatchedAt = clock.now()
      writeState(runDir, state)
      writeJsonAtomic(commandMarkerPath(runDir, "s1", 1), {
        runtime: processIdentity(),
        child: { pid: sleepPid, startedAt: 5555 },
        shell: "sh",
        cwd: ".",
        attempt: 1,
      })
      deps.processStartTime = async (pid) => (pid === sleepPid ? 5555 : null)
      let oldAliveAtRetry = true
      deps.spawnCommand = (input) => {
        oldAliveAtRetry = alive(sleepPid)
        return spawnShellCommand(input)
      }
      await tick(runDir, deps)
      const afterFirst = readState(runDir) as RunState
      expect(afterFirst.steps.s1.summary).toBe("command interrupted")
      expect(await gone(sleepPid)).toBe(true)
      clock.advance(120_000)
      const after = await tickUntil(runDir, deps, (s) => s.steps.s1.status === "done")
      expect(after.steps.s1.attempts).toBe(2)
      expect(oldAliveAtRetry).toBe(false)
      expect(events(runDir).filter((entry) => entry.event === "command_interrupted")).toHaveLength(1)
    } finally {
      try {
        process.kill(-sleepPid, "SIGKILL")
      } catch {
        // Already killed.
      }
    }
  })

  test("operator stop still abandons when the stranded kill fails and logs command_kill_failed", async () => {
    const repo = tempRepo()
    const { runDir, deps, clock } = await boot(`macro m
command "sleep 30"
`, repo)
    const state = readState(runDir) as RunState
    state.steps.s1.status = "dispatched"
    state.steps.s1.attempts = 1
    state.steps.s1.dispatchedAt = clock.now()
    writeState(runDir, state)
    writeJsonAtomic(commandMarkerPath(runDir, "s1", 1), {
      runtime: processIdentity(),
      child: { pid: 43210, startedAt: 5555 },
      shell: "sh",
      cwd: ".",
      attempt: 1,
    })
    deps.processStartTime = async (pid) => (pid === 43210 ? 5555 : null)
    deps.killProcessGroup = () => {
      throw Object.assign(new Error("not permitted"), { code: "EPERM" })
    }
    writeControl(runDir, "stop", clock.now())
    await tick(runDir, deps)
    const after = readState(runDir) as RunState
    expect(after.run.status).toBe("stopped")
    expect(after.steps.s1.status).toBe("abandoned")
    expect(events(runDir).find((entry) => entry.event === "command_kill_failed")).toEqual(
      expect.objectContaining({
        step: "s1",
        verb: "command",
        attempt: 1,
        reason: "operator",
        code: "EPERM",
      }),
    )
  })

  test("a policy stop still abandons when the stranded kill fails and logs command_kill_failed", async () => {
    const repo = tempRepo({ "a.md": task("a"), "b.md": task("b") })
    const { runDir, deps, clock } = await boot(
      `macro m
foreach files(glob=tasks/*.md) as item parallel 2
  command "exit 1"
end
`,
      repo,
    )
    const state = readState(runDir) as RunState
    state.steps["s2@t2"].status = "dispatched"
    state.steps["s2@t2"].attempts = 1
    state.steps["s2@t2"].dispatchedAt = clock.now()
    // Keep the stranded record out of reconcile so the policy stop reaches
    // abandonDispatched with it still dispatched.
    state.steps["s2@t2"].backoffUntil = clock.now() + 60_000
    writeState(runDir, state)
    writeJsonAtomic(commandMarkerPath(runDir, "s2@t2", 1), {
      runtime: processIdentity(),
      child: { pid: 43211, startedAt: 6666 },
      shell: "sh",
      cwd: ".",
      attempt: 1,
    })
    deps.processStartTime = async (pid) => (pid === 43211 ? 6666 : null)
    deps.killProcessGroup = () => {
      throw Object.assign(new Error("not permitted"), { code: "EPERM" })
    }
    const after = await tickUntil(runDir, deps, (s) => s.run.status === "stopped")
    expect(after.steps["s2@t2"].status).toBe("abandoned")
    expect(events(runDir).find((entry) => entry.event === "command_kill_failed")).toEqual(
      expect.objectContaining({
        step: "s2@t2",
        verb: "command",
        attempt: 1,
        reason: "on_error",
        code: "EPERM",
      }),
    )
  })

  test("a stranded dispatched command fails as command interrupted in supervise-only mode and supervision.settle releases the mode", async () => {
    const repo = tempRepo()
    const { runDir, deps, clock } = await boot(`macro m
command on_error skip "exit 0"
`, repo)
    const supervision = createSupervision()
    expect(supervision.adopt(runDir, clock.now())).toBe(true)
    deps.superviseOnly = (dir, at) => supervision.isSuperviseOnly(dir, at)
    const state = readState(runDir) as RunState
    state.steps.s1.status = "dispatched"
    state.steps.s1.attempts = 1
    state.steps.s1.dispatchedAt = clock.now()
    writeState(runDir, state)
    await tick(runDir, deps)
    const after = readState(runDir) as RunState
    expect(after.steps.s1.summary).toBe("command interrupted")
    expect(after.steps.s1.status).toBe("skipped")
    expect(after.steps.s1.status).not.toBe("dispatched")
    supervision.settle(runDir)
    expect(supervision.isSuperviseOnly(runDir, clock.now())).toBe(false)
  })
})

describe("command output truncation and log contract", () => {
  test("streaming capture caps each output file at the limit, records full bytes and truncation, and keeps raw output out of state and log", async () => {
    const repo = tempRepo()
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    let resolveExit: (exit: CommandExit) => void = () => {}
    const exited = new Promise<CommandExit>((resolve) => {
      resolveExit = resolve
    })
    let killed = false
    const { runDir, deps } = await boot(
      `macro m
command "big"
`,
      repo,
      {
        processStartTime: async () => null,
        spawnCommand: () =>
          fakeChild({
            pid: 9876,
            stdout,
            stderr,
            exited,
            onKill: () => {
              killed = true
            },
          }),
      },
    )
    await tick(runDir, deps)
    const chunk = Buffer.alloc(6 * 1024 * 1024, "Z")
    stdout.write(chunk)
    stdout.write(chunk)
    stdout.end()
    stderr.write("SECRET_STDERR_OUTPUT")
    stderr.end()
    await new Promise((resolve) => setImmediate(resolve))
    resolveExit({ code: 0, signal: null })
    await new Promise((resolve) => setImmediate(resolve))
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    const record: StepRecord = state.steps.s1
    expect(record.status).toBe("done")
    expect(record.command?.stdoutBytes).toBe(12 * 1024 * 1024)
    expect(record.command?.stdoutTruncated).toBe(true)
    expect(statSync(record.command!.stdoutPath).size).toBe(COMMAND_OUTPUT_LIMIT_BYTES)
    expect(readFileSync(record.command!.stderrPath, "utf8")).toBe("SECRET_STDERR_OUTPUT")
    expect(record.command?.stderrBytes).toBe("SECRET_STDERR_OUTPUT".length)
    expect(record.command?.stderrTruncated).toBe(false)
    expect(killed).toBe(false)
    const result = events(runDir).find((entry) => entry.event === "command_result")
    expect(result).toEqual(
      expect.objectContaining({
        stdoutBytes: 12 * 1024 * 1024,
        stderrBytes: "SECRET_STDERR_OUTPUT".length,
        stdoutTruncated: true,
        stderrTruncated: false,
      }),
    )
    expect(readFileSync(join(runDir, "state.json"), "utf8")).not.toContain("SECRET_STDERR_OUTPUT")
    expect(readFileSync(join(runDir, "log.jsonl"), "utf8")).not.toContain("SECRET_STDERR_OUTPUT")
  })

  test("output is written incrementally before exit and each running file stays bounded with the newest tail", async () => {
    const repo = tempRepo()
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    let resolveExit: (exit: CommandExit) => void = () => {}
    const exited = new Promise<CommandExit>((resolve) => {
      resolveExit = resolve
    })
    const { runDir, deps } = await boot(
      `macro m
command "big"
`,
      repo,
      {
        processStartTime: async () => null,
        spawnCommand: () =>
          fakeChild({
            pid: 9876,
            stdout,
            stderr,
            exited,
          }),
      },
    )
    await tick(runDir, deps)
    const stdoutPath = commandOutputPath(runDir, "s1", 1, "stdout")
    const stderrPath = commandOutputPath(runDir, "s1", 1, "stderr")
    expect(existsSync(stdoutPath)).toBe(true)
    expect(existsSync(stderrPath)).toBe(true)
    stdout.write("EARLY_STDOUT")
    stderr.write("EARLY_STDERR")
    await new Promise((resolve) => setImmediate(resolve))
    expect(readFileSync(stdoutPath, "utf8")).toBe("EARLY_STDOUT")
    expect(readFileSync(stderrPath, "utf8")).toBe("EARLY_STDERR")
    expect((readState(runDir) as RunState).steps.s1.status).toBe("dispatched")

    const six = 6 * 1024 * 1024
    stdout.write(Buffer.alloc(six, "A"))
    stdout.write(Buffer.alloc(six, "B"))
    await new Promise((resolve) => setImmediate(resolve))
    expect(statSync(stdoutPath).size).toBe(COMMAND_OUTPUT_LIMIT_BYTES)
    const retained = readFileSync(stdoutPath)
    expect(retained.length).toBe(COMMAND_OUTPUT_LIMIT_BYTES)
    expect(retained[0]).toBe("A".charCodeAt(0))
    expect(retained.subarray(retained.length - six).equals(Buffer.alloc(six, "B"))).toBe(true)
    expect(statSync(stderrPath).size).toBeLessThanOrEqual(COMMAND_OUTPUT_LIMIT_BYTES)

    resolveExit({ code: 0, signal: null })
    await new Promise((resolve) => setImmediate(resolve))
    await tick(runDir, deps)
    const record = (readState(runDir) as RunState).steps.s1
    expect(record.status).toBe("done")
    expect(record.command?.stdoutBytes).toBe("EARLY_STDOUT".length + 12 * 1024 * 1024)
    expect(record.command?.stdoutTruncated).toBe(true)
    expect(record.command?.stderrBytes).toBe("EARLY_STDERR".length)
    expect(record.command?.stderrTruncated).toBe(false)
    expect(statSync(stdoutPath).size).toBe(COMMAND_OUTPUT_LIMIT_BYTES)
  })

  test("a restart with no live handle preserves the tail, creates absent files empty, and reports read-back bytes and truncation", async () => {
    const repo = tempRepo()
    const { runDir, deps, clock } = await boot(`macro m
command "echo hi"
`, repo)
    const state = readState(runDir) as RunState
    state.steps.s1.status = "dispatched"
    state.steps.s1.attempts = 1
    state.steps.s1.dispatchedAt = clock.now()
    writeState(runDir, state)
    const stdoutPath = commandOutputPath(runDir, "s1", 1, "stdout")
    const stderrPath = commandOutputPath(runDir, "s1", 1, "stderr")
    mkdirSync(join(runDir, "command", "s1"), { recursive: true })
    writeFileSync(stdoutPath, "RETAINED_TAIL")
    await tick(runDir, deps)
    const after = readState(runDir) as RunState
    const command = after.steps.s1.command!
    expect(command).toEqual(
      expect.objectContaining({
        stdoutPath,
        stderrPath,
        stdoutBytes: "RETAINED_TAIL".length,
        stderrBytes: 0,
        stdoutTruncated: false,
        stderrTruncated: false,
        exitCode: null,
        signal: null,
      }),
    )
    expect(readFileSync(stdoutPath, "utf8")).toBe("RETAINED_TAIL")
    expect(existsSync(stderrPath)).toBe(true)
    expect(statSync(stderrPath).size).toBe(0)
    expect(events(runDir).find((entry) => entry.event === "command_interrupted")).toEqual(
      expect.objectContaining({
        step: "s1",
        verb: "command",
        attempt: 1,
        exitCode: null,
        signal: null,
        stdoutPath,
        stderrPath,
        stdoutBytes: "RETAINED_TAIL".length,
        stderrBytes: 0,
        stdoutTruncated: false,
        stderrTruncated: false,
      }),
    )

    const fullRepo = tempRepo()
    const second = await boot(`macro m
command "echo hi"
`, fullRepo)
    const fullState = readState(second.runDir) as RunState
    fullState.steps.s1.status = "dispatched"
    fullState.steps.s1.attempts = 1
    fullState.steps.s1.dispatchedAt = second.clock.now()
    writeState(second.runDir, fullState)
    const fullOut = commandOutputPath(second.runDir, "s1", 1, "stdout")
    const shortErr = commandOutputPath(second.runDir, "s1", 1, "stderr")
    mkdirSync(join(second.runDir, "command", "s1"), { recursive: true })
    writeFileSync(fullOut, Buffer.alloc(COMMAND_OUTPUT_LIMIT_BYTES, "X"))
    writeFileSync(shortErr, "short")
    await tick(second.runDir, second.deps)
    const secondCommand = (readState(second.runDir) as RunState).steps.s1.command!
    expect(secondCommand.stdoutBytes).toBe(COMMAND_OUTPUT_LIMIT_BYTES)
    expect(secondCommand.stdoutTruncated).toBe(true)
    expect(secondCommand.stderrBytes).toBe("short".length)
    expect(secondCommand.stderrTruncated).toBe(false)
    expect(statSync(fullOut).size).toBe(COMMAND_OUTPUT_LIMIT_BYTES)
    expect(readFileSync(shortErr, "utf8")).toBe("short")
  })
})
