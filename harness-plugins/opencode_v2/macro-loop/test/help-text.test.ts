import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import type { MacroService } from "../src/service.js"
import { macroTools, type MacroToolContext } from "../src/tool.js"

const README = readFileSync(join(import.meta.dir, "..", "README.md"), "utf8")

/** One tool's description, read from the registered tool set. */
function toolDescription(name: string): string {
  const context: MacroToolContext = {
    service: {} as MacroService,
    roots: { user: "/tmp/user", repo: "/tmp/repo", shipped: "/tmp/shipped" },
    baseDir: "/tmp",
    repo: "/tmp",
    repoIsGit: false,
    by: "tester",
    findReturnTarget: () => null,
    now: () => 0,
  }
  const tool = macroTools(context).find((candidate) => candidate.name === name)
  expect(tool).toBeDefined()
  return tool?.description ?? ""
}

/** The README line for a surface that opens with `lead`. */
function lineStartingWith(lead: string): string {
  const line = README.split("\n").find((entry) => entry.startsWith(lead))
  expect(line).toBeDefined()
  return line ?? ""
}

describe("resume help text in the README", () => {
  test("the /macro block names the paused-or-stopped path, the answered-parked adoption, and the running-run adoption", () => {
    const line = lineStartingWith("/macro resume <run>")
    expect(line).toMatch(/paused.*stopped/)
    expect(line).toContain("parked step resumes into awaiting_operator")
    expect(line).toContain("answered parked")
    expect(line).toContain("adopt one left running")
  })

  test("the CLI block names the paused-or-stopped path, the answered-parked adoption, and the running-run adoption", () => {
    const line = lineStartingWith("macro resume <run>")
    expect(line).toMatch(/paused.*stopped/)
    expect(line).toContain("parked step resumes into awaiting_operator")
    expect(line).toContain("answered parked")
    expect(line).toContain("adopt one left running")
  })

  test("the commands prose names the stopped-parked shape and the answered-parked adoption beside the other accepted states", () => {
    const text = README.replace(/\s+/g, " ")
    expect(text).toContain("`resume` accepts a paused run, a stopped one, or a failed one — a stopped run whose record is still `parked` resumes into `awaiting_operator` for the answer, while a stopped run with no parked record continues from its cursor, and a failed run clears its terminal lane fold entries and the retained worktrees those entries kept so the failed lanes retry — an `awaiting_operator` run whose parked step carries a recorded answer no older than that step's current question")
    expect(text).toContain("and a `running` run left behind by a server that restarted")
  })

  test("the restart-and-ownership account carries the parked answer-then-resume recipe", () => {
    const text = README.replace(/\s+/g, " ")
    expect(text).toContain("A parked `awaiting_operator` run splits the recovery across two commands")
    expect(text).toContain('`macro answer <run> <step> "<answer>" --repo <repo>` records it, then `macro resume <run> --repo <repo>` adopts the run')
  })
})

describe("macro_run help text", () => {
  test("the tool description names the discovery path for valid agent values", () => {
    const description = toolDescription("macro_run").replace(/\s+/g, " ")
    expect(description).toContain("harness agent list")
    expect(description).toContain("host's configured agent ids")
    expect(description).toContain("ctx.agent.get")
  })
})

describe("macro_resume help text", () => {
  test("the tool description and the README row each name all three accepted paths", () => {
    const row = lineStartingWith("| `macro_resume` ")
    for (const text of [toolDescription("macro_resume"), row]) {
      expect(text).toMatch(/paused.*stopped/)
      expect(text).toContain("failed")
      expect(text).toContain("parked")
      expect(text).toContain("resumes into `awaiting_operator`")
      expect(text).toContain("answered parked")
      expect(text).toContain("awaiting_operator")
      expect(text).toContain("running")
      expect(text).toContain("restart")
    }
  })
})
