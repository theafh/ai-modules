/**
 * The macro-loop plugin entry. The server part is wired in `./index.ts`, which
 * the core-runtime task fills in; this module exists so the package resolves
 * while the language, error-policy, and inbox modules land first.
 */

import { Plugin } from "@opencode/plugin"

export default Plugin.define({
  id: "macro-loop",
  setup: () => {},
})
