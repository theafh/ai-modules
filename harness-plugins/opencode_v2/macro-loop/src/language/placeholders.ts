/**
 * The one `$name` placeholder grammar shared by the parser and every
 * substitution site.
 *
 * A placeholder is `$` followed by an identifier. `\$` is the escape for a
 * literal `$`, and a `$` not followed by an identifier character is already
 * literal, so neither is a placeholder and neither needs an escape.
 */

/** A `$name` occurrence found in one string. */
export interface Placeholder {
  /** The bare name, without the leading `$`. */
  readonly name: string
  /** The index of the `$` in the scanned string. */
  readonly index: number
}

const NAME_PATTERN = /[A-Za-z_][A-Za-z0-9_]*/y

/** The identifier that starts at `index`, or null when none does. */
function nameAt(text: string, index: number): string | null {
  NAME_PATTERN.lastIndex = index
  const match = NAME_PATTERN.exec(text)
  return match === null ? null : match[0]
}

/** Every unescaped `$name` occurrence in `text`, in order. */
export function findPlaceholders(text: string): Placeholder[] {
  const found: Placeholder[] = []
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\\" && text[i + 1] === "$") {
      i++
      continue
    }
    if (text[i] !== "$") continue
    const name = nameAt(text, i + 1)
    if (name === null) continue
    found.push({ name, index: i })
  }
  return found
}

/** Whether `text` carries at least one placeholder. */
export function hasPlaceholder(text: string): boolean {
  return findPlaceholders(text).length > 0
}

/**
 * Replace every placeholder with `resolve`'s value and unescape `\$` to `$`.
 * `resolve` returns null for a name it cannot resolve; that leaves the
 * placeholder untouched so the caller can decide how to fail.
 */
export function substitute(
  text: string,
  resolve: (name: string) => string | null,
): string {
  let out = ""
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === "\\" && text[i + 1] === "$") {
      out += "$"
      i++
      continue
    }
    if (ch === "$") {
      const name = nameAt(text, i + 1)
      if (name !== null) {
        const value = resolve(name)
        if (value !== null) {
          out += value
          i += name.length
          continue
        }
      }
    }
    out += ch
  }
  return out
}
