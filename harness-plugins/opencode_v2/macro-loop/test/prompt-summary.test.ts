import { describe, expect, test } from "bun:test"
import { renderPrompt } from "../src/prompt.js"
import { startRun } from "../src/run.js"
import { readState, type RunState } from "../src/state.js"
import { FakeChild, FakeClock, makeDeps, tempRepo, writeSpec } from "./fake.js"

async function briefsFor(source: string): Promise<Record<string, string>> {
  const repo = tempRepo()
  const clock = new FakeClock()
  const child = new FakeChild()
  const deps = makeDeps(clock, child)
  const specPath = writeSpec(repo, source)
  const { runDir } = await startRun({
    specPath,
    repo,
    agent: "build",
    originSessionID: "origin-1",
    deps,
  })
  const state = readState(runDir) as RunState
  const briefs: Record<string, string> = {}
  for (const instance of state.instances) {
    briefs[instance.verb] = renderPrompt({
      instance,
      state,
      runDir,
      repo: state.run.repo,
      childSessionID: `child-${instance.id}`,
    })
  }
  return briefs
}

const GENERIC = "Summary token: the repeat predicate reads a one-line summary"

describe("Summary token hint scoped to the deciding step", () => {
  test("a review_clean repeat gives the generic line and repeat rule only to the review step", async () => {
    const briefs = await briefsFor(`macro review-loop
repeat max_rounds=3 on_unmet stop
  step review
  step commit
  step push
until review_clean
`)
    expect(briefs.review).toContain(GENERIC)
    expect(briefs.review).toContain("Repeat rule:")
    expect(briefs.review).toContain('must begin with "clean"')
    expect(briefs.commit).not.toContain("Summary token:")
    expect(briefs.commit).not.toContain("Repeat rule:")
    expect(briefs.push).not.toContain("Summary token:")
    expect(briefs.push).not.toContain("Repeat rule:")
  })

  test("a no_bugs repeat gives the generic line only to the review step", async () => {
    const briefs = await briefsFor(`macro bug-loop
repeat max_rounds=3 on_unmet stop
  step review
  step commit
until no_bugs
`)
    expect(briefs.review).toContain(GENERIC)
    expect(briefs.review).toContain('must begin with "clean"')
    expect(briefs.commit).not.toContain("Summary token:")
    expect(briefs.commit).not.toContain("Repeat rule:")
  })

  test("an audit_stamped repeat gives the generic line and repeat rule only to the audit step", async () => {
    const briefs = await briefsFor(`macro audit-loop
repeat max_rounds=3 on_unmet stop
  step implement
  step audit
  step commit
until audit_stamped
`)
    expect(briefs.audit).toContain(GENERIC)
    expect(briefs.audit).toContain('must begin with "audited"')
    expect(briefs.implement).not.toContain("Summary token:")
    expect(briefs.implement).not.toContain("Repeat rule:")
    expect(briefs.commit).not.toContain("Summary token:")
    expect(briefs.commit).not.toContain("Repeat rule:")
  })

  test("a findings_zero repeat keeps the audit repeat rule without the generic line", async () => {
    const briefs = await briefsFor(`macro findings-loop
repeat max_rounds=3 on_unmet stop
  step audit
  step commit
until findings_zero
`)
    expect(briefs.audit).toContain('must begin with "no findings"')
    expect(briefs.audit).not.toContain(GENERIC)
    expect(briefs.commit).not.toContain("Summary token:")
    expect(briefs.commit).not.toContain("Repeat rule:")
  })

  test("a status_is repeat emits no generic line", async () => {
    const briefs = await briefsFor(`macro status-loop
repeat max_rounds=3 on_unmet stop
  step review
  step commit
until status_is(ok)
`)
    for (const brief of Object.values(briefs)) {
      expect(brief).not.toContain("Summary token:")
    }
    expect(briefs.commit).toContain('exactly "ok"')
    expect(briefs.review).not.toContain("Repeat rule:")
  })
})
