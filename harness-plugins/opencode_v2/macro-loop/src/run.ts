/**
 * Run creation. `startRun` is the single owner of a run directory: it parses the
 * spec, materializes the work set and the step-instance sequence, writes
 * `spec.json` and `state.json`, and records the origin session for the inbox.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { randomBytes } from "node:crypto"
import { join } from "node:path"
import type { RuntimeDeps } from "./deps.js"
import { emptyCounters } from "./budget.js"
import { expand, type Expansion } from "./expander.js"
import { parse } from "./language/parser.js"
import type { ParsedSpec } from "./language/ast.js"
import { appendLog, runDirOf, runRootOf, specPath, statePath, writeState, type RunState } from "./state.js"

export interface StartRunInput {
  readonly specPath: string
  readonly repo: string
  readonly agent: string
  readonly originSessionID: string | null
  readonly deps: RuntimeDeps
  /** A deterministic run id, for tests. */
  readonly runId?: string
}

export interface StartedRun {
  readonly runId: string
  readonly runDir: string
  readonly spec: ParsedSpec
  readonly expansion: Expansion
}

/** Resolve a spec against a repo without creating any run directory. */
export function dryRun(specPath: string, repo: string): { spec: ParsedSpec; expansion: Expansion } {
  const source = readFileSync(specPath, "utf8")
  const spec = parse(source)
  return { spec, expansion: expand(spec.ast, repo) }
}

function newRunId(now: number): string {
  const stamp = new Date(now).toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)
  return `run-${stamp}-${randomBytes(3).toString("hex")}`
}

/** Create a run directory and its initial state, and return its id. */
export async function startRun(input: StartRunInput): Promise<StartedRun> {
  const source = readFileSync(input.specPath, "utf8")
  const spec = parse(source)
  const expansion = expand(spec.ast, input.repo)

  const now = input.deps.clock.now()
  const runId = input.runId ?? newRunId(now)
  const runDir = runDirOf(input.repo, runId)
  const root = runRootOf(input.repo)
  mkdirSync(runDir, { recursive: true })

  // Keep the whole run root out of git, so run state never enters a commit step.
  writeFileSync(join(root, ".gitignore"), "*\n")

  writeFileSync(
    specPath(runDir),
    `${JSON.stringify({ ...spec.ast, sourceHash: spec.sourceHash }, null, 2)}\n`,
  )

  const state: RunState = {
    version: 1,
    run: {
      id: runId,
      status: "running",
      startedAt: new Date(now).toISOString(),
      childAgent: input.agent,
      repo: input.repo,
      specPath: input.specPath,
      workSet: expansion.workSet,
      workSets: expansion.workSets,
    },
    origin: { sessionID: input.originSessionID },
    budget: spec.ast.budget,
    budgetOrigin: now,
    consumed: emptyCounters(),
    providerBackoffCount: 0,
    cursor: 0,
    instances: expansion.instances,
    steps: {},
  }

  writeState(runDir, state)
  appendLog(runDir, {
    event: "run_start",
    run: runId,
    agent: input.agent,
    steps: expansion.instances.length,
    work_items: expansion.workSet.length,
  })
  return { runId, runDir, spec, expansion }
}

/** The path of a run's `state.json`, for a caller that holds only its id. */
export function statePathOf(repo: string, runId: string): string {
  return statePath(runDirOf(repo, runId))
}
