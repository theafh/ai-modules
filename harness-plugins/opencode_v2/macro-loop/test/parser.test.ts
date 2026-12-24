import { describe, expect, spyOn, test } from "bun:test"
import { execFileSync } from "node:child_process"
import * as nodeFs from "node:fs"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, sep } from "node:path"
import { expand } from "../src/expander.js"
import { DEFAULT_BUDGET } from "../src/language/ast.js"
import type { MacroNode } from "../src/language/ast.js"
import { MacroParseError, parse, validate } from "../src/language/parser.js"
import { render } from "../src/language/render.js"
import { parseSelector, resolveSelector } from "../src/language/selector.js"

const FIXTURE_TREE = join(import.meta.dir, "fixtures/task-tree")

const STACKED = `macro stacked-task-loop
budget iterations=200 wallclock=10h consecutive_errors=3
foreach tasks(status=open) as task
  step select on_error skip
  repeat max_rounds=3 on_unmet stop
    step implement on_error retry(2)
    step audit on_error retry(2)
  until audit_stamped
  step finish on_error skip
  step commit on_error stop
  step review on_error retry(1)
  step push on_error stop
end
`

function expectParseError(source: string): readonly { line: number; message: string }[] {
  try {
    parse(source)
  } catch (error) {
    if (error instanceof MacroParseError) return error.errors
    throw error
  }
  throw new Error("expected a parse error")
}

