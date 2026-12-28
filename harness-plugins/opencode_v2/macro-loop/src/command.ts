/**
 * The `/macro` command: it parses the text after the command name, calls the
 * macro stores or the shared service, and returns the text to post plus the
 * delivery kind. Run verbs answer inline; `update` hands the edit to the agent.
 */

import { isAbsolute, join, resolve } from "node:path"
import { validate } from "./language/parser.js"
import {
  createMacro,
  isPathReference,
  listMacros,
  readMacro,
  resolveMacro,
  type MacroRoots,
} from "./macros.js"
import type { MacroService } from "./service.js"
import { parseParamFlags } from "./params.js"
import { formatRegistryReport, type RegistryStatusFilter } from "./registry.js"
import { dryRun, formatDryRun } from "./run.js"
import { formatRunList, formatSnapshot } from "./snapshot.js"

export interface CommandContext {
  /** The text after `/macro`, with the head already stripped. */
  readonly text: string
  readonly sessionID: string
  readonly delivery?: "steer" | "queue"
  readonly service: MacroService
  readonly roots: MacroRoots
  /** The directory every relative path resolves against. */
  readonly baseDir: string
  /** The repo tier and run root: `--repo DIR` when given, else the server's toplevel. */
  readonly repo: string
  readonly repoIsGit: boolean
  /** The operator name an answer records, matching the CLI. */
  readonly by: string
}

export interface CommandResponse {
  readonly text: string
  readonly kind: "synthetic" | "prompt"
}

export const COMMAND_USAGE = `macro <verb> [args]

Authoring: new <name> [--from <ref>] [--local] | show <ref> | validate <ref> | specs | update <ref> <instruction>
Runs: run <ref> --agent NAME [--repo DIR] [--dry-run] [--param key=value ...] | status [<run>] | steps <run> [<step>] | list | resume <run> (paused, stopped, or failed, a stopped run with a parked step into awaiting_operator, answered parked, or running after a restart) | pause <run> | stop <run> | requeue <run> <step> | answer <run> <step> TEXT | logs <run> [--tail N] [--step STEP] [--event EVENT] | stats <run>
Registry: registry [--repo-filter DIR] [--search TERM] [--status all|active|live|stalled|terminal] [--run <run>]`

const VALUELESS_FLAGS = new Set(["local", "help", "dry-run"])
const REPEATABLE_FLAGS = new Set(["param"])

interface Parsed {
  readonly positionals: string[]
  readonly flags: Map<string, string | boolean>
  /** Every occurrence of a repeatable flag, in order. */
  readonly multi: Map<string, string[]>
}

function parse(text: string): Parsed {
  const tokens = text.trim().split(/\s+/).filter((token) => token.length > 0)
  const positionals: string[] = []
  const flags = new Map<string, string | boolean>()
  const multi = new Map<string, string[]>()
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (token.startsWith("--")) {
      const name = token.slice(2)
      if (VALUELESS_FLAGS.has(name)) {
        flags.set(name, true)
        continue
      }
      const next = tokens[i + 1]
      const value = next !== undefined && !next.startsWith("--") ? next : true
      if (value !== true) i++
      if (REPEATABLE_FLAGS.has(name)) {
        // A repeatable flag with no value stays in the list as an empty string,
        // so the shared parser refuses it instead of silently dropping it.
        const values = multi.get(name) ?? []
        values.push(typeof value === "string" ? value : "")
        multi.set(name, values)
      } else {
        flags.set(name, value)
      }
    } else {
      positionals.push(token)
    }
  }
  return { positionals, flags, multi }
}

function flagString(parsed: Parsed, name: string): string | undefined {
  const value = parsed.flags.get(name)
  return typeof value === "string" ? value : undefined
}

function answer(text: string): CommandResponse {
  return { text, kind: "synthetic" }
}

const REGISTRY_STATUSES: ReadonlySet<RegistryStatusFilter> = new Set([
  "all",
  "active",
  "live",
  "stalled",
  "terminal",
])

function registryStatus(value: string | undefined): RegistryStatusFilter | undefined {
  if (value === undefined) return undefined
  return REGISTRY_STATUSES.has(value as RegistryStatusFilter)
    ? (value as RegistryStatusFilter)
    : undefined
}

/** Resolve the repo tier for one invocation: `--repo DIR`, else the default repo. */
function repoFor(parsed: Parsed, ctx: CommandContext): string {
  const explicit = flagString(parsed, "repo")
  return explicit === undefined ? ctx.repo : resolve(ctx.baseDir, explicit)
}

function resolveRef(ref: string, ctx: CommandContext, roots: MacroRoots = ctx.roots) {
  return resolveMacro(ref, roots, ctx.baseDir)
}

