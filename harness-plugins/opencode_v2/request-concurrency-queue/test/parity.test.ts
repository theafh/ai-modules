import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { measureRequest, tokenCosts } from "../src/index.js"
import type { RequestKind } from "../src/store.js"

interface ParityCase {
  name: string
  body: string
  cursor: { textBytes: number; images: number }
  safetyFactor: number
  imageTokens: number
  expected: {
    textBytes: number
    images: number
    kind: RequestKind
    newTokens: number
    contextTokens: number
  }
}

const fixture = JSON.parse(
  readFileSync(join(import.meta.dir, "fixtures", "token-parity.json"), "utf8"),
) as { cases: ParityCase[] }

describe("token accounting parity with the gateway", () => {
  for (const testCase of fixture.cases) {
    test(testCase.name, async () => {
      const request = new Request("https://example.test/chat", {
        method: "POST",
        body: testCase.body,
      })
      const measured = await measureRequest(request, () => {})
      expect(measured.measure).toEqual({
        textBytes: testCase.expected.textBytes,
        images: testCase.expected.images,
      })
      expect(
        tokenCosts(measured, testCase.cursor, testCase.safetyFactor),
      ).toEqual({
        kind: testCase.expected.kind,
        newTokens: testCase.expected.newTokens,
        contextTokens: testCase.expected.contextTokens,
      })
    })
  }
})
