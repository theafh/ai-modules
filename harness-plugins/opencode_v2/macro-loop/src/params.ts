/**
 * The one `--param key=value` parser the CLI and the `/macro` command share.
 */

/**
 * Collect every `--param key=value` into one map. A malformed pair is an
 * error, because a silently dropped value would run the spec with a stale one.
 */
export function parseParamFlags(values: readonly string[] = []): Record<string, string> {
  const params: Record<string, string> = {}
  for (const value of values) {
    const eq = value.indexOf("=")
    if (eq <= 0) throw new Error(`--param '${value}' is not key=value`)
    params[value.slice(0, eq)] = value.slice(eq + 1)
  }
  return params
}
