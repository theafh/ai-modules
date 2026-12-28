import { Plugin } from "@opencode/plugin"
import {
  applyDecision,
  evaluateSpinGuard,
  hasAgentSpinnerSkillLoad,
  isAgentSpinnerSkillCall,
  recordAgentSpinnerSkillLoad,
  type SkillLoadStore,
} from "./src/guard.js"

/**
 * Enforces the agent_spinner load-before-spawn order on OpenCode 2.
 *
 * `tool.execute.before` records each `skill` call that names `agent_spinner`
 * for its session, persisted through `ctx.storage` so the record survives a
 * plugin process restart. `permission.evaluate` denies a `subagent` call from a
 * `spin` session, or from any session with that record, while no open
 * `.agent_spinner/run.json` exists at the repository root, except the pre-run
 * probe spawn carved out by a pending `probe:*` row in
 * `.agent_spinner/roster.tsv`. Every other event is left untouched, so
 * configured rules keep whatever effect they produced.
 */
export default Plugin.define({
  id: "agent-spinner-guard",
  async setup(context) {
    const cwd = context.location.directory
    const storage = context.storage as SkillLoadStore
    // In-process fallback when the storage write fails; storage remains the
    // durable record across plugin restarts.
    const loadedSessions = new Set<string>()

    await context.tool.hook("execute.before", async (event) => {
      if (!isAgentSpinnerSkillCall(event.tool, event.input)) return
      try {
        await recordAgentSpinnerSkillLoad(storage, event.tool, event.sessionID, event.input)
      } catch {
        loadedSessions.add(event.sessionID)
      }
    })

    await context.permission.hook("evaluate", async (event) => {
      if (event.action !== "subagent") return
      try {
        const sessionLoaded =
          event.sessionID !== undefined &&
          (loadedSessions.has(event.sessionID) ||
            (await hasAgentSpinnerSkillLoad(storage, event.sessionID)))
        applyDecision(
          event,
          evaluateSpinGuard(
            {
              action: event.action,
              agent: event.agent,
              sessionID: event.sessionID,
              resources: event.resources,
            },
            cwd,
            { sessionLoadedAgentSpinner: sessionLoaded },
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
