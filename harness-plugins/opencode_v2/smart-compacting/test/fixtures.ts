import { assistantMessage, callContextHook, contextEvent, userMessage } from "./helpers.js"

/** Builds n two-message turns, each message padded to `bytes` ASCII bytes. */
export function makeTurns(n: number, bytes: number, prefix = "TURN"): any[] {
  const messages: any[] = []
  for (let turn = 0; turn < n; turn += 1) {
    const padding = "a".repeat(bytes)
    messages.push(userMessage(`${prefix}-${turn}-user ${padding}`, `u${turn}`))
    messages.push(assistantMessage(`${prefix}-${turn}-assistant ${padding}`, `a${turn}`))
  }
  return messages
}

export const BASE_SYSTEM = [{ type: "text", text: "BASE SYSTEM" }]

export async function prepareSession(
  context: any,
  sessionID: string,
  messages: any[],
  model: any = { providerID: "gateway", id: "model-a" },
  system: any[] = BASE_SYSTEM,
): Promise<any> {
  // The first context call is cold (no recorded prior request) and prepares a
  // summary through the bounded cold refresh; the second, with the same
  // fingerprint, is warm and the following session.step.ended reuses it.
  const first = contextEvent({ sessionID, model, system, messages })
  await callContextHook(context, first)
  const event = contextEvent({ sessionID, model, system, messages })
  await callContextHook(context, event)
  await context.emit("session.step.ended", sessionID)
  return event
}
