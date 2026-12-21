/**
 * Render an AST back to canonical source, so `parse(render(ast))` yields an
 * equal AST and a spec can be printed for review.
 */

import { formatDuration, type MacroAst, type MacroNode, type Selector } from "./ast.js"

function renderSelector(selector: Selector): string {
  const args = Object.entries(selector.args)
    .map(([key, value]) => `${key}=${value}`)
    .join(" ")
  return `${selector.kind}(${args})`
}

function renderNode(node: MacroNode, indent: string): string[] {
  const inner = `${indent}  `
  switch (node.kind) {
    case "step": {
      if (node.verb === "prompt") {
        const instruction = (node.args[0] ?? "").replace(/"/g, '\\"')
        return [
          `${indent}step prompt "${instruction}" on_error ${node.on_error} bound=${node.bound}`,
        ]
      }
      const head = node.verb === "custom" ? `step custom ${node.skill ?? ""}` : `step ${node.verb}`
      const args = node.args.length > 0 ? ` ${node.args.join(" ")}` : ""
      return [`${indent}${head}${args} on_error ${node.on_error} bound=${node.bound}`]
    }
    case "command": {
      const cwd = node.cwd !== undefined ? ` cwd=${node.cwd}` : ""
      const command = node.command.replace(/\\/g, "\\\\").replace(/"/g, '\\"')
      return [
        `${indent}command shell=${node.shell}${cwd} on_error ${node.on_error} bound=${node.bound} "${command}"`,
      ]
    }
    case "ask":
      return [`${indent}ask "${node.text.replace(/"/g, '\\"')}"`]
    case "checkpoint":
      return [`${indent}checkpoint`]
    case "foreach": {
      const width =
        node.parallel !== undefined && node.parallel !== 1 ? ` parallel ${node.parallel}` : ""
      const lines = [`${indent}foreach ${renderSelector(node.selector)} as ${node.var}${width}`]
      for (const child of node.body) lines.push(...renderNode(child, inner))
      lines.push(`${indent}end`)
      return lines
    }
    case "worktree": {
      const retain = node.retain === true ? " retain" : ""
      const lines = [`${indent}worktree ${node.name}${retain}`]
      for (const child of node.body) lines.push(...renderNode(child, inner))
      lines.push(`${indent}end`)
      return lines
    }
    case "repeat": {
      const lines = [`${indent}repeat max_rounds=${node.max_rounds} on_unmet ${node.on_unmet}`]
      for (const child of node.body) lines.push(...renderNode(child, inner))
      lines.push(`${indent}until ${node.until}`)
      return lines
    }
    case "do": {
      const cap = node.max_rounds !== undefined ? ` max_rounds=${node.max_rounds}` : ""
      const lines = [
        `${indent}do ${renderSelector(node.selector)} as ${node.var}${cap} on_unmet ${node.on_unmet}`,
      ]
      for (const child of node.body) lines.push(...renderNode(child, inner))
      lines.push(`${indent}until ${node.until}`)
      return lines
    }
  }
}

/** Serialize an AST to canonical macro source. */
export function render(ast: MacroAst): string {
  const budget = ast.budget
  const lines = [`macro ${ast.name}`]
  for (const param of ast.params) {
    const value = param.default?.replace(/"/g, '\\"')
    lines.push(value === undefined ? `param ${param.name}` : `param ${param.name} default="${value}"`)
  }
  lines.push(
    `budget iterations=${budget.iterations} wallclock=${formatDuration(budget.wallclock)} tokens=${
      budget.tokens === null ? "unbounded" : String(budget.tokens)
    } consecutive_errors=${budget.consecutive_errors} reminder_minutes=${budget.reminder_minutes}`,
  )
  for (const node of ast.body) lines.push(...renderNode(node, ""))
  return `${lines.join("\n")}\n`
}
