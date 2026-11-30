/**
 * The RPC transport the CLI uses for the two commands that need the plugin
 * server process: `run` (which reaches `startRun` through the RPC) and `resume`
 * (which re-registers a paused run before its control file is read).
 */

import { OpenCode } from "@opencode/client"
import { Service, headers } from "@opencode/client/service"
import { macroRpc } from "./rpc.js"

/** Connect to a running OpenCode server and bind the `macro` RPC surface. */
export async function connect(serverUrl?: string) {
  if (serverUrl) {
    const client = OpenCode.make({ baseUrl: serverUrl })
    return client.rpc(macroRpc)
  }
  const endpoint = await Service.discover()
  if (!endpoint) {
    throw new Error("no running OpenCode server; start one or pass --server URL")
  }
  const client = OpenCode.make({ baseUrl: endpoint.url, headers: headers(endpoint) })
  return client.rpc(macroRpc)
}
