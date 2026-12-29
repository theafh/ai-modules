import { describe, expect, test } from "bun:test"
import { readFileSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"

const TEST_DIR = import.meta.dir

/** Files allowed to touch real time, the plugin entry, or the real session API. */
const EXEMPT = new Set([
  "fake.ts",
  "live.test.ts",
  "ticker.test.ts",
  "cli.test.ts",
  "registry.test.ts",
  // Pins the plugin entry's setup adoption, its interval, and the lease release
  // on dispose, so it reads the entry and the timer deliberately.
  "supervise.test.ts",
  "seam.test.ts",
  // Pins the plugin entry's `makeQuestionPending` mapping over a stub host, so
  // it reads the entry deliberately, like `ticker.test.ts`.
  "deps.test.ts",
  // Drives the plugin entry's setup with a fake host to record the changed
  // event's emissions, so it reads the entry and captures its interval
  // deliberately.
  "changed-event.test.ts",
  // Pins the entry's pure `tickableRuns` helper for an adopted parked run, so it
  // reads the entry deliberately without constructing real wiring.
  "adoption.test.ts",
  // Pins the entry's exported `findReturnTarget` for a fold resolver session,
  // so it reads the entry deliberately rather than a test-local copy.
  "tool.test.ts",
  "lane.test.ts",
  // Pins the entry's exported `findReturnTarget` through the session index and
  // its fallback scans, so it reads the entry deliberately.
  "state-scale.test.ts",
  // Loads the real source through Vite's SSR module runner and drives real
  // timers, so its polling cases read real time deliberately.
  "panel.test.ts",
  // Renders the real GUI bundle into a DOM in a child Bun process and waits on
  // real timers for the bar and dialog to settle, so it reads real time
  // deliberately.
  "dom-harness.ts",
])

/** The deterministic suites that must never construct real wiring or read real time. */
const DETERMINISTIC = [
  "parser.test.ts",
  "specs.test.ts",
  "state-machine.test.ts",
  "resume.test.ts",
  "error-policy.test.ts",
  "inbox.test.ts",
  "run-scope.test.ts",
  "command.test.ts",
  "duration.test.ts",
]

const FORBIDDEN = [
  "ctx.session.create",
  "ctx.session.prompt",
  "ctx.session.interrupt",
  "setInterval(",
  "Date.now(",
  'from "../src/index.js"',
]

function walk(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry)
    if (statSync(path).isDirectory()) out.push(...walk(path))
    else if (entry.endsWith(".ts")) out.push(path)
  }
  return out
}

describe("seam", () => {
  test("every deterministic suite reads only fakes, never real time or the plugin entry", () => {
    const violations: string[] = []
    for (const name of DETERMINISTIC) {
      const source = readFileSync(join(TEST_DIR, name), "utf8")
      for (const token of FORBIDDEN) {
        if (source.includes(token)) violations.push(`${name}: ${token}`)
      }
    }
    expect(violations).toEqual([])
  })

  test("the exemption list names exactly the files that need real wiring", () => {
    const files = walk(TEST_DIR)
      .map((path) => path.slice(TEST_DIR.length + 1))
      .filter((path) => path.endsWith(".ts") && !path.startsWith("fixtures/"))
    const needing = files.filter((name) => {
      if (EXEMPT.has(name)) return false
      const source = readFileSync(join(TEST_DIR, name), "utf8")
      return FORBIDDEN.some((token) => source.includes(token))
    })
    expect(needing).toEqual([])
  })

  test("the live eval is gated and skipped without its flag", () => {
    const source = readFileSync(join(TEST_DIR, "live.test.ts"), "utf8")
    expect(source).toContain("test.skipIf(!live)")
    expect(source).toContain("MACRO_LOOP_LIVE")
  })
})

describe("fixtures", () => {
  test("every run fixture is valid JSON and names its axis", () => {
    const root = join(TEST_DIR, "fixtures", "runs")
    const axes = readdirSync(root)
    expect(axes.sort()).toEqual([
      "awaiting-operator",
      "done",
      "failed",
      "paused-budget",
      "running",
      "stopped",
    ])
    for (const axis of axes) {
      const state = JSON.parse(readFileSync(join(root, axis, "state.json"), "utf8"))
      expect(typeof state.run.status).toBe("string")
    }
    const paused = JSON.parse(readFileSync(join(root, "paused-budget", "state.json"), "utf8"))
    expect(paused.run.status).toBe("paused")
    expect(paused.run.stopReason).toBe("budget")
  })
})
