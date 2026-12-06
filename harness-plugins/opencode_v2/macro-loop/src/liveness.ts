/**
 * Live-descendant detection for a dispatched macro child.
 *
 * A child session can finish its own turn while a subagent it spawned is still
 * running. The host reports that work through the `experimental.idle` hook, but
 * the hook is not guaranteed to reach a child created in another worktree, so
 * the session tree is the fallback: a descendant with no idle time, or a busy
 * time newer than its idle time, is still working.
 */

/** The subset of a session record this check reads. */
export interface SessionSummary {
  readonly id: string
  readonly parentID?: string | null
  readonly outcome?: "succeeded" | "failed" | "interrupted" | null
  readonly time: {
    readonly busy?: number | null
    readonly idle?: number | null
  }
}

/** Lists the direct children of one session. */
export interface SessionLister {
  list(input: { parentID: string }): Promise<ReadonlyArray<SessionSummary>>
}

/**
 * Whether a session record describes work still running. A session that never
 * reported a time and carries no outcome is treated as running, because it was
 * created but has not settled; a session whose busy time is newer than its idle
 * time is mid-turn.
 */
export function isRunningSession(info: SessionSummary): boolean {
  const busy = info.time.busy ?? null
  const idle = info.time.idle ?? null
  if (busy === null && idle === null) return info.outcome === undefined || info.outcome === null
  if (idle === null) return true
  if (busy === null) return false
  return busy > idle
}

/**
 * Whether any descendant of `sessionID` is still running. Returns null when the
 * session tree cannot be read, so the caller keeps its hook-based state instead
 * of treating an unreadable tree as idle.
 */
export async function hasLiveDescendant(
  lister: SessionLister,
  sessionID: string,
): Promise<boolean | null> {
  const seen = new Set<string>([sessionID])
  const queue = [sessionID]
  while (queue.length > 0) {
    const parent = queue.shift() as string
    let children: ReadonlyArray<SessionSummary>
    try {
      children = await lister.list({ parentID: parent })
    } catch {
      return null
    }
    for (const child of children) {
      if (seen.has(child.id)) continue
      seen.add(child.id)
      if (isRunningSession(child)) return true
      // A tree larger than any real subagent fan-out is unknown, not idle.
      if (seen.size >= 500) return null
      queue.push(child.id)
    }
  }
  return false
}
