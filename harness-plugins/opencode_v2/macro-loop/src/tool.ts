/**
 * The agent-callable `macro_*` tools. The `create`, `answer`, `show`, and `run`
 * verbs call the same handlers the `/macro` command calls — `createMacro`,
 * `service.answer`, `resolveMacro`/`readMacro`, and `service.run` — so a macro
 * path containing whitespace survives, and every other tool delegates to
 * `/macro` through `executeCommand`, so a tool and the command return one text
 * and no tool formats its own output.
 */

import { executeCommand, type CommandContext, type CommandResponse } from "./command.js"
import { createMacro, readMacro, resolveMacro } from "./macros.js"
import type { MacroService } from "./service.js"

export interface MacroToolContext {
  readonly service: MacroService
  readonly roots: CommandContext["roots"]
  readonly baseDir: string
  readonly repo: string
  readonly repoIsGit: boolean
  readonly by: string
}

export interface MacroTool {
  readonly name: string
  readonly description: string
  readonly input: Record<string, unknown>
  execute(input: Record<string, unknown>, sessionID?: string): Promise<string>
}

const object = (
  properties: Record<string, unknown>,
  required: readonly string[] = [],
): Record<string, unknown> => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
})

const string = { type: "string" } as const

function text(input: Record<string, unknown>, key: string): string | undefined {
  const value = input[key]
  return typeof value === "string" && value.length > 0 ? value : undefined
}

/** A `params` object of string values, or undefined when it carries none. */
function paramsOf(value: unknown): Record<string, string> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined
  const out: Record<string, string> = {}
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (typeof entry === "string") out[key] = entry
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/** Run one synthesized `/macro` invocation and return its text. */
async function viaCommand(
  ctx: MacroToolContext,
  invocation: string,
  sessionID?: string,
): Promise<string> {
  const response: CommandResponse = await executeCommand({
    text: invocation,
    sessionID: sessionID ?? "tool",
    service: ctx.service,
    roots: ctx.roots,
    baseDir: ctx.baseDir,
    repo: ctx.repo,
    repoIsGit: ctx.repoIsGit,
    by: ctx.by,
  })
  return response.text
}

/** Build the tool set over one repository's stores and the shared service. */
export function macroTools(ctx: MacroToolContext): MacroTool[] {
  return [
    {
      name: "macro_specs",
      description:
        "List every macro in the repo, user, and shipped stores, one line each as `<origin> <name> <path>`.",
      input: object({}),
      execute: () => viaCommand(ctx, "specs"),
    },
    {
      name: "macro_show",
      description: "Print the source of one macro, resolved by name or path.",
      input: object({ macro: string }, ["macro"]),
      execute: (input) => {
        const macro = text(input, "macro")
        if (macro === undefined) return Promise.resolve("macro show: a macro name or path is required")
        const found = resolveMacro(macro, ctx.roots, ctx.baseDir)
        if (!found.ok) return Promise.resolve(`macro show: ${found.error}`)
        return Promise.resolve(readMacro(found.macro.path))
      },
    },
    {
      name: "macro_create",
      description:
        "Scaffold a new macro from the shipped template or another macro. `scope` is `user` (default) or `project`.",
      input: object(
        {
          name: string,
          from: string,
          scope: { type: "string", enum: ["user", "project"] },
        },
        ["name"],
      ),
      execute: (input) => {
        const name = text(input, "name")
        if (name === undefined) return Promise.resolve("macro new: a macro name is required")
        const created = createMacro({
          name,
          from: text(input, "from"),
          local: input.scope === "project",
          roots: ctx.roots,
          baseDir: ctx.baseDir,
          repoIsGit: ctx.repoIsGit,
        })
        if (!created.ok) return Promise.resolve(`macro new: ${created.error}`)
        return Promise.resolve(`created ${created.path}`)
      },
    },
    {
      name: "macro_run",
      description:
        "Start a macro run with an agent and return its run id. `params` supplies the macro's declared parameters as `{ key: value }`.",
      input: object(
        {
          macro: string,
          agent: string,
          params: { type: "object", additionalProperties: string },
        },
        ["macro", "agent"],
      ),
      execute: (input, sessionID) => {
        const macro = text(input, "macro")
        const agent = text(input, "agent")
        if (macro === undefined) return Promise.resolve("macro run: a macro name or path is required")
        if (agent === undefined) return Promise.resolve("macro run: --agent NAME is required")
        const found = resolveMacro(macro, ctx.roots, ctx.baseDir)
        if (!found.ok) return Promise.resolve(`macro run: ${found.error}`)
        const params = paramsOf(input.params)
        return ctx.service
          .run({
            spec: found.macro.path,
            agent,
            repo: ctx.repo,
            originSessionID: sessionID ?? "tool",
            ...(params !== undefined ? { params } : {}),
          })
          .then(({ runId }) => `${runId}\ncheck with macro status ${runId} --repo ${ctx.repo}`)
          .catch((error) => `macro run: ${error instanceof Error ? error.message : String(error)}`)
      },
    },
    {
      name: "macro_status",
      description: "Report one run's snapshot, or the latest run's when `run` is omitted.",
      input: object({ run: string }),
      execute: (input) => {
        const run = text(input, "run")
        return viaCommand(ctx, run === undefined ? "status" : `status ${run}`)
      },
    },
    {
      name: "macro_runs",
      description: "List the repository's runs with status and next step.",
      input: object({}),
      execute: () => viaCommand(ctx, "list"),
    },
    {
      name: "macro_logs",
      description: "Return a run's log tail, optionally limited to the last `tail` lines.",
      input: object({ run: string, tail: { type: "integer", minimum: 1 } }, ["run"]),
      execute: (input) => {
        const run = text(input, "run")
        if (run === undefined) return Promise.resolve("macro logs: a run id is required")
        const tail = input.tail
        const flag = typeof tail === "number" ? ` --tail ${tail}` : ""
        return viaCommand(ctx, `logs ${run}${flag}`)
      },
    },
    {
      name: "macro_stats",
      description:
        "Report one run's per-verb step durations: count, p50, p95, and max in minutes, plus each verb's lost-child count and censored overrun durations.",
      input: object({ run: string }, ["run"]),
      execute: (input) => {
        const run = text(input, "run")
        if (run === undefined) return Promise.resolve("macro stats: a run id is required")
        return viaCommand(ctx, `stats ${run}`)
      },
    },
    {
      name: "macro_stop",
      description: "Write the stop control for a run; the next tick applies it.",
      input: object({ run: string }, ["run"]),
      execute: (input) => {
        const run = text(input, "run")
        return viaCommand(ctx, run === undefined ? "stop" : `stop ${run}`)
      },
    },
    {
      name: "macro_answer",
      description: "Answer a parked question of a run with the given text.",
      input: object({ run: string, step: string, text: string }, ["run", "step", "text"]),
      execute: (input) => {
        const run = text(input, "run")
        const step = text(input, "step")
        const answer = text(input, "text")
        if (run === undefined || step === undefined || answer === undefined) {
          return Promise.resolve('macro answer: usage is `macro answer <run> <step> TEXT`')
        }
        const result = ctx.service.answer({
          run,
          step,
          text: answer,
          repo: ctx.repo,
          by: ctx.by,
        })
        if (!result.ok) return Promise.resolve(result.error ?? "answer refused")
        return Promise.resolve(`answered ${run}`)
      },
    },
  ]
}
