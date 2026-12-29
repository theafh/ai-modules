import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { executeCommand, type CommandContext } from "../src/command.js"
import type { MacroRoots } from "../src/macros.js"
import { startRun } from "../src/run.js"
import type { MacroService } from "../src/service.js"
import { readState, writeState, type RunStatus } from "../src/state.js"
import { macroTools, type MacroToolContext } from "../src/tool.js"
import { FakeChild, FakeClock, makeDeps, tempRepo } from "./fake.js"

const SHIPPED = join(import.meta.dir, "..", "specs")
const SOURCE = "macro sample\nstep implement tasks/one.md\n"

function fixture() {
  const repo = tempRepo()
  const storeRoot = mkdtempSync(join(tmpdir(), "macro-lifecycle-stores-"))
  const roots: MacroRoots = {
    user: join(storeRoot, "user"),
    repo: join(repo, ".opencode", "macros"),
    shipped: SHIPPED,
  }
  mkdirSync(roots.user, { recursive: true })
  mkdirSync(roots.repo, { recursive: true })
  return { repo, roots }
}

function writeMacro(dir: string, name: string, source = SOURCE): string {
  mkdirSync(dir, { recursive: true })
  const path = join(dir, `${name}.macro`)
  writeFileSync(path, source)
  return path
}

function commandContext(
  roots: MacroRoots,
  repo: string,
  text: string,
): CommandContext {
  return {
    text,
    sessionID: "sess-1",
    service: {} as MacroService,
    roots,
    baseDir: repo,
    repo,
    repoIsGit: false,
    by: "tester",
  }
}

function toolNamed(roots: MacroRoots, repo: string, name: string) {
  const context: MacroToolContext = {
    service: {} as MacroService,
    roots,
    baseDir: repo,
    repo,
    repoIsGit: false,
    by: "tester",
    findReturnTarget: () => null,
    now: () => 1_700_000_000_000,
  }
  const found = macroTools(context).find((tool) => tool.name === name)
  if (found === undefined) throw new Error(`no tool ${name}`)
  return found
}

async function command(roots: MacroRoots, repo: string, text: string): Promise<string> {
  return (await executeCommand(commandContext(roots, repo, text))).text
}

describe("delete and rename refuse shipped macros and paths outside every store", () => {
  test("a shipped macro is refused and stays on disk", async () => {
    const f = fixture()
    const shippedPath = join(SHIPPED, "single-task-implement-audit.macro")
    const deleted = await command(f.roots, f.repo, "delete single-task-implement-audit")
    expect(deleted).toContain("shipped macro")
    expect(existsSync(shippedPath)).toBe(true)

    const renamed = await command(
      f.roots,
      f.repo,
      "rename single-task-implement-audit renamed-shipped",
    )
    expect(renamed).toContain("shipped macro")
    expect(existsSync(shippedPath)).toBe(true)
    expect(existsSync(join(SHIPPED, "renamed-shipped.macro"))).toBe(false)
  })

  test("a path outside every macro store root is refused instead of trusting the user fallback", async () => {
    const f = fixture()
    const outside = join(f.repo, "outside.macro")
    writeFileSync(outside, SOURCE)

    const deleted = await command(f.roots, f.repo, `delete ${outside}`)
    expect(deleted).toContain("outside every macro store")
    expect(existsSync(outside)).toBe(true)

    const renamed = await command(f.roots, f.repo, `rename ${outside} outside-renamed`)
    expect(renamed).toContain("outside every macro store")
    expect(existsSync(outside)).toBe(true)
    expect(existsSync(join(f.repo, "outside-renamed.macro"))).toBe(false)
  })
})

describe("delete and rename refuse macros used by an active run", () => {
  test("a running, paused, or awaiting_operator run blocks both verbs", async () => {
    const f = fixture()
    const macroPath = writeMacro(f.roots.repo, "busy", "macro busy\nstep implement tasks/one.md\n")
    const clock = new FakeClock()
    const child = new FakeChild()
    const deps = makeDeps(clock, child)
    const started = await startRun({
      specPath: macroPath,
      repo: f.repo,
      agent: "build",
      originSessionID: "origin-1",
      deps,
    })
    for (const status of ["running", "paused", "awaiting_operator"] as RunStatus[]) {
      const state = readState(started.runDir)
      if (state === null) throw new Error("run state unreadable")
      state.run.status = status
      writeState(started.runDir, state)

      const deleted = await command(f.roots, f.repo, "delete busy")
      expect(deleted).toContain("active run")
      expect(existsSync(macroPath)).toBe(true)

      const renamed = await command(f.roots, f.repo, "rename busy busy-renamed")
      expect(renamed).toContain("active run")
      expect(existsSync(macroPath)).toBe(true)
      expect(existsSync(join(f.roots.repo, "busy-renamed.macro"))).toBe(false)
    }
  })

  test("a paused run in a registered repository blocks delete even when the current run root is empty", async () => {
    const f = fixture()
    const otherRepo = tempRepo()
    const otherRoots: MacroRoots = {
      ...f.roots,
      repo: join(otherRepo, ".opencode", "macros"),
    }
    const macroPath = writeMacro(otherRoots.repo, "remote-busy", "macro remote-busy\nstep implement tasks/one.md\n")
    const deps = makeDeps(new FakeClock(), new FakeChild())
    const started = await startRun({
      specPath: macroPath,
      repo: otherRepo,
      agent: "build",
      originSessionID: "origin-1",
      deps,
    })
    const state = readState(started.runDir)
    if (state === null) throw new Error("run state unreadable")
    state.run.status = "paused"
    writeState(started.runDir, state)

    // The current repo is a fresh checkout with an empty run root, so only the
    // registry entry for the other repository can surface the active run.
    const emptyRepo = tempRepo()
    const deleted = await command(otherRoots, emptyRepo, "delete remote-busy")
    expect(deleted).toContain("active run")
    expect(existsSync(macroPath)).toBe(true)
  })
})

describe("an inactive non-shipped macro inside a store root can be renamed and deleted", () => {
  test("rename rewrites the declared name and delete removes the file", async () => {
    const f = fixture()
    const oldPath = writeMacro(
      f.roots.user,
      "old-name",
      "macro old-name\nstep implement tasks/one.md\n",
    )

    const renamed = await toolNamed(f.roots, f.repo, "macro_rename").execute({
      macro: "old-name",
      name: "new-name",
    })
    const newPath = join(f.roots.user, "new-name.macro")
    expect(renamed).toBe(`renamed ${oldPath} -> ${newPath}`)
    expect(existsSync(oldPath)).toBe(false)
    expect(readFileSync(newPath, "utf8")).toContain("macro new-name")

    const deleted = await command(f.roots, f.repo, "delete new-name")
    expect(deleted).toBe(`deleted ${newPath}`)
    expect(existsSync(newPath)).toBe(false)

    const second = writeMacro(f.roots.repo, "second")
    const toolDeleted = await toolNamed(f.roots, f.repo, "macro_delete").execute({
      macro: "second",
    })
    expect(toolDeleted).toBe(`deleted ${second}`)
    expect(existsSync(second)).toBe(false)
  })
})
