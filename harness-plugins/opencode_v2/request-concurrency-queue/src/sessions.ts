import type { SessionDetail, StatusSnapshot } from "./rpc.js"
import { PANEL_TRANSITION_LIMIT } from "./status.js"

/**
 * The session fields the describer needs. `ctx.session.get` returns a superset
 * of this shape, so the runtime value passes through without a cast.
 */
export interface SessionInfoLike {
  readonly title?: string
  readonly agent?: string
  readonly parentID?: string
  readonly location?: { readonly directory?: string }
}

export interface SessionDescriberOptions {
  /** How long a resolved detail stays fresh, in milliseconds. */
  ttlMs?: number
  now?: () => number
  /** How many of the newest transitions the dialog renders; only their sessions are resolved. */
  limit?: number
  /**
   * How long one `get` may run before the round falls back to the bare session
   * ID. Kept below `status.ts`'s `DEFAULT_REFETCH_INTERVAL_MS` so a round clears
   * before the next `publish()` starts.
   */
  timeoutMs?: number
  /** Reports a failed lookup; that session falls back to its bare ID. */
  onError?: (sessionID: string, error: unknown) => void
}

/**
 * How long a session's title, agent, and directory are reused. The title is
 * generated after the first turn, so a detail fetched once and kept forever
 * would show an empty title for the rest of the run.
 */
export const DEFAULT_SESSION_DETAIL_TTL_MS = 30_000

/**
 * How long one session lookup may run before the round renders the bare ID.
 * Below `status.ts`'s `DEFAULT_REFETCH_INTERVAL_MS` (5000 ms), so a round
 * clears within one refetch interval: a lookup that exceeds this bound is
 * abandoned, its result is discarded, and the next round starts a fresh `get`.
 */
export const DEFAULT_SESSION_LOOKUP_TIMEOUT_MS = 2000

/**
 * Attaches display metadata to the sessions the dialog renders: the ones in the
 * newest `PANEL_TRANSITION_LIMIT` transitions, which is where the dialog shows a
 * session's name. Older retained transitions and the provider's slot holders
 * never reach a rendered detail, so their lookups are skipped.
 *
 * The snapshot comes from the process-wide store, which knows only session IDs;
 * the runtime is the only place a title or a project directory can be read. A
 * session that cannot be read is still listed by its ID, so a failing lookup
 * never hides a request.
 *
 * Overlapping rounds share the one in-flight `get` while it runs, and every
 * lookup is bounded by `timeoutMs`: a lookup that exceeds the bound is
 * abandoned, it renders the bare ID for that round, its result is discarded,
 * and the next round starts a fresh `get`.
 */
export function createSessionDescriber(
  get: (sessionID: string) => Promise<SessionInfoLike>,
  options: SessionDescriberOptions = {},
): (snapshot: StatusSnapshot) => Promise<StatusSnapshot> {
  const ttl = options.ttlMs ?? DEFAULT_SESSION_DETAIL_TTL_MS
  const now = options.now ?? Date.now
  const limit = options.limit ?? PANEL_TRANSITION_LIMIT
  const timeout = options.timeoutMs ?? DEFAULT_SESSION_LOOKUP_TIMEOUT_MS
  const cache = new Map<string, { detail: SessionDetail; fetchedAt: number }>()
  /** One in-flight lookup per session ID, so overlapping rounds share one `get`. */
  const inflight = new Map<string, Promise<SessionDetail>>()

  const startLookup = (sessionID: string): Promise<SessionDetail> => {
    let settled = false
    const pending = new Promise<SessionDetail>((resolve) => {
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        // The round renders the bare ID and nothing is cached, so the next
        // round starts a fresh `get` rather than reusing a hung lookup.
        resolve({ sessionID })
      }, timeout)
      // A lookup still running when nothing else needs it must not hold the
      // process open on its own.
      const unref = (timer as unknown as { unref?: () => void }).unref
      if (unref) unref.call(timer)
      void Promise.resolve()
        .then(() => get(sessionID))
        .then((info) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          const detail: SessionDetail = {
            sessionID,
            ...(info.title ? { title: info.title } : {}),
            ...(info.agent ? { agent: info.agent } : {}),
            ...(info.parentID ? { parentID: info.parentID } : {}),
            ...(info.location?.directory ? { directory: info.location.directory } : {}),
          }
          cache.set(sessionID, { detail, fetchedAt: now() })
          resolve(detail)
        })
        .catch((error: unknown) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          options.onError?.(sessionID, error)
          resolve({ sessionID })
        })
    })
    inflight.set(sessionID, pending)
    // A resolution, rejection, and timeout all settle the shared promise, so
    // the entry clears on every path and the next round can start fresh.
    void pending.then(() => {
      if (inflight.get(sessionID) === pending) inflight.delete(sessionID)
    })
    return pending
  }

  return async (snapshot) => {
    // A non-positive window renders no rows, so the snapshot passes through
    // unchanged without a lookup, as the empty-window case does.
    if (limit <= 0) return snapshot

    const ids = [
      ...new Set(snapshot.transitions.slice(-limit).map((transition) => transition.sessionID)),
    ]
    if (ids.length === 0) {
      cache.clear()
      return snapshot
    }

    const at = now()
    const details = await Promise.all(
      ids.map(async (sessionID) => {
        const cached = cache.get(sessionID)
        if (cached && at - cached.fetchedAt < ttl) return cached.detail
        return inflight.get(sessionID) ?? startLookup(sessionID)
      }),
    )

    // Drop the details of sessions that have left the rendered window, once
    // their entry is older than the refresh window. A short grace keeps a
    // session's title stable across a release-and-acquire in the same turn.
    const live = new Set(ids)
    for (const [sessionID, cached] of cache) {
      if (!live.has(sessionID) && at - cached.fetchedAt > ttl) cache.delete(sessionID)
    }

    return { ...snapshot, sessionDetails: details }
  }
}
