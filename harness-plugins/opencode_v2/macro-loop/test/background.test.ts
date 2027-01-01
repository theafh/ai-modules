import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  backgroundDecision,
  backgroundMarkerPath,
  clearBackgroundMarker,
  processIdentity,
  readBackgroundMarker,
  sessionShellRunning,
  writeBackgroundMarker,
} from "../src/background.js"

const SESSION_FIXTURES = join(import.meta.dir, "fixtures", "sessions")

function sessionFixture(name: string): unknown {
  return JSON.parse(readFileSync(join(SESSION_FIXTURES, name), "utf8"))
}

function tempRun(): string {
  return mkdtempSync(join(tmpdir(), "macro-loop-background-"))
}

describe("background marker", () => {
  test("a non-empty idle writes the marker and the decision reports background", () => {
    const runDir = tempRun()
    writeBackgroundMarker(runDir, "child-1")

    expect(existsSync(backgroundMarkerPath(runDir, "child-1"))).toBe(true)
    const marker = readBackgroundMarker(runDir, "child-1")
    expect(marker).toBe("active")

    const decision = backgroundDecision({
      hookBackground: false,
      hookObserved: false,
      live: false,
      marker,
    })
    expect(decision).toEqual({ background: true, backgroundObserved: true })
  })

  test("an empty idle removes the marker so the decision reports no background", () => {
    const runDir = tempRun()
    writeBackgroundMarker(runDir, "child-1")
    clearBackgroundMarker(runDir, "child-1")

    expect(existsSync(backgroundMarkerPath(runDir, "child-1"))).toBe(false)
    const marker = readBackgroundMarker(runDir, "child-1")
    expect(marker).toBe("clear")

    // The empty idle event itself is the observation that clears the flag.
    const decision = backgroundDecision({
      hookBackground: false,
      hookObserved: true,
      live: false,
      marker,
    })
    expect(decision).toEqual({ background: false, backgroundObserved: true })
  })

  test("a marker from another process is ignored and reports no background work", () => {
    const runDir = tempRun()
    const current = processIdentity()
    writeBackgroundMarker(runDir, "child-1", {
      pid: current.pid + 1,
      startedAt: current.startedAt - 1_000,
    })

    const marker = readBackgroundMarker(runDir, "child-1")
    expect(marker).toBe("clear")
    const decision = backgroundDecision({
      hookBackground: false,
      hookObserved: false,
      live: false,
      marker,
    })
    expect(decision.background).toBe(false)
  })

  test("an unreadable marker leaves the observation unknown, not clear", () => {
    const runDir = tempRun()
    // A directory where the marker file belongs makes the read fail with a
    // failure that is not ENOENT, so the marker is unreadable rather than absent.
    mkdirSync(backgroundMarkerPath(runDir, "child-1"), { recursive: true })

    const marker = readBackgroundMarker(runDir, "child-1")
    expect(marker).toBe("unknown")
    const decision = backgroundDecision({
      hookBackground: false,
      hookObserved: false,
      live: null,
      marker,
    })
    expect(decision).toEqual({ background: false, backgroundObserved: false })
  })

  test("an unresolved run directory leaves the observation unknown", () => {
    const marker = readBackgroundMarker(null, "child-1")
    expect(marker).toBe("unknown")
    const decision = backgroundDecision({
      hookBackground: false,
      hookObserved: false,
      live: null,
      marker,
    })
    expect(decision).toEqual({ background: false, backgroundObserved: false })
  })
})

