import { execFileSync } from "node:child_process"
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { writeJsonAtomic } from "../src/atomic.js"
import type { ChildSpawner, ChildState, Clock, RuntimeDeps } from "../src/deps.js"
import { createRegistry } from "../src/registry.js"
import { createService, type MacroService } from "../src/service.js"
import { runRootOf } from "../src/state.js"
import { createTicker } from "../src/ticker.js"

/**
 * One temp registry directory for the whole `bun test` process. Assigning the
 * override at module load covers the in-process plugin path, whose
 * `createRegistry(defaultRegistryDir())` reads the variable at call time, so no
 * test publishes into or prunes the operator's real registry.
 */
export const TEST_REGISTRY_DIR = mkdtempSync(join(tmpdir(), "macro-loop-registry-"))
process.env.MACRO_LOOP_REGISTRY_DIR = TEST_REGISTRY_DIR

/** A clock the test advances by hand. */
export class FakeClock implements Clock {
  value: number

  constructor(start = 1_700_000_000_000) {
    this.value = start
  }

  now(): number {
    return this.value
  }

  advance(ms: number): void {
    this.value += ms
  }
}

/** One dispatch the fake child recorded. */
export interface FakeDispatch {
  readonly sessionID: string
  readonly text: string
  readonly agent: string
  readonly directory: string
  readonly stepId: string
  readonly mailboxPath: string
}

export interface ReplyContext extends FakeDispatch {
  readonly index: number
}

/** A mailbox return the fake child writes. */
export interface FakeReply {
  status: "ok" | "failed"
  summary: string
  /** The gap list a later step must work, written into the mailbox verbatim. */
  findings?: string
  question?: { text: string; options?: string[]; default?: string; context?: string }
  /** A `pick` step's chosen repo-relative task path, or null for no work. */
  selected?: unknown
  tokens?: number
}

/** A spawner that records every dispatch and writes a mailbox return on cue. */
export class FakeChild implements ChildSpawner {
  readonly dispatches: FakeDispatch[] = []
  /** Every prompt the runtime sent, dispatch or nudge, in order. */
  readonly prompts: Array<{ sessionID: string; text: string }> = []
  readonly originPrompts: Array<{ sessionID: string; text: string }> = []
  readonly interrupted: string[] = []
  /** Every interrupt, archive, and remove call in order, for ordering assertions. */
  readonly callOrder: string[] = []
  /** Throw on the next interrupt with this message. */
  interruptError: string | null = null
  /** Return a reply to write it; return null to withhold (a lost child). */
  reply: (context: ReplyContext) => FakeReply | null = () => ({ status: "ok", summary: "ok" })
  /**
   * Where the fake child writes its reply. Defaults to the canonical mailbox
   * path, so a test can write to a deliberately misnamed file instead.
   */
  replyPath: (context: ReplyContext) => string = (context) => context.mailboxPath
  /**
   * The measured usage for a session, or null when the fake cannot read it.
   * Defaults to null so every pre-existing test keeps the self-report fallback.
   */
  usageOf: (sessionID: string) => number | null = () => null
  /**
   * The direct child sessions of a session, so a test can model a nested
   * subagent tree beside its per-session `usageOf`. Defaults to none.
   */
  childrenOf: (sessionID: string) => string[] = () => []
  /** Runs as `interrupt` is called, so a test can write the interrupted mailbox. */
  onInterrupt: ((sessionID: string) => void) | null = null
  /** Throw on the next create with this message. */
  failCreate: string | null = null
  /** Throw on the next prompt with this message. */
  failPrompt: string | null = null
  private count = 0

  async create(input: { agent: string; directory: string }): Promise<string> {
    if (this.failCreate !== null) {
      const message = this.failCreate
      this.failCreate = null
      throw new Error(message)
    }
    this.count += 1
    const sessionID = `child-${this.count}`
    this.dispatches.push({
      sessionID,
      text: "",
      agent: input.agent,
      directory: input.directory,
      stepId: "",
      mailboxPath: "",
    })
    return sessionID
  }

