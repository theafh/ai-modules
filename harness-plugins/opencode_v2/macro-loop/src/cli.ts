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
import { createService } from "./service.js"
import type { MacroService } from "./service.js"
import { dryRun } from "./run.js"
import { runRootOf } from "./state.js"
import type { RuntimeDeps } from "./deps.js"
import type { RunSnapshot } from "./snapshot.js"

const USAGE = `macro <command> [options]

Commands:
  run <spec> --agent NAME [--repo DIR] [--server URL|local] [--dry-run]
  status [<run>] [--repo DIR] [--json]
  list [--repo DIR] [--json]
  resume <run> [--repo DIR] [--server URL|local]
  pause <run> [--repo DIR]
  stop <run> [--repo DIR]
  answer <run> <step> TEXT [--repo DIR]
  logs <run> [--repo DIR] [--tail N]
`

interface Parsed {
  readonly positionals: string[]
  readonly flags: Map<string, string | boolean>
}

const VALUELESS_FLAGS = new Set(["json", "dry-run", "help"])

function parse(argv: string[]): Parsed {
  const positionals: string[] = []
  const flags = new Map<string, string | boolean>()
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]
    if (token.startsWith("--")) {
      const name = token.slice(2)
      if (VALUELESS_FLAGS.has(name)) {
        flags.set(name, true)
        continue
      }
      const next = argv[i + 1]
      if (next !== undefined && !next.startsWith("--")) {
        flags.set(name, next)
        i++
      } else {
        flags.set(name, true)
      }
    } else {
      positionals.push(token)
    }
  }
  return { positionals, flags }
}

function flagString(parsed: Parsed, name: string): string | undefined {
  const value = parsed.flags.get(name)
  return typeof value === "string" ? value : undefined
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
    },
    runRoot: (repo) => runRootOf(repo),
  }
}

function localService(repo: string): MacroService {
  return createService(nullDeps(() => Date.now()), repo)
}

function printSnapshot(snapshot: RunSnapshot): void {
  const budget = (label: string, used: number, total: number | null) =>
    `${label} ${used}/${total === null ? "unbounded" : total}`
  console.log(`run ${snapshot.id} status ${snapshot.status}${snapshot.stopReason ? ` (${snapshot.stopReason})` : ""}`)
  console.log(`cursor ${snapshot.cursor}/${snapshot.totalSteps}`)
  console.log(
    `budget ${budget("iterations", snapshot.iterations.used, snapshot.iterations.total)} ${budget(
      "tokens",
      snapshot.tokens.used,
      snapshot.tokens.total,
    )} ${budget("consecutive_errors", snapshot.consecutiveErrors.used, snapshot.consecutiveErrors.total)}`,
  )
  if (snapshot.currentStep) {
    console.log(
      `current ${snapshot.currentStep.id} ${snapshot.currentStep.verb} attempts ${snapshot.currentStep.attempts}`,
    )
  }
  for (const question of snapshot.openQuestions) console.log(`question ${question}`)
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
      if (parsed.flags.has("dry-run")) {
        try {
          const { spec: parsedSpec, expansion } = dryRun(spec, repo)
          console.log(`macro ${parsedSpec.ast.name} agent ${agent}`)
          console.log(`steps ${expansion.instances.length}`)
          for (const item of expansion.workSet) console.log(`item ${item.id}`)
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
          const result = await service.run({ spec, agent, repo, originSessionID })
          console.log(result.runId)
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
        })) as { runId: string }
        console.log(result.runId)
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
      return result.status === "failed" || result.status === "stopped" ? 1 : 0
    }

    case "list": {
      const runs = localService(repo).list({ repo })
      if (parsed.flags.has("json")) {
        console.log(JSON.stringify({ runs }, null, 2))
      } else {
        for (const run of runs) {
          const next = run.currentStep ? `${run.currentStep.verb} ${run.currentStep.id}` : "none"
          console.log(`${run.id} ${run.status} ${next}`)
        }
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
      const result = localService(repo)[command]({ run, repo })
      if (!result.ok) {
        console.error(result.error)
        return 1
      }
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
        return 0
      } catch (error) {
        console.error(`macro resume: ${String(error)}`)
        return 1
      }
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
      return 0
    }

    case "logs": {
      const run = parsed.positionals[1]
      if (!run) {
        console.error("macro logs: a run id is required")
        return 2
      }
      const tail = Number(flagString(parsed, "tail") ?? "50")
      for (const line of localService(repo).logs({ run, repo, tail })) console.log(line)
      return 0
    }

    default:
      console.error(`macro: unknown command '${command}'`)
      console.error(USAGE)
      return 2
  }
}
