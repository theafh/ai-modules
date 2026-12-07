import { describe, expect, test } from "bun:test"
import { questionPendingFrom } from "../src/deps.js"
import { makeQuestionPending } from "../src/index.js"

describe("child question poll", () => {
  test("questionPendingFrom reads only the host's question action", async () => {
    expect(await questionPendingFrom(async () => [{ action: "question" }])).toBe(true)
    expect(await questionPendingFrom(async () => [{ action: "shell" }])).toBe(false)
    expect(await questionPendingFrom(async () => [])).toBe(false)
    expect(
      await questionPendingFrom(async () => {
        throw new Error("permission read failed")
      }),
    ).toBe(false)
  })

  test("makeQuestionPending passes the session through and reads the bare list", async () => {
    const calls: Array<{ sessionID: string }> = []
    let list: ReadonlyArray<{ action?: string }> = [{ action: "question" }]
    const ctx = {
      permission: {
        list: async (input: { sessionID: string }) => {
          calls.push(input)
          return list
        },
      },
    }
    const questionPending = makeQuestionPending(ctx)

    // The host returns the request list directly, with no `.data` wrapper.
    expect(await questionPending({ sessionID: "ses-1" })).toBe(true)
    expect(calls).toEqual([{ sessionID: "ses-1" }])

    list = [{ action: "shell" }]
    expect(await questionPending({ sessionID: "ses-1" })).toBe(false)
    expect(calls).toEqual([{ sessionID: "ses-1" }, { sessionID: "ses-1" }])
  })
})
