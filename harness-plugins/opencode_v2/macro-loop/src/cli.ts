/**
 * The `macro` command line. Every command resolves one run root (`--repo`, else
 * the git toplevel of the cwd, else the cwd) and renders the shared snapshot, so
 * the CLI and the RPC surface cannot drift.
 *
 * `--server local` runs `run` and `resume` in this process against a null child
 * spawner; it is the CI seam, because the plugin server process normally hosts
 * the tick and the real children.
 */

import { execFileSync } from "node:child_process"
import { resolve as resolvePath } from "node:path"
import { AUTHORING, executeAuthoringVerb } from "./command.js"
import { budgetFieldOf, parseBudgetString } from "./control.js"
import { defaultMacroRoots } from "./macros.js"
import { createService } from "./service.js"
import type { MacroService } from "./service.js"
import { createTicker } from "./ticker.js"
import { dryRun, formatDryRun } from "./run.js"
import { parseParamFlags } from "./params.js"
import { runRootOf } from "./state.js"
import {
  createRegistry,
  defaultRegistryDir,
  formatRegistryReport,
  type RegistryStatusFilter,
} from "./registry.js"
import type { RuntimeDeps } from "./deps.js"
import { formatRunList, formatSnapshot } from "./snapshot.js"

const USAGE = `macro <command> [options]

Authoring:
  new <name> [--from <ref>] [--local] [--repo DIR]
  show <ref>
  validate <ref> [--run <run>]
  specs
  update <ref> <instruction>
  describe <ref>
  search <term>
  delete <ref>
  rename <ref> <new-name>
Runs:
  run <spec> --agent NAME [--repo DIR] [--server URL|local] [--dry-run] [--param key=value ...]
  status [<run>] [--repo DIR] [--json]
  steps <run> [<step>] [--repo DIR]
  list [--repo DIR] [--json]
  resume <run> [--repo DIR] [--server URL|local]   (paused, stopped, or failed, a stopped run with a parked step into awaiting_operator, answered parked, or running after a restart)
  pause <run> [--repo DIR]
  stop <run> [<step>] [--repo DIR]
  requeue <run> <step> [--repo DIR]
  budget <run> [--iterations N] [--wallclock D] [--tokens N|unbounded] [--consecutive-errors N] [--reminder-minutes N] [--repo DIR]
  message <run> <session> TEXT [--repo DIR]
  answer <run> <step> TEXT [--repo DIR]
  logs <run> [--repo DIR] [--tail N] [--step STEP] [--event EVENT]
  stats <run> [--repo DIR]
  registry [--repo-filter DIR] [--search TERM] [--status all|active|live|stalled|terminal] [--run <run>] [--json]
`

interface Parsed {
  readonly positionals: string[]
  readonly flags: Map<string, string | boolean>
  /** Every occurrence of a repeatable flag, in order. */
  readonly multi: Map<string, string[]>
}

const VALUELESS_FLAGS = new Set(["json", "dry-run", "help", "local"])
const REPEATABLE_FLAGS = new Set(["param"])

