import { execFileSync } from "node:child_process"
import os from "node:os"
import { DEFAULT_SESSION_LOOKUP_TIMEOUT_MS } from "./sessions.js"

/** The host measurements the capacity decision reads. */
export interface HostMetrics {
  readonly cores: number
  /** One-minute load average, which includes every process on the machine. */
  readonly load1: number
  /** Free plus inactive memory in GiB. */
  readonly freeMemoryGB: number
}

export interface SubagentGateOptions {
  /** Hard ceiling: the most live child-session permits allowed at once. */
  readonly max: number
  /** Reduce the ceiling from host load. When false, `max` always applies. */
  readonly hostAware?: boolean
  /** Host probe override for tests. */
  readonly probe?: () => HostMetrics
  /** How often the reconciler reads the session tree, in milliseconds. */
  readonly reconcileIntervalMs?: number
  /** How long one runtime session read may run before it is abandoned. */
  readonly lookupTimeoutMs?: number
}

/** One child session's permission to run. */
export interface SubagentPermit {
  /** Binds the permit to the child session that will hold it until idle. */
  bind(sessionID: string): void
  /** Frees the permit, whether or not it was bound. Idempotent. */
  release(): void
}

/** The gate's state as the status panel renders it. */
export interface SubagentStatus {
  /** Child sessions currently holding a permit. */
  readonly live: number
  /** Live child sessions that are calling the model right now. */
  readonly active?: number
  /** Live permits, the unit the ceiling bounds. */
  readonly permits: number
  /** The child sessions holding a permit, for auditing the count against the tree. */
  readonly liveSessionIDs: readonly string[]
  /** Launches waiting for a permit. */
  readonly queued: number
  /** The configured ceiling. */
  readonly max: number
  /** The ceiling the host currently allows, at most `max` permits. */
  readonly capacity: number
}

/** The subset of a runtime session record the reconciler reads. */
export interface LivenessSessionRecord {
  readonly id?: string
  readonly parentID?: string | null
  readonly outcome?: "succeeded" | "failed" | "interrupted" | null
  readonly time?: {
    readonly busy?: number | null
    readonly idle?: number | null
    readonly archived?: number | null
  } | null
  readonly location?: { readonly directory?: string } | null
}

/** One page of a parent's child listing. */
export interface LivenessListPage {
  readonly data: readonly LivenessSessionRecord[]
  readonly cursor?: { readonly next?: string | null } | null
}

/** The two runtime reads the reconciler uses to learn the session tree. */
export interface LivenessProbe {
  list(input: { parentID: string; directory?: string; cursor?: string }): Promise<LivenessListPage>
  get(input: { sessionID: string }): Promise<LivenessSessionRecord | null | undefined>
}

interface Waiter {
  resolve(permit: SubagentPermit): void
  reject(error: Error): void
  readonly sessionID: string
  signal?: AbortSignal
  onAbort?: () => void
}

/** One acquired permit, tracked until it is bound to a child or released. */
interface PermitRecord {
  readonly parentID: string
  readonly launchedAt: number
  readonly generation: number
  state: "pending" | "bound" | "inert" | "released"
  child?: string
  permit?: SubagentPermit
  /** Whether a reconciliation round has already seen this launch. */
  seenInRound?: boolean
}

/**
 * The capacity the host allows for live permits.
 *
 * CPU load is the primary signal: a machine already running at its core count
 * has no room for another agent, however idle the model provider is. Memory is
 * a floor only when the machine is critically short, so a healthy Mac with a
 * large inactive cache is not mistaken for a full one.
 */
export function hostCapacity(max: number, metrics: HostMetrics): number {
  const byCpu = Math.floor(metrics.cores - metrics.load1)
  const byMemory = metrics.freeMemoryGB < 1 ? 1 : max
  return Math.max(1, Math.min(max, byCpu, byMemory))
}

let cachedMetrics: { at: number; value: HostMetrics } | undefined

/** Reads the host once, caching briefly so a launch burst cannot spam `vm_stat`. */
export function readHostMetrics(now = Date.now()): HostMetrics {
  if (cachedMetrics && now - cachedMetrics.at < 2_000) return cachedMetrics.value
  const value: HostMetrics = {
    cores: os.availableParallelism?.() ?? os.cpus().length,
    load1: os.loadavg()[0] ?? 0,
    freeMemoryGB: readFreeMemoryGB(),
  }
  cachedMetrics = { at: now, value }
  return value
}

