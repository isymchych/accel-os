--!nolint FunctionUnused
-- Lifecycle functions are invoked by Noctalia, not by this chunk.
-- Presentation and launch only: the service owns polling.
barWidget.setGlyph("compass")

local function present(state)
  -- Unknown status stays visible; only a known-stopped server hides the icon.
  if state == nil or (state.error == nil and not state.running) then
    barWidget.setVisible(false)
    return
  end
  if state.error ~= nil then
    barWidget.setGlyphColor("error", "script")
    barWidget.setTooltip(state.error)
  else
    barWidget.setGlyphColor("primary", "script")
    barWidget.setTooltip(state.port and "Pi Roam is running on port " .. state.port or "Pi Roam is running")
  end
  barWidget.setVisible(true)
end

function onClick()
  -- Without a callback the launch is detached: `roam` lives as long as its
  -- Chromium window and must outlive a Noctalia reload.
  if not noctalia.runAsync({ "roam" }) then
    noctalia.notifyError("Could not open Pi Roam")
    return
  end
  noctalia.state.set("roam-launch", noctalia.nowMs())
end

function onRightClick()
  noctalia.togglePanel("accel-os/desktop-status:roam-menu")
end

noctalia.state.watch("roam", present)
present(noctalia.state.get("roam"))
