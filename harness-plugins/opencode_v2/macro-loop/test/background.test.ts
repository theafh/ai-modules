import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  backgroundDecision,
  backgroundMarkerPath,
  clearBackgroundMarker,
  processIdentity,
  readBackgroundMarker,
  writeBackgroundMarker,
} from "../src/background.js"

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
