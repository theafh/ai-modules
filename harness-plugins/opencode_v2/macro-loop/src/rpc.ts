/**
 * The `macro` RPC definition and its handlers. A TUI or desktop client drives
 * the same operations as the CLI through this surface.
 */

import type { Rpc } from "@opencode/plugin"
import { formatRegistryReport, recoveryHintOf } from "./registry.js"
import type { MacroService } from "./service.js"
import { rowFieldsOf, summaryFrom } from "./summary.js"

const objectSchema = { type: "object", additionalProperties: true } as const

const emptySchema = { type: "object", properties: {}, additionalProperties: false } as const

const stringSchema = { type: "string" } as const

/** The one RPC definition the server registers and a client calls. */
export const macroRpc = {
  id: "macro-loop",
  methods: {
    run: {
      input: {
        type: "object",
        properties: {
          spec: stringSchema,
          agent: stringSchema,
          repo: stringSchema,
          originSessionID: { type: ["string", "null"] },
          params: {
            type: "object",
            additionalProperties: stringSchema,
          },
        },
        required: ["spec", "agent"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: { runId: stringSchema },
        required: ["runId"],
        additionalProperties: false,
      },
    },
    status: { input: objectSchema, output: objectSchema },
    list: { input: objectSchema, output: objectSchema },
    pause: { input: objectSchema, output: objectSchema },
    stop: { input: objectSchema, output: objectSchema },
    resume: { input: objectSchema, output: objectSchema },
    requeue: { input: objectSchema, output: objectSchema },
    budget: { input: objectSchema, output: objectSchema },
    message: { input: objectSchema, output: objectSchema },
    answer: { input: objectSchema, output: objectSchema },
    logs: { input: objectSchema, output: objectSchema },
    stats: { input: objectSchema, output: objectSchema },
    registry: { input: objectSchema, output: objectSchema },
    summary: { input: objectSchema, output: objectSchema },
    runs: { input: objectSchema, output: objectSchema },
  },
  events: {
    changed: { schema: emptySchema },
  },
} satisfies Rpc.PortableDefinition

export type MacroRpc = typeof macroRpc

/** Bind the service to the RPC handlers `ctx.rpc.register` expects. */
export function rpcHandlers(service: MacroService) {
  type RunInput = Parameters<MacroService["run"]>[0]
  type StatusInput = Parameters<MacroService["status"]>[0]
  type ListInput = Parameters<MacroService["list"]>[0]
  type PauseInput = Parameters<MacroService["pause"]>[0]
  type StopInput = Parameters<MacroService["stop"]>[0]
  type ResumeInput = Parameters<MacroService["resume"]>[0]
  type RequeueInput = Parameters<MacroService["requeue"]>[0]
  type BudgetInput = Parameters<MacroService["budget"]>[0]
  type MessageInput = Parameters<MacroService["message"]>[0]
  type AnswerInput = Parameters<MacroService["answer"]>[0]
  type LogsInput = Parameters<MacroService["logs"]>[0]
  type StatsInput = Parameters<MacroService["stats"]>[0]
  type RegistryInput = Parameters<MacroService["registry"]>[0]

  return {
    run: async (input: unknown) => service.run(input as RunInput),
    status: async (input: unknown) => service.status(input as StatusInput),
    list: async (input: unknown) => ({ runs: service.list(input as ListInput) }),
    pause: async (input: unknown) => service.pause(input as PauseInput),
    stop: async (input: unknown) => service.stop(input as StopInput),
    resume: async (input: unknown) => service.resume(input as ResumeInput),
    requeue: async (input: unknown) => service.requeue(input as RequeueInput),
    budget: async (input: unknown) => service.budget(input as BudgetInput),
    message: async (input: unknown) => service.message(input as MessageInput),
    answer: async (input: unknown) => service.answerAndWake(input as AnswerInput),
    logs: async (input: unknown) => ({ lines: service.logs(input as LogsInput) }),
    // The success result already carries `{ text, summary }`, and the `{ error }`
    // result is an object too, so the declared object output needs no wrapping.
    stats: async (input: unknown) => service.stats(input as StatsInput),
    registry: async (input: unknown) => ({
      text: formatRegistryReport(service.registry(input as RegistryInput)),
    }),
    // The bar polls only its counts and health, never the full report.
    summary: async (input: unknown) => summaryFrom(service.registry(input as RegistryInput)),
    // The flyout reads the structured entries, one hint per run, and each run's
    // row fields computed once here so the desktop stays a thin renderer. Both
    // use the report's own `now` so the hint matches the liveness it explains.
    // The hint is worded for the tool surface, the one a desktop user can call.
    runs: async (input: unknown) => {
      const report = service.registry(input as RegistryInput)
      const hints: Record<string, string | null> = {}
      for (const entry of report.entries) {
        hints[entry.runId] = recoveryHintOf(entry, report.now, "tool")
      }
      const rows = report.entries.map((entry) =>
        rowFieldsOf(entry, report.now, hints[entry.runId] ?? null),
      )
      return { report, hints, rows }
    },
  }
}
