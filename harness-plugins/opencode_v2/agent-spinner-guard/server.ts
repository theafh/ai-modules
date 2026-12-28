import { Plugin } from "@opencode/plugin"
import { applyDecision, evaluateSpinGuard } from "./src/guard.js"

/**
 * Enforces the spin agent's load-before-spawn order on OpenCode 2.
 *
 * Mounted on `permission.evaluate`: a `subagent` permission event from the
 * `spin` agent is denied while no open `.agent_spinner/run.json` exists at the
 * repository root, except the pre-run probe spawn carved out by a pending
 * `probe:*` row in `.agent_spinner/roster.tsv`. Every other event is left
 * untouched, so configured rules keep whatever effect they produced.
 */
export default Plugin.define({
  id: "agent-spinner-guard",
  async setup(context) {
    const cwd = context.location.directory

    await context.permission.hook("evaluate", async (event) => {
      try {
        applyDecision(
          event,
          evaluateSpinGuard(
            { action: event.action, agent: event.agent, resources: event.resources },
            cwd,
          ),
        )
      } catch {
        // A guard that cannot evaluate must not silently allow the spawn.
        event.effect = "deny"
        event.message =
          "agent-spinner-guard could not evaluate the subagent permission, so the action was blocked."
      }
    })

    return () => {}
  },
})
