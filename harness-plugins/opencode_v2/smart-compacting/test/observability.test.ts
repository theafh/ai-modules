import { describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import {
  requestStorageKey,
  summaryStorageKey,
  type HeldSummary,
} from "../src/index.js"
import { loadConfigFile, logFilePath } from "../src/options.js"
import { fingerprintOf } from "../src/summary.js"
import { callContextHook, contextEvent, setup } from "./helpers.js"
import { BASE_SYSTEM, makeTurns } from "./fixtures.js"

const MODEL = { providerID: "gateway", id: "model-a" }
const NOW = 1_000_000

function seededSummary(
  model: any,
  messages: any[],
  coveredEnd = 4,
  summary = "SEEDED SUMMARY",
): HeldSummary {
  const fingerprint = fingerprintOf({ model, system: BASE_SYSTEM, messages })
  return {
    summary,
    coveredEnd,
    tailLength: messages.length - coveredEnd,
    model: fingerprint.model,
    instructionsHash: fingerprint.instructionsHash,
    firstMessageKey: fingerprint.firstMessageKey,
    updatedAt: 0,
  }
}

function warmState(model: any, messages: any[], now: number): Record<string, unknown> {
  const fingerprint = fingerprintOf({ model, system: BASE_SYSTEM, messages })
  return {
    lastRequestAt: now - 1000,
    model: fingerprint.model,
    instructionsHash: fingerprint.instructionsHash,
    firstMessageKey: fingerprint.firstMessageKey,
    toolsHash: fingerprint.toolsHash,
  }
}

async function withLogEnv<T>(
  run: (logPath: string, dir: string) => Promise<T>,
): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "smart-compacting-observability-"))
  const logPath = join(dir, "nested", "logs", "smart-compacting.log")
  const previousLog = process.env.OPENCODE_SMART_COMPACTING_LOG
  const previousConfig = process.env.OPENCODE_SMART_COMPACTING_CONFIG
  process.env.OPENCODE_SMART_COMPACTING_LOG = logPath
  try {
    return await run(logPath, dir)
  } finally {
    if (previousLog === undefined) delete process.env.OPENCODE_SMART_COMPACTING_LOG
    else process.env.OPENCODE_SMART_COMPACTING_LOG = previousLog
    if (previousConfig === undefined) delete process.env.OPENCODE_SMART_COMPACTING_CONFIG
    else process.env.OPENCODE_SMART_COMPACTING_CONFIG = previousConfig
    rmSync(dir, { recursive: true, force: true })
  }
}