describe("parser", () => {
  test("parses the stacked example into foreach, repeat, and step nodes", () => {
    const { ast, sourceHash } = parse(STACKED)
    expect(sourceHash).toHaveLength(64)
    expect(ast.name).toBe("stacked-task-loop")
    expect(ast.budget.iterations).toBe(200)
    expect(ast.budget.wallclock).toBe(10 * 60 * 60 * 1000)

    const foreach = ast.body[0]
    expect(foreach.kind).toBe("foreach")
    if (foreach.kind !== "foreach") return
    expect(foreach.selector).toEqual({ kind: "tasks", args: { status: "open" } })
    expect(foreach.var).toBe("task")
    expect(foreach.id).toBe("s1")

    const select = foreach.body[0]
    expect(select.kind).toBe("step")
    if (select.kind !== "step") return
    expect(select.verb).toBe("select")
    expect(select.skill).toBe("task_select")
    expect(select.on_error).toBe("skip")
    expect(select.bound).toBe("30m")

    const repeat = foreach.body[1]
    expect(repeat.kind).toBe("repeat")
    if (repeat.kind !== "repeat") return
    expect(repeat.until).toBe("audit_stamped")
    expect(repeat.max_rounds).toBe(3)
    expect(repeat.on_unmet).toBe("stop")
    expect(repeat.body.map((node) => node.kind === "step" && node.verb)).toEqual([
      "implement",
      "audit",
    ])

    expect(foreach.body.slice(2).map((node) => node.kind === "step" && node.verb)).toEqual([
      "finish",
      "commit",
      "review",
      "push",
    ])
  })

  test("assigns document-order ids to every block and step node", () => {
    const { ast } = parse(STACKED)
    const ids: string[] = []
    const walk = (nodes: readonly MacroNode[]) => {
      for (const node of nodes) {
        ids.push(node.id)
        if (node.kind === "foreach" || node.kind === "repeat") walk(node.body)
      }
    }
    walk(ast.body)
    expect(ids).toEqual(["s1", "s2", "s3", "s4", "s5", "s6", "s7", "s8", "s9"])
  })

  test("parses ask, checkpoint, a summed duration, and defaulted budget fields", () => {
    const source = `macro shapes
budget wallclock=1h30m tokens=unbounded
ask "Which task should run first?"
checkpoint
step implement
`
    const { ast } = parse(source)
    expect(ast.budget.wallclock).toBe(90 * 60 * 1000)
    expect(ast.budget.tokens).toBeNull()
    expect(ast.budget.iterations).toBe(DEFAULT_BUDGET.iterations)
    expect(ast.budget.consecutive_errors).toBe(DEFAULT_BUDGET.consecutive_errors)
    expect(ast.budget.reminder_minutes).toBe(30)

    const ask = ast.body[0]
    expect(ask.kind).toBe("ask")
    if (ask.kind === "ask") {
      expect(ask.text).toBe("Which task should run first?")
      expect(Object.keys(ask).sort()).toEqual(["id", "kind", "text"])
    }
    expect(ast.body[1]).toEqual({ kind: "checkpoint", id: "s2" })
    const step = ast.body[2]
    expect(step.kind).toBe("step")
    if (step.kind === "step") {
      expect(step.on_error).toBe("stop")
      expect(step.bound).toBe("30m")
    }
  })

  test("maps every verb to its skill, including push and custom", () => {
    const source = `macro verbs
step select
step check
step implement
step audit
step fix
step review
step commit
step push
step finish
step custom task_auto_check tasks/foo.md
`
    const { ast } = parse(source)
    const skills = ast.body.map((node) => (node.kind === "step" ? node.skill : undefined))
    expect(skills).toEqual([
      "task_select",
      "task_check",
      "task_implement",
      "task_audit",
      "task_fix",
      "git_auto_review",
      "git_commit",
      null,
      "task_finish",
      "task_auto_check",
    ])
    const custom = ast.body[9]
    if (custom.kind === "step") expect(custom.args).toEqual(["tasks/foo.md"])
  })

  test("parses a prompt step with no skill, one instruction, policy, and bound", () => {
    const { ast } = parse(`macro prompt-step
step prompt "run these evals and fix test issues" on_error retry(2) skip bound=45m
`)
    const step = ast.body[0]
    expect(step.kind).toBe("step")
    if (step.kind !== "step") return
    expect(step.verb).toBe("prompt")
    expect(step.skill).toBeNull()
    expect(step.args).toEqual(["run these evals and fix test issues"])
    expect(step.on_error).toBe("retry(2) skip")
    expect(step.bound).toBe("45m")
  })

  test("round-trips a prompt instruction with spaces, #, an escaped quote, and a placeholder", () => {
    const source = `macro prompt-round-trip
param target
step prompt "fix # $target and say \\"hi\\"" on_error retry(1) bound=20m
`
    const { ast } = parse(source)
    const rendered = render(ast)
    expect(rendered).toContain('step prompt "fix # $target and say \\"hi\\""')
    expect(parse(rendered).ast).toEqual(ast)
  })

  test("treats a quoted prompt instruction as text when it matches an option token", () => {
    for (const instruction of ["on_error", "parallel", "bound=5m", "bound=the limit"]) {
      const { ast } = parse(`macro prompt-option-text
step prompt "${instruction}" on_error skip bound=10m
`)
      const step = ast.body[0]
      expect(step.kind).toBe("step")
      if (step.kind !== "step") return
      expect(step.args).toEqual([instruction])
      expect(step.on_error).toBe("skip")
      expect(step.bound).toBe("10m")
      expect(parse(render(ast)).ast).toEqual(ast)
    }
  })

  test("rejects prompt with no instruction, an unquoted multi-token instruction, and an undeclared placeholder", () => {
    const noInstruction = expectParseError(`macro bad
step prompt
`)
    expect(noInstruction[0].line).toBe(2)
    expect(noInstruction[0].message).toContain("prompt")

    const emptyInstruction = expectParseError(`macro bad
step prompt ""
`)
    expect(emptyInstruction[0].line).toBe(2)
    expect(emptyInstruction[0].message).toContain("prompt")

    const whitespaceInstruction = expectParseError(`macro bad
step prompt "   "
`)
    expect(whitespaceInstruction[0].line).toBe(2)
    expect(whitespaceInstruction[0].message).toContain("prompt")

    const multi = expectParseError(`macro bad
step prompt run these
`)
    expect(multi[0].line).toBe(2)
    expect(multi[0].message).toContain("quote")

    const placeholder = expectParseError(`macro bad
step prompt "work on $missing"
`)
    expect(placeholder[0].line).toBe(2)
    expect(placeholder[0].message).toContain("$missing")
  })

  test("is deterministic for the same source", () => {
    const first = parse(STACKED)
    const second = parse(STACKED)
    expect(JSON.stringify(first.ast)).toBe(JSON.stringify(second.ast))
    expect(first.sourceHash).toBe(second.sourceHash)
  })

  test("parses a top-level repeat and records a multi-step predicate", () => {
    const source = `macro git-review
repeat max_rounds=5 on_unmet stop
  step review on_error retry(1)
  step commit
  step push
until review_clean
`
    const { ast } = parse(source)
    const repeat = ast.body[0]
    expect(repeat.kind).toBe("repeat")
    if (repeat.kind !== "repeat") return
    expect(repeat.until).toBe("review_clean")
    expect(repeat.max_rounds).toBe(5)
    expect(repeat.body.map((node) => node.kind === "step" && node.verb)).toEqual([
      "review",
      "commit",
      "push",
    ])
  })

  test("resolves $var inside its declaring foreach", () => {
    const source = `macro one
foreach files(glob=tasks/*.md) as target
  step implement $target
end
`
    const { ast } = parse(source)
    const foreach = ast.body[0]
    if (foreach.kind !== "foreach") throw new Error("expected foreach")
    const step = foreach.body[0]
    if (step.kind !== "step") throw new Error("expected step")
    expect(step.args).toEqual(["$target"])
  })
})