/** The page size `vm_stat` prints in its header, e.g. `page size of 16384 bytes`. */
const PAGE_SIZE_IN_HEADER = /page size of (\d+) bytes/

/** A whole line counting free or inactive pages, e.g. `Pages free:  74469.`. */
const FREE_OR_INACTIVE_PAGE_LINE = /^Pages (free|inactive):/

/**
 * Free plus inactive memory from a `vm_stat` capture.
 *
 * The page size comes from the capture's own header, because Apple Silicon
 * reports 16384-byte pages and assuming 4096 would undercount fourfold. A
 * capture without a parseable header falls back to the injected page size.
 */
export function freeMemoryGBFromVmStat(vmStatOutput: string, fallbackPageSize: number): number {
  const header = vmStatOutput.match(PAGE_SIZE_IN_HEADER)
  const pageSize = header ? Number(header[1]) : fallbackPageSize
  let pages = 0
  for (const line of vmStatOutput.split("\n")) {
    if (!FREE_OR_INACTIVE_PAGE_LINE.test(line)) continue
    const match = line.match(/(\d+)\.?\s*$/)
    if (match) pages += Number(match[1])
  }
  return (pages * pageSize) / 1024 ** 3
}

/** Runs one host command and returns its standard output. */
export type CommandRunner = (file: string, args: string[]) => string

/** Test seams for `readFreeMemoryGB`; production uses the process defaults. */
export interface FreeMemoryProbeOptions {
  /** Replaces `execFileSync` for both the `vm_stat` and `sysctl` reads. */
  readonly run?: CommandRunner
  /** Replaces `process.platform`. */
  readonly platform?: NodeJS.Platform
}

const defaultCommandRunner: CommandRunner = (file, args) =>
  execFileSync(file, args, { encoding: "utf8" })

/**
 * Free plus inactive memory. Node's `os.freemem()` reports only truly free
 * pages on macOS and reads near zero on a healthy machine, so Darwin reads
 * `vm_stat` instead.
 */
export function readFreeMemoryGB(options: FreeMemoryProbeOptions = {}): number {
  const platform = options.platform ?? process.platform
  if (platform === "darwin") {
    const run = options.run ?? defaultCommandRunner
    try {
      const vmStat = run("vm_stat", [])
      const header = vmStat.match(PAGE_SIZE_IN_HEADER)
      // The header is the canonical page-size statement. Ask sysctl only when
      // it is absent or unparseable, and fall back to 4 KiB when both fail.
      let pageSize = header ? Number(header[1]) : undefined
      if (pageSize === undefined) {
        try {
          const fromSysctl = Number.parseInt(run("sysctl", ["-n", "hw.pagesize"]).trim(), 10)
          if (Number.isFinite(fromSysctl) && fromSysctl > 0) pageSize = fromSysctl
        } catch {
          // Neither source answered; the last resort below applies.
        }
      }
      // A capture that measures no free or inactive pages measures nothing, so
      // fall through to the portable value rather than report 0 GiB and pin the
      // capacity ceiling to one. Testing the measured value rather than the
      // presence of a page line covers a line whose count does not parse.
      const measuredGB = freeMemoryGBFromVmStat(vmStat, pageSize ?? 4096)
      if (measuredGB > 0) return measuredGB
    } catch {
      // Fall through to the portable value.
    }
  }
  return os.freemem() / 1024 ** 3
}

/**
 * A FIFO gate for live child sessions.
 *
 * A subagent tool call returns as soon as the child is launched, so a permit
 * held around the call alone would not bound concurrency. The permit is bound
 * to the child's session ID and released when that session goes idle.
 */
