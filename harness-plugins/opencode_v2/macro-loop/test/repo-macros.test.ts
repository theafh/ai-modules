import { describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { executeCommand, type CommandContext } from "../src/command.js"
import type { MacroNode, StepNode } from "../src/language/ast.js"
import { parse } from "../src/language/parser.js"
import type { MacroRoots } from "../src/macros.js"
import type { MacroService } from "../src/service.js"
import { tempRepo } from "./fake.js"

const SHIPPED = join(import.meta.dir, "..", "specs")

const MACROS_DIR = join(import.meta.dir, "..", "..", "..", "..", ".opencode", "macros")

const SELECT_CONTRACT = "needs no operator decision and needs no Claude-only verification or run"
const PREREQUISITE_CHECK = "has no live prerequisite"
const PREREQUISITE_REFUSAL =
  "return status failed with a concrete summary naming the blocking prerequisite task"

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

function selectSteps(source: string): StepNode[] {
  return walkSteps(parse(source).ast.body).filter((step) => step.verb === "select")
}

function textOf(step: StepNode): string {
  return step.args.join(" ").replace(/\s+/g, " ")
}

/** A macro matches the ship-override set when any select step carries the contract phrase. */
function carriesSelectContract(source: string): boolean {
  return selectSteps(source).some((step) => textOf(step).includes(SELECT_CONTRACT))
}

function missingPrerequisiteWording(source: string): string[] {
  const missing: string[] = []
  for (const step of selectSteps(source)) {
    const text = textOf(step)
    if (!text.includes(PREREQUISITE_CHECK) || !text.includes(PREREQUISITE_REFUSAL)) {
      missing.push(step.id)
    }
  }
  return missing
}

function macroNames(): string[] {
  return readdirSync(MACROS_DIR)
    .filter((name) => name.endsWith(".macro"))
    .sort()
}

describe("repo ship macro select overrides", () => {
  const expectedMatched = [
    "backlog-single-lane-ship.macro",
    "five-lane-scope-ship.macro",
    "four-lane-scope-ship.macro",
    "ready-two-lane-smart-compacting-ship.macro",
    "six-lane-slice-ship.macro",
    "tests-single-lane-ship.macro",
  ]

  test("every select override with the ship contract requires no live prerequisite and refuses with a concrete blocker", () => {
    const matched: string[] = []
    const missing: string[] = []
    for (const name of macroNames()) {
      const source = readFileSync(join(MACROS_DIR, name), "utf8")
      if (!carriesSelectContract(source)) continue
      matched.push(name)
      for (const id of missingPrerequisiteWording(source)) missing.push(`${name}: ${id}`)
    }
    expect(matched).toEqual(expectedMatched)
    expect(missing).toEqual([])
  })

  test("the check fails when the prerequisite clause is removed from any one select step", () => {
    const name = "tests-single-lane-ship.macro"
    const source = readFileSync(join(MACROS_DIR, name), "utf8")
    expect(missingPrerequisiteWording(source)).toEqual([])
    const clause = ` When the task has a live prerequisite, ${PREREQUISITE_REFUSAL}.`
    const index = source.indexOf(clause)
    expect(index).toBeGreaterThanOrEqual(0)
    const broken = source.slice(0, index) + source.slice(index + clause.length)
    expect(missingPrerequisiteWording(broken).length).toBe(1)
  })

  test("tests-single-lane-ship keeps its dependency order and do ordering", () => {
    const source = readFileSync(join(MACROS_DIR, "tests-single-lane-ship.macro"), "utf8")
    const ast = parse(source).ast
    const order = ast.body.flatMap((node) =>
      node.kind === "foreach"
        ? node.body
            .filter((child) => child.kind === "do")
            .map((child) => (child.kind === "do" ? child.selector.args.name : undefined))
        : [],
    )
    expect(order).toEqual([
      "tests_deepseek-vendor-layer",
      "tests_opencode-worker-isolation",
      "tests_deepseek-default-runner-integration",
      "tests_deepseek-parallel-validation",
      "tests_deepseek-runner-test-coverage",
      "tests_deepseek-docs",
    ])
  })
})

function authoringFixture() {
  const repo = tempRepo()
  const storeRoot = mkdtempSync(join(tmpdir(), "macro-repo-macros-"))
  const roots: MacroRoots = {
    user: join(storeRoot, "user"),
    repo: join(repo, ".opencode", "macros"),
    shipped: SHIPPED,
  }
  mkdirSync(roots.user, { recursive: true })
  mkdirSync(roots.repo, { recursive: true })
  return { repo, roots }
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

function gitRepo(): string {
  const repo = tempRepo()
  execFileSync("git", ["init", "-q"], { cwd: repo })
  return repo
}

describe("new --repo writes into the target repository's store", () => {
  test("new <name> --repo DIR writes <DIR>/.opencode/macros/<name>.macro", async () => {
    const f = authoringFixture()
    const target = gitRepo()
    const response = await executeCommand(
      commandContext(f.roots, f.repo, `new repo-made --repo ${target}`),
    )
    const expected = join(target, ".opencode", "macros", "repo-made.macro")
    expect(response.text).toBe(`created ${expected}`)
    expect(existsSync(expected)).toBe(true)
    expect(readFileSync(expected, "utf8")).toContain("macro repo-made")
    expect(existsSync(join(f.roots.user, "repo-made.macro"))).toBe(false)
  })

  test("--repo wins when both --local and --repo are given", async () => {
    const f = authoringFixture()
    const target = gitRepo()
    const response = await executeCommand(
      commandContext(f.roots, f.repo, `new both-flags --local --repo ${target}`),
    )
    expect(response.text).toBe(
      `created ${join(target, ".opencode", "macros", "both-flags.macro")}`,
    )
    expect(existsSync(join(target, ".opencode", "macros", "both-flags.macro"))).toBe(true)
    expect(existsSync(join(f.roots.repo, "both-flags.macro"))).toBe(false)
  })

  test("new <name> --repo DIR refuses a non-git DIR with the git-checkout error", async () => {
    const f = authoringFixture()
    const target = mkdtempSync(join(tmpdir(), "macro-non-git-"))
    const response = await executeCommand(
      commandContext(f.roots, f.repo, `new refused-repo --repo ${target}`),
    )
    expect(response.text).toContain("needs a repository")
    expect(response.text).toContain("git checkout")
    expect(existsSync(join(target, ".opencode", "macros", "refused-repo.macro"))).toBe(false)
  })
})
