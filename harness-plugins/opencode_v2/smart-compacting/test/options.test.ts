import { describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  DEFAULT_OPTIONS,
  DEFAULT_PIN_ENTRIES,
  loadConfigFile,
  resolveOptions,
} from "../src/options.js"
import { callContextHook, contextEvent, setup } from "./helpers.js"
import { makeTurns } from "./fixtures.js"

describe("options", () => {
  test("defaults apply with no configuration and pin the four guardrail documents", () => {
    const options = resolveOptions()
    expect(options.triggerSize).toBe(320000)
    expect(options.keepSize).toBe(60000)
    expect(options.autoCompact).toBe(false)
    expect(options.prepareMargin).toBe(40000)
    expect(options.coldAfterHours).toBe(4)
    expect(options.minTailTurns).toBe(2)
    expect(options.pinEntries).toEqual({
      "guardrail.charter": "CHARTER.md",
      "guardrail.architecture": "ARCHITECTURE.md",
      "guardrail.testing": "TESTING.md",
      "guardrail.security": "SECURITY.md",
    })
    expect(DEFAULT_OPTIONS.pinEntries).toEqual(DEFAULT_PIN_ENTRIES)
  })

  test("ctx.options overrides the defaults for a source install", () => {
    const options = resolveOptions({ triggerSize: 111000, autoCompact: true, keepSize: 5000 })
    expect(options.triggerSize).toBe(111000)
    expect(options.autoCompact).toBe(true)
    expect(options.keepSize).toBe(5000)
    expect(options.prepareMargin).toBe(DEFAULT_OPTIONS.prepareMargin)
    expect(options.coldAfterHours).toBe(DEFAULT_OPTIONS.coldAfterHours)
  })

  test("the config file overrides the defaults when ctx.options is absent", () => {
    const dir = mkdtempSync(join(tmpdir(), "smart-compacting-options-"))
    try {
      const file = join(dir, "config.json")
      writeFileSync(
        file,
        JSON.stringify({
          triggerSize: 222000,
          keepSize: 7000,
          autoCompact: true,
          pinEntries: { spec: "tasks/example.md" },
        }),
      )
      const loaded = loadConfigFile(file)
      const options = resolveOptions(undefined, loaded)
      expect(options.triggerSize).toBe(222000)
      expect(options.keepSize).toBe(7000)
      expect(options.autoCompact).toBe(true)
      expect(options.prepareMargin).toBe(DEFAULT_OPTIONS.prepareMargin)
      // A user-added spec entry keeps the default guardrail pins.
      expect(options.pinEntries.spec).toBe("tasks/example.md")
      expect(options.pinEntries["guardrail.charter"]).toBe("CHARTER.md")
      // When ctx.options is present the file is ignored.
      const overridden = resolveOptions({ triggerSize: 333000 }, loaded)
      expect(overridden.triggerSize).toBe(333000)
      expect(overridden.keepSize).toBe(DEFAULT_OPTIONS.keepSize)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("a deployed copy with no ctx.options reads the dedicated config file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "smart-compacting-config-file-"))
    const file = join(dir, "smart-compacting.json")
    const previous = process.env.OPENCODE_SMART_COMPACTING_CONFIG
    try {
      writeFileSync(
        file,
        JSON.stringify({
          triggerSize: 1000,
          prepareMargin: 100,
          keepSize: 500,
          minTailTurns: 2,
          autoCompact: true,
        }),
      )
      process.env.OPENCODE_SMART_COMPACTING_CONFIG = file
      const context = await setup(undefined, {
        directory: dir,
        generate: () => ({ text: "CONFIG FILE SUMMARY" }),
      })
      const messages = makeTurns(5, 350)
      const first = contextEvent({ sessionID: "s1", messages })
      await callContextHook(context, first)
      expect(first.messages).toEqual(messages)
      // A second matching context call makes the session warm before step end.
      const warm = contextEvent({ sessionID: "s1", messages })
      await callContextHook(context, warm)
      expect(warm.messages).toEqual(messages)
      await context.emit("session.step.ended", "s1")
      expect(context.generateCalls).toHaveLength(1)
      const second = contextEvent({ sessionID: "s1", messages })
      await callContextHook(context, second)
      expect(second.messages.length).toBeLessThan(messages.length)
      expect(second.system.some((part: any) => part.text === "CONFIG FILE SUMMARY")).toBe(true)
      await context.cleanup()
    } finally {
      if (previous === undefined) delete process.env.OPENCODE_SMART_COMPACTING_CONFIG
      else process.env.OPENCODE_SMART_COMPACTING_CONFIG = previous
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