function parse(argv: string[]): Parsed {
  const positionals: string[] = []
  const flags = new Map<string, string | boolean>()
  const multi = new Map<string, string[]>()
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]
    if (token.startsWith("--")) {
      const name = token.slice(2)
      if (VALUELESS_FLAGS.has(name)) {
        flags.set(name, true)
        continue
      }
      const next = argv[i + 1]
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

/** Resolve a spec path against the CLI's working directory, never the server's. */
export function resolveSpecPath(spec: string): string {
  return resolvePath(spec)
}

export function resolveRepoPath(explicit?: string): string {
  // The server resolves paths against its own working directory, so an
  // explicit `--repo` must arrive absolute, as the spec path does.
  if (explicit) return resolvePath(explicit)
  try {
    return execFileSync("git", ["rev-parse", "--show-toplevel"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim()
  } catch {
    return process.cwd()
  }
}

function nullDeps(now: () => number): RuntimeDeps {
  let count = 0
  return {
    clock: { now },
    spawner: {
      create: async () => {
        count += 1
        return `local-${count}`
      },
      prompt: async () => {},
      interrupt: async () => {},
      usage: async () => null,
      state: async () => null,
    },
    runRoot: (repo) => runRootOf(repo),
    registry: createRegistry(defaultRegistryDir()),
  }
}

function localService(repo: string): MacroService {
  const deps = nullDeps(() => Date.now())
  // A CLI `run` dispatches its first child and a CLI `resume` ticks through the
  // same per-run gate the plugin's ticker uses, so no entry point ticks outside it.
  const { tickOne } = createTicker(() => [], deps)
  return createService(deps, repo, tickOne)
}

function printSnapshot(snapshot: import("./snapshot.js").RunSnapshot): void {
  console.log(formatSnapshot(snapshot))
}

/** Run one CLI invocation and return its exit code. */
export async function runCli(argv: string[]): Promise<number> {
  const parsed = parse(argv)
  const command = parsed.positionals[0]
  if (command === undefined || parsed.flags.has("help")) {
    console.log(USAGE)
    return 0
  }
  const repo = resolveRepoPath(flagString(parsed, "repo"))
  const server = flagString(parsed, "server")

  if (AUTHORING.has(command)) {
    // `--repo` selects the repository store for every authoring verb; only
    // `new` forwards the flag to its handler, which uses it to pick the target.
    const flags = new Map(parsed.flags)
    if (command !== "new") flags.delete("repo")
    const outcome = executeAuthoringVerb(command, parsed.positionals.slice(1), flags, {
      roots: defaultMacroRoots(repo),
      baseDir: process.cwd(),
      repo,
    })
    if (!outcome.ok) {
      console.error(outcome.text)
      return outcome.exit ?? 1
    }
    console.log(outcome.text)
    return 0
  }

  switch (command) {
    case "run": {
      const spec = parsed.positionals[1]
      const agent = flagString(parsed, "agent")
      if (!spec) {
        console.error("macro run: a spec path is required")
        return 2
      }
      if (!agent) {
        console.error("macro run: --agent NAME is required")
        return 2
      }
      let params: Record<string, string>
      try {
        params = parseParamFlags(parsed.multi.get("param"))
      } catch (error) {
        console.error(`macro run: ${error instanceof Error ? error.message : String(error)}`)
        return 2
      }
      if (parsed.flags.has("dry-run")) {
        try {
          const { spec: parsedSpec, expansion, items } = dryRun(spec, repo, params)
          console.log(formatDryRun(parsedSpec.ast.name, agent, expansion, items))
          return 0
        } catch (error) {
          console.error(String(error))
          return 1
        }
      }
      const originSessionID = process.env.OPENCODE_SESSION_ID ?? null
      if (server === "local") {
        try {
          const service = localService(repo)
          const result = await service.run({ spec, agent, repo, originSessionID, params })
          console.log(result.runId)
          console.log(`check with macro status ${result.runId} --repo ${repo}`)
          return 0
        } catch (error) {
          console.error(`macro run: ${error instanceof Error ? error.message : String(error)}`)
          return 1
        }
      }
      try {
        const { connect } = await import("./transport.js")
        const rpc = await connect(server)
        // The server process resolves paths against its own working directory,
        // so the spec must arrive absolute, as `--repo` already does.
        const result = (await rpc.run({
          spec: resolveSpecPath(spec),
          agent,
          repo,
          originSessionID,
          params,
        })) as { runId: string }
        console.log(result.runId)
        console.log(`check with macro status ${result.runId} --repo ${repo}`)
        return 0
      } catch (error) {
        console.error(`macro run: ${String(error)}`)
        return 1
      }
    }

    case "status": {
      const service = localService(repo)
      const result = service.status({ run: parsed.positionals[1], repo })
      if ("error" in result) {
        console.error(result.error)
        return 1
      }
      if (parsed.flags.has("json")) console.log(JSON.stringify(result, null, 2))
      else printSnapshot(result)
      return result.status === "failed" ? 1 : 0
    }

    case "steps": {
      const run = parsed.positionals[1]
      if (!run) {
        console.error("macro steps: a run id is required")
        return 2
      }
      const step = parsed.positionals[2]
      const result = localService(repo).steps({
        run,
        repo,
        ...(step !== undefined ? { step } : {}),
      })
      if ("error" in result) {
        console.error(result.error)
        return 1
      }
      console.log(result.text)
      return 0
    }

    case "list": {
      const runs = localService(repo).list({ repo })
      if (parsed.flags.has("json")) {
        console.log(JSON.stringify({ runs }, null, 2))
      } else {
        console.log(formatRunList(runs, repo))
      }
      return 0
    }

    case "pause":
    case "stop": {
      const run = parsed.positionals[1]
      if (!run) {
        console.error(`macro ${command}: a run id is required`)
        return 2
      }
      const step = command === "stop" ? parsed.positionals[2] : undefined
      const result =
        command === "pause"
          ? localService(repo).pause({ run, repo })
          : localService(repo).stop({
              run,
              repo,
              ...(step !== undefined ? { step } : {}),
            })
      if (!result.ok) {
        console.error(result.error)
        return 1
      }
      if (command === "pause") console.log(`paused ${run}`)
      else console.log(`stop requested for ${run}; the next tick applies it`)
      return 0
    }

    case "resume": {
      const run = parsed.positionals[1]
      if (!run) {
        console.error("macro resume: a run id is required")
        return 2
      }
      if (server === "local") {
        const result = await localService(repo).resume({ run, repo })
        if (!result.ok) {
          console.error(result.error)
          return 1
        }
        console.log(`resumed ${run}`)
        return 0
      }
      try {
        const { connect } = await import("./transport.js")
        const rpc = await connect(server)
        const result = (await rpc.resume({ run, repo })) as { ok: boolean; error?: string }
        if (!result.ok) {
          console.error(result.error ?? "resume refused")
          return 1
        }
        console.log(`resumed ${run}`)
        return 0
      } catch (error) {
        console.error(`macro resume: ${String(error)}`)
        return 1
      }
    }

    case "requeue": {
      const [run, step] = parsed.positionals.slice(1)
      if (!run || !step) {
        console.error("macro requeue: usage is `macro requeue <run> <step>`")
        return 2
      }
      const result = await localService(repo).requeue({ run, step, repo })
      if (!result.ok) {
        console.error(result.error)
        return 1
      }
      console.log(`requeued ${run} ${step}`)
      return 0
    }

    case "budget": {
      const run = parsed.positionals[1]
      if (!run) {
        console.error("macro budget: a run id is required")
        return 2
      }
      const patch: Record<string, unknown> = {}
      for (const token of parsed.positionals.slice(2)) {
        const eq = token.indexOf("=")
        if (eq <= 0) {
          console.error(`macro budget: '${token}' is not key=value`)
          return 2
        }
        const key = token.slice(0, eq)
        const raw = token.slice(eq + 1)
        const field = budgetFieldOf(key)
        if (field === null) {
          patch[key.replace(/-/g, "_")] = raw
          continue
        }
        const parsedValue = parseBudgetString(field, raw)
        if (!parsedValue.ok) {
          console.error(`macro budget: ${parsedValue.error}`)
          return 2
        }
        patch[parsedValue.field] = parsedValue.value
      }
      for (const [name, value] of parsed.flags) {
        if (name === "repo" || name === "server" || name === "json" || name === "help") continue
        if (typeof value !== "string") {
          console.error(`macro budget: --${name} requires a value`)
          return 2
        }
        const field = budgetFieldOf(name)
        if (field === null) {
          patch[name.replace(/-/g, "_")] = value
          continue
        }
        const parsedValue = parseBudgetString(field, value)
        if (!parsedValue.ok) {
          console.error(`macro budget: ${parsedValue.error}`)
          return 2
        }
        patch[field] = parsedValue.value
      }
      if (Object.keys(patch).length === 0) {
        console.error(
          "macro budget: name at least one of --iterations, --wallclock, --tokens, --consecutive-errors, --reminder-minutes",
        )
        return 2
      }
      const result = await localService(repo).budget({ run, budget: patch, repo })
      if (!result.ok) {
        console.error(result.error)
        return 1
      }
      console.log(`budget requested for ${run}; the next tick applies it`)
      return 0
    }

    case "message": {
      const [run, session, ...rest] = parsed.positionals.slice(1)
      if (!run || !session || rest.length === 0) {
        console.error('macro message: usage is `macro message <run> <session> "TEXT"`')
        return 2
      }
      const result = localService(repo).message({
        run,
        session,
        text: rest.join(" "),
        repo,
      })
      if (!result.ok) {
        console.error(result.error)
        return 1
      }
      console.log(`message requested for ${run} ${session}; the next tick applies it`)
      return 0
    }

    case "answer": {
      const [run, step, ...rest] = parsed.positionals.slice(1)
      if (!run || !step || rest.length === 0) {
        console.error('macro answer: usage is `macro answer <run> <step> "TEXT"`')
        return 2
      }
      const by = (() => {
        try {
          return execFileSync("id", ["-un"], { encoding: "utf8" }).trim()
        } catch {
          return "operator"
        }
      })()
      const result = localService(repo).answer({ run, step, text: rest.join(" "), repo, by })
      if (!result.ok) {
        console.error(result.error)
        return 1
      }
      console.log(`answered ${run}`)
      return 0
    }

    case "logs": {
      const run = parsed.positionals[1]
      if (!run) {
        console.error("macro logs: a run id is required")
        return 2
      }
      const service = localService(repo)
      const status = service.status({ run, repo })
      if ("error" in status) {
        console.error(status.error)
        return 1
      }
      const tail = Number(flagString(parsed, "tail") ?? "50")
      const step = flagString(parsed, "step")
      const event = flagString(parsed, "event")
      const lines = service.logs({
        run,
        repo,
        tail,
        ...(step !== undefined ? { step } : {}),
        ...(event !== undefined ? { event } : {}),
      })
      console.log(lines.length === 0 ? "no log lines" : lines.join("\n"))
      return 0
    }

    case "stats": {
      const run = parsed.positionals[1]
      if (!run) {
        console.error("macro stats: a run id is required")
        return 2
      }
      const result = localService(repo).stats({ run, repo })
      if ("error" in result) {
        console.error(result.error)
        return 1
      }
      console.log(result.text)
      return 0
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
        console.error(
          "macro registry: --status must be one of all, active, live, stalled, terminal",
        )
        return 2
      }
      const report = localService(repo).registry({
        ...(repoFilter !== undefined ? { repo: resolvePath(repoFilter) } : {}),
        ...(search !== undefined ? { search } : {}),
        ...(status !== undefined ? { status } : {}),
        ...(runFilter !== undefined ? { run: runFilter } : {}),
      })
      if (parsed.flags.has("json")) console.log(JSON.stringify(report, null, 2))
      else console.log(formatRegistryReport(report))
      return 0
    }

    default:
      console.error(`macro: unknown command '${command}'`)
      console.error(USAGE)
      return 2
  }
}