describe("session history shell liveness", () => {
  function decisionFor(history: unknown, identity = processIdentity()) {
    const shellRunning = sessionShellRunning(history, identity)
    return backgroundDecision({
      hookBackground: shellRunning === true,
      hookObserved: shellRunning !== null,
      live: false,
      marker: "clear",
    })
  }

  test("a running shell message and a running assistant shell tool part both map to held background work", () => {
    for (const name of ["running-shell-message.json", "running-shell-tool-part.json"]) {
      const history = sessionFixture(name)
      expect(sessionShellRunning(history)).toBe(true)
      expect(decisionFor(history)).toEqual({ background: true, backgroundObserved: true })
    }
  })

  test("a backgrounded shell tool part holds the step until its shell completion appears", () => {
    const history = sessionFixture("backgrounded-shell-tool-part.json")
    expect(sessionShellRunning(history)).toBe(true)
    expect(decisionFor(history)).toEqual({ background: true, backgroundObserved: true })
  })

  test("a terminal shell message with the same shellID clears the backgrounded shell, before or after the part", () => {
    for (const status of ["exited", "timeout", "killed"]) {
      for (const position of ["before", "after"] as const) {
        const part = sessionFixture("backgrounded-shell-tool-part.json") as unknown[]
        const completion = {
          id: `msg-${status}`,
          type: "shell",
          shellID: "shell-bg-1",
          command: "npm test > /tmp/out.log 2>&1 &",
          status,
          time: { created: 4000000000000, completed: 4000000001000 },
        }
        const history = position === "before" ? [completion, ...part] : [...part, completion]
        expect(sessionShellRunning(history)).toBe(false)
        expect(decisionFor(history)).toEqual({ background: false, backgroundObserved: true })
      }
    }
  })

  test("a synthetic shell completion with the same shellID clears the backgrounded shell, before or after the part", () => {
    for (const position of ["before", "after"] as const) {
      const part = sessionFixture("backgrounded-shell-tool-part.json") as unknown[]
      const completion = sessionFixture("synthetic-shell-completion.json") as unknown[]
      const history = position === "before" ? [...completion, ...part] : [...part, ...completion]
      expect(sessionShellRunning(history)).toBe(false)
      expect(decisionFor(history)).toEqual({ background: false, backgroundObserved: true })
    }
  })

  test("a synthetic message with a different shellID, missing state, or non-terminal state leaves the hold", () => {
    const part = sessionFixture("backgrounded-shell-tool-part.json") as unknown[]
    const completion = (sessionFixture("synthetic-shell-completion.json") as Array<{
      metadata: Record<string, unknown>
    }>)[0]
    const variants: unknown[] = [
      { ...completion, metadata: { ...completion.metadata, shellID: "shell-other" } },
      {
        ...completion,
        metadata: {
          source: "shell",
          shellID: completion.metadata.shellID,
          jobID: completion.metadata.jobID,
          exit: completion.metadata.exit,
        },
      },
      { ...completion, metadata: { ...completion.metadata, state: "running" } },
    ]
    for (const variant of variants) {
      const history = [...part, variant]
      expect(sessionShellRunning(history)).toBe(true)
      expect(decisionFor(history)).toEqual({ background: true, backgroundObserved: true })
    }
  })

  test("two backgrounded shells stay running until each shell's own synthetic completion appears", () => {
    const partFor = (shellID: string) => {
      const copy = JSON.parse(
        JSON.stringify(sessionFixture("backgrounded-shell-tool-part.json")),
      ) as Array<{ content: Array<{ state: { metadata: { shellID: string } } }> }>
      copy[0].content[0].state.metadata.shellID = shellID
      return copy[0]
    }
    const completionFor = (shellID: string) => {
      const template = (
        sessionFixture("synthetic-shell-completion.json") as Array<{
          id: string
          metadata: { shellID: string }
        }>
      )[0]
      return {
        ...template,
        id: `msg-${shellID}`,
        metadata: { ...template.metadata, shellID },
      }
    }
    const history = [partFor("shell-bg-1"), partFor("shell-bg-2")]
    expect(sessionShellRunning(history)).toBe(true)

    const firstDone = [...history, completionFor("shell-bg-1")]
    expect(sessionShellRunning(firstDone)).toBe(true)

    const bothDone = [...firstDone, completionFor("shell-bg-2")]
    expect(sessionShellRunning(bothDone)).toBe(false)
  })

  test("two backgrounded shells stay running until each shell's own completion appears", () => {
    const partFor = (shellID: string) => {
      const copy = JSON.parse(
        JSON.stringify(sessionFixture("backgrounded-shell-tool-part.json")),
      ) as Array<{ content: Array<{ state: { metadata: { shellID: string } } }> }>
      copy[0].content[0].state.metadata.shellID = shellID
      return copy[0]
    }
    const shellMessage = (shellID: string, status: string) => ({
      id: `msg-${shellID}-${status}`,
      type: "shell",
      shellID,
      command: "cmd",
      status,
      time: { created: 4000000000000 },
    })
    const history = [partFor("shell-bg-1"), partFor("shell-bg-2")]
    expect(sessionShellRunning(history)).toBe(true)

    const firstDone = [...history, shellMessage("shell-bg-1", "exited")]
    expect(sessionShellRunning(firstDone)).toBe(true)

    const bothDone = [...firstDone, shellMessage("shell-bg-2", "killed")]
    expect(sessionShellRunning(bothDone)).toBe(false)
  })

  test("a completed shell maps to a definite empty observation", () => {
    const history = sessionFixture("completed-shell.json")
    expect(sessionShellRunning(history)).toBe(false)
    expect(decisionFor(history)).toEqual({ background: false, backgroundObserved: true })
  })

  test("an unreadable history contributes neither background nor observation", () => {
    expect(sessionShellRunning(null)).toBeNull()
    const decision = backgroundDecision({
      hookBackground: false,
      hookObserved: false,
      live: null,
      marker: "unknown",
    })
    expect(decision).toEqual({ background: false, backgroundObserved: false })
  })

  test("a shell part predating this process's start is ignored on restart", () => {
    const identity = { pid: process.pid, startedAt: 4_000_000_000_001 }
    for (const name of [
      "running-shell-message.json",
      "running-shell-tool-part.json",
      "backgrounded-shell-tool-part.json",
    ]) {
      const history = sessionFixture(name)
      expect(sessionShellRunning(history, identity)).toBe(false)
      expect(decisionFor(history, identity)).toEqual({
        background: false,
        backgroundObserved: true,
      })
    }
  })
})
