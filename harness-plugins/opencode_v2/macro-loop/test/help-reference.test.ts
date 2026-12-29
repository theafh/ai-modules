import { describe, expect, test } from "bun:test"
import {
  DEFAULT_BOUND,
  DEFAULT_BUDGET,
  LOOP_POLICIES,
  POLICIES,
  PREDICATES,
  RETURN_PREDICATES,
  TOP_PREDICATES,
  VERBS,
  VERB_SKILL,
  formatDuration,
} from "../src/language/ast.js"
import { parse } from "../src/language/parser.js"
import { SELECTORS } from "../src/language/selector.js"
import { HELP_LINE_BUDGET, renderHelp, type HelpLanguage } from "../src/help.js"
import type { MacroService } from "../src/service.js"
import { macroTools, type MacroToolContext } from "../src/tool.js"

/** The lines under one `## ` heading, up to the next heading. */
function section(text: string, heading: string): string {
  const lines = text.split("\n")
  const start = lines.indexOf(heading)
  expect(start).toBeGreaterThanOrEqual(0)
  const rest = lines.slice(start + 1)
  const end = rest.findIndex((line) => line.startsWith("## "))
  return (end < 0 ? rest : rest.slice(0, end)).join("\n")
}

/** The minimal spec help renders after its `## Minimal spec` heading. */
function minimalSpec(text: string): string {
  return section(text, "## Minimal spec")
}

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

describe("macro_help names the verbs and the skills they bind", () => {
  test("every VERBS member and every bound skill appears, custom included", () => {
    const verbs = section(renderHelp(), "## Verbs")
    for (const verb of VERBS) {
      expect(verbs).toContain(`- ${verb} ->`)
    }
    for (const [verb, skill] of Object.entries(VERB_SKILL)) {
      if (skill === null) continue
      expect(verbs).toContain(`- ${verb} -> ${skill}`)
    }
    expect(verbs).toContain("custom -> names its own skill")
  })

  test("the prompt verb line names the free-form instruction with no skill", () => {
    const verbs = section(renderHelp(), "## Verbs")
    const line = verbs.split("\n").find((entry) => entry.startsWith("- prompt ->")) ?? ""
    expect(line).toContain("free-form instruction")
    expect(line).toContain("no skill")
  })
})

describe("renderHelp reads every language set as a parameter", () => {
  test("a synthetic set reaches the output with no renderer edit", () => {
    const synthetic: HelpLanguage = {
      verbs: ["frobnicate"],
      verbSkill: { frobnicate: "task_frob" },
      selectors: [{ kind: "widgets", keys: ["color", "size"] }],
      returnPredicates: ["custom_return"],
      topPredicates: ["custom_top"],
      policies: ["halt"],
      loopPolicies: ["suspend"],
      budget: [{ key: "flurbles", value: "42" }],
      defaultBound: "17m",
      commandShells: ["fish"],
    }
    const text = renderHelp(synthetic)
    for (const token of [
      "frobnicate",
      "task_frob",
      "widgets",
      "color",
      "size",
      "custom_return",
      "custom_top",
      "halt",
      "suspend",
      "flurbles=42",
      "17m",
      "fish",
    ]) {
      expect(text).toContain(token)
    }
    // The default sets are replaced, not merged, so the synthetic run proves
    // the renderer takes the sets from its argument.
    expect(text).not.toContain("task_select")
    expect(text).not.toContain("git_auto_review")
    expect(text).not.toContain("bash")
    expect(text).not.toContain("zsh")
  })
})

describe("macro_help names each selector kind with its keys and each policy", () => {
  test("every SELECTORS entry renders its kind and every key", () => {
    const selectors = section(renderHelp(), "## Selectors")
    for (const entry of SELECTORS) {
      expect(selectors).toContain(`- ${entry.kind}(${entry.keys.join(", ")})`)
      for (const key of entry.keys) {
        expect(selectors).toContain(key)
      }
    }
  })

  test("POLICIES and LOOP_POLICIES render as whole lists", () => {
    const policies = section(renderHelp(), "## Policies")
    expect(policies).toContain(POLICIES.join(", "))
    expect(policies).toContain(LOOP_POLICIES.join(", "))
  })
})

describe("the language section names every statement keyword and its minimal spec parses", () => {
  test("each keyword and the retry form appear", () => {
    const text = renderHelp()
    for (const keyword of [
      "step",
      "ask",
      "checkpoint",
      "foreach",
      "parallel",
      "repeat",
      "do",
      "until",
      "end",
    ]) {
      expect(text).toContain(keyword)
    }
    expect(text).toContain("retry(")
  })

  test("the Statements section names the worktree construct", () => {
    const statements = section(renderHelp(), "## Statements")
    expect(statements).toContain("worktree <name>")
    expect(statements).toContain("skip/abandon lane boundary")
  })

  test("the rendered minimal spec uses a step, a do picked() loop, a foreach parallel, and a repeat", () => {
    const parsed = parse(minimalSpec(renderHelp()))
    expect(parsed.ast.name).toBe("demo")
    const kinds = parsed.ast.body.map((node) => node.kind)
    expect(kinds).toContain("step")
    expect(kinds).toContain("repeat")
    const doNode = parsed.ast.body.find((node) => node.kind === "do")
    expect(doNode?.kind).toBe("do")
    if (doNode?.kind === "do") expect(doNode.selector.kind).toBe("picked")
    const foreach = parsed.ast.body.find((node) => node.kind === "foreach")
    expect(foreach?.kind).toBe("foreach")
    if (foreach?.kind === "foreach") expect(foreach.parallel).toBe(3)
  })
})

