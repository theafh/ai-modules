import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { executeCommand, type CommandContext } from "../src/command.js"
import type { MacroRoots } from "../src/macros.js"
import type { MacroService } from "../src/service.js"
import { macroTools, type MacroToolContext } from "../src/tool.js"
import { tempRepo } from "./fake.js"

const SHIPPED = join(import.meta.dir, "..", "specs")

const SOURCE = `# First line of the fixture description.
# Second line names the fixture purpose.
macro describe-demo
param target default="tasks/one.md"
param required
budget iterations=10
step implement $target
step audit $target
`

function fixture() {
  const repo = tempRepo()
  const storeRoot = mkdtempSync(join(tmpdir(), "macro-describe-stores-"))
  const roots: MacroRoots = {
    user: join(storeRoot, "user"),
    repo: join(repo, ".opencode", "macros"),
    shipped: SHIPPED,
  }
  mkdirSync(roots.user, { recursive: true })
  mkdirSync(roots.repo, { recursive: true })
  return { repo, roots }
}

function writeMacro(dir: string, name: string, source: string): string {
  mkdirSync(dir, { recursive: true })
  const path = join(dir, `${name}.macro`)
  writeFileSync(path, source)
  return path
}

function toolContext(roots: MacroRoots, repo: string): MacroToolContext {
  return {
    service: {} as MacroService,
    roots,
    baseDir: repo,
    repo,
    repoIsGit: false,
    by: "tester",
    findReturnTarget: () => null,
    now: () => 0,
  }
}

function commandContext(roots: MacroRoots, repo: string, text: string): CommandContext {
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
  const found = macroTools(toolContext(roots, repo)).find((tool) => tool.name === name)
  if (found === undefined) throw new Error(`no tool ${name}`)
  return found
}

describe("macro_describe reports the macro's parsed shape and store identity", () => {
  test("reports params with defaults, steps with verbs and arguments, leading-comment description, origin, and shadowing", async () => {
    const f = fixture()
    writeMacro(f.roots.repo, "describe-demo", SOURCE)
    writeMacro(f.roots.user, "describe-demo", "macro describe-demo\nstep fix tasks/other.md\n")

    const text = await toolNamed(f.roots, f.repo, "macro_describe").execute({
      macro: "describe-demo",
    })
    const lines = text.split("\n")
    expect(lines).toContain("name: describe-demo")
    expect(lines).toContain("origin: repo")
    expect(lines).toContain(
      "description: First line of the fixture description. Second line names the fixture purpose.",
    )
    expect(text).toContain('target default="tasks/one.md"')
    expect(text).toContain("required")
    expect(text).toContain("s1 implement $target")
    expect(text).toContain("s2 audit $target")
    expect(text).toContain("shadowing: user")

    // The command renders the same report over the same stores.
    const command = await executeCommand(
      commandContext(f.roots, f.repo, "describe describe-demo"),
    )
    expect(command.text).toBe(text)
  })

  test("reports no shadowing when no other store defines the name", async () => {
    const f = fixture()
    writeMacro(f.roots.user, "solo", "macro solo\nstep check tasks/one.md\n")
    const text = await toolNamed(f.roots, f.repo, "macro_describe").execute({ macro: "solo" })
    expect(text).toContain("origin: user")
    expect(text).toContain("shadowing: none")
    expect(text).toContain("check tasks/one.md")
  })
})

describe("macro_search matches name, description, and step verb", () => {
  test("returns the fixture for a name, description word, and step verb, and no match otherwise", async () => {
    const f = fixture()
    writeMacro(f.roots.repo, "describe-demo", SOURCE)
    const search = toolNamed(f.roots, f.repo, "macro_search")
    for (const term of ["describe-demo", "fixture", "audit"]) {
      const text = await search.execute({ term })
      expect(text).toContain("repo describe-demo")
    }
    const miss = await search.execute({ term: "definitely-not-present" })
    expect(miss).not.toContain("describe-demo")

    const command = await executeCommand(commandContext(f.roots, f.repo, "search fixture"))
    expect(command.text).toContain("repo describe-demo")
  })

  test("matches case-insensitively", async () => {
    const f = fixture()
    writeMacro(f.roots.repo, "describe-demo", SOURCE)
    const text = await toolNamed(f.roots, f.repo, "macro_search").execute({ term: "AUDIT" })
    expect(text).toContain("repo describe-demo")
  })
})
