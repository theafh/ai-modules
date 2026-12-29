/**
 * The macro-loop server part: it wires the real clock, the real child spawner,
 * and the real run-root access, registers the `macro` RPC surface, and hosts the
 * single-flight 30-second tick. `setup` runs at every server start and at every
 * host location boot. A run this process started or resumed is ticked normally;
 * a run left `running` by an evicted location or a reload is re-adopted in
 * supervise-only mode, which processes a recorded return and advances a settled
 * step but never re-dispatches a step whose child the host may have resumed. A
 * host evicts an idle location while its runs stay on disk, so every booted
 * location re-adopts stranded runs from any repository on each tick; otherwise
 * a run would wait for its own location to boot again, which can be hours.
 */

import { execFileSync } from "node:child_process"
import { readdirSync, statSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import { Plugin } from "@opencode/plugin"
import { guardResumedSession } from "./abandoned.js"
import {
  backgroundDecision,
  clearBackgroundMarker,
  findRunDirForSession,
  readBackgroundMarker,
  writeBackgroundMarker,
  type BackgroundDecision,
} from "./background.js"
import { childStateFrom } from "./child-state.js"
import { executeCommand } from "./command.js"
import { questionPendingFrom, usageTokens, type RuntimeDeps } from "./deps.js"
import { hasLiveDescendant } from "./liveness.js"
import { defaultMacroRoots } from "./macros.js"
import { createRegistry, defaultRegistryDir, STALE_MS } from "./registry.js"
import { createSupervision, leaseHeldByOther, type Supervision } from "./supervision.js"
import { macroTools, type ReturnTarget } from "./tool.js"
import { macroRpc, rpcHandlers } from "./rpc.js"
import { repoIdentity } from "./run.js"
import { createService } from "./service.js"
import {
  isSessionIndexEntry,
  readSessionIndex,
  validateSessionEntry,
} from "./sessions.js"
import { readState, isActiveRun, mailboxPath, runRootOf, type RunState } from "./state.js"
import { summaryFrom } from "./summary.js"
import { createTicker } from "./ticker.js"

/** The tick interval; the run's own budgets bound its work. */
export const TICK_INTERVAL_MS = 30_000

/**
 * The RPC methods that only read state, so invoking them cannot change the run
 * summary. Every other handler is a mutator (including `message` and `budget`
 * when a sibling task adds them) and runs the change check after it settles.
 */
const READ_ONLY_RPC_METHODS = new Set([
  "status",
  "list",
  "logs",
  "stats",
  "registry",
  "summary",
  "runs",
])

/**
 * Wraps every mutating RPC handler so `after` runs once the handler settles,
 * whether it succeeded or threw. Read-only handlers pass through unchanged.
 */
export function withChangeDetection<T extends object>(handlers: T, after: () => void): T {
  const wrapped: Record<string, unknown> = {}
  for (const [name, handler] of Object.entries(handlers)) {
    if (READ_ONLY_RPC_METHODS.has(name) || typeof handler !== "function") {
      wrapped[name] = handler
      continue
    }
    wrapped[name] = async (input: unknown) => {
      try {
        return await (handler as (input: unknown) => unknown)(input)
      } finally {
        after()
      }
    }
  }
  return wrapped as T
}

/** The git toplevel of a directory, falling back to the directory itself. */
function repoOf(directory: string): { repo: string; isGit: boolean } {
  try {
    const top = execFileSync("git", ["-C", directory, "rev-parse", "--show-toplevel"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim()
    if (top) return { repo: top, isGit: true }
  } catch {
    // Outside git the directory is its own repo tier.
  }
  return { repo: directory, isGit: false }
}

/** The operator name an answer records, matching the CLI. */
function operatorName(): string {
  try {
    return execFileSync("id", ["-un"], { encoding: "utf8" }).trim() || "operator"
  } catch {
    return "operator"
  }
}

/** The host permission read the child-question poll uses. */
export interface PermissionLister {
  list(input: { sessionID: string }): Promise<ReadonlyArray<{ action?: string }>>
}

/**
 * Build the spawner's child-question poll over the host's permission list. The
 * host returns the request list directly, so it passes straight through with no
 * `.data` unwrap; `questionPendingFrom` decides whether any request is the
 * built-in `question` action. Exported so a test can pin the mapping without a
 * live host.
 */
export function makeQuestionPending(ctx: { permission: PermissionLister }) {
  return ({ sessionID }: { sessionID: string }): Promise<boolean> =>
    questionPendingFrom(() => ctx.permission.list({ sessionID }))
}

/** Every run directory whose state says it should be ticked. */
export function activeRuns(repo: string): string[] {
  return activeRunsIn(runRootOf(repo))
}

/** Every subdirectory under one run root, without reading any run's state. */
function runDirsIn(root: string): string[] {
  let entries: string[]
  try {
    entries = readdirSync(root)
  } catch {
    return []
  }
  const runs: string[] = []
  for (const entry of entries) {
    const runDir = join(root, entry)
    try {
      if (statSync(runDir).isDirectory()) runs.push(runDir)
    } catch {
      continue
    }
  }
  return runs
}

/** Every run directory under one run root whose state says it should be ticked. */
export function activeRunsIn(root: string): string[] {
  const runs: string[] = []
  for (const runDir of runDirsIn(root)) {
    const state = readState(runDir)
    if (!state) continue
    // One definition decides "still active" everywhere, including the registry.
    if (isActiveRun(state)) runs.push(runDir)
  }
  return runs
}

/**
 * Every run directory the ticker should visit: only the runs this process has
 * started, resumed, or re-adopted. A run discovered on disk but owned by no live
 * process is absent until `setup` adopts it in supervise-only mode or the
 * operator resumes it explicitly.
 */
export function tickableRuns(service: { runDirs(): string[] }): string[] {
  return [...new Set(service.runDirs())]
}

/** The service surface adoption needs, kept narrow so a test can pass a fake. */
export interface AdoptionService {
  adoptSupervised?(runDir: string): void
}

/** What `setup` and the interval tick read to decide which stranded runs to adopt. */
export interface AdoptInput {
  readonly service: AdoptionService
  readonly deps: RuntimeDeps
  readonly roots: readonly string[]
  readonly supervision: Supervision
  readonly now: number
  /**
   * Adopt a stranded run from any repository, not only this instance's roots.
   * A host location is evicted while its runs stay on disk, so a location that
   * is still booted must be able to take over a run another location left
   * behind; without this, a run whose owner was evicted waits for its own
   * location to boot again, which can be hours.
   */
  readonly allRepos?: boolean
}

/**
 * Adopt every stranded run under this instance's run roots. A candidate is a
 * published entry whose status is `running` and whose heartbeat is stale or
 * absent, so a fresh heartbeat means another instance owns the run and a
 * paused or awaiting-operator run keeps its explicit-resume path. A live lease
 * also skips it, so two plugin instances in one host process cannot both claim
 * one run. Returns the adopted run directories.
 */
export function adoptStrandedRuns(input: AdoptInput): string[] {
  const { service, deps, roots, supervision, now } = input
  const allRepos = input.allRepos === true
  const registry = deps.registry
  if (registry === undefined) return []
  const inRoots = new Set<string>()
  if (!allRepos) {
    for (const root of roots) {
      for (const runDir of activeRunsIn(root)) inRoots.add(runDir)
    }
  }
  const adopted: string[] = []
  for (const entry of registry.read()) {
    if (!allRepos && !inRoots.has(entry.runDir)) continue
    if (entry.status !== "running") continue
    let state: ReturnType<typeof readState>
    try {
      state = readState(entry.runDir)
    } catch {
      // A registry entry whose state cannot be read is not adoptable; one bad
      // entry never throws out of the ticker.
      continue
    }
    if (state === null || state.run.status !== "running") continue
    if (entry.heartbeatAt !== null) {
      const at = Date.parse(entry.heartbeatAt)
      if (!Number.isNaN(at) && now - at <= STALE_MS) continue
    }
    if (!supervision.adopt(entry.runDir, now)) continue
    service.adoptSupervised?.(entry.runDir)
    adopted.push(entry.runDir)
  }
  return adopted
}

/**
 * Every run root that can hold a step this session belongs to. A lane child is
 * spawned with its lane worktree as the directory (`repoOf`), so its plugin
 * instance sees `<lane>/.macro-loop`, which never exists; the run lives in the
 * main checkout, reachable from the worktree's shared git common directory and
 * from the `.macro-loop` ancestor of the lane path (`<runDir>/lanes/<key>`).
 */
export function runRootsFor(repo: string): string[] {
  const roots = new Set<string>([runRootOf(repo)])
  // A worktree's identity is its main repository's git common directory, so its
  // parent is the main checkout. Outside git the identity is the directory
  // itself, and a run root already covers it.
  const identity = repoIdentity(repo)
  if (identity !== resolve(repo)) roots.add(runRootOf(dirname(identity)))
  let dir = resolve(repo)
  for (;;) {
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
    if (basename(dir) === ".macro-loop") roots.add(dir)
  }
  return [...roots]
}

/**
 * The background decision for one child session, resolved from the run being
 * ticked. This is the read the ticking instance's `state` seam uses: the hook
 * set lives in this instance, while the marker carries a lane child's background
 * work from the instance that saw its idle event. Resolving from the run
 * directory, not the instance's own repo, keeps the marker readable when the
 * ticking instance serves a run created in another repo. Exported so a test can
 * pin the cross-location read without a live host.
 */
export function backgroundForSession(
  runDir: string,
  sessionID: string,
  input: {
    readonly hookBackground: boolean
    readonly hookObserved: boolean
    readonly live: boolean | null
  },
): BackgroundDecision {
  return backgroundDecision({
    ...input,
    marker: readBackgroundMarker(runDir, sessionID),
  })
}

/**
 * The dispatched step the calling child session belongs to, or null. The child
 * never names its own step or path: the tool resolves both from the session the
 * harness reports, so a mistyped filename cannot stall a run.
 */
/** Scan one run's state for the return target carrying this session. */
function returnTargetInState(
  runDir: string,
  state: RunState,
  sessionID: string,
): ReturnTarget | null {
  for (const record of Object.values(state.steps)) {
    if (record.status === "dispatched" && record.sessionID === sessionID) {
      return { runDir, step: record.id, returnPath: record.returnPath, attempt: record.attempts }
    }
    const resolver = record.foldResolver
    if (
      resolver !== undefined &&
      resolver.status === "pending" &&
      resolver.sessionID === sessionID
    ) {
      return {
        runDir,
        step: resolver.resolverStep,
        returnPath: mailboxPath(runDir, resolver.resolverStep),
      }
    }
  }
  for (const fold of Object.values(state.laneFolds ?? {})) {
    const resolver = fold.resolver
    if (
      resolver !== undefined &&
      resolver.status === "pending" &&
      resolver.sessionID === sessionID
    ) {
      return {
        runDir,
        step: resolver.resolverStep,
        returnPath: mailboxPath(runDir, resolver.resolverStep),
      }
    }
  }
  return null
}

export function findReturnTarget(
  repo: string,
  service: { runDirs(): string[]; candidateRunDirs?(): string[] },
  sessionID: string,
): ReturnTarget | null {
  // Candidate directories are enumerated without reading any run's state; each
  // run's session index decides whether its state needs to be read at all.
  const dirs = new Set(service.candidateRunDirs?.() ?? service.runDirs())
  for (const root of runRootsFor(repo)) {
    for (const runDir of runDirsIn(root)) dirs.add(runDir)
  }
  for (const runDir of dirs) {
    const index = readSessionIndex(runDir)
    if (index === null) {
      const state = readState(runDir)
      if (!state) continue
      const found = returnTargetInState(runDir, state, sessionID)
      if (found !== null) return found
      continue
    }
    const indexed = index[sessionID]
    if (indexed === undefined) continue
    const state = readState(runDir)
    if (!state) continue
    if (isSessionIndexEntry(indexed)) {
      const kind = validateSessionEntry(state, sessionID, indexed)
      if (kind === "step") {
        const record = state.steps[indexed.step]
        if (record !== undefined) {
          return { runDir, step: record.id, returnPath: record.returnPath, attempt: record.attempts }
        }
      } else if (kind === "resolver") {
        return {
          runDir,
          step: indexed.step,
          returnPath: mailboxPath(runDir, indexed.step),
        }
      }
    }
    const found = returnTargetInState(runDir, state, sessionID)
    if (found !== null) return found
  }
  return null
}

export default Plugin.define({
  id: "macro-loop",
  async setup(ctx) {
    const repo = ctx.location.directory
    const commandRepo = repoOf(repo)
    // The run roots are a pure function of the setup directory, so they are
    // resolved once and shared by both hooks rather than re-walked per event.
    const runRoots = runRootsFor(repo)
    // A child's background work reaches the plugin from the idle hook and from
    // the session history's running shell job, so the plugin keeps the hook's
    // own record: the sessions whose shells or subagents were still running at
    // their last idle, and every session the hook has reported. `state()` reads
    // both beside the history and the marker, and the tick persists the flag.
    const background = new Set<string>()
    const backgroundObserved = new Set<string>()
    // One lease token per plugin instance, so two instances in one host process
    // cannot both claim a stranded run. `setup` adopts stranded runs below.
    const supervision = createSupervision()
    // The idle hook is registered before the ticker exists, so it reaches the
    // ticker's debounced wake through this handle once setup has built it.
    let wake: ((runDir: string) => void) | undefined
    const idleHook = await ctx.session.hook("experimental.idle", (event) => {
      const sessionID = String(event.sessionID)
      backgroundObserved.add(sessionID)
      // The hook runs in the plugin instance for the child's own location, which
      // is not the instance ticking the run when a lane child works in another
      // worktree. A marker under the run directory carries that observation
      // across the boundary; the ticking instance reads it in `state` below.
      const runDir = findRunDirForSession(runRoots, sessionID)
      if (event.background.length > 0) {
        background.add(sessionID)
        if (runDir !== null) writeBackgroundMarker(runDir, sessionID)
      } else {
        background.delete(sessionID)
        if (runDir !== null) clearBackgroundMarker(runDir, sessionID)
      }
      // A lane instance's wake is refused by the tracked-set and lease guards,
      // leaving the run to the owning instance's next interval tick.
      if (runDir !== null) wake?.(runDir)
    })
    const deps: RuntimeDeps = {
      clock: { now: () => Date.now() },
      spawner: {
        create: async ({ agent, directory }) => {
          const session = await ctx.session.create({ agent, location: { directory } })
          return String(session.id)
        },
        prompt: async ({ sessionID, text }) => {
          await ctx.session.prompt({ sessionID, text })
        },
        interrupt: async ({ sessionID }) => {
          await ctx.session.interrupt({ sessionID })
        },
        // `session.get` returns the session's cumulative `TokenUsageInfo`, the
        // per-session usage read this package was missing. `usageTokens` turns
        // its categories into the one token quantity every site counts.
        usage: async ({ sessionID }) => {
          try {
            const session = await ctx.session.get({ sessionID })
            return { tokens: usageTokens(session.tokens) }
          } catch {
            return null
          }
        },
        // The session tree read a token budget sums beside the dispatched
        // session, so nested subagent usage is part of the run's totals. The
        // same `ctx.session.list({ parentID })` source `hasLiveDescendant` reads.
        descendants: async ({ sessionID }) => {
          try {
            const page = await ctx.session.list({ parentID: sessionID })
            return page.data.map((child) => ({ id: String(child.id) }))
          } catch {
            return null
          }
        },
        // A child that finished its turn and wrote no return is a lost return,
        // not work still in progress. The session reports its own outcome and
        // busy/idle times; the hook reports the background work those times
        // cannot see.
        state: async ({ sessionID, runDir }) => {
          try {
            const session = await ctx.session.get({ sessionID })
            // A shell job is not a session, and a child's idle error text lives
            // only in the session's own history, so that history is read once
            // here and fed to both the running-shell background read and the
            // idle-error selection in `childStateFrom`. A rejected read yields
            // null history: no shell observation and no error text, while the
            // rest of the child state still stands.
            let history: unknown = null
            try {
              history = await ctx.session.context({ sessionID })
            } catch {
              history = null
            }
            // The idle hook can miss a child created in another worktree, so
            // the session tree is the fallback: a running subagent keeps the
            // step waiting instead of failing it as a lost return. The
            // cross-location marker carries a shell seen by another instance
            // and is read from the run being ticked, not this instance's repo.
            const live = await hasLiveDescendant(
              {
                list: async ({ parentID }) => {
                  const page = await ctx.session.list({ parentID })
                  return page.data.map((child) => ({
                    id: String(child.id),
                    parentID: child.parentID === undefined ? null : String(child.parentID),
                    outcome: child.outcome ?? null,
                    time: {
                      busy: child.time.busy ?? null,
                      idle: child.time.idle ?? null,
                    },
                  }))
                },
              },
              sessionID,
            )
            return childStateFrom({
              history,
              outcome: session.outcome ?? null,
              idleAt: session.time.idle ?? null,
              busyAt: session.time.busy ?? null,
              live,
              hookBackground: background.has(sessionID),
              hookObserved: backgroundObserved.has(sessionID),
              marker: readBackgroundMarker(runDir, sessionID),
            })
          } catch {
            return null
          }
        },
        // A child blocked on the host's question prompt is waiting on the
        // operator, so its step's bound clock pauses until the reply lands.
        questionPending: makeQuestionPending(ctx),
        // A stop or bound overrun archives the session it abandoned; a stop that
        // adopts a written return abandons none. Archiving
        // is the plugin's half of the guard: whether the host's restart-resume
        // sweep then skips it is OpenCode's policy.
        archiveSession: async ({ sessionID, archived }) => {
          await ctx.session.update({ sessionID, archived })
        },
        removeSession: async ({ sessionID }) => {
          await ctx.session.remove({ sessionID })
        },
      },
      runRoot: (directory) => runRootOf(directory),
      registry: createRegistry(defaultRegistryDir()),
      superviseOnly: (runDir, dispatchedAt) => supervision.isSuperviseOnly(runDir, dispatchedAt),
      macroRoots: (directory) => defaultMacroRoots(directory),
      agentExists: async (name) => {
        try {
          const found = await ctx.agent.get({ agentID: name })
          return found.data !== undefined
        } catch {
          return false
        }
      },
    }

    // The `prompt` hook fires for a prompt admitted to a session, so it is where
    // the host's restart notice reaches the plugin. For a session a stop or bound
    // overrun abandoned, the guard interrupts it again at that turn's opening;
    // the run is resolved from the run roots, so a lane child reaches the main
    // checkout's run the way the idle hook does.
    const promptHook = await ctx.session.hook("prompt", async (event) => {
      try {
        await guardResumedSession(runRoots, String(event.sessionID), deps)
      } catch {
        // The guard is best effort; a failed read never blocks the prompt.
      }
    })

    // Build the ticker before the service, so `run` and `resume` can route
    // through the same per-run gate the interval ticker uses. The hooks keep a
    // supervised run's lease fresh and clear the mode once no child is held.
    let service: ReturnType<typeof createService>
    const gated = createTicker(() => tickableRuns(service), deps, {
      beforeTick: (runDir) => supervision.refresh(runDir, deps.clock.now()),
      afterTick: (runDir) => supervision.settle(runDir),
      // The tracked-set guard lives in `tickableRuns`; this adds the lease guard
      // so a foreign instance's wake leaves a run owned by another holder alone.
      canWake: (runDir) => !leaseHeldByOther(runDir, supervision.token, deps.clock.now()),
    })
    wake = gated.wake
    service = createService(deps, repo, gated.tickOne, {
      supervision,
      wake: gated.wake,
    })
    // Re-adopt stranded runs now, before the first interval tick, so a recorded
    // return sitting unread is processed on the next tick instead of waiting
    // for a manual `macro resume`. This first pass stays scoped to this
    // location's roots; the interval pass below widens it to every repository.
    adoptStrandedRuns({
      service,
      deps,
      roots: runRoots,
      supervision,
      now: deps.clock.now(),
    })
    const rootsFor = (directory: string) => (deps.macroRoots ?? defaultMacroRoots)(directory)
    let lastSummary: string | null = null
    // Emit the declared `changed` event only when the fresh summary differs from
    // the previous one, so a poll tick or a mutator that changes nothing stays
    // silent. One emission source for both the ticker and every mutator path.
    function checkChanged(): void {
      let next: string
      try {
        next = JSON.stringify(summaryFrom(service.registry({})))
      } catch {
        return
      }
      if (lastSummary === null) {
        lastSummary = next
        return
      }
      if (next === lastSummary) return
      lastSummary = next
      try {
        void Promise.resolve(registration.events?.emit("changed", {})).catch(() => {})
      } catch {
        // A failed event emission never breaks the ticker or an RPC call.
      }
    }
    const registration = await ctx.rpc.register(
      macroRpc,
      withChangeDetection(rpcHandlers(service), checkChanged),
    )
    // Record the startup summary so the first check compares against it instead
    // of emitting a spurious transition on boot.
    lastSummary = JSON.stringify(summaryFrom(service.registry({})))

    const listed = await ctx.command.list()
    const taken = (listed as { data?: ReadonlyArray<{ name?: string }> }).data ?? []
    let commandRegistration: { dispose(): Promise<void> } | undefined
    if (taken.some((command) => command.name === "macro")) {
      console.warn("macro-loop: a 'macro' command already exists; skipping registration")
    } else {
      commandRegistration = await ctx.command.transform((editor) => {
        editor.add({
          name: "macro",
          description: "Author, run, inspect, and control macro-loop macros",
          execute: async (invocation) => {
            try {
              const response = await executeCommand({
                text: invocation.prompt?.text ?? "",
                sessionID: String(invocation.sessionID),
                delivery: invocation.delivery,
                service,
                roots: rootsFor(commandRepo.repo),
                baseDir: repo,
                repo: commandRepo.repo,
                repoIsGit: commandRepo.isGit,
                by: operatorName(),
              })
              if (response.kind === "prompt") {
                await ctx.session.prompt({
                  sessionID: invocation.sessionID,
                  text: response.text,
                  delivery: invocation.delivery,
                })
              } else {
                await ctx.session.synthetic({
                  sessionID: invocation.sessionID,
                  text: response.text,
                  resume: false,
                })
              }
            } finally {
              checkChanged()
            }
          },
        })
      })
    }

    const toolRegistration = await ctx.tool.transform((editor) => {
      const tools = macroTools({
        service,
        roots: rootsFor(commandRepo.repo),
        baseDir: repo,
        repo: commandRepo.repo,
        repoIsGit: commandRepo.isGit,
        by: operatorName(),
        findReturnTarget: (sessionID) => findReturnTarget(commandRepo.repo, service, sessionID),
        now: () => Date.now(),
        wake: gated.wake,
      })
      for (const tool of tools) {
        editor.add({
          name: tool.name,
          description: tool.description,
          input: tool.input,
          execute: async (input: unknown, context: { sessionID: string }) => {
            try {
              return {
                content: await tool.execute(input as Record<string, unknown>, context.sessionID),
              }
            } finally {
              checkChanged()
            }
          },
        })
      }
    })

    const timer = setInterval(() => {
      // Every booted location re-adopts stranded runs from any repository on
      // each cycle. A run whose owning location was evicted has a stale
      // heartbeat but no live owner, so this is what keeps it advancing instead
      // of pausing until its own location happens to boot again. Adoption is
      // supervise-only, so it never re-dispatches a carried child, and the
      // per-run lease keeps exactly one location ticking it.
      try {
        adoptStrandedRuns({
          service,
          deps,
          roots: runRoots,
          supervision,
          now: deps.clock.now(),
          allRepos: true,
        })
      } catch {
        // A failing registry read never stops the ticker.
      }
      void gated.tick().then(checkChanged, checkChanged)
    }, TICK_INTERVAL_MS)

    return async () => {
      clearInterval(timer)
      gated.dispose()
      supervision.releaseAll()
      await idleHook.dispose()
      await promptHook.dispose()
      await toolRegistration.dispose()
      await commandRegistration?.dispose()
      await registration.dispose()
    }
  },
})
