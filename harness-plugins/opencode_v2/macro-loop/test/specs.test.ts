import { describe, expect, test } from "bun:test"
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import type { MacroNode, RepeatNode, StepNode } from "../src/language/ast.js"
import { parse } from "../src/language/parser.js"

const ROOT = join(import.meta.dir, "..")
const SPECS = join(ROOT, "specs")

const SPEC_FILES = [
  "stacked-task-loop.macro",
  "single-task-implement-audit.macro",
  "git-review-loop.macro",
]

function load(name: string) {
  return parse(readFileSync(join(SPECS, name), "utf8")).ast
}

function stepPolicies(nodes: readonly MacroNode[]): Array<[string, string]> {
  const out: Array<[string, string]> = []
  for (const node of nodes) {
    if (node.kind === "step") out.push([node.verb, node.on_error])
    if (node.kind === "foreach" || node.kind === "repeat") out.push(...stepPolicies(node.body))
  }
  return out
}

function repeats(nodes: readonly MacroNode[]): RepeatNode[] {
  const out: RepeatNode[] = []
  for (const node of nodes) {
    if (node.kind === "repeat") {
      out.push(node)
      out.push(...repeats(node.body))
    }
    if (node.kind === "foreach") out.push(...repeats(node.body))
  }
  return out
}

function steps(nodes: readonly MacroNode[]): StepNode[] {
  const out: StepNode[] = []
  for (const node of nodes) {
    if (node.kind === "step") out.push(node)
    if (node.kind === "foreach" || node.kind === "repeat") out.push(...steps(node.body))
  }
  return out
}