function absoluteRef(ref: string, ctx: CommandContext): string {
  return isAbsolute(ref) ? ref : resolve(ctx.baseDir, ref)
}

async function runVerb(parsed: Parsed, ctx: CommandContext): Promise<CommandResponse> {
  const verb = parsed.positionals[0]
  const repo = repoFor(parsed, ctx)
  // `--repo DIR` moves the repo store tier to DIR's `.opencode/macros/`, so a
  // name resolves against the store of the repository the run targets.
  const runRoots: MacroRoots = { ...ctx.roots, repo: join(repo, ".opencode", "macros") }

  switch (verb) {
    case "run": {
      const ref = parsed.positionals[1]
      const agent = flagString(parsed, "agent")
      if (!ref) return answer("macro run: a macro name or path is required")
      if (!agent) return answer("macro run: --agent NAME is required")
      const found = resolveRef(ref, ctx, runRoots)
      if (!found.ok) return answer(`macro run: ${found.error}`)
      let params: Record<string, string>
      try {
        params = parseParamFlags(parsed.multi.get("param"))
      } catch (error) {
        return answer(`macro run: ${error instanceof Error ? error.message : String(error)}`)
      }
      // The preview resolves the same parameter set a real run does and expands
      // the work set without creating a run directory, through the one formatter
      // the CLI uses, so a session and a terminal print identical text.
      if (parsed.flags.has("dry-run")) {
        try {
          const { spec: parsedSpec, expansion, items } = dryRun(found.macro.path, repo, params)
          return answer(formatDryRun(parsedSpec.ast.name, agent, expansion, items))
        } catch (error) {
          return answer(`macro run: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
      try {
        const { runId } = await ctx.service.run({
          spec: found.macro.path,
          agent,
          repo,
          originSessionID: ctx.sessionID,
          params,
        })
        return answer(`${runId}\ncheck with macro status ${runId} --repo ${repo}`)
      } catch (error) {
        return answer(`macro run: ${error instanceof Error ? error.message : String(error)}`)
      }
    }

    case "status": {
      const result = ctx.service.status({ run: parsed.positionals[1], repo })
      if ("error" in result) return answer(result.error)
      return answer(formatSnapshot(result))
    }

    case "list": {
      return answer(formatRunList(ctx.service.list({ repo }), repo))
    }

    case "pause":
    case "stop":
    case "resume": {
      const run = parsed.positionals[1]
      if (!run) return answer(`macro ${verb}: a run id is required`)
      try {
        const result =
          verb === "resume"
            ? await ctx.service.resume({ run, repo })
            : verb === "pause"
              ? ctx.service.pause({ run, repo })
              : ctx.service.stop({ run, repo })
        if (!result.ok) return answer(result.error ?? `${verb} refused`)
      } catch (error) {
        return answer(`macro ${verb}: ${error instanceof Error ? error.message : String(error)}`)
      }
      if (verb === "pause") return answer(`paused ${run}`)
      if (verb === "stop") return answer(`stop requested for ${run}; the next tick applies it`)
      return answer(`resumed ${run}`)
    }

    case "requeue": {
      const [run, step] = parsed.positionals.slice(1)
      if (!run || !step) {
        return answer("macro requeue: usage is `macro requeue <run> <step>`")
      }
      const result = ctx.service.requeue({ run, step, repo })
      if (!result.ok) return answer(result.error ?? "requeue refused")
      return answer(`requeued ${run} ${step}`)
    }

    case "answer": {
      const [run, step, ...rest] = parsed.positionals.slice(1)
      if (!run || !step || rest.length === 0) {
        return answer('macro answer: usage is `macro answer <run> <step> TEXT`')
      }
      const result = ctx.service.answer({ run, step, text: rest.join(" "), repo, by: ctx.by })
      if (!result.ok) return answer(result.error ?? "answer refused")
      return answer(`answered ${run}`)
    }

    case "steps": {
      const run = parsed.positionals[1]
      if (!run) return answer("macro steps: a run id is required")
      const step = parsed.positionals[2]
      const result = ctx.service.steps({
        run,
        repo,
        ...(step !== undefined ? { step } : {}),
      })
      return answer("error" in result ? result.error : result.text)
    }

    case "logs": {
      const run = parsed.positionals[1]
      if (!run) return answer("macro logs: a run id is required")
      // `service.logs` returns an empty array for an unknown run, so resolve first.
      const status = ctx.service.status({ run, repo })
      if ("error" in status) return answer(status.error)
      const tail = Number(flagString(parsed, "tail") ?? "50")
      const step = flagString(parsed, "step")
      const event = flagString(parsed, "event")
      const lines = ctx.service.logs({
        run,
        repo,
        tail,
        ...(step !== undefined ? { step } : {}),
        ...(event !== undefined ? { event } : {}),
      })
      return answer(lines.length === 0 ? "no log lines" : lines.join("\n"))
    }

    case "stats": {
      const run = parsed.positionals[1]
      if (!run) return answer("macro stats: a run id is required")
      const result = ctx.service.stats({ run, repo })
      return answer("error" in result ? result.error : result.text)
    }

    case "registry": {
      // The registry is cross-repository: `--repo` keeps its store-tier role and
      // never feeds the query, while `--repo-filter` is the one path filter.
      const repoFilter = flagString(parsed, "repo-filter")
      const search = flagString(parsed, "search")
      const rawStatus = flagString(parsed, "status")
      const status = registryStatus(rawStatus)
      const runFilter = flagString(parsed, "run")
      if (rawStatus !== undefined && status === undefined) {
        return answer(
          "macro registry: --status must be one of all, active, live, stalled, terminal",
        )
      }
      const report = ctx.service.registry({
        ...(repoFilter !== undefined ? { repo: resolve(ctx.baseDir, repoFilter) } : {}),
        ...(search !== undefined ? { search } : {}),
        ...(status !== undefined ? { status } : {}),
        ...(runFilter !== undefined ? { run: runFilter } : {}),
      })
      return answer(formatRegistryReport(report))
    }

    default:
      return answer(`macro: unknown verb '${verb ?? ""}'\n${COMMAND_USAGE}`)
  }
}

function authoringVerb(parsed: Parsed, ctx: CommandContext): CommandResponse {
  const verb = parsed.positionals[0]
  const ref = parsed.positionals[1]

  switch (verb) {
    case "new": {
      if (parsed.positionals.length > 2) {
        return answer(
          "macro new: usage is `macro new <name> [--from <ref>] [--local]`; one name only",
        )
      }
      if (!ref) return answer("macro new: a macro name is required")
      const created = createMacro({
        name: ref,
        from: flagString(parsed, "from"),
        local: parsed.flags.has("local"),
        roots: ctx.roots,
        baseDir: ctx.baseDir,
        repoIsGit: ctx.repoIsGit,
      })
      if (!created.ok) return answer(`macro new: ${created.error}`)
      return answer(`created ${created.path}`)
    }

    case "show": {
      if (!ref) return answer("macro show: a macro name or path is required")
      const found = resolveRef(ref, ctx)
      if (!found.ok) return answer(`macro show: ${found.error}`)
      return answer(readMacro(found.macro.path))
    }

    case "validate": {
      if (!ref) return answer("macro validate: a macro name or path is required")
      const found = resolveRef(ref, ctx)
      if (!found.ok) return answer(`macro validate: ${found.error}`)
      const errors = validate(readMacro(found.macro.path))
      if (errors.length === 0) return answer("valid")
      return answer(errors.map((error) => `line ${error.line}: ${error.message}`).join("\n"))
    }

    case "specs": {
      const entries = listMacros(ctx.roots)
      if (entries.length === 0) return answer("no macros")
      return answer(entries.map((entry) => `${entry.origin} ${entry.name} ${entry.path}`).join("\n"))
    }

    case "update": {
      const instruction = parsed.positionals.slice(2).join(" ")
      if (!ref || instruction.length === 0) {
        return answer("macro update: usage is `macro update <ref> <instruction>`")
      }
      const found = resolveRef(ref, ctx)
      if (!found.ok) return answer(`macro update: ${found.error}`)
      if (found.macro.origin === "shipped") {
        return answer(`macro update: ${found.macro.path} is a shipped macro and is read-only`)
      }
      return {
        text: `Edit the macro at ${absoluteRef(found.macro.path, ctx)} with this instruction: ${instruction}`,
        kind: "prompt",
      }
    }

    default:
      return answer(`macro: unknown verb '${verb ?? ""}'\n${COMMAND_USAGE}`)
  }
}

export const AUTHORING = new Set(["new", "show", "validate", "specs", "update"])
export const RUN_VERBS = new Set([
  "run",
  "status",
  "steps",
  "list",
  "pause",
  "stop",
  "resume",
  "requeue",
  "answer",
  "logs",
  "stats",
  "registry",
])

/** Parse and dispatch one `/macro` invocation. */
export async function executeCommand(ctx: CommandContext): Promise<CommandResponse> {
  const parsed = parse(ctx.text)
  const verb = parsed.positionals[0]
  if (verb === undefined || parsed.flags.has("help")) {
    return answer(COMMAND_USAGE)
  }
  if (AUTHORING.has(verb)) return authoringVerb(parsed, ctx)
  if (RUN_VERBS.has(verb)) return runVerb(parsed, ctx)
  return answer(`macro: unknown verb '${verb}'\n${COMMAND_USAGE}`)
}

export { isPathReference }
