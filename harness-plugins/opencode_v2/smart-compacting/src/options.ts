import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

export const DEFAULT_PIN_ENTRIES: Readonly<Record<string, string>> = {
  "guardrail.charter": "CHARTER.md",
  "guardrail.architecture": "ARCHITECTURE.md",
  "guardrail.testing": "TESTING.md",
  "guardrail.security": "SECURITY.md",
}

export interface SmartCompactingOptions {
  /** Whole-request token budget that arms the plugin. */
  triggerSize: number
  /** Largest full-turn suffix kept verbatim. */
  keepSize: number
  /** Largest held summary, in estimated tokens; an over-cap summary is regenerated or withheld. */
  summarySize: number
  /** Apply at the trigger regardless of cache warmth. */
  autoCompact: boolean
  /** New tokens added at once by a warm request that arm substitution. */
  newTokenTriggerSize: number
  /** How far below the trigger background preparation starts. */
  prepareMargin: number
  /** Idle hours after which a request is treated as cold. */
  coldAfterHours: number
  /** Idle hours after which a request key is swept from storage. */
  requestKeyTtlHours: number
  /** Fewest full turns the kept tail may hold. */
  minTailTurns: number
  /** Map from instruction entry key to a file path under the project directory. */
  pinEntries: Record<string, string>
  /** Clock override for tests. */
  now?: () => number
  /** Enable informational logging. */
  log?: boolean
}

export interface SmartCompactingFileConfig {
  triggerSize?: number
  keepSize?: number
  summarySize?: number
  autoCompact?: boolean
  newTokenTriggerSize?: number
  prepareMargin?: number
  coldAfterHours?: number
  requestKeyTtlHours?: number
  minTailTurns?: number
  pinEntries?: Record<string, string>
  log?: boolean
}

export const DEFAULT_OPTIONS: Readonly<SmartCompactingOptions> = {
  triggerSize: 280000,
  keepSize: 60000,
  summarySize: 60000,
  autoCompact: false,
  newTokenTriggerSize: 350000,
  prepareMargin: 40000,
  coldAfterHours: 4,
  requestKeyTtlHours: 168,
  minTailTurns: 2,
  pinEntries: { ...DEFAULT_PIN_ENTRIES },
}

/** The dedicated configuration file path for a deployed copy. */
export function configFilePath(): string {
  const explicit = process.env.OPENCODE_SMART_COMPACTING_CONFIG
  if (explicit) return explicit.startsWith("~") ? join(homedir(), explicit.slice(1)) : explicit
  return join(homedir(), ".config", "opencode", "smart-compacting.json")
}

/** The retained log file path for the plugin's informational lines. */
export function logFilePath(): string {
  const explicit = process.env.OPENCODE_SMART_COMPACTING_LOG
  if (explicit) return explicit.startsWith("~") ? join(homedir(), explicit.slice(1)) : explicit
  return join(homedir(), ".local", "share", "opencode", "log", "smart-compacting.log")
}

/** Loads the plugin configuration file when it exists. */
export function loadConfigFile(
  filePath = configFilePath(),
): SmartCompactingFileConfig | undefined {
  if (!existsSync(filePath)) return undefined
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("config must be a JSON object")
    }
    return parsed as SmartCompactingFileConfig
  } catch (error) {
    throw new Error(
      `Failed to read ${filePath}: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

/**
 * Resolves the effective options. `ctx.options` wins when present, which is the
 * source-install path; when it is absent the dedicated config file overrides
 * the defaults, which is the deployed-copy path. `pinEntries` merges over the
 * default guardrail set so a user can add a `spec` entry without losing them.
 */
export function resolveOptions(
  ctxOptions?: Partial<SmartCompactingOptions>,
  fileConfig?: SmartCompactingFileConfig,
): SmartCompactingOptions {
  const source: Partial<SmartCompactingOptions> =
    ctxOptions !== undefined ? ctxOptions : (fileConfig ?? {})
  const pinEntries: Record<string, string> = {
    ...DEFAULT_PIN_ENTRIES,
    ...(source.pinEntries ?? {}),
  }
  return {
    triggerSize: source.triggerSize ?? DEFAULT_OPTIONS.triggerSize,
    keepSize: source.keepSize ?? DEFAULT_OPTIONS.keepSize,
    summarySize: source.summarySize ?? DEFAULT_OPTIONS.summarySize,
    autoCompact: source.autoCompact ?? DEFAULT_OPTIONS.autoCompact,
    newTokenTriggerSize: source.newTokenTriggerSize ?? DEFAULT_OPTIONS.newTokenTriggerSize,
    prepareMargin: source.prepareMargin ?? DEFAULT_OPTIONS.prepareMargin,
    coldAfterHours: source.coldAfterHours ?? DEFAULT_OPTIONS.coldAfterHours,
    requestKeyTtlHours: source.requestKeyTtlHours ?? DEFAULT_OPTIONS.requestKeyTtlHours,
    minTailTurns: source.minTailTurns ?? DEFAULT_OPTIONS.minTailTurns,
    pinEntries,
    now: source.now,
    log: source.log,
  }
}
