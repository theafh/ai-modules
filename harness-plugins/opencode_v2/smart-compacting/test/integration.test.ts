import { describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { estimateText } from "../src/budget.js"
import { summaryStorageKey, type HeldSummary } from "../src/index.js"
import { callContextHook, contextEvent, setup, tick } from "./helpers.js"
import { BASE_SYSTEM, makeTurns } from "./fixtures.js"

const HOUR = 3_600_000
const MINUTE = 60_000
const SUMMARY = "INTEGRATION SUMMARY FROM PREPARATION"

describe("integration with a gateway-like provider", () => {
  test("grows past 350k warm, idles, resumes, and the first resumed request is accepted with the prepared summary", async () => {
    let now = 1_000_000
    const lastRequestBySession = new Map<string, number>()
    const rejections: Array<{ sessionID: string; tokens: number; idle: number }> = []

    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const sessionID = req.headers.get("x-session-id") ?? "s1"
        const bodyText = await req.text()
        const tokens = estimateText(bodyText)
        const last = lastRequestBySession.get(sessionID)
        const idle = last === undefined ? Number.POSITIVE_INFINITY : now - last
        if (idle > 4 * HOUR && tokens > 350_000) {
          rejections.push({ sessionID, tokens, idle })
          return new Response(
            JSON.stringify({
              error: {
                message:
                  "session paused more than 4 hours may not resume with more than 350,000 tokens",
              },
            }),
            { status: 400, headers: { "content-type": "application/json" } },
          )
        }
        lastRequestBySession.set(sessionID, now)
        return new Response(
          JSON.stringify({
            id: "chatcmpl-test",
            object: "chat.completion",
            choices: [{ index: 0, message: { role: "assistant", content: "ok" } }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        )
      },
    })

    const directory = mkdtempSync(join(tmpdir(), "smart-compacting-integration-"))
    const context = await setup(
      {
        triggerSize: 320_000,
        prepareMargin: 40_000,
        keepSize: 60_000,
        autoCompact: false,
        coldAfterHours: 4,
        minTailTurns: 2,
        now: () => now,
      },
      { directory, generate: () => ({ text: SUMMARY }) },
    )

    const url = `http://127.0.0.1:${server.port}/v1/chat/completions`
    const send = async (sessionID: string, messages: any[]) => {
      context.sessionMessages.set(sessionID, messages)
      const outgoing = contextEvent({
        sessionID,
        system: BASE_SYSTEM,
        tools: {},
        messages: [...messages],
      })
      await callContextHook(context, outgoing)
      const request = new Request(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-session-id": sessionID,
        },
        body: JSON.stringify({
          model: outgoing.model,
          system: outgoing.system,
          messages: outgoing.messages,
          tools: outgoing.tools,
        }),
      })
      const response = await fetch(request)
      const responseEvent = {
        sessionID,
        model: outgoing.model,
        request,
        response,
        kind: "primary",
      }
      await context.hooks.get("http.response")!(responseEvent)
      const body = await responseEvent.response.text()
      return { outgoing, status: response.status, body }
    }

    try {
      const first = makeTurns(4, 85_000)
      const full = makeTurns(8, 85_000)

      // Warm growth: first request is under the trigger, second exceeds 350k
      // while warm and is not substituted.
      now = 1_000_000
      const step1 = await send("s1", first)
      expect(step1.status).toBe(200)
      expect(step1.outgoing.messages).toHaveLength(first.length)
      await context.emit("session.step.ended", "s1")
      expect(context.generateCalls).toHaveLength(0)

      now += 5 * MINUTE
      const step2 = await send("s1", full)
      expect(step2.status).toBe(200)
      expect(step2.outgoing.messages).toHaveLength(full.length)
      // The warm oversized request grew past 350k without substitution.
      expect(estimateText(JSON.stringify(step2.outgoing.messages))).toBeGreaterThan(350_000)
      await context.emit("session.step.ended", "s1")
      await tick()
      expect(context.generateCalls).toHaveLength(1)
      const held = context.storageMap.get(summaryStorageKey("s1")) as HeldSummary
      expect(held.summary).toBe(SUMMARY)

      // Idle longer than the gateway cache lifetime, then resume.
      now += 5 * HOUR
      const resumed = await send("s1", full)
      expect(resumed.status).toBe(200)
      // The resumed request carries the prepared summary and the kept tail,
      // not a pre-seeded value and not a fresh model call.
      expect(context.generateCalls).toHaveLength(1)
      expect(resumed.outgoing.messages.length).toBeLessThan(full.length)
      expect(resumed.outgoing.messages[0].role).toBe("user")
      expect(
        resumed.outgoing.system.some((part: any) => part.type === "text" && part.text === SUMMARY),
      ).toBe(true)
      expect(rejections).toHaveLength(0)
      expect(lastRequestBySession.get("s1")).toBe(now)
    } finally {
      await context.cleanup()
      server.stop(true)
      rmSync(directory, { recursive: true, force: true })
    }
  })
})