describe("canonical specs", () => {
  test("every spec file parses to a non-empty AST", () => {
    for (const name of SPEC_FILES) {
      const ast = load(name)
      expect(ast.body.length).toBeGreaterThan(0)
      expect(ast.name.length).toBeGreaterThan(0)
    }
  })

  test("the stacked spec carries its node list and per-step policies", () => {
    const ast = load("stacked-task-loop.macro")
    const foreach = ast.body[0]
    expect(foreach.kind).toBe("foreach")
    if (foreach.kind !== "foreach") return
    expect(foreach.selector).toEqual({
      kind: "tasks",
      args: { status: "open,ready,implemented" },
    })
    expect(foreach.body.map((node) => (node.kind === "step" ? node.verb : node.kind))).toEqual([
      "select",
      "custom",
      "repeat",
      "finish",
      "commit",
      "repeat",
      "push",
    ])
    const custom = foreach.body[1]
    if (custom.kind === "step") expect(custom.skill).toBe("task_auto_check")

    const implementRepeat = foreach.body[2]
    expect(implementRepeat.kind).toBe("repeat")
    if (implementRepeat.kind !== "repeat") return
    expect(implementRepeat.until).toBe("audit_stamped")
    expect(implementRepeat.on_unmet).toBe("abandon")
    expect(implementRepeat.body.map((node) => node.kind === "step" && node.verb)).toEqual([
      "implement",
      "commit",
      "audit",
    ])

    const reviewRepeat = foreach.body[5]
    expect(reviewRepeat.kind).toBe("repeat")
    if (reviewRepeat.kind !== "repeat") return
    expect(reviewRepeat.until).toBe("review_clean")
    expect(reviewRepeat.max_rounds).toBe(4)
    expect(reviewRepeat.on_unmet).toBe("stop")
    expect(reviewRepeat.body.map((node) => node.kind === "step" && node.verb)).toEqual([
      "review",
      "commit",
    ])

    expect(stepPolicies(ast.body)).toEqual([
      ["select", "skip"],
      ["custom", "retry(2) skip"],
      ["implement", "skip"],
      ["commit", "stop"],
      ["audit", "skip"],
      ["finish", "skip"],
      ["commit", "stop"],
      ["review", "retry(1)"],
      ["commit", "stop"],
      ["push", "stop"],
    ])
  })

  test("the merged spec documents its fail-fast four-token edit", () => {
    const header = readFileSync(join(SPECS, "stacked-task-loop.macro"), "utf8")
      .split("\n")
      .filter((line) => line.startsWith("#"))
      .join("\n")
    expect(header).toContain("fail-fast")
    expect(header).toMatch(/task_auto_check on_error retry\(2\) skip\s*->\s*retry\(2\)/)
    expect(header).toMatch(/on_unmet abandon\s*->\s*on_unmet stop/)
    expect(header).toMatch(/step implement on_error skip\s*->\s*retry\(2\)/)
    expect(header).toMatch(/step audit on_error skip\s*->\s*retry\(2\)/)
  })

  test("the single-task template carries its node list and policies", () => {
    const ast = load("single-task-implement-audit.macro")
    expect(ast.params).toEqual([{ name: "task_file" }])
    const foreach = ast.body[0]
    expect(foreach.kind).toBe("foreach")
    if (foreach.kind !== "foreach") return
    expect(foreach.selector).toEqual({ kind: "tasks", args: { name: "$task_file" } })
    expect(foreach.body.map((node) => (node.kind === "step" ? node.verb : node.kind))).toEqual([
      "custom",
      "repeat",
      "finish",
      "commit",
    ])
    const readiness = foreach.body[0]
    if (readiness.kind === "step") expect(readiness.skill).toBe("task_auto_check")
    const repeat = foreach.body[1]
    expect(repeat.kind).toBe("repeat")
    if (repeat.kind !== "repeat") return
    expect(repeat.body.map((node) => node.kind === "step" && node.verb)).toEqual([
      "implement",
      "audit",
      "commit",
    ])
    const implement = repeat.body[0]
    expect(
      implement.kind === "step" &&
        implement.args.some((arg) => arg.includes("Work the carried findings from the prior round")),
    ).toBe(true)
    expect(repeat.until).toBe("audit_stamped")
    expect(repeat.on_unmet).toBe("stop")
    expect(foreach.body[2].kind).toBe("step")
    expect(stepPolicies(ast.body)).toEqual([
      ["custom", "retry(2) skip"],
      ["implement", "retry(1) escalate"],
      ["audit", "retry(1) escalate"],
      ["commit", "stop"],
      ["finish", "skip"],
      ["commit", "stop"],
    ])
  })

  test("the single-task template's header marks it a template that ends at finish", () => {
    const header = readFileSync(join(SPECS, "single-task-implement-audit.macro"), "utf8")
      .split("\n")
      .filter((line) => line.startsWith("#"))
      .join("\n")
    expect(header).toContain("template")
    expect(header).toMatch(/ends after `finish` and its commit, with no review or push step; a lane fold/)
    expect(header).toContain("still pushes the run branch")
    expect(header).toContain("selects nothing")
  })

  test("the git-review spec carries its review/commit/push repeat", () => {
    const ast = load("git-review-loop.macro")
    const [repeat] = repeats(ast.body)
    expect(repeat.until).toBe("review_clean")
    expect(repeat.on_unmet).toBe("stop")
    expect(repeat.max_rounds).toBe(5)
    expect(
      repeat.body.map((node) => (node.kind === "step" ? node.verb : node.kind)),
    ).toEqual(["review", "commit", "command"])
    const push = repeat.body[2]
    expect(push.kind).toBe("command")
    if (push.kind !== "command") return
    expect(push.command).toBe("git push")
    expect(push.on_error).toBe("stop")
    expect(push.bound).toBe("30m")
    expect(stepPolicies(ast.body)).toEqual([
      ["review", "retry(1)"],
      ["commit", "stop"],
    ])
  })

  test("the shipped specs directory holds only the listed specs", () => {
    const shipped = readdirSync(SPECS).filter((name) => name.endsWith(".macro"))
    expect(shipped.sort()).toEqual([...SPEC_FILES].sort())
  })

  test("every foreach carries a selector and no spec embeds a frozen work list", () => {
    for (const name of SPEC_FILES) {
      const ast = load(name)
      const walk = (nodes: readonly MacroNode[]) => {
        for (const node of nodes) {
          if (node.kind === "foreach") {
            expect(node.selector.kind).toBeDefined()
            expect(Object.keys(node.selector.args).length).toBeGreaterThan(0)
            walk(node.body)
          }
          if (node.kind === "repeat") walk(node.body)
        }
      }
      walk(ast.body)
      expect(steps(ast.body).length).toBeGreaterThan(0)
    }
  })

  test("the package publishes its specs and documents them by kind", () => {
    const manifest = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
      files: string[]
    }
    expect(manifest.files).toContain("specs")
    const readme = readFileSync(join(ROOT, "README.md"), "utf8")
    const specs = readme.slice(readme.indexOf("## Specs"))
    expect(specs).toMatch(/\|\s*Kind\s*\|/)
    expect(specs).toMatch(/\|\s*Backlog preset\s*\|/)
    expect(specs).toMatch(/\|\s*Single-task template\s*\|/)
    expect(specs).toMatch(/\|\s*Standalone review loop\s*\|/)
    expect(specs).toContain("no review or push *step*")
    expect(specs).toContain("a lane fold still pushes the run branch")
    expect(specs).not.toContain("afk-backlog")
  })
})