export class SubagentGate {
  private max: number
  private hostAwareOn: boolean
  private readonly probe: () => HostMetrics
  /**
   * Bound child sessions. One permit per live child: a second launch that binds
   * an already-bound session reuses the held permit and leaves its own inert,
   * so the set holds at most one key per child session.
   */
  private readonly live = new Set<string>()
  /** The launching session ID recorded for each bound child. */
  private readonly boundParent = new Map<string, string>()
  /** When each bound key was bound, so a just-launched child keeps its permit. */
  private readonly boundAt = new Map<string, number>()
  private readonly waiters: Waiter[] = []
  private draining = false
  /** Invalidates permits handed out before a `cancelAll`. */
  private generation = 0
  /**
   * Children that reported idle before their launch bound a permit. A fast or
   * instantly failing child can end first, and without this its permit would
   * never be released.
   */
  private readonly endedEarly = new Set<string>()
  /** Permits acquired by a launch that has not bound a child yet. */
  private readonly pendingLaunches = new Set<PermitRecord>()
  /** Re-runs admission while waiters exist, so a host that frees capacity admits them. */
  private recheckTimer?: ReturnType<typeof setTimeout>
  /** The liveness probe the reconciler reads; set by the plugin instance that owns the store. */
  private livenessProbe?: LivenessProbe
  /** Directory learned from each recorded parent's own record, cached per parent. */
  private readonly parentDirectories = new Map<string, string | null>()
  /** How often the reconciler runs and how old a key or launch must be before dropping. */
  private reconcileIntervalMs: number
  private readonly lookupTimeoutMs: number
  private reconcileTimer?: ReturnType<typeof setTimeout>
  private reconciling = false

  constructor(options: SubagentGateOptions) {
    if (!Number.isInteger(options.max) || options.max < 1) {
      throw new Error(`subagents.max must be a positive integer, got ${String(options.max)}`)
    }
    this.max = options.max
    this.hostAwareOn = options.hostAware ?? false
    this.probe = options.probe ?? (() => readHostMetrics())
    this.reconcileIntervalMs = options.reconcileIntervalMs ?? DEFAULT_RECONCILE_INTERVAL_MS
    this.lookupTimeoutMs = options.lookupTimeoutMs ?? DEFAULT_SESSION_LOOKUP_TIMEOUT_MS
  }

  /** Stops admitting while a disposing instance frees its permits. */
  beginDrain(): void {
    this.draining = true
  }

  /** Resumes admission after a reload adopted this gate. */
  endDrain(): void {
    if (!this.draining) return
    this.draining = false
    this.serve()
  }

  /** Permits held by live child sessions, including launches not yet bound. */
  get liveCount(): number {
    return this.live.size + this.pendingLaunches.size
  }

  get queuedCount(): number {
    return this.waiters.length
  }

  /**
   * Whether a capacity recheck is armed. Not part of `SubagentStatus`, so the
   * published RPC schema stays unchanged.
   */
  get recheckArmed(): boolean {
    return this.recheckTimer !== undefined
  }

  /** Whether the reconciliation timer is armed. A test seam, not published RPC. */
  get reconcileArmed(): boolean {
    return this.reconcileTimer !== undefined
  }

  /** The child sessions holding a permit, excluding launches not yet bound. */
  liveSessionIDs(): ReadonlySet<string> {
    return new Set(this.live)
  }

  /**
   * How many early-idle entries the gate holds. A test seam, not part of
   * `SubagentStatus`, so the published RPC schema stays unchanged.
   */
  get endedEarlyCount(): number {
    return this.endedEarly.size
  }

  /** Feeds the runtime liveness probe the reconciler reads. */
  setLivenessProbe(probe: LivenessProbe | undefined): void {
    this.livenessProbe = probe
    this.parentDirectories.clear()
    this.armReconcile()
  }

