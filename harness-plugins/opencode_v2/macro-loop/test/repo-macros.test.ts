import { describe, expect, test } from "bun:test"
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import type { MacroNode, StepNode } from "../src/language/ast.js"
import { parse } from "../src/language/parser.js"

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