describe("validation", () => {
  const cases: Array<[string, string]> = [
    ["unknown verb", "macro m\nstep frobnicate\n"],
    ["unknown predicate", "macro m\nrepeat\nstep audit\nuntil all_green\n"],
    ["unknown policy", "macro m\nstep audit on_error maybe\n"],
    ["unbalanced foreach", "macro m\nforeach tasks(status=open)\nstep audit\n"],
    ["unbalanced repeat", "macro m\nrepeat\nstep audit\n"],
    ["stray until", "macro m\nuntil audit_stamped\nstep audit\n"],
    ["missing selector", "macro m\nforeach\nstep audit\nend\n"],
    ["out-of-scope var", "macro m\nstep implement $target\n"],
    ["non-positive budget", "macro m\nbudget iterations=0\nstep audit\n"],
    ["no step", "macro m\ncheckpoint\n"],
  ]

  for (const [name, source] of cases) {
    test(`rejects ${name} with a line-numbered error`, () => {
      const errors = expectParseError(source)
      expect(errors.length).toBeGreaterThan(0)
      expect(errors[0].line).toBeGreaterThan(0)
      expect(typeof errors[0].message).toBe("string")
      expect(validate(source)).toEqual(errors)
    })
  }

  test("accepts a valid spec", () => {
    expect(validate(STACKED)).toEqual([])
  })

  test("accepts on_unmet abandon on a repeat and rejects it on a do", () => {
    const parsed = parse(`macro ok
repeat max_rounds=2 on_unmet abandon
  step audit
until audit_stamped
`)
    const node = parsed.ast.body[0]
    if (node.kind !== "repeat") throw new Error("expected repeat")
    expect(node.on_unmet).toBe("abandon")

    const errors = expectParseError(`macro bad
do tasks(status=open) as task max_rounds=2 on_unmet abandon
  step audit
end
`)
    expect(errors[0].line).toBe(2)
    expect(errors[0].message).toContain("abandon")
    expect(errors[0].message).toContain("repeat")
  })

  test("finding 5: rejects retry(n) for on_unmet with a line-numbered error naming the option", () => {
    const source = `macro bad
repeat max_rounds=2 on_unmet retry(2)
  step audit
until audit_stamped
`
    const errors = expectParseError(source)
    expect(errors.length).toBeGreaterThan(0)
    expect(errors[0].line).toBe(2)
    expect(errors[0].message).toContain("on_unmet")
    expect(errors[0].message).toContain("retry(2)")
    expect(validate(source)).toEqual(errors)
  })
})

