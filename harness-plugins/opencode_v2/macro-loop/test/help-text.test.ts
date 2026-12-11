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
  test("the /macro block names the paused-or-stopped path, the answered-parked adoption, and the running-run adoption", () => {
    const line = lineStartingWith("/macro resume <run>")
    expect(line).toMatch(/paused.*stopped/)
    expect(line).toContain("answered parked")
    expect(line).toContain("adopt one left running")
  })

  test("the CLI block names the paused-or-stopped path, the answered-parked adoption, and the running-run adoption", () => {
    const line = lineStartingWith("macro resume <run>")
    expect(line).toMatch(/paused.*stopped/)
    expect(line).toContain("answered parked")
    expect(line).toContain("adopt one left running")
  })

  test("the commands prose names the answered-parked adoption beside the other accepted states", () => {
    const text = README.replace(/\s+/g, " ")
    expect(text).toContain("`resume` accepts a paused run, a stopped one, an `awaiting_operator` run whose parked step carries a recorded answer no older than that step's current question")
    expect(text).toContain("and a `running` run left behind by a server that restarted")
  })

  test("the restart-and-ownership account carries the parked answer-then-resume recipe", () => {
    const text = README.replace(/\s+/g, " ")
    expect(text).toContain("A parked `awaiting_operator` run splits the recovery across two commands")
    expect(text).toContain('`macro answer <run> <step> "<answer>" --repo <repo>` records it, then `macro resume <run> --repo <repo>` adopts the run')
  })
})
