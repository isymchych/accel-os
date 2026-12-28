-- Unknown is neither running nor stopped, and is logged once until recovery.
local refresh = loadService()
local widget = loadWidget()
for _, result in ipairs({
  { exitCode = 1, stdout = "", stderr = "pi-roam: needs Node 26" },
  { exitCode = 0, stdout = "not running\n", stderr = "pi-roam: needs Node 26" },
  { exitCode = 0, stdout = "running\n", timedOut = true, stderr = "pi-roam: needs Node 26" },
  { exitCode = 2, stderr = "pi-roam: needs Node 26" },
}) do
  complete(result)
  assert(widget.visible and widget.glyphColor == "error" and #logs == 1)
  assert(string.find(widget.tooltip, "needs Node 26", 1, true))
  now = now + 30000
  refresh()
end
complete({ exitCode = 0, stdout = "running\n" })
assert(widget.glyphColor == "primary" and widget.tooltip == "Pi Roam is running")

rejectQueries = true
now = now + 30000
refresh()
assert(widget.glyphColor == "error" and #logs == 2)
assert(widget.tooltip == "Could not start Roam status query")
rejectQueries = false
now = now + 30000
refresh()
stopped()
assert(not widget.visible)

-- A service reload queries again and keeps the last answer meanwhile.
refresh = loadService()
assert(#queries == 1 and not widget.visible)
running()
assert(widget.visible and widget.glyphColor == "primary" and #logs == 2)
