import { describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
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
