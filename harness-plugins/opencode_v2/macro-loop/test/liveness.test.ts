import { describe, expect, test } from "bun:test"
import {
  hasLiveDescendant,
  isRunningSession,
  type SessionLister,
  type SessionSummary,
} from "../src/liveness.js"

function session(
  id: string,
  options: {
    parentID?: string | null
    outcome?: "succeeded" | "failed" | "interrupted" | null
    busy?: number | null
    idle?: number | null
  } = {},
): SessionSummary {
  return {
    id,
    parentID: options.parentID ?? null,
    outcome: options.outcome ?? null,
    time: { busy: options.busy ?? null, idle: options.idle ?? null },
  }
}

function tree(children: Record<string, SessionSummary[]>): SessionLister {
  return {
    list: async ({ parentID }) => children[parentID] ?? [],
  }
}

describe("isRunningSession", () => {
  test("a busy time newer than the idle time is running", () => {
    expect(isRunningSession(session("s", { busy: 200, idle: 100 }))).toBe(true)
  })

  test("an idle time at or after the busy time is settled", () => {
    expect(isRunningSession(session("s", { busy: 100, idle: 100 }))).toBe(false)
    expect(isRunningSession(session("s", { busy: 100, idle: 200 }))).toBe(false)
  })

  test("a session with no times is running only before it reports an outcome", () => {
    expect(isRunningSession(session("s"))).toBe(true)
    expect(isRunningSession(session("s", { outcome: "succeeded" }))).toBe(false)
  })

  test("a busy time with no idle time is running", () => {
    expect(isRunningSession(session("s", { busy: 100 }))).toBe(true)
  })

  test("an idle time with no busy time is settled", () => {
    expect(isRunningSession(session("s", { idle: 100 }))).toBe(false)
  })
})

describe("hasLiveDescendant", () => {
  test("no children means no live descendant", async () => {
    expect(await hasLiveDescendant(tree({}), "parent")).toBe(false)
  })

  test("a running child is a live descendant", async () => {
    const lister = tree({
      parent: [session("child", { parentID: "parent", busy: 200, idle: 100 })],
    })
    expect(await hasLiveDescendant(lister, "parent")).toBe(true)
  })

  test("a settled child is not a live descendant", async () => {
    const lister = tree({
      parent: [session("child", { parentID: "parent", busy: 100, idle: 200 })],
    })
    expect(await hasLiveDescendant(lister, "parent")).toBe(false)
  })

  test("a running grandchild is a live descendant", async () => {
    const lister = tree({
      parent: [session("child", { parentID: "parent", busy: 100, idle: 200 })],
      child: [session("grandchild", { parentID: "child", busy: 300, idle: 100 })],
    })
    expect(await hasLiveDescendant(lister, "parent")).toBe(true)
  })

  test("an unreadable tree is unknown rather than idle", async () => {
    const lister: SessionLister = {
      list: async () => {
        throw new Error("host unavailable")
      },
    }
    expect(await hasLiveDescendant(lister, "parent")).toBeNull()
  })

  test("a parent cycle terminates", async () => {
    const lister = tree({
      parent: [session("child", { parentID: "parent", busy: 100, idle: 200 })],
      child: [session("parent", { parentID: "child", busy: 100, idle: 200 })],
    })
    expect(await hasLiveDescendant(lister, "parent")).toBe(false)
  })
})