  /** Changes the reconcile interval. A test seam, not published config. */
  setReconcileIntervalMs(intervalMs: number): void {
    if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
      throw new Error(`reconcileIntervalMs must be a positive number, got ${String(intervalMs)}`)
    }
    this.reconcileIntervalMs = intervalMs
    this.clearReconcile()
    this.armReconcile()
  }

  /** Changes the hard ceiling; raising it serves waiting launches at once. */
  setMax(max: number): void {
    if (!Number.isInteger(max) || max < 1) {
      throw new Error(`subagents.max must be a positive integer, got ${String(max)}`)
    }
    if (max === this.max) return
    this.max = max
    this.serve()
  }

  /** Whether host load may lower the ceiling below `max`. */
  get hostAware(): boolean {
    return this.hostAwareOn
  }

  /**
   * Changes whether host load lowers the ceiling. Turning it off raises the
   * effective ceiling at once, so a launch held by the host probe is served.
   */
  setHostAware(hostAware: boolean): void {
    if (hostAware === this.hostAwareOn) return
    this.hostAwareOn = hostAware
    this.serve()
  }

  /** The ceiling the host currently allows. */
  capacity(): number {
    return this.hostAwareOn ? hostCapacity(this.max, this.probe()) : this.max
  }

  status(): SubagentStatus {
    return {
      live: this.live.size,
      permits: this.liveCount,
      liveSessionIDs: [...this.live],
      queued: this.waiters.length,
      max: this.max,
      capacity: this.capacity(),
    }
  }

  acquire(sessionID: string, signal?: AbortSignal): Promise<SubagentPermit> {
    if (signal?.aborted) return Promise.reject(cancelledError())

    // A launch behind a waiter joins the queue instead of overtaking it, and a
    // launch during a drain is held even when capacity looks free.
    if (this.waiters.length === 0 && !this.draining && this.liveCount < this.capacity()) {
      return Promise.resolve(this.createPermit(sessionID))
    }

    return new Promise<SubagentPermit>((resolve, reject) => {
      const waiter: Waiter = { resolve, reject, sessionID, signal }
      if (signal) {
        waiter.onAbort = () => {
          const index = this.waiters.indexOf(waiter)
          if (index !== -1) this.waiters.splice(index, 1)
          // The last waiter's abort leaves nothing to recheck.
          if (this.waiters.length === 0) this.clearRecheck()
          reject(cancelledError())
        }
        signal.addEventListener("abort", waiter.onAbort, { once: true })
      }
      this.waiters.push(waiter)
      // Admission still happens on the queue path, so a launch that fits is
      // served at once rather than waiting for a release.
      this.serve()
    })
  }

  /** Releases every permit bound to `sessionID`, if any, and serves the queue. */
  releaseSession(sessionID: string): void {
    if (this.dropKey(sessionID)) {
      this.serve()
      this.armReconcile()
      return
    }
    // No permit is bound yet. If a launch is outstanding, the child may have
    // ended before `bind` ran, so remember it for that bind.
    if (this.pendingLaunches.size > 0) {
      this.endedEarly.add(sessionID)
      if (this.endedEarly.size > 256) {
        const oldest = this.endedEarly.values().next()
        if (!oldest.done) this.endedEarly.delete(oldest.value)
      }
    }
  }

  /** Rejects every waiter and frees every permit. */
  cancelAll(reason = "the fan-out gate was unloaded"): void {
    this.generation += 1
    this.endedEarly.clear()
    this.clearRecheck()
    this.clearReconcile()
    for (const waiter of this.waiters.splice(0)) {
      if (waiter.signal && waiter.onAbort) {
        waiter.signal.removeEventListener("abort", waiter.onAbort)
      }
      waiter.reject(cancelledError(reason))
    }
    this.live.clear()
    this.boundParent.clear()
    this.boundAt.clear()
    this.parentDirectories.clear()
    this.pendingLaunches.clear()
    // A teardown is `beginDrain()` then `cancelAll()` with no `endDrain`, so
    // the drain must end here or a post-cancel launch would queue forever.
    this.draining = false
  }

  private createPermit(parentID: string): SubagentPermit {
    const record: PermitRecord = {
      parentID,
      launchedAt: Date.now(),
      generation: this.generation,
      state: "pending",
    }
    const permit: SubagentPermit = {
      bind: (sessionID: string) => this.bindPending(record, sessionID),
      release: () => this.releaseRecord(record),
    }
    record.permit = permit
    this.pendingLaunches.add(record)
    this.armReconcile()
    return permit
  }

  private bindPending(record: PermitRecord, sessionID: string): void {
    if (record.state !== "pending" || record.generation !== this.generation) return
    this.pendingLaunches.delete(record)
    // Consume this bind's own entry first: it belongs to this launch, so the
    // drain clear below must not be the only thing that removes it.
    const ended = this.endedEarly.delete(sessionID)
    // No launch is pending any more, so a remaining entry belongs to no bind
    // and must not free a later child that reuses its ID.
    if (this.pendingLaunches.size === 0) this.endedEarly.clear()
    // The child already went idle before this launch could bind: do not
    // hold a slot for a session that is finished.
    if (ended) {
      record.state = "released"
      this.serve()
      this.armReconcile()
      return
    }
    if (this.live.has(sessionID)) {
      // One permit per live child session: this launch reuses the held permit
      // and leaves its own inert, so its later release cannot free the key.
      record.state = "inert"
      this.serve()
      this.armReconcile()
      return
    }
    record.state = "bound"
    record.child = sessionID
    this.live.add(sessionID)
    this.boundParent.set(sessionID, record.parentID)
    this.boundAt.set(sessionID, Date.now())
    this.armReconcile()
  }

  private releaseRecord(record: PermitRecord): void {
    if (record.state === "released" || record.state === "inert") return
    // A permit from before a `cancelAll` no longer counts toward the gate.
    if (record.generation !== this.generation) {
      record.state = "released"
      return
    }
    if (record.state === "pending") {
      this.pendingLaunches.delete(record)
      // No launch waits any more, so an early idle event no longer has a bind
      // to free; the bookkeeping belonged to the launch this permit held.
      if (this.pendingLaunches.size === 0) this.endedEarly.clear()
      record.state = "released"
      this.serve()
      this.armReconcile()
      return
    }
    const child = record.child
    record.state = "released"
    record.child = undefined
    if (child) this.dropKey(child)
    this.serve()
    this.armReconcile()
  }

  /** Drops the key for `sessionID`; returns whether one was held. */
  private dropKey(sessionID: string): boolean {
    if (!this.live.delete(sessionID)) return false
    this.boundParent.delete(sessionID)
    this.boundAt.delete(sessionID)
    return true
  }

  private serve(): void {
    if (this.draining) return
    while (this.waiters.length > 0 && this.liveCount < this.capacity()) {
      const next = this.waiters.shift()
      if (!next) return
      if (next.signal && next.onAbort) {
        next.signal.removeEventListener("abort", next.onAbort)
      }
      next.resolve(this.createPermit(next.sessionID))
    }
    this.armRecheck()
  }

  /**
   * Re-checks capacity on a timer while waiters exist, so a host that frees a
   * slot admits them without another permit being released. The scheduler's
   * `armTimer` bounds the same idle time for its gates.
   */
  private armRecheck(): void {
    if (!this.hostAware || this.waiters.length === 0) {
      this.clearRecheck()
      return
    }
    // Already armed; the callback re-arms itself after each probe.
    if (this.recheckTimer) return
    const timer = setTimeout(() => {
      this.recheckTimer = undefined
      if (this.waiters.length === 0) return
      this.serve()
    }, RECHECK_MS)
    timer.unref?.()
    this.recheckTimer = timer
  }

  private clearRecheck(): void {
    if (!this.recheckTimer) return
    clearTimeout(this.recheckTimer)
    this.recheckTimer = undefined
  }

  /**
   * Arms one reconciliation timer while a key is bound or a launch is pending,
   * so a stale key clears inside an interval. The timer is unref'd so an armed
   * interval never holds the process open, and it re-arms only after the round
   * settles, so a read abandoned past the lookup timeout still lets the next
   * interval arm.
   */
  private armReconcile(): void {
    const active = this.live.size > 0 || this.pendingLaunches.size > 0
    if (!active) {
      this.clearReconcile()
      return
    }
    if (!this.livenessProbe || this.reconciling || this.reconcileTimer) return
    const timer = setTimeout(() => {
      this.reconcileTimer = undefined
      void this.runReconcile()
    }, this.reconcileIntervalMs)
    timer.unref?.()
    this.reconcileTimer = timer
  }

  private clearReconcile(): void {
    if (!this.reconcileTimer) return
    clearTimeout(this.reconcileTimer)
    this.reconcileTimer = undefined
  }

  private async runReconcile(): Promise<void> {
    if (this.reconciling) return
    const probe = this.livenessProbe
    if (!probe) {
      this.armReconcile()
      return
    }
    this.reconciling = true
    try {
      await this.reconcileRound(probe)
    } catch {
      // An unreadable tree is unknown, not idle; the next interval still arms.
    } finally {
      this.reconciling = false
      this.armReconcile()
    }
  }

  private async reconcileRound(probe: LivenessProbe): Promise<void> {
    const parents = new Set<string>()
    for (const parentID of this.boundParent.values()) parents.add(parentID)
    for (const record of this.pendingLaunches) {
      if (record.state === "pending" && record.generation === this.generation) {
        parents.add(record.parentID)
      }
    }
    // No listing can scope a launch whose parent ID is unknown.
    parents.delete("unknown")

    for (const parentID of parents) {
      const now = Date.now()
      const directory = await this.parentDirectory(probe, parentID)
      const pending = [...this.pendingLaunches]
        .filter(
          (record) =>
            record.state === "pending" &&
            record.generation === this.generation &&
            record.parentID === parentID,
        )
        .sort((left, right) => left.launchedAt - right.launchedAt)
      const boundKeys = [...this.live].filter((key) => this.boundParent.get(key) === parentID)

      if (typeof directory === "string") {
        const listing = await this.readParentListing(probe, parentID, directory)
        if (listing) {
          for (const key of boundKeys) {
            if (!this.live.has(key)) continue
            if (now - (this.boundAt.get(key) ?? 0) < this.reconcileIntervalMs) continue
            const record = listing.get(key)
            if (!record || isArchivedRecord(record) || !isRunningRecord(record)) {
              if (this.dropKey(key)) this.serve()
            }
          }
          const runningUnbound = [...listing.values()]
            .filter(
              (record): record is LivenessSessionRecord & { id: string } =>
                typeof record.id === "string" &&
                !isArchivedRecord(record) &&
                isRunningRecord(record) &&
                !this.live.has(record.id),
            )
            .map((record) => record.id)
          this.reconcilePending(pending, runningUnbound, now)
          continue
        }
      }

      // An unreadable or unscoped parent listing drops nothing on absence; a
      // per-key read still drops a key the runtime positively reports stopped.
      for (const key of boundKeys) {
        if (!this.live.has(key)) continue
        if (now - (this.boundAt.get(key) ?? 0) < this.reconcileIntervalMs) continue
        try {
          const record = await withTimeout(
            Promise.resolve().then(() => probe.get({ sessionID: key })),
            this.lookupTimeoutMs,
          )
          if (!record) continue
          if (isArchivedRecord(record) || !isRunningRecord(record)) {
            if (this.dropKey(key)) this.serve()
          }
        } catch {
          // A failed read drops nothing.
        }
      }
    }
  }

  private async parentDirectory(
    probe: LivenessProbe,
    parentID: string,
  ): Promise<string | null | undefined> {
    if (this.parentDirectories.has(parentID)) return this.parentDirectories.get(parentID)
    try {
      const record = await withTimeout(
        Promise.resolve().then(() => probe.get({ sessionID: parentID })),
        this.lookupTimeoutMs,
      )
      if (!record) return undefined
      const directory =
        typeof record.location?.directory === "string" && record.location.directory.length > 0
          ? record.location.directory
          : null
      this.parentDirectories.set(parentID, directory)
      return directory
    } catch {
      return undefined
    }
  }

  private async readParentListing(
    probe: LivenessProbe,
    parentID: string,
    directory: string,
  ): Promise<Map<string, LivenessSessionRecord> | undefined> {
    const walk = async (): Promise<Map<string, LivenessSessionRecord>> => {
      const children = new Map<string, LivenessSessionRecord>()
      const deadline = Date.now() + this.lookupTimeoutMs
      let cursor: string | undefined
      let pages = 0
      while (true) {
        pages += 1
        if (pages > MAX_LIST_PAGES || Date.now() > deadline) {
          throw new Error("session listing did not finish within its bound")
        }
        const page = await probe.list({
          parentID,
          directory,
          ...(cursor !== undefined ? { cursor } : {}),
        })
        for (const child of page.data ?? []) {
          if (typeof child.id === "string") children.set(child.id, child)
        }
        const next = page.cursor?.next ?? null
        if (next === null) return children
        if (Date.now() > deadline) {
          throw new Error("session listing did not finish within its bound")
        }
        cursor = next
      }
    }
    try {
      return await withTimeout(walk(), this.lookupTimeoutMs)
    } catch {
      return undefined
    }
  }

  private reconcilePending(pending: PermitRecord[], runningUnbound: string[], now: number): void {
    if (pending.length === 0) return
    const firstSeen = pending.map((record) => record.seenInRound !== true)
    for (const record of pending) record.seenInRound = true
    // The oldest excess launches are the ones that produced no child; drop
    // them once past the grace window, oldest first, and bind the rest.
    const excess = Math.max(0, pending.length - runningUnbound.length)
    const dropCandidates = pending.slice(0, excess)
    const bindCandidates = pending.slice(excess)
    dropCandidates.forEach((record, index) => {
      if (record.state !== "pending" || !this.pendingLaunches.has(record)) return
      // A launch is never dropped on the first round that sees it, so one
      // that may still produce a child gets at least a full grace window.
      if (firstSeen[index]) return
      if (now - record.launchedAt < this.reconcileIntervalMs) return
      this.pendingLaunches.delete(record)
      if (this.pendingLaunches.size === 0) this.endedEarly.clear()
      record.state = "released"
      this.serve()
    })
    const remaining = bindCandidates.filter(
      (record) =>
        record.state === "pending" &&
        record.generation === this.generation &&
        this.pendingLaunches.has(record),
    )
    const bindCount = Math.min(remaining.length, runningUnbound.length)
    for (let index = 0; index < bindCount; index += 1) {
      this.bindPending(remaining[index], runningUnbound[index])
    }
  }
}

