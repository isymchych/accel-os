-- One query serves every bar; widgets stay hidden until the first answer.
local refresh = loadService()
local first, clickFirst = loadWidget()
local second = loadWidget()
assert(interval == 2000 and #queries == 1)
assert(first.glyph == "compass" and not first.visible and not second.visible)
refresh()
assert(#queries == 1, "Overlapping refreshes must not start queries")
running()
assert(first.visible and second.visible and first.glyphColor == "primary")
assert(first.tooltip == "Pi Roam is running on port 36315")

-- Idle polling is slow because every query starts Node.
now = 29999
refresh()
assert(#queries == 0)
now = 30000
refresh()
stopped()
assert(not first.visible and not second.visible and #logs == 0, "A stopped server hides the icon")

-- A launch from any bar polls eagerly until the server had time to start.
clickFirst()
assert(#launches == 1 and launches[1][1] == "roam" and #launches[1] == 1 and #errors == 0)
now = 31999
refresh()
assert(#queries == 0)
now = 32000
refresh()
stopped()
now = 34000
refresh()
running()
assert(first.visible and second.visible and second.glyphColor == "primary")
now = 50000
refresh()
assert(#queries == 0, "Eager polling ends with its window")
local third = loadWidget()
assert(third.visible and third.glyphColor == "primary", "New bars present the shared state")

rejectLaunches = true
clickFirst()
assert(#launches == 1 and errors[1] == "Could not open Pi Roam")
now = 60000
refresh()
assert(#queries == 0, "A failed launch does not start eager polling")
