--!strict

local State = require("./lib/state")
local Hotkeys = require("./lib/hotkeys")
local Sessions = require("./lib/sessions")
local Prompts = require("./lib/prompts")
local Branches = require("./lib/branches")
local Repos = require("./lib/repos")
local Teardown = require("./lib/teardown")
local Setup = require("./lib/setup")
local Chrome = require("./lib/chrome")
local Events = require("./lib/events")
local Exports = require("./lib/exports")
local Cli = require("./lib/cli")

State.hooks.refresh_branches = Branches.refresh_branches
State.hooks.repo_picker = Repos.repo_picker

tern.command({
	id = "new",
	title = "New worktree tab",
	icon = "branch",
	keys = Hotkeys.new_tab_keys(),
	run = Repos.start,
})

tern.command({
	id = "from-issue",
	title = "New worktree from issue",
	icon = "branch",
	run = function(cx: WindowCx)
		local cwd = Sessions.focused_cwd(cx)
		Sessions.resolve_sessions(cx, function(cx2)
			Prompts.from_issue(cx2, Sessions.selected_root(cx2, cwd))
		end, cwd)
	end,
})

Chrome.install()

tern.override("close_tab", function(cx: WindowCx): boolean?
	local focused = cx.session:focused()
	return focused ~= nil and Teardown.intercept(cx, cx.session:tab_of(focused))
end)

tern.override("close_pane", function(cx: WindowCx): boolean?
	local focused = cx.session:focused()
	local tab = if focused ~= nil then cx.session:tab_of(focused) else nil
	for _, info in ipairs(cx.session:tabs()) do
		if info.id == tab then
			return info.panes == 1 and Teardown.intercept(cx, tab)
		end
	end
	return false
end)

tern.timer(0, Setup.link_cli_and_skill)

Events.install()
Exports.install()
tern.on("unload", Cli.stop)
