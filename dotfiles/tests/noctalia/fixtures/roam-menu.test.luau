-- Right-click toggles the menu; the menu follows the shared status while open.
local refresh = loadService()
local _, _, rightClick = loadWidget()
loadMenu()
rightClick()
assert(toggles[1] == "accel-os/desktop-status:roam-menu")
running()
assert(tree == nil, "A closed menu does not render")
onOpen()
for _, text in ipairs({ "Open", "Apply changes", "Restart", "Stop" }) do
  assert(button(text).enabled, text .. " is available while running")
end

-- Commands are detached so a long build is never cut off, and poll eagerly.
button("Apply changes").onClick()
local argv = launches[1]
assert(argv[1] == "sh" and argv[2] == "-c" and argv[5] == "apply" and #argv == 5)
assert(string.find(argv[3], 'roam "$1" 2>&1 >/dev/null', 1, true), "Only stderr is reported")
assert(closed == 1 and #errors == 0)
now = 2000
refresh()
stopped()

onOpen()
assert(button("Open").enabled and not button("Stop").enabled)
assert(not button("Apply changes").enabled and not button("Restart").enabled)
button("Open").onClick()
assert(#launches == 2 and launches[2][1] == "roam" and #launches[2] == 1 and closed == 2)

-- Unknown status keeps recovery actions; a failed launch keeps the menu open.
onOpen()
now = 4000
refresh()
complete({ exitCode = 2, stderr = "broken" })
assert(button("Restart").enabled and button("Stop").enabled)
rejectLaunches = true
button("Restart").onClick()
assert(#launches == 2 and closed == 2 and errors[1] == "Could not run roam restart")
rejectLaunches = false
button("Stop").onClick()
assert(launches[3][5] == "stop" and closed == 3)
