/**
 * The agent-callable `macro_*` tools. The `create`, `answer`, `message`, `show`,
 * `validate`, and `run` verbs call the same handlers the `/macro` command calls —
 * `createMacro`, `service.answer`, `service.message`, `resolveMacro`/`readMacro`,
 * `validate`/`readMacro`, and `service.run` — so a macro path containing
 * whitespace or message text containing flag-shaped words survives, and every
 * other command-mirroring tool delegates to `/macro` through `executeCommand`,
 * so a tool and its command return one text. Two divergences are deliberate. `macro_return` writes the
 * child's return to the run's mailbox and answers with its own confirmation or
 * error text, and the run answer's continuation sentence names the `macro_status`
 * tool and the run's repository where the command names the CLI hint, because the
 * tool surface has no `macro` executable to run. The tool/command parity table
 * exempts that continuation, and the tool-answer audience guard keeps every other
 * tool answer free of a runnable `macro` invocation.
 */

import { existsSync, renameSync } from "node:fs"
import { isAbsolute, join, resolve } from "node:path"
import { readJson, writeJsonAtomic } from "./atomic.js"
import {
  executeAuthoringVerb,
  executeCommand,
  type CommandContext,
  type CommandResponse,
} from "./command.js"
import { renderHelp } from "./help.js"
import type { QuestionPayload } from "./inbox.js"
import { readMacro, resolveMacro } from "./macros.js"
import { formatRegistryReport, type RegistryStatusFilter } from "./registry.js"
import { dryRun, formatDryRun } from "./run.js"
import type { MacroService } from "./service.js"
import {
  appendLog,
  countSessionTokens,
  mailboxAsidePath,
  mailboxPath,
  mailboxResolverAsidePath,
  readState,
  writeMailboxCurrent,
  writeState,
} from "./state.js"
import type { ReturnTarget } from "./targets.js"

export type { ReturnTarget } from "./targets.js"

export interface MacroToolContext {
  readonly service: MacroService
  readonly roots: CommandContext["roots"]
  readonly baseDir: string
  readonly repo: string
  readonly repoIsGit: boolean
  readonly by: string
  /** The dispatched step the calling child session belongs to, or null. */
  readonly findReturnTarget: (sessionID: string) => ReturnTarget | null
  /** The clock the return log line stamps from. */
  readonly now: () => number
  /** Request a debounced per-run tick after an in-process write; absent in tests. */
  readonly wake?: (runDir: string) => void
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

/**
 * The repository a run tool targets: a supplied `repo` resolved against
 * `baseDir`, else the server's own repo. The resolved path travels below as
 * data, so it never has to survive command parsing.
 */
function repoOf(ctx: MacroToolContext, input: Record<string, unknown>): string {
  const repo = text(input, "repo")
  if (repo === undefined) return ctx.repo
  return isAbsolute(repo) ? repo : resolve(ctx.baseDir, repo)
}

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

/** A question payload of the shape a child return may carry, or undefined. */
function questionOf(value: unknown): QuestionPayload | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined
  const question = value as Record<string, unknown>
  if (typeof question.text !== "string") return undefined
  const out: { text: string; options?: readonly string[]; default?: string; context?: string } = {
    text: question.text,
  }
  if (Array.isArray(question.options)) {
    out.options = question.options.filter((option): option is string => typeof option === "string")
  }
  if (typeof question.default === "string") out.default = question.default
  if (typeof question.context === "string") out.context = question.context
  return out
}

const questionInput = object(
  {
    text: string,
    options: { type: "array", items: string },
    default: string,
    context: string,
  },
  ["text"],
)

/** Run one authoring handler and return its text, shared with the command and CLI. */
function viaAuthoring(
  ctx: MacroToolContext,
  verb: string,
  args: readonly string[],
  flags: ReadonlyMap<string, string | boolean> = new Map(),
): Promise<string> {
  return Promise.resolve(
    executeAuthoringVerb(verb, args, flags, {
      roots: ctx.roots,
      baseDir: ctx.baseDir,
      repo: ctx.repo,
    }).text,
  )
}

