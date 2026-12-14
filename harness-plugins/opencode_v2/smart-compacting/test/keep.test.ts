import { describe, expect, test } from "bun:test"
import { computeKeepBoundary } from "../src/keep.js"
import { estimateMessage } from "../src/estimator.js"
import { assistantMessage, assistantToolCall, toolResultMessage, userMessage } from "./helpers.js"

function sized(role: string, bytes: number, extra?: any): any {
  const message =
    role === "user"
      ? userMessage("a".repeat(bytes))
      : assistantMessage("a".repeat(bytes))
  return extra ? { ...message, ...extra } : message
}

describe("keep boundary", () => {
  test("snaps to a user boundary so a naive tail slice cannot split a turn or tool pair", () => {
    // Turn 1: 100 tokens. Turn 2: user 100 + assistant tool call 50 + tool result 50 = 200.
    // Turn 3: user 50 + assistant 50 = 100.
    // keepSize 250: a naive tail slice would take turn 3 (100) and 150 of turn 2,
    // splitting the assistant tool call from its tool result.
    const messages = [
      sized("user", 350),
      sized("assistant", 350),
      sized("user", 350),
      assistantToolCall("read", { path: "a" }),
      toolResultMessage("read", "b".repeat(175)),
      sized("user", 175),
      sized("assistant", 175),
    ]
    const boundary = computeKeepBoundary(messages, { keepSize: 250, minTailTurns: 1 })
    expect(boundary.startIndex).toBe(5)
    expect(boundary.kept[0]).toBe(messages[5])
    expect(boundary.kept.length).toBe(2)
    expect(boundary.tokens).toBeLessThanOrEqual(250)
    // The kept suffix starts at a user message and holds no partial turn.
    expect((boundary.kept[0] as any).role).toBe("user")

    // A tool-pair fixture with the split point inside turn 2.
    const withTool = [
      sized("user", 350),
      assistantToolCall("read", { path: "a" }),
      toolResultMessage("read", "b".repeat(350)),
      sized("user", 350),
      sized("assistant", 350),
    ]
    const split = computeKeepBoundary(withTool, { keepSize: 250, minTailTurns: 1 })
    expect(split.startIndex).toBe(3)
    expect((split.kept[0] as any).role).toBe("user")
    const hasCall = split.kept.some((m: any) => m.role === "assistant")
    const hasResult = split.kept.some((m: any) => m.role === "tool")
    expect(hasCall).toBe(true)
    expect(hasResult).toBe(false)
    expect(split.tokens).toBeLessThanOrEqual(250)
  })

  test("widens to minTailTurns when the size cut would leave fewer turns", () => {
    const messages = [
      sized("user", 350),
      sized("assistant", 350),
      sized("user", 350),
      sized("assistant", 350),
      sized("user", 350),
      sized("assistant", 350),
    ]
    // Each turn is roughly 227 tokens. keepSize 300 leaves only the last turn
    // (1 turn); minTailTurns 2 must widen to two full turns even above keepSize.
    const boundary = computeKeepBoundary(messages, { keepSize: 300, minTailTurns: 2 })
    const twoTurns = estimateMessage(messages[2]) + estimateMessage(messages[3]) + estimateMessage(messages[4]) + estimateMessage(messages[5])
    expect(boundary.turns).toBe(2)
    expect(boundary.startIndex).toBe(2)
    expect((boundary.kept[0] as any).role).toBe("user")
    expect(boundary.kept.length).toBe(4)
    expect(boundary.tokens).toBe(twoTurns)
    expect(boundary.tokens).toBeGreaterThan(300)
  })

  test("keeps an oversized last turn whole and records a warning", () => {
    const warnings: string[] = []
    const messages = [
      sized("user", 350),
      sized("assistant", 350),
      sized("user", 700),
      sized("assistant", 700),
    ]
    const lastTurnStart = 2
    const lastTurnTokens =
      estimateMessage(messages[lastTurnStart]) + estimateMessage(messages[lastTurnStart + 1])
    expect(lastTurnTokens).toBeGreaterThan(100)
    const boundary = computeKeepBoundary(messages, {
      keepSize: 100,
      minTailTurns: 2,
      onWarning: (message) => warnings.push(message),
    })
    expect(boundary.startIndex).toBe(lastTurnStart)
    expect(boundary.kept).toEqual(messages.slice(lastTurnStart))
    expect(boundary.tokens).toBe(lastTurnTokens)
    expect(boundary.warning).toBeDefined()
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain("keepSize")
  })
})
