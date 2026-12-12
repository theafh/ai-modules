import { describe, expect, test } from "bun:test"
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { summaryLine, type VerbStats } from "../src/stats.js"
import { FakeChild, FakeClock, makeDeps, makeService, tempRepo } from "./fake.js"

/** One row with the fields the summary reads, and inert defaults for the rest. */
function row(over: Partial<VerbStats> & { verb: string; count: number }): VerbStats {
  return {
    p50: null,
    p95: null,
    max: null,
    lost: 0,
    lostDurations: [],
    ...over,
  }
}

/** Copy one committed run fixture into `repo/.macro-loop/<runId>`. */
function copyFixture(repo: string, axis: string, runId = "run-fixture", files?: readonly string[]): string {
  const source = join(import.meta.dir, "fixtures", "runs", axis)
  const dest = join(repo, ".macro-loop", runId)
  mkdirSync(dest, { recursive: true })
  for (const name of files ?? readdirSync(source)) {
    writeFileSync(join(dest, name), readFileSync(join(source, name)))
  }
  return runId
}

describe("summaryLine", () => {
  test("an empty log and a log with no completed step both render the placeholder", () => {
    expect(summaryLine([])).toBe("—")
    expect(summaryLine([row({ verb: "audit", count: 0, lost: 2 })])).toBe("—")
  })

  test("orders segments by descending count and rounds p50 to whole minutes", () => {
    const line = summaryLine([
      row({ verb: "implement", count: 2, p50: 1.4 }),
      row({ verb: "review", count: 5, p50: 2.6 }),
      row({ verb: "audit", count: 1, p50: 0.4 }),
    ])

    expect(line).toBe("3 verbs · review count 5 p50 3 · implement count 2 p50 1 · audit count 1 p50 0")
  })

  test("keeps log-first order for equal counts", () => {
    const line = summaryLine([
      row({ verb: "first", count: 2, p50: 1 }),
      row({ verb: "second", count: 2, p50: 2 }),
    ])

    expect(line).toBe("2 verbs · first count 2 p50 1 · second count 2 p50 2")
  })

  test("renders `1 verb` for a single completed row and keeps `2 verbs` for two", () => {
    expect(summaryLine([row({ verb: "implement", count: 1, p50: 1 })])).toBe("1 verb · implement count 1 p50 1")
    expect(
      summaryLine([
        row({ verb: "implement", count: 1, p50: 1 }),
        row({ verb: "review", count: 2, p50: 3 }),
      ]),
    ).toBe("2 verbs · review count 2 p50 3 · implement count 1 p50 1")
  })

  test("caps the segments at three while the verb count still reports every row", () => {
    const line = summaryLine([
      row({ verb: "a", count: 4, p50: 1 }),
      row({ verb: "b", count: 3, p50: 1 }),
      row({ verb: "c", count: 2, p50: 1 }),
      row({ verb: "d", count: 1, p50: 1 }),
    ])

    expect(line).toBe("4 verbs · a count 4 p50 1 · b count 3 p50 1 · c count 2 p50 1")
    expect(line).not.toContain("d count")
  })

  test("skips a row with no completed step when picking the top three", () => {
    const line = summaryLine([
      row({ verb: "a", count: 4, p50: 1 }),
      row({ verb: "b", count: 3, p50: 1 }),
      row({ verb: "c", count: 2, p50: 1 }),
      row({ verb: "overrun-only", count: 0, lost: 3 }),
    ])

    expect(line).toBe("4 verbs · a count 4 p50 1 · b count 3 p50 1 · c count 2 p50 1")
  })
})

describe("service.stats", () => {
  test("returns the compact summary beside the full multi-line report for the done fixture", () => {
    const repo = tempRepo()
    const runId = copyFixture(repo, "done")
    const service = makeService(makeDeps(new FakeClock(1_700_000_000_000), new FakeChild()), repo)

    const result = service.stats({ run: runId, repo })
    if ("error" in result) throw new Error(result.error)

    expect(result.summary).not.toStartWith("run ")
    expect(result.summary).toMatch(/^\d+ verbs · /)
    expect(result.summary.split(" · ").length).toBeGreaterThanOrEqual(3)
    expect(result.summary).toContain("implement count 3 p50 2")
    expect(result.summary).toContain("review count 2 p50 3")
    expect(result.text).toStartWith(`run ${runId}`)
    expect(result.text).toContain("implement count 3 p50 1.5 p95 2.0 max 2.0 lost 0 lostDurations -")
  })

  test("renders the placeholder when the run directory exists but its log is missing", () => {
    const repo = tempRepo()
    const runId = copyFixture(repo, "done", "run-fixture", ["state.json"])
    const service = makeService(makeDeps(new FakeClock(1_700_000_000_000), new FakeChild()), repo)

    const result = service.stats({ run: runId, repo })
    if ("error" in result) throw new Error(result.error)

    expect(result.summary).toBe("—")
    expect(result.text).toContain("no step durations")
  })
})
