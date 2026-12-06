import { describe, expect, test } from "bun:test"
import rootEntry from "../index.js"
import pluginEntry from "../src/index.js"

// The package root `index.ts` is the `exports["."]` target, so a drifted
// re-export would ship a plugin the source never defined. Import both and hold
// them to the same object instead of checking that the file exists.
describe("the package root entry", () => {
  test("re-exports the plugin the source defines", () => {
    expect(rootEntry).toBe(pluginEntry)
  })
})
