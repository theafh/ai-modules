import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  answerMatches,
  answerPath,
  makeQuestionRecord,
  questionPath,
  readAnswer,
  readQuestion,
  reminderDue,
  routeText,
  writeAnswer,
  writeQuestion,
} from "../src/inbox.js"
import { mailboxPath, readLog, readState, sessionMailboxPath, type RunState } from "../src/state.js"
import { writeControl } from "../src/control.js"
import { startRun } from "../src/run.js"
import { tick } from "../src/tick.js"
import { FakeChild, FakeClock, makeDeps, makeService, tempRepo, writeSpec } from "./fake.js"
import { writeJsonAtomic } from "../src/atomic.js"

const now = new Date("2026-11-30T12:00:00.000Z")

describe("inbox records", () => {
  test("an ask-produced record carries no options or default", () => {
    const record = makeQuestionRecord({
      stepId: "s3@t2",
      question: "Which task first?",
      context: "task alpha",
      now,
    })
    expect(Object.keys(record).sort()).toEqual(["context", "created", "id", "question", "step"])
    expect(record.id).toBe("s3@t2")
    expect(record.step).toBe("s3@t2")
    expect(record.created).toBe(now.toISOString())
  })

  test("a child question keeps its options and default", () => {
    const record = makeQuestionRecord({
      stepId: "s5",
      question: "Pick one",
      options: ["a", "b"],
      default: "a",
      context: "child asked",
      now,
    })
    expect(record.options).toEqual(["a", "b"])
    expect(record.default).toBe("a")
  })

  test("the routed prompt shows the default as a suggestion, not an answer", () => {
    const record = makeQuestionRecord({
      stepId: "s5",
      question: "Pick one",
      options: ["a", "b"],
      default: "a",
      context: "child asked",
      now,
    })
    const text = routeText(record)
    expect(text).toContain("Question s5: Pick one")
    expect(text).toContain("Options: a, b")
    expect(text).toContain("Default: a")
    expect(text).toContain("suggestion only")
    expect(text).toContain('macro answer <run> s5 "<answer>"')
  })

  test("a reminder is due only past the configured interval", () => {
    const record = makeQuestionRecord({ stepId: "s1", question: "q", context: "", now })
    expect(reminderDue(record, now.getTime() + 29 * 60_000, 30)).toBe(false)
    expect(reminderDue(record, now.getTime() + 30 * 60_000, 30)).toBe(true)
  })

  test("an answer matches only its own step id", () => {
    const answer = { id: "s5", answer: "a", by: "operator", at: now.toISOString() }
    expect(answerMatches(answer, "s5")).toBe(true)
    expect(answerMatches(answer, "s6")).toBe(false)
  })

  test("question and answer files round-trip at the step-id path", () => {
    const runDir = mkdtempSync(join(tmpdir(), "macro-loop-inbox-"))
    try {
      const record = makeQuestionRecord({
        stepId: "s4@t3.r2",
        question: "Continue?",
        context: "",
        now,
      })
      writeQuestion(runDir, record)
      expect(questionPath(runDir, record.id)).toContain("inbox/s4@t3.r2.question.json")
      expect(readQuestion(runDir, record.id)).toEqual(record)
      expect(readQuestion(runDir, "missing")).toBeNull()

      const answer = { id: record.id, answer: "yes", by: "operator", at: now.toISOString() }
      writeAnswer(runDir, answer)
      expect(answerPath(runDir, answer.id)).toContain("inbox/s4@t3.r2.answer.json")
      expect(readAnswer(runDir, answer.id)).toEqual(answer)
    } finally {
      rmSync(runDir, { recursive: true, force: true })
    }
  })
})

