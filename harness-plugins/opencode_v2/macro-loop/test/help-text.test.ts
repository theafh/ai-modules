import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const README = readFileSync(join(import.meta.dir, "..", "README.md"), "utf8")

/** The README line for a surface that opens with `lead`. */
function lineStartingWith(lead: string): string {
  const line = README.split("\n").find((entry) => entry.startsWith(lead))
  expect(line).toBeDefined()
  return line ?? ""
}

describe("resume help text in the README", () => {
  test("the /macro block names the paused-or-stopped path and the running-run adoption", () => {
    const line = lineStartingWith("/macro resume <run>")
    expect(line).toMatch(/paused.*stopped/)
    expect(line).toContain("adopt one left running")
  })

  test("the CLI block names the paused-or-stopped path and the running-run adoption", () => {
    const line = lineStartingWith("macro resume <run>")
    expect(line).toMatch(/paused.*stopped/)
    expect(line).toContain("adopt one left running")
  })
})
