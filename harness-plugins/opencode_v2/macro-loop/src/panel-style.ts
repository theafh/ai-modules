/**
 * The CSS the macro-loop desktop surfaces register through the host's `Style`
 * registry: the window-bottom bar and the flyout it opens. The bar carries its
 * health as `data-health`, so one attribute drives the indicator colour instead
 * of a per-state class.
 */
export const PANEL_STYLE = `
.macro-loop-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-width: 0;
  height: 28px;
  padding: 0 10px;
  border: 0;
  border-top: 1px solid rgba(127, 127, 127, 0.25);
  background: rgba(127, 127, 127, 0.06);
  color: inherit;
  font: inherit;
  font-size: 11px;
  text-align: left;
  cursor: pointer;
}

.macro-loop-bar:hover {
  background: rgba(127, 127, 127, 0.12);
}

.macro-loop-bar:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: -2px;
}

.macro-loop-bar::after {
  content: "›";
  margin-left: auto;
  font-size: 14px;
  line-height: 1;
  opacity: 0.4;
}

.macro-loop-bar-label {
  flex: none;
  font-weight: 600;
  letter-spacing: 0.02em;
}

.macro-loop-bar-status {
  min-width: 0;
  overflow: hidden;
  font-variant-numeric: tabular-nums;
  opacity: 0.75;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.macro-loop-bar[data-health="green"]::before,
.macro-loop-bar[data-health="amber"]::before,
.macro-loop-bar[data-health="red"]::before {
  content: "";
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: 50%;
}

.macro-loop-bar[data-health="green"]::before {
  background: hsl(145 60% 42%);
}

.macro-loop-bar[data-health="amber"]::before {
  background: hsl(38 90% 55%);
}

.macro-loop-bar[data-health="red"]::before {
  background: hsl(0 70% 55%);
}

.macro-loop-flyout {
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: 62vh;
  padding: 8px 4px 12px;
  overflow-y: auto;
  font-size: 12px;
  line-height: 1.45;
}

.macro-loop-flyout-empty,
.macro-loop-flyout-unavailable {
  padding: 8px 4px;
  font-style: italic;
  opacity: 0.65;
}

.macro-loop-flyout-header,
.macro-loop-flyout-row {
  display: grid;
  grid-template-columns:
    minmax(0, 1fr)
    minmax(0, 1.4fr)
    minmax(0, 0.8fr)
    minmax(0, 1.1fr)
    minmax(0, 0.7fr)
    minmax(0, 1.6fr)
    minmax(0, 2fr);
  column-gap: 10px;
  align-items: baseline;
}

.macro-loop-flyout-header {
  padding: 0 8px 4px;
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  opacity: 0.55;
}

.macro-loop-flyout-row {
  padding: 4px 8px;
  border-left: 2px solid transparent;
  border-radius: 4px;
  background: rgba(127, 127, 127, 0.06);
}

.macro-loop-flyout-row[data-liveness="stalled"],
.macro-loop-flyout-row[data-liveness="unregistered"] {
  border-left-color: hsl(38 90% 55%);
}

.macro-loop-flyout-row[data-liveness="live"] {
  border-left-color: hsl(145 60% 42%);
}

.macro-loop-flyout-run,
.macro-loop-flyout-repo,
.macro-loop-flyout-stats,
.macro-loop-flyout-hint {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.macro-loop-flyout-run {
  font-weight: 600;
}

.macro-loop-flyout-repo,
.macro-loop-flyout-hint {
  opacity: 0.75;
}

.macro-loop-flyout-liveness,
.macro-loop-flyout-position,
.macro-loop-flyout-heartbeat {
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.macro-loop-flyout-stats {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
}
`