/** Run one synthesized `/macro` invocation and return its text. */
async function viaCommand(
  ctx: MacroToolContext,
  invocation: string,
  options: { readonly repo?: string; readonly sessionID?: string } = {},
): Promise<string> {
  const response: CommandResponse = await executeCommand({
    text: invocation,
    sessionID: options.sessionID ?? "tool",
    service: ctx.service,
    roots: ctx.roots,
    baseDir: ctx.baseDir,
    // A supplied repo replaces the server's own, so the invocation reaches the
    // run root of the repository the caller named.
    repo: options.repo ?? ctx.repo,
    repoIsGit: ctx.repoIsGit,
    by: ctx.by,
  })
  return response.text
}

/** Build the tool set over one repository's stores and the shared service. */
export function macroTools(ctx: MacroToolContext): MacroTool[] {
  return [
    {
      name: "macro_help",
      description:
        "Explain how a macro run works from the agent's side, render the macro language reference from the parser's exported constants, and list every CLI verb and macro tool. Takes no input and reads nothing.",
      input: object({}),
      execute: () => Promise.resolve(renderHelp()),
    },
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
      name: "macro_describe",
      description:
        "Describe one macro, resolved by name or path: its leading-comment description, parameters with defaults, one line per step naming the verb and its arguments, origin, and the origins of other stores that shadow it.",
      input: object({ macro: string }, ["macro"]),
      execute: (input) => {
        const macro = text(input, "macro")
        if (macro === undefined) {
          return Promise.resolve("macro describe: a macro name or path is required")
        }
        return viaAuthoring(ctx, "describe", [macro])
      },
    },
    {
      name: "macro_search",
      description:
        "Search macros case-insensitively for a term contained in the name, leading-comment description, or any step's verb name, answering one `<origin> <name>` line per match.",
      input: object({ term: string }, ["term"]),
      execute: (input) => {
        const term = text(input, "term")
        if (term === undefined) {
          return Promise.resolve("macro search: a search term is required")
        }
        return viaAuthoring(ctx, "search", [term])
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
        const flags = new Map<string, string | boolean>()
        const from = text(input, "from")
        if (from !== undefined) flags.set("from", from)
        if (input.scope === "project") flags.set("local", true)
        return viaAuthoring(ctx, "new", [name], flags)
      },
    },
    {
      name: "macro_validate",
      description:
        "Validate one macro, resolved by name or path, and preflight a hot-swap against active runs (or one named `run`): answers `valid`, each parse error as `line N: message`, or one `frozen step <id> <verb>` line per frozen step the candidate would rewrite.",
      input: object({ macro: string, run: string }, ["macro"]),
      execute: (input) => {
        const macro = text(input, "macro")
        if (macro === undefined) {
          return Promise.resolve("macro validate: a macro name or path is required")
        }
        const flags = new Map<string, string | boolean>()
        const run = text(input, "run")
        if (run !== undefined) flags.set("run", run)
        return viaAuthoring(ctx, "validate", [macro], flags)
      },
    },
    {
      name: "macro_delete",
      description:
        "Delete one macro inside a macro store root, refusing a shipped macro, a macro used by an active run, and any path outside every store.",
      input: object({ macro: string }, ["macro"]),
      execute: (input) => {
        const macro = text(input, "macro")
        if (macro === undefined) {
          return Promise.resolve("macro delete: a macro name or path is required")
        }
        return viaAuthoring(ctx, "delete", [macro])
      },
    },
    {
      name: "macro_rename",
      description:
        "Rename one macro inside its store root and rewrite its declared name, refusing a shipped macro, a macro used by an active run, and any path outside every store.",
      input: object({ macro: string, name: string }, ["macro", "name"]),
      execute: (input) => {
        const macro = text(input, "macro")
        const name = text(input, "name")
        if (macro === undefined) {
          return Promise.resolve("macro rename: a macro name or path is required")
        }
        if (name === undefined) {
          return Promise.resolve("macro rename: usage is `macro rename <ref> <new-name>`")
        }
        return viaAuthoring(ctx, "rename", [macro, name])
      },
    },
    {
      name: "macro_run",
      description:
        "Start a macro run with an agent and return its run id. `agent` must be one of the harness agent list: the host's configured agent ids, validated through `ctx.agent.get`. `params` supplies the macro's declared parameters as `{ key: value }`. `repo` starts the run in another checkout, resolving the macro against that repository's store. With `dry_run: true` it starts nothing and returns the previewed work set instead: the macro name, the agent, the step count, and each work item id, the same text `/macro run --dry-run` prints.",
      input: object(
        {
          macro: string,
          agent: string,
          params: { type: "object", additionalProperties: string },
          repo: string,
          dry_run: { type: "boolean" },
        },
        ["macro", "agent"],
      ),
      execute: (input, sessionID) => {
        const macro = text(input, "macro")
        const agent = text(input, "agent")
        if (macro === undefined) return Promise.resolve("macro run: a macro name or path is required")
        if (agent === undefined) return Promise.resolve("macro run: --agent NAME is required")
        const repo = repoOf(ctx, input)
        // The repo tier follows the target repository, so a project-tier macro of
        // another checkout starts here as it does through `macro run --repo`.
        const roots = { ...ctx.roots, repo: join(repo, ".opencode", "macros") }
        const found = resolveMacro(macro, roots, ctx.baseDir)
        if (!found.ok) return Promise.resolve(`macro run: ${found.error}`)
        const params = paramsOf(input.params)
        // A preview resolves the parameter set and expands the work set without
        // creating a run directory, then renders through the same formatter the
        // command and the CLI call, so every surface returns one text.
        if (input.dry_run === true) {
          try {
            const { spec: parsedSpec, expansion, items } = dryRun(found.macro.path, repo, params)
            return Promise.resolve(formatDryRun(parsedSpec.ast.name, agent, expansion, items))
          } catch (error) {
            return Promise.resolve(`macro run: ${error instanceof Error ? error.message : String(error)}`)
          }
        }
        return ctx.service
          .run({
            spec: found.macro.path,
            agent,
            repo,
            originSessionID: sessionID ?? "tool",
            ...(params !== undefined ? { params } : {}),
          })
          .then(
            ({ runId }) =>
              `${runId}\ncontinue with macro_status: pass run ${runId} and repo ${repo}`,
          )
          .catch((error) => `macro run: ${error instanceof Error ? error.message : String(error)}`)
      },
    },
    {
      name: "macro_status",
      description:
        "Report one run's snapshot, or the latest run's when `run` is omitted, scoped to this checkout's run root. `repo` widens the lookup to another checkout or worktree; `macro_registry` lists runs across every repository. With `json: true`, returns the structured report the CLI's `status --json` prints.",
      input: object({ run: string, repo: string, json: { type: "boolean" } }),
      execute: (input) => {
        const run = text(input, "run")
        const repo = repoOf(ctx, input)
        if (input.json === true) {
          const result = ctx.service.status({ ...(run !== undefined ? { run } : {}), repo })
          if ("error" in result) return Promise.resolve(result.error)
          return Promise.resolve(JSON.stringify(result, null, 2))
        }
        return viaCommand(ctx, run === undefined ? "status" : `status ${run}`, { repo })
      },
    },
    {
      name: "macro_steps",
      description:
        "Report one run's bounded per-step diagnosis, optionally narrowed to one `step`: each step's status, attempts/retries, summary, capped findings, child session, and parked question payload. `repo` reads a run in another checkout.",
      input: object({ run: string, step: string, repo: string }, ["run"]),
      execute: (input) => {
        const run = text(input, "run")
        if (run === undefined) return Promise.resolve("macro steps: a run id is required")
        const step = text(input, "step")
        return viaCommand(ctx, step === undefined ? `steps ${run}` : `steps ${run} ${step}`, {
          repo: repoOf(ctx, input),
        })
      },
    },
    {
      name: "macro_registry",
      description:
        "Answer what macro runs exist: list runs across every repository and worktree, live first, each line labeled live, stalled, unregistered, or terminal. `repo` scopes the answer to one repository and its worktrees. With no filter it prints the all-runs overview; a `repo` path, `search` term, or `run` id prints the detailed block for each match. `status: \"active\"` narrows to non-terminal runs. With `json: true`, returns the structured report the CLI's `registry --json` prints.",
      input: object({
        repo: string,
        search: string,
        status: {
          type: "string",
          enum: ["all", "active", "live", "stalled", "terminal"],
        },
        run: string,
        json: { type: "boolean" },
      }),
      execute: (input) => {
        const repo = text(input, "repo")
        const search = text(input, "search")
        const status = text(input, "status")
        const run = text(input, "run")
        const statuses: ReadonlySet<string> = new Set([
          "all",
          "active",
          "live",
          "stalled",
          "terminal",
        ])
        if (status !== undefined && !statuses.has(status)) {
          return Promise.resolve(
            "macro registry: status must be one of all, active, live, stalled, terminal",
          )
        }
        const report = ctx.service.registry({
          ...(repo !== undefined
            ? { repo: isAbsolute(repo) ? repo : resolve(ctx.baseDir, repo) }
            : {}),
          ...(search !== undefined ? { search } : {}),
          ...(status !== undefined ? { status: status as RegistryStatusFilter } : {}),
          ...(run !== undefined ? { run } : {}),
        })
        if (input.json === true) return Promise.resolve(JSON.stringify(report, null, 2))
        return Promise.resolve(formatRegistryReport(report))
      },
    },
    {
      name: "macro_logs",
      description:
        "Return a run's raw log tail, optionally limited to the last `tail` lines; `step` and `event` filter the whole log before `tail` applies. `repo` reads a run in another checkout.",
      input: object(
        {
          run: string,
          tail: { type: "integer", minimum: 1 },
          step: string,
          event: string,
          repo: string,
        },
        ["run"],
      ),
      execute: (input) => {
        const run = text(input, "run")
        if (run === undefined) return Promise.resolve("macro logs: a run id is required")
        const tail = input.tail
        const step = text(input, "step")
        const event = text(input, "event")
        const tailFlag = typeof tail === "number" ? ` --tail ${tail}` : ""
        const stepFlag = step !== undefined ? ` --step ${step}` : ""
        const eventFlag = event !== undefined ? ` --event ${event}` : ""
        return viaCommand(ctx, `logs ${run}${tailFlag}${stepFlag}${eventFlag}`, {
          repo: repoOf(ctx, input),
        })
      },
    },
    {
      name: "macro_stats",
      description:
        "Report one run's per-verb step durations: count, p50, p95, and max in minutes, plus each verb's bound-overrun count and censored overrun durations. `repo` reads a run in another checkout.",
      input: object({ run: string, repo: string }, ["run"]),
      execute: (input) => {
        const run = text(input, "run")
        if (run === undefined) return Promise.resolve("macro stats: a run id is required")
        return viaCommand(ctx, `stats ${run}`, { repo: repoOf(ctx, input) })
      },
    },
    {
      name: "macro_stop",
      description:
        "Write the stop control for a run, optionally targeting one step id; the next tick applies it. A run-level stop abandons every dispatched record and stops the run; a step-targeted stop abandons only that dispatched step and keeps the run `running`, refusing an unknown or non-dispatched step with `stop_ignored`. `repo` stops a run in another checkout.",
      input: object({ run: string, step: string, repo: string }, ["run"]),
      execute: (input) => {
        const run = text(input, "run")
        const step = text(input, "step")
        if (run === undefined) {
          return viaCommand(ctx, "stop", { repo: repoOf(ctx, input) })
        }
        return viaCommand(ctx, step === undefined ? `stop ${run}` : `stop ${run} ${step}`, {
          repo: repoOf(ctx, input),
        })
      },
    },
    {
      name: "macro_pause",
      description:
        "Pause a `running` run by writing the pause control for the next tick; refuse any other status and name it, writing no control. `repo` pauses a run in another checkout.",
      input: object({ run: string, repo: string }, ["run"]),
      execute: (input) => {
        const run = text(input, "run")
        return viaCommand(ctx, run === undefined ? "pause" : `pause ${run}`, {
          repo: repoOf(ctx, input),
        })
      },
    },
    {
      name: "macro_resume",
      description:
        "Resume a paused, stopped, or failed run (a stopped run whose record is still parked resumes into `awaiting_operator` for the answer), adopt an answered parked `awaiting_operator` run, or adopt a `running` run left behind by a restart. `repo` resumes a run in another checkout.",
      input: object({ run: string, repo: string }, ["run"]),
      execute: (input) => {
        const run = text(input, "run")
        return viaCommand(ctx, run === undefined ? "resume" : `resume ${run}`, {
          repo: repoOf(ctx, input),
        })
      },
    },
    {
      name: "macro_requeue",
      description:
        "Retry one `dispatched`, `failed`, `abandoned`, or `parked` step through a step-scoped control, resetting only that record to `pending` and interrupting or abandoning only its child; a parked step clears its question and answer files, and a stopped or failed run, or an untracked paused or awaiting-operator run, is adopted and ticked so the control is consumed. Refuse any other record status. `repo` requeues a step in another checkout.",
      input: object({ run: string, step: string, repo: string }, ["run", "step"]),
      execute: (input) => {
        const run = text(input, "run")
        const step = text(input, "step")
        if (run === undefined || step === undefined) {
          return Promise.resolve("macro requeue: usage is `macro requeue <run> <step>`")
        }
        return viaCommand(ctx, `requeue ${run} ${step}`, { repo: repoOf(ctx, input) })
      },
    },
    {
      name: "macro_budget",
      description:
        "Queue a mid-run budget top-up through a `budget` control the next tick applies: `budget` accepts any subset of iterations, wallclock, tokens, consecutive_errors, reminder_minutes, each replacing the stored value absolutely while omitted fields keep theirs; an untracked paused run is adopted and ticked so the control is consumed; refuse a `params` or `agent` key and any field outside Budget, naming the field. `repo` updates a run in another checkout.",
      input: object(
        {
          run: string,
          budget: { type: "object", additionalProperties: true },
          iterations: { type: "integer", minimum: 1 },
          wallclock: { type: "integer", minimum: 1 },
          tokens: { type: ["integer", "null"] },
          consecutive_errors: { type: "integer", minimum: 1 },
          reminder_minutes: { type: "integer", minimum: 1 },
          params: { type: "object" },
          agent: string,
          repo: string,
        },
        ["run"],
      ),
      execute: async (input) => {
        const run = text(input, "run")
        if (run === undefined) return "macro budget: a run id is required"
        let budget: unknown
        if (
          typeof input.budget === "object" &&
          input.budget !== null &&
          !Array.isArray(input.budget)
        ) {
          budget = input.budget
        } else {
          const patch: Record<string, unknown> = {}
          for (const key of [
            "iterations",
            "wallclock",
            "tokens",
            "consecutive_errors",
            "reminder_minutes",
            "params",
            "agent",
          ]) {
            if (key in input) patch[key] = input[key]
          }
          budget = patch
        }
        const result = await ctx.service.budget({ run, budget, repo: repoOf(ctx, input) })
        if (!result.ok) return result.error ?? "budget refused"
        return `budget requested for ${run}; the next tick applies it`
      },
    },
    {
      name: "macro_message",
      description:
        "Send an on-demand message to a named live child session through a `message` control the next tick applies; refuse an unknown, foreign, or non-dispatched session, and refuse while another control is pending, naming the pending verb. `repo` messages a run in another checkout.",
      input: object({ run: string, session: string, text: string, repo: string }, [
        "run",
        "session",
        "text",
      ]),
      execute: async (input) => {
        const run = text(input, "run")
        const session = text(input, "session")
        const message = text(input, "text")
        if (run === undefined || session === undefined || message === undefined) {
          return "macro message: usage is `macro message <run> <session> TEXT`"
        }
        const result = ctx.service.message({
          run,
          session,
          text: message,
          repo: repoOf(ctx, input),
        })
        if (!result.ok) return result.error ?? "message refused"
        return `message requested for ${run} ${session}; the next tick applies it`
      },
    },
    {
      name: "macro_answer",
      description:
        "Answer a parked question of a run with the given text. `repo` answers a run in another checkout.",
      input: object({ run: string, step: string, text: string, repo: string }, [
        "run",
        "step",
        "text",
      ]),
      execute: async (input) => {
        const run = text(input, "run")
        const step = text(input, "step")
        const answer = text(input, "text")
        if (run === undefined || step === undefined || answer === undefined) {
          return 'macro answer: usage is `macro answer <run> <step> TEXT`'
        }
        const result = await ctx.service.answerAndWake({
          run,
          step,
          text: answer,
          repo: repoOf(ctx, input),
          by: ctx.by,
        })
        if (!result.ok) return result.error ?? "answer refused"
        return `answered ${run}`
      },
    },
    {
      name: "macro_return",
      description:
        "Record this step's return for the run that dispatched this session; call it as your last act. The runtime derives the step, the session, and the mailbox path itself.",
      input: object(
        {
          status: { type: "string", enum: ["ok", "failed"] },
          summary: string,
          findings: string,
          artifacts: { type: "array", items: string },
          tokens: { type: "integer", minimum: 0 },
          selected: { type: ["string", "null"] },
          question: questionInput,
        },
        ["status", "summary"],
      ),
      execute: (input, sessionID) => {
        const status = input.status
        if (status !== "ok" && status !== "failed") {
          return Promise.resolve('macro_return: status must be "ok" or "failed"')
        }
        const summary = text(input, "summary")
        if (summary === undefined) {
          return Promise.resolve("macro_return: a one-line summary is required")
        }
        const callerSession = sessionID ?? ""
        const target = ctx.findReturnTarget(callerSession)
        if (target === null) {
          return Promise.resolve("macro_return: no dispatched macro step belongs to that session")
        }
        // A fold-resolver target has no StepRecord and no attempt counter, so its
        // mailbox stays attemptless and no current pointer exists for it.
        const isResolver = target.attempt === undefined && target.step.endsWith(".fold-resolver")
        let attempt = target.attempt
        if (!isResolver && attempt === undefined) {
          attempt = readState(target.runDir)?.steps[target.step]?.attempts
        }
        if (!isResolver && attempt === undefined) {
          const match = /\.attempt-(\d+)\.json$/.exec(target.returnPath)
          if (match !== null) attempt = Number(match[1])
        }
        const returnPath =
          attempt === undefined
            ? target.returnPath
            : mailboxPath(target.runDir, target.step, attempt)
        // First-wins for the calling session: a later call must never overwrite a
        // return already recorded for it. A canonical file from another session is
        // a stale attempt's, so move it aside under the current attempt's aside
        // name (counting its self-reported tokens once) and let the current
        // dispatched session write its own return.
        if (existsSync(returnPath)) {
          const existing = readJson<{ session?: unknown; tokens?: unknown }>(returnPath)
          const prior =
            existing !== null && typeof existing === "object" ? existing : undefined
          if (prior !== undefined && prior.session === callerSession) {
            return Promise.resolve(`macro_return: the return for ${target.step} is already recorded`)
          }
          try {
            const priorSession =
              prior !== undefined && typeof prior.session === "string" ? prior.session : undefined
            if (priorSession !== undefined && prior !== undefined) {
              const state = readState(target.runDir)
              if (state !== null) {
                const priorTokens =
                  typeof prior.tokens === "number" &&
                  Number.isFinite(prior.tokens) &&
                  prior.tokens >= 0
                    ? prior.tokens
                    : 0
                countSessionTokens(state, priorSession, priorTokens, "self_report")
                writeState(target.runDir, state)
              }
            }
            const asideBase = isResolver
              ? mailboxResolverAsidePath(target.runDir, target.step)
              : attempt !== undefined
                ? mailboxAsidePath(target.runDir, target.step, attempt, priorSession)
                : mailboxResolverAsidePath(target.runDir, target.step)
            let aside = asideBase
            let collision = 2
            const stem = asideBase.slice(0, -".json".length)
            while (existsSync(aside)) {
              aside = `${stem}.${collision}.json`
              collision += 1
            }
            renameSync(returnPath, aside)
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            return Promise.resolve(
              `macro_return: could not record the return for ${target.step}: ${message}`,
            )
          }
        }
        const payload: Record<string, unknown> = { status, summary }
        if (typeof input.findings === "string" && input.findings.trim().length > 0) {
          payload.findings = input.findings
        }
        if (Array.isArray(input.artifacts)) {
          payload.artifacts = input.artifacts.filter(
            (artifact): artifact is string => typeof artifact === "string",
          )
        }
        if (
          typeof input.tokens === "number" &&
          Number.isInteger(input.tokens) &&
          input.tokens >= 0
        ) {
          payload.tokens = input.tokens
        }
        if (input.selected === null || typeof input.selected === "string") {
          payload.selected = input.selected
        }
        const question = questionOf(input.question)
        if (question !== undefined) payload.question = question
        try {
          writeJsonAtomic(returnPath, {
            step: target.step,
            session: sessionID,
            ...payload,
          })
          if (attempt !== undefined) writeMailboxCurrent(target.runDir, target.step, attempt)
          appendLog(
            target.runDir,
            { event: "return_recorded", step: target.step, session: sessionID, source: "tool" },
            ctx.now(),
          )
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          return Promise.resolve(`macro_return: could not record the return for ${target.step}: ${message}`)
        }
        ctx.wake?.(target.runDir)
        return Promise.resolve(`recorded the return for ${target.step}`)
      },
    },
  ]
}
