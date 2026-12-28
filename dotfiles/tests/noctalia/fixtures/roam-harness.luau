-- Deferred status callbacks and a manual clock; each widget closes over its own UI.
local queries, launches, logs, errors, toggles = {}, {}, {}, {}, {}
local interval, now = nil, 0
local tree, closed = nil, 0
local rejectQueries, rejectLaunches = false, false
noctalia = {
  setUpdateInterval = function(value) interval = value end,
  nowMs = function() return now end,
  log = function(message) table.insert(logs, message) end,
  notifyError = function(message) table.insert(errors, message) end,
  runAsync = function(argv, callback)
    local command = table.concat(argv, " ")
    if command == "roam status" then
      if rejectQueries then return false end
      table.insert(queries, callback)
    else
      assert(callback == nil, "Launches must be detached: " .. command)
      if rejectLaunches then return false end
      table.insert(launches, argv)
    end
    return true
  end,
  togglePanel = function(id) table.insert(toggles, id) end,
}
noctalia.state = state
ui = setmetatable({}, {
  __index = function(_, kind)
    return function(props, children)
      return { kind = kind, props = props or {}, children = children or {} }
    end
  end,
})
panel = {
  render = function(value) tree = value end,
  close = function() closed = closed + 1; onClose() end,
}
local function button(text)
  for _, node in ipairs(tree.children) do
    if node.kind == "button" and node.props.text == text then return node.props end
  end
  error("Missing button: " .. text)
end

local function complete(result)
  assert(#queries == 1, "Expected exactly one outstanding status query")
  table.remove(queries, 1)(result)
end
local function running()
  complete({ exitCode = 0, stdout = "running\n  data directory  /roam\n  port            36315\n  pid  7\n" })
end
local function stopped()
  complete({ exitCode = 1, stdout = "not running\n  data directory  /roam\n" })
end