describe("the production defaults carry the real predicate and budget constants", () => {
  test("each predicate set from the parser appears", () => {
    const text = renderHelp()
    const predicates = section(text, "## Predicates")
    expect(predicates).toContain(RETURN_PREDICATES.join(", "))
    expect(predicates).toContain(TOP_PREDICATES.join(", "))
    for (const predicate of PREDICATES) {
      expect(text).toContain(predicate)
    }
  })

  test("each DEFAULT_BUDGET field appears with its default rendered from the constant", () => {
    const statements = section(renderHelp(), "## Statements")
    expect(statements).toContain(`iterations=${String(DEFAULT_BUDGET.iterations)}`)
    expect(statements).toContain(`wallclock=${formatDuration(DEFAULT_BUDGET.wallclock)}`)
    expect(statements).toContain(
      `tokens=${DEFAULT_BUDGET.tokens === null ? "unbounded" : String(DEFAULT_BUDGET.tokens)}`,
    )
    expect(statements).toContain(`consecutive_errors=${String(DEFAULT_BUDGET.consecutive_errors)}`)
    expect(statements).toContain(`reminder_minutes=${String(DEFAULT_BUDGET.reminder_minutes)}`)
  })
})

describe("the run model section states the agent-side contract", () => {
  test("it names macro_return, the mailbox fallback, the store order, and both run-model clauses", () => {
    const text = renderHelp()
    expect(text).toContain("one fresh child agent session per step")
    expect(text).toContain(
      "while a `command` statement runs its shell directly with no child session",
    )
    expect(text).toContain("macro_return")
    expect(text).toContain("mailbox file")
    expect(text).toContain("repo store, then the user store, then the shipped")
  })

  test("it names the discovery path for valid macro_run agent values", () => {
    const text = renderHelp().replace(/\s+/g, " ")
    expect(text).toContain("harness agent list")
    expect(text).toContain("host's configured agent ids")
    expect(text).toContain("ctx.agent.get")
  })
})

describe("the command statement renders its shells from the language parameter", () => {
  test("the default help names the command statement, its options, the sh default, and no child session", () => {
    const text = renderHelp()
    expect(text).toContain("command [shell=<sh|bash|zsh>]")
    expect(text).toContain("cwd=<path>")
    expect(text).toContain("on_error")
    expect(text).toContain("bound=D")
    expect(text).toContain("no child session")
    expect(text).toContain("the shell defaults to sh")
  })
})

describe("the rendered help carries the CLI verbs and tool catalogue", () => {
  test("every CLI verb appears backtick-quoted under the CLI verbs section", () => {
    const cli = section(renderHelp(), "## CLI verbs")
    for (const verb of [
      "new",
      "show",
      "validate",
      "specs",
      "update",
      "describe",
      "search",
      "delete",
      "rename",
      "run",
      "status",
      "steps",
      "list",
      "resume",
      "pause",
      "stop",
      "requeue",
      "budget",
      "message",
      "answer",
      "logs",
      "stats",
      "registry",
    ]) {
      expect(cli).toMatch(new RegExp("`macro " + verb + "(?: |`)"))
    }
  })

  test("the tool catalogue names every registered macro tool", () => {
    const tools = section(renderHelp(), "## Tools")
    for (const tool of macroTools(context)) {
      expect(tools).toContain(`\`${tool.name}\``)
    }
  })

  test("the CLI verbs and tool catalogue stay within the line budget", () => {
    const lines = renderHelp().split("\n")
    expect(lines.length).toBeLessThanOrEqual(HELP_LINE_BUDGET)
  })
})

describe("the macro_help tool", () => {
  test("registers first with no required input and returns text without throwing", async () => {
    const tools = macroTools(context)
    expect(tools[0].name).toBe("macro_help")
    const tool = tools[0]
    expect((tool.input as { required?: readonly string[] }).required).toEqual([])
    const answer = await tool.execute({})
    expect(answer.length).toBeGreaterThan(0)
    expect(answer).toContain("## Run model")
  })

  test("the rendered text stays within the module's stated line budget", () => {
    const lines = renderHelp().split("\n")
    expect(lines.length).toBeLessThanOrEqual(HELP_LINE_BUDGET)
  })
})

describe("the bound default comes from the constant", () => {
  test("DEFAULT_BOUND renders in the step statement line", () => {
    expect(renderHelp()).toContain(`the bound defaults to ${DEFAULT_BOUND}.`)
  })
})