describe("retained informational log", () => {
  test("logFilePath defaults under the OpenCode data dir and honours the env override", () => {
    const previous = process.env.OPENCODE_SMART_COMPACTING_LOG
    try {
      delete process.env.OPENCODE_SMART_COMPACTING_LOG
      expect(logFilePath()).toBe(
        join(homedir(), ".local", "share", "opencode", "log", "smart-compacting.log"),
      )
      process.env.OPENCODE_SMART_COMPACTING_LOG = "~/custom/smart.log"
      expect(logFilePath()).toBe(join(homedir(), "custom/smart.log"))
      process.env.OPENCODE_SMART_COMPACTING_LOG = "/absolute/smart.log"
      expect(logFilePath()).toBe("/absolute/smart.log")
    } finally {
      if (previous === undefined) delete process.env.OPENCODE_SMART_COMPACTING_LOG
      else process.env.OPENCODE_SMART_COMPACTING_LOG = previous
    }
  })

  test("a config file with log true enables ISO-timestamped lines appended to the retained log", async () => {
    await withLogEnv(async (logPath, dir) => {
      const configFile = join(dir, "smart-compacting.json")
      writeFileSync(configFile, JSON.stringify({ log: true }))
      process.env.OPENCODE_SMART_COMPACTING_CONFIG = configFile
      const consoleLines: string[] = []
      const originalLog = console.log
      console.log = ((...args: unknown[]) => {
        consoleLines.push(args.map(String).join(" "))
      }) as typeof console.log
      try {
        expect(loadConfigFile(configFile)?.log).toBe(true)
        const context = await setup(undefined, {})
        await context.hooks.get("http.response")!({
          sessionID: "s1",
          model: MODEL,
          request: new Request("http://gateway.test/chat"),
          response: new Response("prompt is too long", { status: 413 }),
          kind: "primary",
        })
        await context.cleanup()

        expect(existsSync(logPath)).toBe(true)
        const lines = readFileSync(logPath, "utf8").trim().split("\n")
        expect(lines).toHaveLength(1)
        expect(lines[0]).toMatch(
          /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z \[smart-compacting\] recorded rejected request/,
        )
        expect(lines[0]).toContain('"limitClass":"unknown-size"')
        expect(consoleLines.some((line) => line === lines[0])).toBe(true)
      } finally {
        console.log = originalLog
      }
    })
  })

  test("substitution lines carry force and the compaction hook serve emits a line", async () => {
    await withLogEnv(async (logPath) => {
      const messages = makeTurns(4, 350)
      const storage = new Map<string, unknown>([
        [summaryStorageKey("s1"), seededSummary(MODEL, messages)],
        [requestStorageKey("s1"), warmState(MODEL, messages, NOW)],
        [summaryStorageKey("s2"), seededSummary(MODEL, messages)],
        [
          requestStorageKey("s2"),
          { ...warmState(MODEL, messages, NOW), force: true },
        ],
      ])
      const context = await setup(
        {
          triggerSize: 100,
          prepareMargin: 10,
          keepSize: 250,
          minTailTurns: 2,
          autoCompact: true,
          coldAfterHours: 4,
          now: () => NOW,
          log: true,
        },
        { storage, sessionMessages: new Map([["s1", [...messages]], ["s2", [...messages]]]) },
      )
      const plain = contextEvent({ sessionID: "s1", model: MODEL, messages: [...messages] })
      await callContextHook(context, plain)
      const forced = contextEvent({ sessionID: "s2", model: MODEL, messages: [...messages] })
      await callContextHook(context, forced)

      const compaction = {
        sessionID: "s1",
        model: MODEL,
        system: BASE_SYSTEM,
        messages: [...messages],
        tools: {},
      }
      await context.hooks.get("compaction")!(compaction)
      await context.cleanup()

      const lines = readFileSync(logPath, "utf8").trim().split("\n")
      const substitutionLines = lines.filter((line) => line.includes("substituted compacted request"))
      expect(substitutionLines).toHaveLength(2)
      expect(substitutionLines.some((line) => line.includes('"force":false'))).toBe(true)
      expect(substitutionLines.some((line) => line.includes('"force":true'))).toBe(true)
      for (const line of lines) {
        expect(line).toMatch(
          /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z \[smart-compacting\] /,
        )
      }
      const serveLines = lines.filter((line) => line.includes("compaction hook served held summary"))
      expect(serveLines).toHaveLength(1)
      expect(serveLines[0]).toContain('"sessionID":"s1"')
    })
  })

  test("rejection lines carry the token-limit, byte-limit, and unknown-size classes", async () => {
    await withLogEnv(async (logPath) => {
      const context = await setup(
        {
          triggerSize: 1000,
          prepareMargin: 100,
          keepSize: 500,
          minTailTurns: 2,
          now: () => NOW,
          log: true,
        },
        {},
      )
      const cases = [
        ["token", 400, '{"error":{"message":"more than 350,000 tokens"}}', "token-limit"],
        [
          "byte",
          400,
          "prompt is too long: 1784948 bytes > 1260291 maximum",
          "byte-limit",
        ],
        ["unknown", 413, "prompt is too long", "unknown-size"],
      ] as const
      for (const [sessionID, status, body] of cases) {
        await context.hooks.get("http.response")!({
          sessionID,
          model: MODEL,
          request: new Request("http://gateway.test/chat"),
          response: new Response(body, { status }),
          kind: "primary",
        })
      }
      await context.cleanup()

      const lines = readFileSync(logPath, "utf8").trim().split("\n")
      for (const [sessionID, , , limitClass] of cases) {
        const line = lines.find(
          (candidate) =>
            candidate.includes("recorded rejected request") &&
            candidate.includes(`"sessionID":"${sessionID}"`),
        )
        expect(line).toBeDefined()
        expect(line).toContain(`"limitClass":"${limitClass}"`)
      }
    })
  })

  test("warn, logError, and the config-load warning write nothing to the retained log", async () => {
    await withLogEnv(async (logPath, dir) => {
      writeFileSync(join(dir, "TESTING.md"), "b".repeat(65537))
      const warnings: string[] = []
      const errors: string[] = []
      const originalWarn = console.warn
      const originalError = console.error
      console.warn = ((...args: unknown[]) => {
        warnings.push(args.map(String).join(" "))
      }) as typeof console.warn
      console.error = ((...args: unknown[]) => {
        errors.push(args.map(String).join(" "))
      }) as typeof console.error
      try {
        const context = await setup(
          {
            triggerSize: 1000,
            prepareMargin: 100,
            keepSize: 500,
            minTailTurns: 2,
            now: () => NOW,
            log: true,
            pinEntries: { "guardrail.testing": "TESTING.md" },
          },
          { directory: dir },
        )
        // Trigger the pinned-entry warn helper.
        await callContextHook(
          context,
          contextEvent({ sessionID: "s1", model: MODEL, messages: makeTurns(2, 350) }),
        )
        // Trigger one info line so the retained file exists.
        await context.hooks.get("http.response")!({
          sessionID: "s1",
          model: MODEL,
          request: new Request("http://gateway.test/chat"),
          response: new Response("prompt is too long", { status: 413 }),
          kind: "primary",
        })
        // Trigger the logError helper through a failing request-state write.
        context.ctx.storage.set = async () => {
          throw new Error("boom")
        }
        await callContextHook(
          context,
          contextEvent({ sessionID: "s1", model: MODEL, messages: makeTurns(2, 350) }),
        )
        await context.cleanup()

        expect(warnings.some((line) => line.includes("skipping pinned entry"))).toBe(true)
        expect(errors.some((line) => line.includes("failed to persist request state"))).toBe(true)
        const text = readFileSync(logPath, "utf8")
        const lines = text.trim().split("\n")
        expect(lines).toHaveLength(1)
        expect(lines[0]).toContain("recorded rejected request")
        expect(text).not.toContain("skipping pinned entry")
        expect(text).not.toContain("failed to persist request state")
      } finally {
        console.warn = originalWarn
        console.error = originalError
      }

      // Config-load warning: no retained file is written at all.
      const badLog = join(dir, "config-warning.log")
      process.env.OPENCODE_SMART_COMPACTING_LOG = badLog
      const configFile = join(dir, "bad-config.json")
      writeFileSync(configFile, "{not json")
      process.env.OPENCODE_SMART_COMPACTING_CONFIG = configFile
      const configWarnings: string[] = []
      const originalConfigWarn = console.warn
      console.warn = ((...args: unknown[]) => {
        configWarnings.push(args.map(String).join(" "))
      }) as typeof console.warn
      try {
        const context = await setup(undefined, {})
        await context.cleanup()
        expect(configWarnings.some((line) => line.includes("config load failed"))).toBe(true)
        expect(existsSync(badLog)).toBe(false)
      } finally {
        console.warn = originalConfigWarn
      }
    })
  })
})

