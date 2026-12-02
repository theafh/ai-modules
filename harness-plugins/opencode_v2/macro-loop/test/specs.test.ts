import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import type { MacroNode, RepeatNode, StepNode } from "../src/language/ast.js"
import { parse } from "../src/language/parser.js"

const ROOT = join(import.meta.dir, "..")
const SPECS = join(ROOT, "specs")

const SPEC_FILES = [
  "stacked-task-loop.macro",
  "afk-backlog.macro",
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
      "review",
      "commit",
      "push",
    ])
    const custom = foreach.body[1]
    if (custom.kind === "step") expect(custom.skill).toBe("task_auto_check")

    const repeat = foreach.body[2]
    expect(repeat.kind).toBe("repeat")
    if (repeat.kind !== "repeat") return
    expect(repeat.until).toBe("audit_stamped")
    expect(repeat.on_unmet).toBe("stop")
    expect(repeat.body.map((node) => node.kind === "step" && node.verb)).toEqual([
      "implement",
      "commit",
      "audit",
    ])

    expect(stepPolicies(ast.body)).toEqual([
      ["select", "skip"],
      ["custom", "retry(2)"],
      ["implement", "retry(2)"],
      ["commit", "stop"],
      ["audit", "retry(2)"],
      ["finish", "skip"],
      ["commit", "stop"],
      ["review", "retry(1)"],
      ["commit", "stop"],
      ["push", "stop"],
    ])
  })

  test("the single-task template carries its node list and policies", () => {
    const ast = load("single-task-implement-audit.macro")
    expect(ast.params).toEqual([{ name: "task_file" }])
    const foreach = ast.body[0]
    expect(foreach.kind).toBe("foreach")
    if (foreach.kind !== "foreach") return
    expect(foreach.selector).toEqual({ kind: "files", args: { glob: "tasks/$task_file.md" } })
    const repeat = foreach.body[0]
    expect(repeat.kind).toBe("repeat")
    if (repeat.kind !== "repeat") return
    expect(repeat.body.map((node) => node.kind === "step" && node.verb)).toEqual([
      "implement",
      "audit",
    ])
    expect(repeat.until).toBe("audit_stamped")
    expect(repeat.on_unmet).toBe("stop")
    expect(foreach.body[1].kind).toBe("step")
    expect(stepPolicies(ast.body)).toEqual([
      ["implement", "retry(2)"],
      ["audit", "retry(2)"],
      ["finish", "skip"],
    ])
  })

  test("the git-review spec carries its review/commit/push repeat", () => {
    const ast = load("git-review-loop.macro")
    const [repeat] = repeats(ast.body)
    expect(repeat.until).toBe("review_clean")
    expect(repeat.on_unmet).toBe("stop")
    expect(repeat.max_rounds).toBe(5)
    expect(repeat.body.map((node) => node.kind === "step" && node.verb)).toEqual([
      "review",
      "commit",
      "push",
    ])
    expect(stepPolicies(ast.body)).toEqual([
      ["review", "retry(1)"],
      ["commit", "stop"],
      ["push", "stop"],
    ])
  })

  test("the AFK spec differs from the stacked spec only in its skip policies", () => {
    const stacked = load("stacked-task-loop.macro")
    const afk = load("afk-backlog.macro")
    expect(afk.budget).toEqual(stacked.budget)
    expect(afk.body).toHaveLength(stacked.body.length)

    const diffs: string[] = []
    const walk = (a: readonly MacroNode[], b: readonly MacroNode[], path: string) => {
      expect(a).toHaveLength(b.length)
      for (let i = 0; i < a.length; i++) {
        const left = a[i]
        const right = b[i]
        expect(left.kind).toBe(right.kind)
        expect(left.id).toBe(right.id)
        if (left.kind === "step" && right.kind === "step") {
          const { on_error: leftPolicy, ...leftRest } = left
          const { on_error: rightPolicy, ...rightRest } = right
          expect(leftRest).toEqual(rightRest)
          if (leftPolicy !== rightPolicy) diffs.push(`${path}/${left.verb}:${leftPolicy}->${rightPolicy}`)
        }
        if (left.kind === "repeat" && right.kind === "repeat") {
          const { on_unmet: leftUnmet, ...leftRest } = left
          const { on_unmet: rightUnmet, ...rightRest } = right
          expect({ ...leftRest, body: undefined }).toEqual({ ...rightRest, body: undefined })
          if (leftUnmet !== rightUnmet) diffs.push(`${path}/repeat-unmet:${leftUnmet}->${rightUnmet}`)
          walk(left.body, right.body, path)
        }
        if (left.kind === "foreach" && right.kind === "foreach") {
          expect(left.selector).toEqual(right.selector)
          expect(left.var).toBe(right.var)
          walk(left.body, right.body, path)
        }
      }
    }
    walk(stacked.body, afk.body, "")

    expect(diffs.sort()).toEqual([
      "/audit:retry(2)->skip",
      "/custom:retry(2)->retry(2) skip",
      "/implement:retry(2)->skip",
      "/repeat-unmet:stop->skip",
    ])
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

  test("the package publishes its specs and documents them", () => {
    const manifest = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
      files: string[]
    }
    expect(manifest.files).toContain("specs")
    const readme = readFileSync(join(ROOT, "README.md"), "utf8")
    expect(readme).toMatch(/\|\s*Specs\s*\|/)
  })
})
