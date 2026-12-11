---
description: "Give the macro-loop GUI a real DOM wiring test: a click on the open control reaches StatusBarBody's onOpen and the opened dialog's close button closes the flyout."
scope: harness-plugins/opencode_v2/macro-loop
created: 2026-12-11T06:50:44Z
updated: 2026-12-11T06:50:44Z
status: open
reported-by: Andreas Hoffmann
---

# Prove the macro-loop bar's click-to-dialog wiring in a DOM

## Goal

`test/panel.test.ts` observes that a click on the bar's open control reaches `StatusBarBody`'s `onOpen` prop and that the opened dialog's close button closes the flyout, by rendering the real component into a DOM and dispatching real clicks. The current source-substring check proves only that literals exist in `src/gui.tsx`, so a reordered or dead handler still passes.

## Context

- The check to replace is the test `"binds the open control and the dialog frame in the source"` in `test/panel.test.ts`. It reads `src/gui.tsx` as text and asserts six substrings (`on:click={() => props.onOpen()}`, `ctx.dialogs.open((dialog) => (`, `<ctx.ui.Dialog`, `title="Macro loop"`, `<StatusFlyout client={macroClient} />`, `onClick={dialog.close}`). It cannot observe the wiring it names.
- `src/gui.tsx` is Solid JSX. `vite.config.ts` compiles it with `gui({ outFile: "dist/gui.cjs" })` from `@opencode/plugin/gui/vite`, the same Solid JSX transform that produces the committed `dist/gui.cjs`. The test loads the source through Vite's SSR module runner (`createServer` + `ssrLoadModule("/src/gui.tsx")`) because the test runner's own JSX transform is not Solid's.
- A DOM harness therefore needs two things at once: a DOM environment (happy-dom or jsdom) and that Solid JSX transform. `renderToString` from `solid-js/web` serialises no event handler, so the existing render path cannot dispatch a click.
- The package declares no DOM test dependency, and no other package under `harness-plugins/` carries one. Adding happy-dom or jsdom as a devDependency plus a `bunfig.toml` preload is a package-wide capability, which is why it was carried as its own task rather than folded into the status-bar-flyout change.
- The production seams already exist: `StatusBarBody` takes `onOpen` as a prop (`src/gui.tsx:204`), and `StatusBar`'s `open` callback calls `ctx.dialogs.open((dialog) => <ctx.ui.Dialog … footer={<ctx.ui.Button onClick={dialog.close}>Close</ctx.ui.Button>}>…</ctx.ui.Dialog>)` (`src/gui.tsx:186-197`). No production seam needs to be added for the click-to-`onOpen` case; only the DOM is missing.
- The dialog-open and dialog-close assertions need a stub plugin context: `StatusBar` reads `usePlugin()`, `ctx.servers.list()`/`get()`, and `ctx.dialogs.open()`. A test context can supply those without a live server.

## Approach

1. **Add the DOM environment.** Add `happy-dom` (or `jsdom`) as a devDependency of `harness-plugins/opencode_v2/macro-loop`, with a `bunfig.toml` preload that installs the DOM globals before the suite runs. Refresh `harness-plugins/opencode_v2/bun.lock` from the workspace root.
2. **Keep the Solid JSX transform.** Load `src/gui.tsx` through the same Vite pipeline the test already builds (`createServer` with `vite.config.ts` and `ssrLoadModule`), or render the module's components into the DOM through that pipeline, so the component under test is the real source rather than a hand-built stand-in.
3. **Drive the click at the stub.** Render `StatusBarBody` into the DOM with a stub `onOpen`, locate the open control, dispatch a real click, and assert the stub received it.
4. **Open and close the dialog.** Render `StatusBar` with a stub plugin context whose `dialogs.open` captures the render callback and whose `ui.Dialog` and `ui.Button` render real elements, click the open control, assert the dialog opened around `StatusFlyout`, click its `Close` button, and assert the dialog closed. Add the minimum context seam only if the stub cannot reach the component otherwise.
5. **Retire the substring check.** Replace the six source-substring assertions with the behavioural assertions above. Keep the dialog-frame coverage they carried (the frame's title and the footer close control) through the DOM assertions.

**Out of scope:** changing the bar's polling, the flyout's data flow, or the production components; adding a DOM environment to any other plugin package.

## Acceptance

1. A test renders the bar into a DOM and dispatches a real click on the open control, and a stub `onOpen` receives that click.
2. A test opens the flyout dialog from the bar and asserts that the dialog's close button closes it.
3. The source-substring assertions in the test `"binds the open control and the dialog frame in the source"` are gone; no remaining assertion for this wiring merely matches source text.
4. `bun test`, `bun run typecheck`, `make plugin-test`, and `make lint` pass in the package.