  async prompt(input: { sessionID: string; text: string }): Promise<void> {
    if (this.failPrompt !== null) {
      const message = this.failPrompt
      this.failPrompt = null
      throw new Error(message)
    }
    this.prompts.push({ sessionID: input.sessionID, text: input.text })
    const record = this.dispatches.find((dispatch) => dispatch.sessionID === input.sessionID)
    if (!record) {
      this.originPrompts.push({ sessionID: input.sessionID, text: input.text })
      return
    }
    const stepId = (/Step id: (\S+)/.exec(input.text)?.[1] ?? "").replace(/\.$/, "")
    const mailboxPath = /write the file (\S+)/.exec(input.text)?.[1] ?? ""
    const index = this.dispatches.indexOf(record)
    // The dispatch prompt fills the record; a later nudge for the same session
    // leaves the recorded dispatch text in place so a test can inspect both.
    if (record.text === "") {
      this.dispatches[index] = {
        ...record,
        text: input.text,
        stepId,
        mailboxPath,
      }
    }
    const context: ReplyContext = {
      sessionID: input.sessionID,
      text: input.text,
      agent: record.agent,
      directory: record.directory,
      stepId,
      mailboxPath,
      index,
    }
    const reply = this.reply(context)
    if (reply === null) return
    writeJsonAtomic(this.replyPath(context), {
      step: stepId,
      session: input.sessionID,
      status: reply.status,
      summary: reply.summary,
      ...(reply.findings !== undefined ? { findings: reply.findings } : {}),
      artifacts: [],
      ...(reply.question ? { question: reply.question } : {}),
      ...(reply.selected !== undefined ? { selected: reply.selected } : {}),
      ...(reply.tokens !== undefined ? { tokens: reply.tokens } : {}),
    })
  }

  async interrupt(input: { sessionID: string }): Promise<void> {
    this.callOrder.push(`interrupt:${input.sessionID}`)
    if (this.interruptError !== null) {
      const message = this.interruptError
      this.interruptError = null
      throw new Error(message)
    }
    this.interrupted.push(input.sessionID)
    this.onInterrupt?.(input.sessionID)
  }

  /** Every archive call the runtime made, in order. */
  readonly archived: Array<{ sessionID: string; archived: boolean }> = []
  /** Every remove call the runtime made when archiving failed or was absent. */
  readonly removed: string[] = []
  /** Throw on every `archiveSession` call while set, so the removal fallback runs. */
  archiveFails = false

  async archiveSession(input: { sessionID: string; archived: boolean }): Promise<void> {
    this.callOrder.push(`archive:${input.sessionID}`)
    if (this.archiveFails) throw new Error("archive rejected")
    this.archived.push({ sessionID: input.sessionID, archived: input.archived })
  }

  async removeSession(input: { sessionID: string }): Promise<void> {
    this.callOrder.push(`remove:${input.sessionID}`)
    this.removed.push(input.sessionID)
  }

  async usage(input: { sessionID: string }): Promise<{ tokens: number } | null> {
    const tokens = this.usageOf(input.sessionID)
    return tokens === null ? null : { tokens }
  }

  async descendants(input: { sessionID: string }): Promise<Array<{ id: string }>> {
    return this.childrenOf(input.sessionID).map((id) => ({ id }))
  }

  /**
   * The child's liveness, or null when the fake cannot read it. Defaults to
   * null so every pre-existing test keeps waiting for the step bound.
   */
  stateOf: (sessionID: string) => ChildState | null = () => null

  async state(input: { sessionID: string }): Promise<ChildState | null> {
    return this.stateOf(input.sessionID)
  }

  /**
   * Whether the fake child is waiting on a host question prompt. The
   * deterministic tests set it to drive the bound's paused-excluded clock.
   */
  pendingQuestion = false

  async questionPending(_input: { sessionID: string }): Promise<boolean> {
    return this.pendingQuestion
  }

  last(): FakeDispatch | undefined {
    return this.dispatches[this.dispatches.length - 1]
  }
}

/**
 * Build a temporary git repository with optional task files. The initial commit
 * is empty, so `git worktree add` has a HEAD; the task files land as uncommitted
 * work that a run's seed commit picks up.
 */
export function tempRepo(tasks: Record<string, string> = {}): string {
  const repo = mkdtempSync(join(tmpdir(), "macro-loop-test-"))
  mkdirSync(join(repo, "tasks"), { recursive: true })
  execFileSync("git", ["init", "-q"], { cwd: repo })
  execFileSync("git", ["config", "user.email", "test@example.test"], { cwd: repo })
  execFileSync("git", ["config", "user.name", "Test"], { cwd: repo })
  execFileSync("git", ["commit", "--allow-empty", "-qm", "init"], { cwd: repo })
  for (const [name, body] of Object.entries(tasks)) {
    writeFileSync(join(repo, "tasks", name), body)
  }
  return repo
}

/** Write a spec file into the repo and return its path. */
export function writeSpec(repo: string, source: string, name = "run.macro"): string {
  const path = join(repo, name)
  writeFileSync(path, source)
  return path
}

/** Build runtime deps over a fake clock and child. */
export function makeDeps(clock: FakeClock, child: FakeChild): RuntimeDeps {
  return {
    clock,
    spawner: child,
    runRoot: (repo) => runRootOf(repo),
    registry: createRegistry(TEST_REGISTRY_DIR),
  }
}

/** Build a service whose run/resume ticks go through a per-run gate. */
export function makeService(deps: RuntimeDeps, repo: string): MacroService {
  const { tickOne } = createTicker(() => [], deps)
  return createService(deps, repo, tickOne)
}
