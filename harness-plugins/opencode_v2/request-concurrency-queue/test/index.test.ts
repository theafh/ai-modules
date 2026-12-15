import { describe, expect, test } from "bun:test"
import { Buffer } from "node:buffer"
import { measureBody, measureRequest } from "../src/index.js"

// Request sizing is measured in UTF-8 bytes, so every expected value here is a
// byte count, not a JavaScript string length.

const url = "https://example.test/chat"
const noLog = () => {}

/** A POST request that carries no declared length, so its body is counted. */
const request = (body: BodyInit) => new Request(url, { method: "POST", body })

const byteLength = (text: string) => Buffer.byteLength(text, "utf8")

const dataUri = (chars: number) => `data:image/png;base64,${"A".repeat(chars)}`

function bodyWithImage(payload: string): string {
  return JSON.stringify({
    model: "test",
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: "hello" },
          { type: "image_url", image_url: { url: payload } },
        ],
      },
    ],
  })
}

describe("a body's text size is its actual UTF-8 byte count", () => {
  test("a body without a content-length header reports its raw UTF-8 bytes", async () => {
    const body = JSON.stringify({ text: "héllo → 世界" })
    const req = request(body)
    expect(req.headers.get("content-length")).toBeNull()
    expect(body.length).not.toBe(byteLength(body))

    expect(await measureBody(req, noLog)).toEqual({ textBytes: byteLength(body), images: 0 })
  })

  test("a declared content-length is never trusted", async () => {
    const body = JSON.stringify({ text: "hello" })
    const req = new Request(url, {
      method: "POST",
      body,
      headers: { "content-length": "500" },
    })
    expect(await measureBody(req, noLog)).toEqual({ textBytes: byteLength(body), images: 0 })
  })

  test("a body of exactly the scan threshold is still text-only", async () => {
    const body = " ".repeat(256_000)
    expect(byteLength(body)).toBe(256_000)
    expect(await measureBody(request(body), noLog)).toEqual({ textBytes: 256_000, images: 0 })
  })
})

describe("images are recognised only above the threshold and only where declared", () => {
  test("a declared data URI below the threshold is charged by its bytes", async () => {
    const payload = dataUri(40_000)
    const body = bodyWithImage(payload)
    expect(byteLength(body)).toBeLessThan(256_000)

    const measured = await measureBody(request(body), noLog)
    expect(measured).toEqual({ textBytes: byteLength(body), images: 0 })
  })

  test("a declared data URI above the threshold is an image and its bytes are subtracted", async () => {
    const payload = dataUri(300_000)
    const body = bodyWithImage(payload)
    expect(byteLength(body)).toBeGreaterThan(256_000)

    const measured = await measureBody(request(body), noLog)
    expect(measured.images).toBe(1)
    expect(measured.textBytes).toBe(byteLength(bodyWithImage("")))
  })

  test("an uppercase ;BASE64, marker still reaches the image walk", async () => {
    const payload = `data:image/png;BASE64,${"A".repeat(300_000)}`
    const body = bodyWithImage(payload)
    expect(byteLength(body)).toBeGreaterThan(256_000)
    const measured = await measureBody(request(body), noLog)
    expect(measured.images).toBe(1)
    expect(measured.textBytes).toBe(byteLength(bodyWithImage("")))
  })

  test("a non-image data URI above the threshold is not an image", async () => {
    const payload = `data:text/plain;base64,${"A".repeat(300_000)}`
    const body = bodyWithImage(payload)
    expect(byteLength(body)).toBeGreaterThan(256_000)
    const measured = await measureBody(request(body), noLog)
    expect(measured).toEqual({ textBytes: byteLength(body), images: 0 })
  })

  test("a bare base64 blob outside an image content part is not an image", async () => {
    const blob = "QUJD+/==".repeat(40_000)
    const body = JSON.stringify({ messages: [{ role: "user", content: blob }] })
    expect(byteLength(body)).toBeGreaterThan(256_000)
    const measured = await measureBody(request(body), noLog)
    expect(measured).toEqual({ textBytes: byteLength(body), images: 0 })
  })

  test("a bare base64 blob inside a declared image part is an image", async () => {
    const bare = "A".repeat(260_000)
    const body = JSON.stringify({
      messages: [
        {
          role: "user",
          content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: bare } }],
        },
      ],
    })
    expect(byteLength(body)).toBeGreaterThan(256_000)
    const measured = await measureBody(request(body), noLog)
    expect(measured.images).toBe(1)
    expect(measured.textBytes).toBe(byteLength(body) - byteLength(bare))
  })

  test("a JSON-escaped wrapped blob split across chunks is still recognised", async () => {
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
    let blob = ""
    for (let index = 0; index < 3_000; index += 1) blob += alphabet[index % alphabet.length]
    blob += "=="
    const lines: string[] = []
    for (let index = 0; index < blob.length; index += 64) lines.push(blob.slice(index, index + 64))
    const wrapped = lines.join("\n")
    const body = JSON.stringify({
      messages: [{ role: "user", content: [{ type: "image", data: wrapped }] }],
      pad: " ".repeat(260_000),
    }).replace("/", "\\/")

    expect(byteLength(body)).toBeGreaterThan(256_000)
    expect(body).toContain("\\n")
    expect(/[A-Za-z0-9+/=]{2048}/.test(body)).toBe(false)

    const bytes = new TextEncoder().encode(body)
    const cut = Math.floor(bytes.byteLength / 2)
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, cut))
        controller.enqueue(bytes.slice(cut))
        controller.close()
      },
    })
    const req = new Request(url, { method: "POST", body: stream })
    expect(req.headers.get("content-length")).toBeNull()

    const measured = await measureBody(req, noLog)
    expect(measured.images).toBe(1)
    expect(measured.textBytes).toBe(byteLength(body) - byteLength(wrapped))
  })

  test("malformed JSON above the threshold reports its raw byte length", async () => {
    const body = `{"messages":["${"x".repeat(300_000)}"`
    expect(byteLength(body)).toBeGreaterThan(256_000)
    expect(await measureBody(request(body), noLog)).toEqual({
      textBytes: byteLength(body),
      images: 0,
    })
  })
})

describe("measureRequest extracts the texts the title classifier reads", () => {
  test("system and first user text are extracted from a normal body", async () => {
    const body = JSON.stringify({
      system: "be brief",
      messages: [
        { role: "user", content: "generate a short title for this conversation" },
      ],
    })
    const measured = await measureRequest(request(body), noLog)
    expect(measured.systemText).toBe("be brief")
    expect(measured.firstUserText).toBe("generate a short title for this conversation")
  })
})

describe("a body that cannot be read", () => {
  test("measures as zero and logs", async () => {
    const logged: unknown[][] = []
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(new Error("broken body"))
      },
    })
    const measured = await measureBody(
      new Request(url, { method: "POST", body: stream }),
      (...args) => {
        logged.push(args)
      },
    )

    expect(measured).toEqual({ textBytes: 0, images: 0 })
    expect(logged).toHaveLength(1)
    expect(logged[0][0]).toBe("token estimate skipped")
  })
})
