import { estimateMessage } from "./estimator.js"
import { messageRole } from "./messages.js"

export interface KeepBoundaryOptions {
  readonly keepSize: number
  readonly minTailTurns: number
  readonly estimate?: (message: unknown) => number
  readonly onWarning?: (message: string) => void
}

export interface KeepBoundary {
  /** Index in the input list where the kept suffix starts. */
  readonly startIndex: number
  /** The kept suffix: full turns whose first message is a user message. */
  readonly kept: ReadonlyArray<unknown>
  /** Estimated token size of the kept suffix. */
  readonly tokens: number
  /** Number of full turns kept. */
  readonly turns: number
  /** A warning when the last turn alone exceeded `keepSize`. */
  readonly warning?: string
}

/**
 * Walks backward from the last message in full user-started turns, keeping the
 * largest full-turn suffix at most `keepSize` tokens. Snapping to a user
 * message boundary keeps tool calls with their results. It widens to
 * `minTailTurns` turns when the size cut would leave fewer, and keeps an
 * oversized last turn whole with a warning because the alternative is an
 * invalid request.
 */
export function computeKeepBoundary(
  messages: ReadonlyArray<unknown>,
  options: KeepBoundaryOptions,
): KeepBoundary {
  const estimate = options.estimate ?? estimateMessage
  if (messages.length === 0) {
    return { startIndex: 0, kept: [], tokens: 0, turns: 0 }
  }

  const sizes = messages.map((message) => estimate(message))
  const turnStarts: number[] = []
  for (let index = 0; index < messages.length; index += 1) {
    if (messageRole(messages[index]) === "user") turnStarts.push(index)
  }
  if (turnStarts.length === 0) turnStarts.push(0)

  const turns = turnStarts.map((start, index) => {
    const end = index + 1 < turnStarts.length ? turnStarts[index + 1] : messages.length
    let tokens = 0
    for (let cursor = start; cursor < end; cursor += 1) tokens += sizes[cursor]
    return { start, end, tokens }
  })

  const lastTurn = turns.length - 1
  let startTurn = lastTurn
  let tokens = turns[lastTurn].tokens
  let warning: string | undefined

  if (tokens > options.keepSize) {
    warning = `last turn alone is estimated at ${tokens} tokens, above keepSize ${options.keepSize}; keeping it whole`
    options.onWarning?.(warning)
  } else {
    while (startTurn > 0 && tokens + turns[startTurn - 1].tokens <= options.keepSize) {
      startTurn -= 1
      tokens += turns[startTurn].tokens
    }
    const keptTurns = turns.length - startTurn
    const targetTurns = Math.max(1, options.minTailTurns)
    if (keptTurns < targetTurns && startTurn > 0) {
      startTurn = Math.max(0, turns.length - targetTurns)
      tokens = 0
      for (let index = startTurn; index < turns.length; index += 1) {
        tokens += turns[index].tokens
      }
    }
  }

  const startIndex = turns[startTurn].start
  return {
    startIndex,
    kept: messages.slice(startIndex),
    tokens,
    turns: turns.length - startTurn,
    warning,
  }
}