describe("runtime inbox", () => {
  async function boot(source: string, repo = tempRepo()) {
    const clock = new FakeClock()
    const child = new FakeChild()
    const deps = makeDeps(clock, child)
    const specPath = writeSpec(repo, source)
    const started = await startRun({
      specPath,
      repo,
      agent: "build",
      originSessionID: "origin-1",
      deps,
    })
    return { repo, clock, child, deps, ...started }
  }

  test("an ask step parks, routes the question, and dispatches no child", async () => {
    const { runDir, deps, child } = await boot(`macro asker
ask "Which task first?"
step implement tasks/alpha.md
`)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("awaiting_operator")
    expect(state.steps.s1.status).toBe("parked")
    expect(child.dispatches).toHaveLength(0)

    const question = readQuestion(runDir, "s1")
    expect(question?.id).toBe("s1")
    expect(question?.step).toBe("s1")
    expect(question?.question).toBe("Which task first?")
    expect(question?.options).toBeUndefined()
    expect(question?.default).toBeUndefined()
    expect(child.originPrompts).toHaveLength(1)
    expect(child.originPrompts[0].sessionID).toBe("origin-1")
    expect(child.originPrompts[0].text).toContain("Which task first?")
    const parkEvents = readLog(runDir, 0)
      .map((line) => JSON.parse(line))
      .filter((record) => record.event === "park")
    expect(parkEvents).toHaveLength(1)
    expect(parkEvents[0].step).toBe("s1")
    expect("question" in parkEvents[0]).toBe(false)
  })

  test("an unanswered question survives a restart with no new child", async () => {
    const { runDir, deps, child } = await boot(`macro asker
ask "Which task first?"
step implement tasks/alpha.md
`)
    await tick(runDir, deps)
    const before = readQuestion(runDir, "s1")

    const restarted = makeDeps(new FakeClock(deps.clock.now()), child)
    await tick(runDir, restarted)
    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("awaiting_operator")
    expect(readQuestion(runDir, "s1")).toEqual(before)
    expect(child.dispatches).toHaveLength(0)
  })

  test("a reminder re-routes past the interval and the run stays parked", async () => {
    const { runDir, deps, child, clock } = await boot(`macro asker
budget reminder_minutes=1
ask "Which task first?"
step implement tasks/alpha.md
`)
    await tick(runDir, deps)
    expect(child.originPrompts).toHaveLength(1)
    clock.advance(61_000)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("awaiting_operator")
    expect(child.originPrompts).toHaveLength(2)
    expect(child.dispatches).toHaveLength(0)
  })

  test("a matching answer advances an ask step and logs the answer once", async () => {
    const { runDir, deps, child } = await boot(`macro asker
ask "Which task first?"
step implement tasks/alpha.md
`)
    await tick(runDir, deps)
    const doneBefore = readLog(runDir, 0)
      .map((line) => JSON.parse(line))
      .filter((record) => record.event === "done" && record.step === "s1").length
    writeAnswer(runDir, {
      id: "s1",
      answer: "alpha",
      by: "operator",
      at: new Date().toISOString(),
    })
    await tick(runDir, deps)
    const doneAfter = readLog(runDir, 0)
      .map((line) => JSON.parse(line))
      .filter((record) => record.event === "done" && record.step === "s1").length
    expect(doneBefore).toBe(0)
    expect(doneAfter).toBe(1)

    let state = readState(runDir) as RunState
    expect(state.steps.s1.answered).toBe(true)
    expect(state.steps.s1.status).toBe("done")
    expect(state.run.status).toBe("running")
    expect(child.dispatches).toHaveLength(1)
    expect(child.dispatches[0].stepId).toBe("s2")

    const answerEvents = readLog(runDir, 0)
      .map((line) => JSON.parse(line))
      .filter((record) => record.event === "answer")
    expect(answerEvents).toHaveLength(1)
    expect(answerEvents[0].step).toBe("s1")
    expect("answer" in answerEvents[0]).toBe(false)
    expect(readLog(runDir, 0).some((line) => line.includes("Which task first?"))).toBe(false)
    expect(readLog(runDir, 0).some((line) => line.includes("alpha"))).toBe(false)

    // A repeated tick over the consumed answer dispatches no second child.
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(child.dispatches).toHaveLength(1)
    expect(
      readLog(runDir, 0)
        .map((line) => JSON.parse(line))
        .filter((record) => record.event === "answer"),
    ).toHaveLength(1)
    expect(readAnswer(runDir, "s1")?.answer).toBe("alpha")
  })

  test("an answered brief states that the answer settles the question and forbids re-asking it", async () => {
    const { runDir, deps, child } = await boot(`macro one
step implement tasks/alpha.md
`)
    child.reply = (context) =>
      context.index === 0
        ? { status: "ok", summary: "need a decision", question: { text: "Pick one" } }
        : { status: "ok", summary: "ok" }
    await tick(runDir, deps)
    await tick(runDir, deps)
    writeAnswer(runDir, {
      id: "s1",
      answer: "path b",
      by: "operator",
      at: new Date().toISOString(),
    })
    await tick(runDir, deps)
    expect(child.dispatches).toHaveLength(2)
    const brief = child.dispatches[1].text
    expect(brief).toContain("Operator answer to your earlier question: path b")
    expect(brief).toContain("settles that question")
    expect(brief).toContain("do not ask it again")
  })

  test("a child question re-dispatches the same step with the answer in its brief", async () => {
    const { runDir, deps, child } = await boot(`macro one
step implement tasks/alpha.md
`)
    child.reply = (context) =>
      context.index === 0
        ? { status: "ok", summary: "need a decision", question: { text: "Pick one" } }
        : null
    await tick(runDir, deps)
    await tick(runDir, deps)
    writeAnswer(runDir, {
      id: "s1",
      answer: "path b",
      by: "operator",
      at: new Date().toISOString(),
    })
    await tick(runDir, deps)

    const state = readState(runDir) as RunState
    expect(state.steps.s1.answered).toBe(true)
    expect(state.steps.s1.status).toBe("dispatched")
    expect(child.dispatches).toHaveLength(2)
    expect(child.dispatches[1].stepId).toBe("s1")
    expect(child.dispatches[1].text).toContain("Operator answer to your earlier question: path b")

    // A late return from the prior child's session is ignored, whether written
    // at the canonical path or at the prior attempt's session-scoped path.
    const mailbox = mailboxPath(runDir, "s1")
    const stale = {
      step: "s1",
      session: "child-1",
      status: "ok",
      summary: "late",
      artifacts: [],
    }
    writeJsonAtomic(mailbox, stale)
    writeJsonAtomic(sessionMailboxPath(runDir, "s1", "child-1"), stale)
    await tick(runDir, deps)
    expect((readState(runDir) as RunState).steps.s1.status).toBe("dispatched")

    // The new child's return advances the run.
    writeJsonAtomic(sessionMailboxPath(runDir, "s1", "child-2"), {
      step: "s1",
      session: "child-2",
      status: "ok",
      summary: "ok",
      artifacts: [],
    })
    await tick(runDir, deps)
    expect((readState(runDir) as RunState).steps.s1.status).toBe("done")
  })

  test("a retry after a failed answered attempt carries the operator answer again", async () => {
    const { runDir, deps, child, clock } = await boot(`macro retry-answer
step implement tasks/alpha.md on_error retry(1) stop
`)
    child.reply = (context) => {
      if (context.index === 0) {
        return { status: "ok", summary: "need a decision", question: { text: "Pick one" } }
      }
      if (context.index === 1) return { status: "failed", summary: "boom" }
      return { status: "ok", summary: "ok" }
    }
    await tick(runDir, deps)
    await tick(runDir, deps)
    expect((readState(runDir) as RunState).steps.s1.status).toBe("parked")
    writeAnswer(runDir, {
      id: "s1",
      answer: "path b",
      by: "operator",
      at: new Date().toISOString(),
    })
    await tick(runDir, deps)
    expect(child.dispatches).toHaveLength(2)
    expect(child.dispatches[1].text).toContain("Operator answer to your earlier question: path b")

    clock.advance(60_000)
    await tick(runDir, deps)
    clock.advance(60_000)
    await tick(runDir, deps)
    expect(child.dispatches).toHaveLength(3)
    expect(child.dispatches[2].text).toContain("Operator answer to your earlier question: path b")
  })

  test("a pending answer clears once the step settles and a later dispatch carries no answer line", async () => {
    const { runDir, deps, child, clock } = await boot(`macro retry-answer-settle
step implement tasks/alpha.md on_error retry(1) stop
`)
    child.reply = (context) => {
      if (context.index === 0) {
        return { status: "ok", summary: "need a decision", question: { text: "Pick one" } }
      }
      return { status: "failed", summary: "boom" }
    }
    await tick(runDir, deps)
    await tick(runDir, deps)
    writeAnswer(runDir, {
      id: "s1",
      answer: "path b",
      by: "operator",
      at: new Date().toISOString(),
    })
    await tick(runDir, deps)
    clock.advance(60_000)
    await tick(runDir, deps)
    clock.advance(60_000)
    await tick(runDir, deps)
    expect(child.dispatches).toHaveLength(3)
    let state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("dispatched")
    expect(state.steps.s1.pendingAnswer).toBe("path b")

    clock.advance(60_000)
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("failed")
    expect(state.steps.s1.pendingAnswer).toBeUndefined()

    writeControl(runDir, "resume", clock.now())
    await tick(runDir, deps)
    expect(child.dispatches).toHaveLength(4)
    expect(child.dispatches[3].text).not.toContain("Operator answer to your earlier question:")
  })

  test("a failed answered step whose retry is gated keeps the answer for the deferred retry", async () => {
    const repo = tempRepo()
    mkdirSync(join(repo, "tasks"), { recursive: true })
    for (const name of ["a", "b"]) {
      writeFileSync(
        join(repo, "tasks", `${name}.md`),
        `---\nstatus: open\ndescription: ${name}\n---\n\n# ${name}\n`,
      )
    }
    const { runDir, deps, child, clock } = await boot(
      `macro gated-retry-answer
foreach tasks(status=open) as task parallel 2
  step implement $task on_error retry(1) stop
end
`,
      repo,
    )
    let answeredAttempts = 0
    child.reply = (context) => {
      if (context.stepId !== "s2@t2") return null
      answeredAttempts += 1
      if (answeredAttempts === 1) {
        return { status: "ok", summary: "need a decision", question: { text: "Pick one" } }
      }
      if (answeredAttempts === 2) return { status: "failed", summary: "boom" }
      return { status: "ok", summary: "ok" }
    }
    // Tick 1 dispatches both siblings; tick 2 parks the answered higher-index one.
    await tick(runDir, deps)
    await tick(runDir, deps)
    expect((readState(runDir) as RunState).steps["s2@t2"].status).toBe("parked")
    writeAnswer(runDir, {
      id: "s2@t2",
      answer: "path b",
      by: "operator",
      at: new Date().toISOString(),
    })
    // Tick 3 re-dispatches the answered step; tick 4 observes its failure while
    // the lower-index sibling is still dispatched, so the failure action waits.
    await tick(runDir, deps)
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.steps["s2@t2"].status).toBe("failed")
    expect(state.steps["s2@t2"].owedAction).toBe("failure")
    expect(state.steps["s2@t2"].settledActionApplied).toBe(false)
    expect(state.steps["s2@t2"].pendingAnswer).toBe("path b")

    // Let the lower sibling settle so the gate opens and the retry applies.
    const sibling = child.dispatches.find((dispatch) => dispatch.stepId === "s2@t1")
    if (!sibling) throw new Error("missing lower sibling dispatch")
    writeJsonAtomic(mailboxPath(runDir, "s2@t1"), {
      step: "s2@t1",
      session: sibling.sessionID,
      status: "ok",
      summary: "ok",
      artifacts: [],
    })
    clock.advance(60_000)
    await tick(runDir, deps)
    clock.advance(60_000)
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    const retry = child.dispatches.filter((dispatch) => dispatch.stepId === "s2@t2")
    expect(retry).toHaveLength(3)
    expect(retry[2].text).toContain("Operator answer to your earlier question: path b")
  })

  test("an answer with another id is rejected and the run stays parked", async () => {
    const { runDir, deps, child } = await boot(`macro asker
ask "Which task first?"
step implement tasks/alpha.md
`)
    await tick(runDir, deps)
    writeAnswer(runDir, {
      id: "s9",
      answer: "wrong",
      by: "operator",
      at: new Date().toISOString(),
    })
    await tick(runDir, deps)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.run.status).toBe("awaiting_operator")
    expect(child.dispatches).toHaveLength(0)
    const rejected = readLog(runDir, 0)
      .map((line) => JSON.parse(line))
      .filter((record) => record.event === "answer_rejected")
    expect(rejected).toHaveLength(1)
    expect(rejected[0].step).toBe("s9")
    expect("answer" in rejected[0]).toBe(false)
  })

  test("a consumed answer is not re-logged as rejected beside a newly parked step", async () => {
    const { runDir, deps } = await boot(`macro asker
ask "Which task first?"
ask "Which task second?"
step implement tasks/alpha.md
`)
    await tick(runDir, deps)
    writeAnswer(runDir, {
      id: "s1",
      answer: "first",
      by: "operator",
      at: new Date().toISOString(),
    })
    await tick(runDir, deps)
    // The first answer is consumed and the second ask is now parked, with the
    // first answer file still on disk.
    let state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("done")
    expect(state.steps.s2.status).toBe("parked")
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.steps.s2.status).toBe("parked")
    const rejected = readLog(runDir, 0)
      .map((line) => JSON.parse(line))
      .filter((record) => record.event === "answer_rejected")
    expect(rejected).toHaveLength(0)
  })

  test("an answer for a known pending step beside a parked step is rejected once", async () => {
    const { runDir, deps } = await boot(`macro asker
ask "Which task first?"
step implement tasks/alpha.md
`)
    await tick(runDir, deps)
    expect((readState(runDir) as RunState).steps.s2.status).toBe("pending")
    writeAnswer(runDir, {
      id: "s2",
      answer: "premature",
      by: "operator",
      at: new Date().toISOString(),
    })
    await tick(runDir, deps)
    await tick(runDir, deps)
    const rejected = readLog(runDir, 0)
      .map((line) => JSON.parse(line))
      .filter((record) => record.event === "answer_rejected")
    expect(rejected).toHaveLength(1)
    expect(rejected[0].step).toBe("s2")
  })

  test("a child question parks before verification and keeps its options and default", async () => {
    const { runDir, deps, child } = await boot(`macro one
step implement tasks/alpha.md
`)
    child.reply = () => ({
      status: "ok",
      summary: "need a decision",
      question: { text: "Pick one", options: ["a", "b"], default: "a", context: "two paths" },
    })
    await tick(runDir, deps)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("parked")
    expect(state.run.status).toBe("awaiting_operator")

    const question = readQuestion(runDir, "s1")
    expect(question?.question).toBe("Pick one")
    expect(question?.options).toEqual(["a", "b"])
    expect(question?.default).toBe("a")
    expect(child.originPrompts[0].text).toContain("Default: a")
    expect(child.originPrompts[0].text).toContain("suggestion only")
  })

  test("an escalate outcome writes an inbox record and parks the run", async () => {
    const { runDir, deps, child } = await boot(`macro one
step implement tasks/alpha.md on_error escalate
`)
    child.reply = () => ({ status: "failed", summary: "CHARTER.md is protected" })
    await tick(runDir, deps)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("parked")
    expect(state.run.status).toBe("awaiting_operator")
    expect(readQuestion(runDir, "s1")).not.toBeNull()
  })
  test("answer validates a stored question's options, names them on refusal, and keeps default a suggestion", async () => {
    const { repo, runDir, deps, child } = await boot(`macro asker
step implement tasks/alpha.md
`)
    child.reply = () => ({
      status: "ok",
      summary: "need a choice",
      question: { text: "Pick one", options: ["alpha", "beta"], default: "gamma" },
    })
    await tick(runDir, deps)
    await tick(runDir, deps)
    let state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("parked")
    expect(state.run.status).toBe("awaiting_operator")
    const runId = state.run.id

    // The stored default stays a suggestion: no answer file appears and the step stays parked.
    await tick(runDir, deps)
    state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("parked")
    expect(existsSync(answerPath(runDir, "s1"))).toBe(false)

    const service = makeService(deps, repo)
    // The default goes through the same validation as any other answer, so a
    // default outside the stored options is refused and the options are named.
    const rejected = service.answer({ run: runId, step: "s1", text: "gamma", repo })
    expect(rejected.ok).toBe(false)
    expect(rejected.error).toContain("alpha")
    expect(rejected.error).toContain("beta")
    expect(existsSync(answerPath(runDir, "s1"))).toBe(false)

    const accepted = service.answer({ run: runId, step: "s1", text: "beta", repo })
    expect(accepted).toEqual({ ok: true })
    expect(readAnswer(runDir, "s1")?.answer).toBe("beta")
  })

  test("answer accepts free text when the stored question carries no options", async () => {
    const { repo, runDir, deps } = await boot(`macro asker
ask "Which task first?"
step implement tasks/alpha.md
`)
    await tick(runDir, deps)
    const state = readState(runDir) as RunState
    expect(state.steps.s1.status).toBe("parked")
    const service = makeService(deps, repo)
    expect(service.answer({ run: state.run.id, step: "s1", text: "free text choice", repo })).toEqual({
      ok: true,
    })
    expect(readAnswer(runDir, "s1")?.answer).toBe("free text choice")
  })

})
