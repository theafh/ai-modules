import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "..")

/** Collapses hard wraps and strips inline backticks so prose matches by content. */
function normalize(text: string): string {
  return text.replace(/`/g, "").replace(/\s+/g, " ")
}

function countOccurrences(text: string, needle: string): number {
  return text.split(needle).length - 1
}

const CANONICAL =
  "With autoCompact: false, a request at or above triggerSize is substituted when it is cold or has added at least newTokenTriggerSize new tokens since the last request; a warm request below that new-token bound is left untouched even above the trigger."

const SUPERSEDED = [
  "substitutes a compacted request only when the configured gateway would otherwise reject the request as cold context",
  "a request is substituted only when it is both cold and at or above triggerSize",
]

describe("warm-rejection policy documentation", () => {
  const readme = normalize(readFileSync(join(ROOT, "README.md"), "utf8"))
  const packageJson = normalize(readFileSync(join(ROOT, "package.json"), "utf8"))
  const workspaceReadme = normalize(
    readFileSync(join(ROOT, "..", "README.md"), "utf8"),
  )

  test("the Cold-trigger rule section states the canonical condition exactly once", () => {
    const start = readme.indexOf("## Cold-trigger rule")
    expect(start).toBeGreaterThanOrEqual(0)
    const nextHeading = readme.indexOf("## ", start + 3)
    const section = readme.slice(start, nextHeading === -1 ? undefined : nextHeading)
    expect(countOccurrences(readme, CANONICAL)).toBe(1)
    expect(countOccurrences(section, CANONICAL)).toBe(1)
  })

  test("no shipped document states the superseded policy", () => {
    for (const text of [readme, packageJson, workspaceReadme]) {
      for (const sentence of SUPERSEDED) {
        expect(text).not.toContain(sentence)
      }
    }
  })
})
