import { describe, expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

/**
 * The repository wiki travels with the checkout, not with the published
 * package, so a package test outside the repository skips these assertions
 * instead of failing on a path it cannot read.
 */
const WIKI = join(import.meta.dir, "..", "..", "..", "..", "wiki")
const CONCEPTS = join(WIKI, "concepts")
const present = existsSync(CONCEPTS)

function page(name: string): string {
  return readFileSync(join(CONCEPTS, name), "utf8").replace(/\s+/g, " ")
}

const suite = present ? describe : describe.skip

suite("the wiki states the answered-parked resume path and the parked recipe", () => {
  test("the run-ownership resume passage carries the two-step recipe and drops the no-recipe claim", () => {
    const text = page("macro-loop-run-ownership.md")
    expect(text).toContain("An `awaiting_operator` run is the fourth accepted state")
    expect(text).toContain("`macro answer` for its open question, then `macro resume` to adopt the run")
    expect(text).toContain(
      "stalled parked entry with a readable open question prints the answer-then-resume",
    )
    expect(text).toContain(
      "when no open question is readable, the hint drops the `macro answer` clause and keeps the `macro resume` step alone",
    )
    expect(text).not.toContain("prints its label with no recipe, because neither command advances it")
    expect(text).toContain("A stopped run with no parked record keeps its cursor-preserving semantics")
    expect(text).toContain("a stopped run whose record is still parked resumes into `awaiting_operator` for the answer")
    expect(text).not.toContain("The paused and stopped paths keep their control-file transition and their cursor-preserving semantics")
  })

  test("the registry hint passage names the parked entry's answer-then-resume hint", () => {
    const text = page("macro-loop-run-registry.md")
    expect(text).toContain(
      "A stalled `awaiting_operator` entry with a readable open question carries the answer-then-resume recipe instead",
    )
    expect(text).toContain(
      "When no open question is readable, the hint drops the `macro answer` clause and keeps the `macro resume` step alone",
    )
    expect(text).toContain("the answered-parked adoption supersedes that rejection")
    expect(text).not.toContain(
      "A parked `awaiting_operator` entry and every non-stalled entry carry no hint",
    )
  })

  test("the bounds stop passage states every accepted resume path", () => {
    const text = page("macro-loop-bounds-and-retry-budget.md")
    expect(text).toContain("resumes a stopped run whose record is still parked into `awaiting_operator` for the answer")
    expect(text).toContain("adopts an `awaiting_operator` run whose parked step carries a fresh answer")
    expect(text).toContain("and adopts a `running` run left behind by a restart")
    expect(text).not.toContain("accepts a paused or stopped run and continues it from its cursor ([`service.ts`]")
  })

  test("the wiki log carries one entry naming every edited page", () => {
    const log = readFileSync(join(WIKI, "log.md"), "utf8").replace(/\s+/g, " ")
    expect(log).toContain("Resume adopts an answered parked run")
    expect(log).toContain("concepts/macro-loop-run-ownership.md")
    expect(log).toContain("concepts/macro-loop-run-registry.md")
    expect(log).toContain("concepts/macro-loop-bounds-and-retry-budget.md")
  })

  test("every edited page bumps its updated field", () => {
    for (const name of [
      "macro-loop-run-ownership.md",
      "macro-loop-run-registry.md",
      "macro-loop-bounds-and-retry-budget.md",
    ]) {
      const updated = page(name).match(/updated: (\d{4}-\d{2}-\d{2})/)?.[1] ?? ""
      expect(updated).not.toBe("")
      expect(Date.parse(updated)).toBeGreaterThanOrEqual(Date.parse("2026-12-11"))
    }
  })
})

describe("the README states the display position", () => {
  test("the macro_status row, the pool passage, and the registry overview name the do-iteration label", () => {
    const readme = readFileSync(join(import.meta.dir, "..", "README.md"), "utf8").replace(/\s+/g, " ")
    expect(readme).toContain("or `iteration K` while the run executes a live `do` iteration")
    expect(readme).toContain(
      "the position is derived from the lowest non-terminal record rather than stored (a printed position then steps into a live `do` iteration while `positionOf` keeps driving scheduling)",
    )
    expect(readme).toContain("while `positionOf` keeps driving scheduling")
    expect(readme).toContain("`step N/M` (or `iteration K` while the run executes a live `do` iteration)")
  })
})

suite("the wiki records the display position", () => {
  test("the registry page names the display walk and the surfaces that render the iteration", () => {
    const text = page("macro-loop-run-registry.md")
    expect(text).toContain("## The published position is display-only")
    expect(text).toContain("`displayStepOf` walks from that index into the lowest-index non-terminal instance")
    expect(text).toContain("`currentStep.loopIteration`")
    expect(text).toContain("render `iteration K` when the field is present")
  })

  test("the log carries one entry naming the display-position page", () => {
    const log = readFileSync(join(WIKI, "log.md"), "utf8").replace(/\s+/g, " ")
    expect(log).toContain("A live do iteration is the published position")
    expect(log).toContain("concepts/macro-loop-run-registry.md")
  })
})

describe("the docs state the derived terminal liveness and the runDir prune", () => {
  test("the README Run registry passage states a stopped run is terminal and a gone runDir is pruned", () => {
    const readme = readFileSync(join(import.meta.dir, "..", "README.md"), "utf8").replace(/\s+/g, " ")
    expect(readme).toContain(
      "A `stopped` run reads `terminal` at read time even when a legacy entry still carries `active: true`",
    )
    expect(readme).toContain(
      "an entry whose `runDir` is gone is pruned on the next pass whatever its `active` flag",
    )
    expect(readme).toContain("**seven-day**")
  })

  suite("the wiki", () => {
    test("the registry page states a stopped entry is terminal and that a gone runDir is pruned", () => {
      const text = page("macro-loop-run-registry.md")
      expect(text).toContain(
        "a `stopped` run even when a legacy entry still carries `active: true`, read `terminal`",
      )
      expect(text).toContain(
        "removes any entry whose `runDir` no longer exists, whatever its `active` flag",
      )
      expect(text).not.toContain("A run whose `active` is false is `terminal`")
    })

    test("the index names the derived terminal label and the runDir prune beside the seven-day prune", () => {
      const index = readFileSync(join(WIKI, "index.md"), "utf8").replace(/\s+/g, " ")
      expect(index).toContain("a `stopped` entry reads `terminal`")
      expect(index).toContain(
        "the prune of any entry whose `runDir` is gone whatever its `active` flag",
      )
    })

    test("the page's updated field is current and the log names it", () => {
      const text = page("macro-loop-run-registry.md")
      const updated = text.match(/updated: (\d{4}-\d{2}-\d{2})/)?.[1] ?? ""
      expect(Date.parse(updated)).toBeGreaterThanOrEqual(Date.parse("2026-12-12"))
      const log = readFileSync(join(WIKI, "log.md"), "utf8").replace(/\s+/g, " ")
      expect(log).toContain("The registry prunes unreachable entries and reads a stopped run as terminal")
      expect(log).toContain("concepts/macro-loop-run-registry.md")
    })
  })
})