describe("selectors", () => {
  test("stores a selector as {kind, args} and never as a file list", () => {
    const { ast } = parse(STACKED)
    const foreach = ast.body[0]
    if (foreach.kind !== "foreach") throw new Error("expected foreach")
    expect(foreach.selector).toEqual({ kind: "tasks", args: { status: "open" } })
  })

  test("parses every selector form", () => {
    expect(parseSelector("tasks(status=open)")).toEqual({
      kind: "tasks",
      args: { status: "open" },
    })
    expect(parseSelector("tasks(scope=alpha)")).toEqual({
      kind: "tasks",
      args: { scope: "alpha" },
    })
    expect(parseSelector("tasks(name=alpha_task)")).toEqual({
      kind: "tasks",
      args: { name: "alpha_task" },
    })
    expect(parseSelector("tasks(path=tasks/*_task.md)")).toEqual({
      kind: "tasks",
      args: { path: "tasks/*_task.md" },
    })
    expect(parseSelector("tasks(match=bugfix)")).toEqual({
      kind: "tasks",
      args: { match: "bugfix" },
    })
    expect(parseSelector("files(glob=tasks/*.md)")).toEqual({
      kind: "files",
      args: { glob: "tasks/*.md" },
    })
    expect(parseSelector("git(ahead_of=main)")).toEqual({
      kind: "git",
      args: { ahead_of: "main" },
    })
    expect(parseSelector("picked()")).toEqual({ kind: "picked", args: {} })
    expect(parseSelector("picked(status=ready)")).toEqual({
      kind: "picked",
      args: { status: "ready" },
    })
    expect(parseSelector("picked(foo=1)")).toBeNull()
    expect(parseSelector("bogus(x=1)")).toBeNull()
  })

  test("parses pick as task_select and picked() only on a do loop", () => {
    const { ast } = parse(`macro picked
step pick
do picked() as task
  step implement $task
until no_work_left
`)
    const step = ast.body[0]
    expect(step.kind).toBe("step")
    if (step.kind === "step") {
      expect(step.verb).toBe("pick")
      expect(step.skill).toBe("task_select")
    }
    const loop = ast.body[1]
    expect(loop.kind).toBe("do")
    if (loop.kind === "do") {
      expect(loop.selector).toEqual({ kind: "picked", args: {} })
    }
    expectParseError(`macro bad
foreach picked() as task
  step audit
end
`)
  })

  test("accepts a comma list as one status key and rejects a second key", () => {
    expect(parseSelector("tasks(status=open,ready)")).toEqual({
      kind: "tasks",
      args: { status: "open,ready" },
    })
    expect(parseSelector("tasks(status=open scope=alpha)")).toBeNull()
    const { ast } = parse(`macro one
foreach tasks(status=open,ready) as task
  step audit
end
`)
    expect(render(ast)).toContain("foreach tasks(status=open,ready) as task")
  })

  test("resolves every tasks(...) form against the fixture tree, ordered by path", () => {
    const ids = (raw: string) => {
      const selector = parseSelector(raw)
      if (!selector) throw new Error(`bad selector ${raw}`)
      return resolveSelector(selector, FIXTURE_TREE).map((item) => item.id)
    }
    expect(ids("tasks(status=open)")).toEqual([
      "alpha_task",
      "beta_task",
      "bugfix_task",
      "delta_task",
    ])
    expect(ids("tasks(status=ready)")).toEqual(["gamma_task"])
    expect(ids("tasks(status=open,ready,implemented)")).toEqual([
      "alpha_task",
      "beta_task",
      "bugfix_task",
      "delta_task",
      "epsilon_task",
      "gamma_task",
    ])
    expect(ids("tasks(scope=alpha)")).toEqual(["alpha_task", "bugfix_task", "gamma_task"])
    expect(ids("tasks(name=delta_task)")).toEqual(["delta_task"])
    expect(ids("tasks(path=tasks/*_task.md)")).toEqual([
      "alpha_task",
      "beta_task",
      "bugfix_task",
      "delta_task",
      "epsilon_task",
      "gamma_task",
      "zeta_task",
    ])
    expect(ids("tasks(match=bugfix)")).toEqual(["bugfix_task"])
  })

  test("a one-entry status list matches only that status", () => {
    const selector = parseSelector("tasks(status=open)")
    if (!selector) throw new Error("bad selector")
    expect(resolveSelector(selector, FIXTURE_TREE).map((item) => item.id)).toEqual([
      "alpha_task",
      "beta_task",
      "bugfix_task",
      "delta_task",
    ])
  })

  test("parses scopes() and scopes(status=...) and rejects other scopes keys", () => {
    expect(parseSelector("scopes()")).toEqual({ kind: "scopes", args: {} })
    expect(parseSelector("scopes(status=ready)")).toEqual({
      kind: "scopes",
      args: { status: "ready" },
    })
    expect(parseSelector("scopes(status=open,ready)")).toEqual({
      kind: "scopes",
      args: { status: "open,ready" },
    })
    expect(parseSelector("scopes(scope=alpha)")).toBeNull()
    expect(parseSelector("scopes(status=ready scope=alpha)")).toBeNull()
  })

  test("parses tasks(scope_exact=...) and rejects a second tasks key", () => {
    expect(parseSelector("tasks(scope_exact=alpha)")).toEqual({
      kind: "tasks",
      args: { scope_exact: "alpha" },
    })
    expect(parseSelector("tasks(scope_exact=alpha status=open)")).toBeNull()
  })

  test("parses tasks(scope_glob=...) and rejects a second tasks key", () => {
    expect(parseSelector("tasks(scope_glob=plugins/*/skills/**)")).toEqual({
      kind: "tasks",
      args: { scope_glob: "plugins/*/skills/**" },
    })
    expect(parseSelector("tasks(scope_glob=plugins/*/skills/** status=ready)")).toBeNull()
  })

  test("scope_glob matches plugin-skill scopes and excludes non-plugin-skill scopes", () => {
    const root = mkdtempSync(join(tmpdir(), "macro-loop-scope-glob-"))
    try {
      mkdirSync(join(root, "tasks"), { recursive: true })
      const writeTask = (name: string, scope: string) => {
        writeFileSync(
          join(root, "tasks", `${name}.md`),
          `---\nstatus: ready\nscope: ${scope}\ndescription: ${name}\n---\n\n# ${name}\n`,
        )
      }
      writeTask("git_review", "plugins/ai_dev/skills/git_auto_review")
      writeTask("wiki_scripts", "plugins/knowledge_management/skills/wiki/scripts")
      writeTask("plugin_root", "plugins/ai_dev")
      writeTask("plugin_agents", "plugins/ai_dev/agents")
      writeTask("macro_loop", "harness-plugins/opencode_v2/macro-loop")

      const ids = (raw: string) => {
        const selector = parseSelector(raw)
        if (!selector) throw new Error(`bad selector ${raw}`)
        return resolveSelector(selector, root).map((item) => item.id)
      }
      expect(ids("tasks(scope_glob=plugins/*/skills/**)")).toEqual(["git_review", "wiki_scripts"])
      expect(ids("tasks(scope_exact=harness-plugins/opencode_v2/macro-loop)")).toEqual([
        "macro_loop",
      ])
      const lane1 = ids("tasks(scope_glob=plugins/*/skills/**)")
      const lane2 = ids("tasks(scope_exact=harness-plugins/opencode_v2/macro-loop)")
      expect(lane1.filter((id) => lane2.includes(id))).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("resolves scopes() on a temp tree with distinct sorted exact scopes and no unscoped item", () => {
    const root = mkdtempSync(join(tmpdir(), "macro-loop-scopes-"))
    try {
      const tasks = join(root, "tasks")
      mkdirSync(tasks, { recursive: true })
      const writeTask = (name: string, scope: string | null, status: string) => {
        const scopeLine = scope === null ? "" : `scope: ${scope}\n`
        writeFileSync(
          join(tasks, `${name}.md`),
          `---\nstatus: ${status}\n${scopeLine}description: ${name}\n---\n\n# ${name}\n`,
        )
      }
      writeTask("a1", "beta", "ready")
      writeTask("a2", "alpha", "open")
      writeTask("a3", "alpha", "ready")
      writeTask("a4", "alpha/sub", "ready")
      writeTask("a5", null, "ready")

      const ids = (raw: string) => {
        const selector = parseSelector(raw)
        if (!selector) throw new Error(`bad selector ${raw}`)
        return resolveSelector(selector, root).map((item) => item.id)
      }
      expect(ids("scopes()")).toEqual(["alpha", "alpha/sub", "beta"])
      expect(ids("scopes(status=ready)")).toEqual(["alpha", "alpha/sub", "beta"])
      expect(ids("scopes(status=open)")).toEqual(["alpha"])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("scope_exact matches the whole scope while scope keeps prefix matching", () => {
    const root = mkdtempSync(join(tmpdir(), "macro-loop-scope-exact-"))
    try {
      mkdirSync(join(root, "tasks"), { recursive: true })
      writeFileSync(
        join(root, "tasks", "one.md"),
        "---\nstatus: ready\nscope: alpha\ndescription: one\n---\n",
      )
      writeFileSync(
        join(root, "tasks", "two.md"),
        "---\nstatus: ready\nscope: alpha/sub\ndescription: two\n---\n",
      )
      const ids = (raw: string) => {
        const selector = parseSelector(raw)
        if (!selector) throw new Error(`bad selector ${raw}`)
        return resolveSelector(selector, root).map((item) => item.id)
      }
      expect(ids("tasks(scope_exact=alpha)")).toEqual(["one"])
      expect(ids("tasks(scope=alpha)")).toEqual(["one", "two"])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("expands scopes parallel foreach around a do with substituted scope_exact selector", () => {
    const root = mkdtempSync(join(tmpdir(), "macro-loop-scope-lanes-"))
    try {
      mkdirSync(join(root, "tasks"), { recursive: true })
      const writeTask = (name: string, scope: string) => {
        writeFileSync(
          join(root, "tasks", `${name}.md`),
          `---\nstatus: ready\nscope: ${scope}\ndescription: ${name}\n---\n\n# ${name}\n`,
        )
      }
      writeTask("a1", "alpha")
      writeTask("a2", "alpha")
      writeTask("b1", "alpha/sub")
      writeTask("c1", "beta")

      const source = `macro scoped
foreach scopes(status=ready) as scope parallel 4
  do tasks(scope_exact=$scope) as task
    step implement $task
  until no_work_left
end
`
      const { ast } = parse(source)
      const { instances } = expand(ast, root)
      const placeholders = instances.filter((instance) => instance.verb === "do")
      expect(placeholders.map((instance) => instance.lane)).toEqual([
        "s1/t1",
        "s1/t2",
        "s1/t3",
      ])
      expect(placeholders.map((instance) => instance.do?.selector)).toEqual([
        { kind: "tasks", args: { scope_exact: "alpha" } },
        { kind: "tasks", args: { scope_exact: "alpha/sub" } },
        { kind: "tasks", args: { scope_exact: "beta" } },
      ])
      expect(placeholders.map((instance) => instance.blocks?.[0]?.width)).toEqual([4, 4, 4])
      const resolved = placeholders.map((instance) => {
        const selector = instance.do?.selector
        if (!selector) throw new Error("placeholder has no do selector")
        return resolveSelector(selector, root).map((item) => item.id)
      })
      expect(resolved).toEqual([["a1", "a2"], ["b1"], ["c1"]])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("resolves files(glob=) and git(ahead_of=) against the repository", () => {
    const files = parseSelector("files(glob=tasks/*_task.md)")
    if (!files) throw new Error("bad selector")
    expect(resolveSelector(files, FIXTURE_TREE).map((item) => item.path)).toEqual([
      "tasks/alpha_task.md",
      "tasks/beta_task.md",
      "tasks/bugfix_task.md",
      "tasks/delta_task.md",
      "tasks/epsilon_task.md",
      "tasks/gamma_task.md",
      "tasks/zeta_task.md",
    ])

    const root = mkdtempSync(join(tmpdir(), "macro-loop-git-"))
    try {
      const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" })
      git("init", "-q")
      git("config", "user.email", "test@example.test")
      git("config", "user.name", "Test")
      writeFileSync(join(root, "one.txt"), "one\n")
      git("add", ".")
      git("commit", "-qm", "one")
      const base = git("rev-parse", "HEAD").trim()
      writeFileSync(join(root, "two.txt"), "two\n")
      git("add", ".")
      git("commit", "-qm", "two")

      const selector = parseSelector(`git(ahead_of=${base})`)
      if (!selector) throw new Error("bad selector")
      const items = resolveSelector(selector, root)
      expect(items).toHaveLength(1)
      expect(items[0].id).toMatch(/^[0-9a-f]{40}$/)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("files(glob=) resolves from git without reading an ignored output tree", () => {
    const root = mkdtempSync(join(tmpdir(), "macro-loop-files-git-"))
    try {
      const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" })
      git("init", "-q")
      git("config", "user.email", "test@example.test")
      git("config", "user.name", "Test")
      const app = join(root, "packages", "app")
      mkdirSync(join(app, "src"), { recursive: true })
      mkdirSync(join(app, "out", "deep"), { recursive: true })
      writeFileSync(join(app, ".gitignore"), "out/\n*.log\n")
      writeFileSync(join(app, "src", "keep.ts"), "export const keep = 1\n")
      writeFileSync(join(app, "src", "skip.log"), "ignored file\n")
      writeFileSync(join(app, "out", "deep", "generated.ts"), "ignored output\n")
      git("add", ".")
      git("commit", "-qm", "fixture")
      writeFileSync(join(app, "src", "new.ts"), "export const untracked = 1\n")

      const selector = parseSelector("files(glob=**)")
      if (!selector) throw new Error("bad selector")
      const ignoredDir = join(app, "out")
      const readdirCalls: string[] = []
      const original = nodeFs.readdirSync
      const spy = spyOn(nodeFs, "readdirSync").mockImplementation(((path: never, ...rest: never[]) => {
        readdirCalls.push(String(path))
        return (original as (...args: never[]) => unknown)(path, ...rest)
      }) as never)
      let items: ReturnType<typeof resolveSelector>
      try {
        items = resolveSelector(selector, root)
      } finally {
        spy.mockRestore()
      }
      expect(
        readdirCalls.filter((path) => path === ignoredDir || path.startsWith(ignoredDir + sep)),
      ).toEqual([])

      const gitPaths = git("ls-files", "--cached", "--others", "--exclude-standard")
        .split("\n")
        .filter((path) => path.length > 0 && nodeFs.existsSync(join(root, path)))
        .sort((a, b) => a.localeCompare(b))
      expect(items.map((item) => item.path)).toEqual(gitPaths)
      expect(items.map((item) => item.path)).toContain("packages/app/src/keep.ts")
      expect(items.map((item) => item.path)).toContain("packages/app/src/new.ts")
      expect(items.map((item) => item.path)).not.toContain("packages/app/src/skip.log")
      expect(items.map((item) => item.path)).not.toContain("packages/app/out/deep/generated.ts")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("files(glob=) selects an unignored untracked file in a git repository", () => {
    const root = mkdtempSync(join(tmpdir(), "macro-loop-files-untracked-"))
    try {
      execFileSync("git", ["init", "-q"], { cwd: root })
      mkdirSync(join(root, "src"), { recursive: true })
      writeFileSync(join(root, "src", "new.ts"), "export const untracked = 1\n")
      const selector = parseSelector("files(glob=**)")
      if (!selector) throw new Error("bad selector")
      expect(resolveSelector(selector, root).map((item) => item.path)).toEqual(["src/new.ts"])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("files(glob=**) falls back to walking a non-git fixture and skips node_modules", () => {
    const root = mkdtempSync(join(tmpdir(), "macro-loop-files-nongit-"))
    try {
      mkdirSync(join(root, "src"), { recursive: true })
      mkdirSync(join(root, "docs"), { recursive: true })
      mkdirSync(join(root, "node_modules"), { recursive: true })
      writeFileSync(join(root, "src", "a.ts"), "a\n")
      writeFileSync(join(root, "docs", "b.md"), "b\n")
      writeFileSync(join(root, "node_modules", "x.js"), "x\n")
      const selector = parseSelector("files(glob=**)")
      if (!selector) throw new Error("bad selector")
      expect(resolveSelector(selector, root).map((item) => item.path)).toEqual([
        "docs/b.md",
        "src/a.ts",
      ])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe("parameters", () => {
  test("accepts a param before budget and records it on the AST", () => {
    const source = `macro one
param task_file
budget iterations=10
foreach files(glob=tasks/$task_file.md) as target
  step implement $task_file
end
`
    const { ast } = parse(source)
    expect(ast.params).toEqual([{ name: "task_file" }])
    const foreach = ast.body[0]
    if (foreach.kind !== "foreach") throw new Error("expected foreach")
    expect(foreach.selector).toEqual({ kind: "files", args: { glob: "tasks/$task_file.md" } })
    const step = foreach.body[0]
    if (step.kind !== "step") throw new Error("expected step")
    expect(step.args).toEqual(["$task_file"])
  })

  test("accepts a default on a param", () => {
    const { ast } = parse(`macro one
param tag default="all"
step custom task_select $tag
`)
    expect(ast.params).toEqual([{ name: "tag", default: "all" }])
  })

  test("rejects a param after the first body node with its line", () => {
    const errors = expectParseError(`macro one
step implement
param late
`)
    expect(errors.some((error) => error.line === 3 && /param must precede/.test(error.message))).toBe(
      true,
    )
  })

  test("rejects a param after budget with its line", () => {
    const errors = expectParseError(`macro one
budget iterations=10
param late
step implement
`)
    expect(errors.some((error) => error.line === 3 && /param must precede/.test(error.message))).toBe(
      true,
    )
  })

  test("rejects a duplicate param", () => {
    const errors = expectParseError(`macro one
param task_file
param task_file
step implement
`)
    expect(errors.some((error) => error.line === 3 && /duplicate param/.test(error.message))).toBe(true)
  })

  test("rejects a foreach variable that reuses a declared param name", () => {
    const errors = expectParseError(`macro one
param task
foreach tasks(status=open) as task
  step implement
end
`)
    expect(errors.some((error) => error.line === 3 && /declared param/.test(error.message))).toBe(true)
  })

  test("accepts $task_file in a selector, a step argument, and an ask text", () => {
    const source = `macro one
param task_file
ask "implement $task_file"
foreach files(glob=tasks/$task_file.md) as target
  step implement $task_file
end
`
    expect(validate(source)).toEqual([])
  })

  test("rejects an undeclared $name with a line-numbered error", () => {
    const errors = expectParseError(`macro one
step implement $missing
`)
    expect(errors[0].line).toBe(2)
    expect(errors[0].message).toContain("$missing")
  })

  test("accepts an escaped $ in ask text and a selector value", () => {
    const source = `macro one
ask "keep \\$HOME in mind"
foreach files(glob=\\$x) as target
  step implement
end
`
    expect(validate(source)).toEqual([])
  })

  test("rejects an unescaped $HOME with a line-numbered undeclared-name error", () => {
    const errors = expectParseError(`macro one
ask "keep $HOME in mind"
`)
    expect(errors[0].line).toBe(2)
    expect(errors[0].message).toContain("$HOME")
    expect(errors[0].message).toContain("not a declared")
  })

  test("renders param declarations so the source re-parses to an equal AST", () => {
    const source = `macro one
param task_file
param tag default="all"
foreach files(glob=tasks/$task_file.md) as target
  step implement $task_file $tag
end
`
    const { ast } = parse(source)
    const rendered = render(ast)
    expect(rendered).toContain("param task_file")
    expect(rendered).toContain('param tag default="all"')
    expect(parse(rendered).ast).toEqual(ast)
  })
})

describe("render", () => {
  test("renders an AST that re-parses to an equal AST", () => {
    const { ast } = parse(STACKED)
    const source = render(ast)
    const reparsed = parse(source)
    expect(reparsed.ast).toEqual(ast)
  })

  test("round-trips ask, checkpoint, and custom steps", () => {
    const source = `macro shapes
budget iterations=5 wallclock=45m tokens=100 consecutive_errors=2 reminder_minutes=10
foreach tasks(scope=alpha) as task
  ask "Pick one: a or b?"
  checkpoint
  step custom task_auto_check $task on_error retry(3) bound=45m
end
`
    const { ast } = parse(source)
    expect(parse(render(ast)).ast).toEqual(ast)
  })

  test("accepts a compound retry(n) skip policy and renders it back", () => {
    const source = `macro compound
step implement on_error retry(2) skip
`
    const parsed = parse(source)
    const step = parsed.ast.body[0]
    expect(step.kind).toBe("step")
    if (step.kind !== "step") throw new Error("unreachable")
    expect(step.on_error).toBe("retry(2) skip")
    expect(render(parsed.ast)).toContain("on_error retry(2) skip")
  })

  test("a compound policy leaves no fallback token among the step's arguments", () => {
    const parsed = parse(`macro compound
step implement on_error retry(2) skip
`)
    const step = parsed.ast.body[0]
    if (step.kind !== "step") throw new Error("unreachable")
    expect(step.args).toEqual([])
  })

  test("rejects a bare retry policy with a line-numbered error", () => {
    const stepErrors = expectParseError(`macro bad
step audit on_error retry
`)
    expect(stepErrors[0].line).toBe(2)
    expect(stepErrors[0].message).toContain("retry")

    const repeatErrors = expectParseError(`macro bad
repeat max_rounds=2 on_unmet retry
  step audit
until audit_stamped
`)
    expect(repeatErrors[0].line).toBe(2)
    expect(repeatErrors[0].message).toContain("retry")
  })
})

describe("worktree blocks", () => {
  test("parses a top-level worktree with optional retain and round-trips it", () => {
    const { ast } = parse(`macro wt
param target default="tasks/a.md"
worktree feature-a retain
  step implement $target
  foreach tasks(status=open) as task
    step audit $task
  end
end
`)
    const worktree = ast.body[0]
    expect(worktree.kind).toBe("worktree")
    if (worktree.kind !== "worktree") return
    expect(worktree.name).toBe("feature-a")
    expect(worktree.retain).toBe(true)
    expect(worktree.body.map((node) => node.kind)).toEqual(["step", "foreach"])
    expect(render(ast)).toContain("worktree feature-a retain")
    expect(parse(render(ast)).ast).toEqual(ast)

    const plain = parse(`macro wt
worktree plain
  step implement tasks/a.md
end
`)
    const plainNode = plain.ast.body[0]
    if (plainNode.kind !== "worktree") throw new Error("expected worktree")
    expect(plainNode.retain).toBeUndefined()
    expect(render(plain.ast)).toContain("worktree plain\n")
    expect(parse(render(plain.ast)).ast).toEqual(plain.ast)
  })

  test("a spec whose only step sits inside a worktree block parses", () => {
    const { ast } = parse(`macro wt-only
worktree feature-a
  step implement tasks/a.md
end
`)
    expect(ast.body[0].kind).toBe("worktree")
  })

  test("rejects a bad name, duplicate names, nested worktree, and unknown option with line numbers", () => {
    const badName = expectParseError(`macro bad
worktree Bad_Name
  step implement tasks/a.md
end
`)
    expect(badName[0].line).toBe(2)
    expect(badName[0].message).toContain("worktree name")

    const duplicate = expectParseError(`macro bad
worktree dup
  step implement tasks/a.md
end
worktree dup
  step audit tasks/a.md
end
`)
    expect(duplicate[0].line).toBe(5)
    expect(duplicate[0].message).toContain("duplicate worktree")

    const nestedInForeach = expectParseError(`macro bad
foreach tasks(status=open) as task
  worktree inner
    step implement $task
  end
end
`)
    expect(nestedInForeach[0].line).toBe(3)
    expect(nestedInForeach[0].message).toContain("top level")

    const nestedInWorktree = expectParseError(`macro bad
worktree outer
  worktree inner
    step implement tasks/a.md
  end
end
`)
    expect(nestedInWorktree[0].line).toBe(3)
    expect(nestedInWorktree[0].message).toContain("top level")

    const nestedInDo = expectParseError(`macro bad
do tasks(status=open) as task
  worktree inner
    step implement $task
  end
until no_work_left
`)
    expect(nestedInDo[0].line).toBe(3)
    expect(nestedInDo[0].message).toContain("top level")

    const nestedInRepeat = expectParseError(`macro bad
repeat max_rounds=2 on_unmet skip
  worktree inner
    step implement tasks/a.md
  end
until audit_stamped
`)
    expect(nestedInRepeat[0].line).toBe(3)
    expect(nestedInRepeat[0].message).toContain("top level")

    const unknownOption = expectParseError(`macro bad
worktree feature-a base=main
  step implement tasks/a.md
end
`)
    expect(unknownOption[0].line).toBe(2)
    expect(unknownOption[0].message).toContain("unknown worktree option")
  })

  test("rejects a worktree never closed by end", () => {
    const errors = expectParseError(`macro bad
worktree feature-a
  step implement tasks/a.md
`)
    expect(errors.some((entry) => entry.message.includes("worktree is never closed by end"))).toBe(
      true,
    )
  })
})