/** Whether a runtime session record describes work still running. */
export function isRunningRecord(record: LivenessSessionRecord): boolean {
  const busy = record.time?.busy ?? null
  const idle = record.time?.idle ?? null
  if (busy === null && idle === null) return record.outcome === undefined || record.outcome === null
  if (idle === null) return true
  if (busy === null) return false
  return busy > idle
}

function isArchivedRecord(record: LivenessSessionRecord): boolean {
  const archived = record.time?.archived
  return archived !== undefined && archived !== null
}

/** Bounds one runtime read so an abandoned lookup still lets the next interval arm. */
function withTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      reject(new Error("session lookup timed out"))
    }, timeoutMs)
    timer.unref?.()
    work.then(
      (value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}

/** A whole string that is a session ID, never a fragment of prose. */
const SESSION_ID = /^ses_[A-Za-z0-9]+$/

/** How often a queued launch re-checks the host while `hostAware` is set. */
const RECHECK_MS = 2_000

/**
 * How often the reconciler reads the session tree. Matches `status.ts`'s
 * `DEFAULT_REFETCH_INTERVAL_MS` so a stale permit clears inside one panel round.
 */
export const DEFAULT_RECONCILE_INTERVAL_MS = 5_000

/** A page-walk guard so a listing that never advances cannot spin forever. */
const MAX_LIST_PAGES = 1_000

/**
 * Finds the child session ID in a subagent tool result.
 *
 * Only a string that is entirely a session ID counts. Matching the first
 * `ses_…` anywhere in the result would pick up an ID the tool merely mentions,
 * bind the permit to the wrong child, and hold that slot until the session ends.
 *
 * An explicit `sessionID` key wins over the whole-string walk, at the top level
 * and under `metadata`, and the walk itself prefers an `id` or `sessionID` key
 * at each object level. A result may name the parent session alongside the
 * child's own ID, and insertion order can reach the parent first, so binding
 * the permit to it would hold the wrong slot until that session ends.
 */
export function extractSessionID(result: unknown): string | undefined {
  const record = result !== null && typeof result === "object"
    ? (result as Record<string, unknown>)
    : undefined
  if (record) {
    if (typeof record.sessionID === "string" && SESSION_ID.test(record.sessionID)) {
      return record.sessionID
    }
    const metadata = record.metadata
    if (metadata !== null && typeof metadata === "object") {
      const nested = (metadata as Record<string, unknown>).sessionID
      if (typeof nested === "string" && SESSION_ID.test(nested)) return nested
    }
  }
  return findSessionID(result, 0)
}

function findSessionID(value: unknown, depth: number): string | undefined {
  if (depth > 4 || value === null || value === undefined) return undefined
  if (typeof value === "string") return SESSION_ID.test(value) ? value : undefined
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findSessionID(item, depth + 1)
      if (found) return found
    }
    return undefined
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>
    // An explicit id key names the object's own session, so it wins over a
    // parent ID that an earlier-valued key happens to carry.
    for (const key of ["id", "sessionID"]) {
      const candidate = record[key]
      if (typeof candidate === "string" && SESSION_ID.test(candidate)) return candidate
    }
    for (const item of Object.values(record)) {
      const found = findSessionID(item, depth + 1)
      if (found) return found
    }
  }
  return undefined
}

function cancelledError(reason = "the session was interrupted"): Error {
  const error = new Error(`subagent launch cancelled: ${reason}`)
  error.name = "AbortError"
  return error
}