describe("request-state observability counters", () => {
  test("each row of the decision table sets lastDecision, lastDecisionAt, and the counters", async () => {
    const rows: Array<{
      force: boolean
      aboveTrigger: boolean
      autoCompact: boolean
      cold: boolean
      valid: boolean
      decision: string
      substitutions: number
      forcedSubstitutions: number
    }> = [
      {
        force: true,
        aboveTrigger: false,
        autoCompact: false,
        cold: false,
        valid: true,
        decision: "substituted",
        substitutions: 1,
        forcedSubstitutions: 1,
      },
      {
        force: true,
        aboveTrigger: false,
        autoCompact: false,
        cold: false,
        valid: false,
        decision: "skipped-no-summary",
        substitutions: 0,
        forcedSubstitutions: 0,
      },
      {
        force: false,
        aboveTrigger: false,
        autoCompact: false,
        cold: false,
        valid: false,
        decision: "skipped-below-trigger",
        substitutions: 0,
        forcedSubstitutions: 0,
      },
      {
        force: false,
        aboveTrigger: true,
        autoCompact: true,
        cold: false,
        valid: true,
        decision: "substituted",
        substitutions: 1,
        forcedSubstitutions: 0,
      },
      {
        force: false,
        aboveTrigger: true,
        autoCompact: true,
        cold: false,
        valid: false,
        decision: "skipped-no-summary",
        substitutions: 0,
        forcedSubstitutions: 0,
      },
      {
        force: false,
        aboveTrigger: true,
        autoCompact: false,
        cold: true,
        valid: true,
        decision: "substituted",
        substitutions: 1,
        forcedSubstitutions: 0,
      },
      {
        force: false,
        aboveTrigger: true,
        autoCompact: false,
        cold: true,
        valid: false,
        decision: "skipped-no-summary",
        substitutions: 0,
        forcedSubstitutions: 0,
      },
      {
        force: false,
        aboveTrigger: true,
        autoCompact: false,
        cold: false,
        valid: true,
        decision: "skipped-warm",
        substitutions: 0,
        forcedSubstitutions: 0,
      },
    ]

    const originalError = console.error
    console.error = (() => {}) as typeof console.error
    try {
      for (const row of rows) {
        const messages = makeTurns(4, 350)
        const storage = new Map<string, unknown>()
        if (row.valid) storage.set(summaryStorageKey("s1"), seededSummary(MODEL, messages))
        const state: Record<string, unknown> = {}
        if (row.force) state.force = true
        if (!row.cold) Object.assign(state, warmState(MODEL, messages, NOW))
        if (Object.keys(state).length > 0) storage.set(requestStorageKey("s1"), state)
        const context = await setup(
          {
            triggerSize: row.aboveTrigger ? 100 : 100_000,
            prepareMargin: 10,
            keepSize: 250,
            minTailTurns: 2,
            autoCompact: row.autoCompact,
            coldAfterHours: 4,
            now: () => NOW,
            log: false,
          },
          {
            storage,
            generate: () => ({ text: "" }),
            sessionMessages: new Map([["s1", [...messages]]]),
          },
        )
        const event = contextEvent({
          sessionID: "s1",
          model: MODEL,
          messages: [...messages],
        })
        await callContextHook(context, event)
        const persisted = context.storageMap.get(requestStorageKey("s1")) as any
        await context.cleanup()

        const label = JSON.stringify(row)
        expect(`${label} decision=${persisted.lastDecision}`).toBe(
          `${label} decision=${row.decision}`,
        )
        expect(persisted.lastDecisionAt).toBe(NOW)
        expect(persisted.substitutions).toBe(row.substitutions)
        expect(persisted.forcedSubstitutions).toBe(row.forcedSubstitutions)
      }
    } finally {
      console.error = originalError
    }
  })

  test("a compaction serve increments compactionHookServes and early returns leave it unchanged", async () => {
    const messages = makeTurns(5, 350)
    const storage = new Map<string, unknown>([
      [summaryStorageKey("s1"), seededSummary(MODEL, messages, 6)],
      [requestStorageKey("s1"), warmState(MODEL, messages, NOW)],
      [summaryStorageKey("s3"), seededSummary(MODEL, messages, 6)],
      [requestStorageKey("s3"), { lastRequestAt: NOW, compactionHookServes: 5 }],
    ])
    const context = await setup(
      {
        triggerSize: 1000,
        prepareMargin: 100,
        keepSize: 500,
        minTailTurns: 2,
        autoCompact: false,
        now: () => NOW,
        log: false,
      },
      { storage },
    )
    const compactionEvent = (sessionID: string, list: any[]) => ({
      sessionID,
      model: MODEL,
      system: BASE_SYSTEM,
      messages: list,
      tools: {},
    })

    // No held summary: early return leaves the counter absent.
    const noSummary = compactionEvent("s2", messages)
    await context.hooks.get("compaction")!(noSummary)
    expect((noSummary as any).result).toBeUndefined()
    expect(context.storageMap.has(requestStorageKey("s2"))).toBe(false)

    // Held summary not fresh: early return leaves the counter unchanged.
    const stale = compactionEvent("s3", makeTurns(7, 350))
    // s3 holds a summary for the 5-turn prefix; the longer tail leaves a gap.
    await context.hooks.get("compaction")!(stale)
    expect((stale as any).result).toBeUndefined()
    expect((context.storageMap.get(requestStorageKey("s3")) as any).compactionHookServes).toBe(5)

    // Two serves increment the counter twice and preserve other state fields.
    const first = compactionEvent("s1", messages)
    await context.hooks.get("compaction")!(first)
    expect((first as any).result).toEqual({ summary: "SEEDED SUMMARY" })
    expect((context.storageMap.get(requestStorageKey("s1")) as any).compactionHookServes).toBe(1)
    await context.hooks.get("compaction")!(compactionEvent("s1", messages))
    expect((context.storageMap.get(requestStorageKey("s1")) as any).compactionHookServes).toBe(2)
    await context.cleanup()
  })

  test("a counter write preserves force, lastRejectionAt, and lastRequestAt", async () => {
    const messages = makeTurns(4, 350)
    const state = {
      ...warmState(MODEL, messages, NOW),
      force: true,
      lastRejectionAt: 999_000,
    }
    const context = await setup(
      {
        triggerSize: 100_000,
        prepareMargin: 100,
        keepSize: 250,
        minTailTurns: 2,
        autoCompact: false,
        coldAfterHours: 4,
        now: () => NOW,
        log: false,
      },
      {
        storage: new Map<string, unknown>([
          [requestStorageKey("s1"), state],
          [summaryStorageKey("s2"), seededSummary(MODEL, messages)],
          [requestStorageKey("s2"), state],
        ]),
      },
    )

    // Context-hook counter write with no substitution keeps the force flag.
    const event = contextEvent({ sessionID: "s1", model: MODEL, messages: [...messages] })
    await callContextHook(context, event)
    const afterContext = context.storageMap.get(requestStorageKey("s1")) as any
    expect(afterContext.force).toBe(true)
    expect(afterContext.lastRejectionAt).toBe(999_000)
    expect(afterContext.lastRequestAt).toBe(NOW)
    expect(afterContext.lastDecision).toBe("skipped-no-summary")
    expect(afterContext.lastDecisionAt).toBe(NOW)

    // Compaction-hook counter write keeps the same fields.
    const compaction = {
      sessionID: "s2",
      model: MODEL,
      system: BASE_SYSTEM,
      messages: [...messages],
      tools: {},
    }
    await context.hooks.get("compaction")!(compaction)
    const afterCompaction = context.storageMap.get(requestStorageKey("s2")) as any
    expect(afterCompaction.compactionHookServes).toBe(1)
    expect(afterCompaction.force).toBe(true)
    expect(afterCompaction.lastRejectionAt).toBe(999_000)
    expect(afterCompaction.lastRequestAt).toBe(NOW - 1000)
    await context.cleanup()
  })
})
