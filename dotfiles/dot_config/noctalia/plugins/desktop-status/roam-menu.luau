--!nolint FunctionUnused
-- Lifecycle functions are invoked by Noctalia, not by this chunk.
-- Bar widgets have no native context menu, so this small panel stands in for
-- one. The status service still owns polling.
local opened = false

-- Report the outcome from the shell: `roam apply` can outlast runAsync's time
-- limit. Only stderr is shown because `roam restart` prints a sign-in link.
local RUN = [[
if output=$(roam "$1" 2>&1 >/dev/null); then
  notify-send --app-name="Pi Roam" "Pi Roam" "$1 finished"
else
  notify-send --app-name="Pi Roam" --urgency=critical "Pi Roam: $1 failed" "$output"
fi
]]

local function launch(argv, description)
  if not noctalia.runAsync(argv) then
    noctalia.notifyError("Could not " .. description)
    return
  end
  noctalia.state.set("roam-launch", noctalia.nowMs())
  panel.close()
end

local function run(command)
  launch({ "sh", "-c", RUN, "roam-menu", command }, "run roam " .. command)
end

local function render()
  if not opened then
    return
  end
  local state = noctalia.state.get("roam")
  -- Unknown status must not block recovery actions; only a stopped server does.
  local live = type(state) ~= "table" or state.running ~= false
  local function item(text, glyph, enabled, action)
    return ui.button({
      key = text, text = text, glyph = glyph, variant = "ghost", contentAlign = "start",
      enabled = enabled, onClick = action,
    })
  end
  panel.render(ui.column({ gap = 4 }, {
    item("Open", "compass", true, function() launch({ "roam" }, "open Pi Roam") end),
    item("Apply changes", "hammer", live, function() run("apply") end),
    item("Restart", "refresh", live, function() run("restart") end),
    item("Stop", "player-stop", live, function() run("stop") end),
  }))
end

function onOpen()
  opened = true
  render()
end

function onClose()
  opened = false
end

noctalia.state.watch("roam", render)
