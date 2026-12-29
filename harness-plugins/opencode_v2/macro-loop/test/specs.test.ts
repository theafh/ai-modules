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
  "readiness-parallel.macro",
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

  test("the stacked spec carries its two foreach blocks and per-step policies", () => {
    const ast = load("stacked-task-loop.macro")
    expect(ast.body).toHaveLength(2)
    const [implementedForeach, backlogForeach] = ast.body
    expect(implementedForeach.kind).toBe("foreach")
    expect(backlogForeach.kind).toBe("foreach")
    if (implementedForeach.kind !== "foreach" || backlogForeach.kind !== "foreach") return

    expect(implementedForeach.selector).toEqual({
      kind: "tasks",
      args: { status: "implemented,audited" },
    })
    expect(implementedForeach.selector.args.status.split(",")).toContain("audited")
    expect(
      implementedForeach.body.map((node) => (node.kind === "step" ? node.verb : node.kind)),
    ).toEqual(["select", "repeat", "finish", "commit", "repeat"])
    const implementedRepeat = implementedForeach.body[1]
    expect(implementedRepeat.kind).toBe("repeat")
    if (implementedRepeat.kind !== "repeat") return
    expect(implementedRepeat.until).toBe("audit_stamped")
    expect(implementedRepeat.on_unmet).toBe("abandon")
    expect(implementedRepeat.body.map((node) => node.kind === "step" && node.verb)).toEqual([
      "commit",
      "audit",
    ])
    expect(steps(implementedForeach.body).some((step) => step.verb === "implement")).toBe(false)
    expect(steps(implementedForeach.body).some((step) => step.verb === "push")).toBe(false)

    expect(backlogForeach.selector).toEqual({
      kind: "tasks",
      args: { status: "open,ready,checked" },
    })
    expect(backlogForeach.selector.args.status.split(",")).toContain("checked")
    expect(
      backlogForeach.body.map((node) => (node.kind === "step" ? node.verb : node.kind)),
    ).toEqual(["select", "custom", "repeat", "finish", "commit", "repeat"])
    expect(steps(backlogForeach.body).some((step) => step.verb === "push")).toBe(false)
    expect(steps(ast.body).some((step) => step.verb === "push")).toBe(false)

    const custom = backlogForeach.body[1]
    if (custom.kind === "step") expect(custom.skill).toBe("task_auto_check")

    const implementRepeat = backlogForeach.body[2]
    expect(implementRepeat.kind).toBe("repeat")
    if (implementRepeat.kind !== "repeat") return
    expect(implementRepeat.until).toBe("audit_stamped")
    expect(implementRepeat.on_unmet).toBe("abandon")
    expect(implementRepeat.body.map((node) => node.kind === "step" && node.verb)).toEqual([
      "implement",
      "commit",
      "audit",
    ])

    const reviewRepeat = backlogForeach.body[5]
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
      ["commit", "stop"],
      ["audit", "skip"],
      ["finish", "skip"],
      ["commit", "stop"],
      ["review", "retry(1)"],
      ["commit", "stop"],
      ["select", "skip"],
      ["custom", "retry(2) skip"],
      ["implement", "skip"],
      ["commit", "stop"],
      ["audit", "skip"],
      ["finish", "skip"],
      ["commit", "stop"],
      ["review", "retry(1)"],
      ["commit", "stop"],
    ])
  })

  test("the merged spec documents its fail-fast four-token edit", () => {
    const source = readFileSync(join(SPECS, "stacked-task-loop.macro"), "utf8")
    const header = source
      .split("\n")
      .filter((line) => line.startsWith("#"))
      .join("\n")
    expect(header).toContain("fail-fast")
    expect(header).toMatch(/task_auto_check on_error retry\(2\) skip\s*->\s*retry\(2\)/)
    expect(header).toMatch(/on_unmet abandon\s*->\s*on_unmet stop/)
    expect(header).toMatch(
      /step implement "Work the carried findings from the prior round when the brief relays them; otherwise implement this task\." on_error skip\s*->\s*retry\(2\)/,
    )
    expect(header).toMatch(/step audit on_error skip\s*->\s*retry\(2\)/)
    expect(source).toContain(
      'step implement "Work the carried findings from the prior round when the brief relays them; otherwise implement this task." on_error skip',
    )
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

  test("the readiness-parallel spec runs task_auto_check then commit in one bounded foreach", () => {
    const ast = load("readiness-parallel.macro")
    expect(ast.body).toHaveLength(1)
    const [foreach] = ast.body
    expect(foreach.kind).toBe("foreach")
    if (foreach.kind !== "foreach") return
    expect(foreach.selector).toEqual({ kind: "tasks", args: { status: "open,checked" } })
    expect(foreach.parallel).toBe(4)
    expect(
      foreach.body.map((node) => (node.kind === "step" ? node.verb : node.kind)),
    ).toEqual(["custom", "commit"])

    const [readiness, commit] = foreach.body
    expect(readiness.kind).toBe("step")
    expect(commit.kind).toBe("step")
    if (readiness.kind !== "step" || commit.kind !== "step") return
    expect(readiness.skill).toBe("task_auto_check")
    expect(readiness.on_error).toBe("retry(2) skip")
    expect(readiness.bound).toBe("30m")
    expect(commit.on_error).toBe("stop")
    expect(commit.bound).toBe("30m")

    const verbs = steps(ast.body).map((step) => step.verb)
    for (const forbidden of ["implement", "audit", "finish", "review", "push"]) {
      expect(verbs).not.toContain(forbidden)
    }
    expect(stepPolicies(ast.body)).toEqual([
      ["custom", "retry(2) skip"],
      ["commit", "stop"],
    ])
  })

  test("the readiness-parallel spec header states its selection, lane commit, and spawn-capable agent", () => {
    const header = readFileSync(join(SPECS, "readiness-parallel.macro"), "utf8")
      .split("\n")
      .filter((line) => line.startsWith("#"))
      .join(" ")
    expect(header).toContain("readiness-only parallel loop")
    expect(header).toContain("open or checked")
    expect(header).toMatch(/never commits.*step commit/)
    expect(header).toMatch(/action: subagent/)
    expect(header).toContain("general")
    expect(header).toContain("explore")
    expect(header).toMatch(/parallel 4/)
    expect(header).toMatch(/copy/)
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

    const stackedRow = specs
      .split("\n")
      .find((line) => line.startsWith("| Backlog preset |"))
    expect(stackedRow).toBeDefined()
    const collapsedRow = (stackedRow ?? "").replace(/\s+/g, " ")
    expect(collapsedRow).toContain("then `finish`, then `commit`, then the review/commit repeat")
    expect(collapsedRow).toContain("`implemented` or `audited` task")
    expect(collapsedRow).toContain("audit-only")
    expect(collapsedRow).toContain("no push *step* inside the `foreach`")
    expect(collapsedRow).toContain("a lane fold pushes the run branch")
  })
})
