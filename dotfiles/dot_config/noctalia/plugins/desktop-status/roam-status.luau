-- Collect once for every bar. `roam status` starts Node, so poll slowly and
-- speed up only for a short while after a widget launches Roam.
local IDLE_PERIOD, EAGER_PERIOD, EAGER_WINDOW = 30000, 2000, 20000
local pending = false
local reportedError = false
local lastQuery = nil
local eagerUntil = 0

local function publish(value)
  pending = false
  noctalia.state.set("roam", value)
  if value.error ~= nil and not reportedError then
    noctalia.log(value.error)
  end
  reportedError = value.error ~= nil
end

local function decode(result)
  local stdout = result.stdout or ""
  -- A stopped server is a normal answer with exit code 1, not a failed query.
  if not result.timedOut and result.exitCode == 0 and string.match(stdout, "^running\n") then
    return { running = true, port = string.match(stdout, "\n%s*port%s+(%d+)") }
  end
  if not result.timedOut and result.exitCode == 1 and string.match(stdout, "^not running\n") then
    return { running = false }
  end
  return { error = "Roam status unavailable: " .. (result.stderr or "") }
end

function update()
  local now = noctalia.nowMs()
  local period = now < eagerUntil and EAGER_PERIOD or IDLE_PERIOD
  if pending or (lastQuery ~= nil and now - lastQuery < period) then
    return
  end
  pending = true
  lastQuery = now
  local started = noctalia.runAsync({ "roam", "status" }, function(result)
    publish(decode(result))
  end)
  if not started then
    publish({ error = "Could not start Roam status query" })
  end
end

noctalia.state.watch("roam-launch", function()
  eagerUntil = noctalia.nowMs() + EAGER_WINDOW
end)
noctalia.setUpdateInterval(EAGER_PERIOD)
update()
