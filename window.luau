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

local new_tab_keys = Hotkeys.new_tab_keys
local focused_cwd = Sessions.focused_cwd
local resolve_sessions = Sessions.resolve_sessions
local selected_root = Sessions.selected_root
local from_issue = Prompts.from_issue
local start = Repos.start
local intercept = Teardown.intercept
local link_cli_and_skill = Setup.link_cli_and_skill

State.hooks.refresh_branches = Branches.refresh_branches
State.hooks.repo_picker = Repos.repo_picker

tern.command({
	id = "new",
	title = "New worktree tab",
	icon = "branch",
	keys = new_tab_keys(),
	run = start,
})

tern.command({
	id = "from-issue",
	title = "New worktree from issue",
	icon = "branch",
	run = function(cx: WindowCx)
		local cwd = focused_cwd(cx)
		resolve_sessions(cx, function(cx2)
			from_issue(cx2, selected_root(cx2, cwd))
		end, cwd)
	end,
})

Chrome.install()

tern.override("close_tab", function(cx: WindowCx): boolean?
	local focused = cx.session:focused()
	if focused == nil then
		return false
	end
	return intercept(cx, cx.session:tab_of(focused))
end)

tern.override("close_pane", function(cx: WindowCx): boolean?
	local focused = cx.session:focused()
	if focused == nil then
		return false
	end
	local tab = cx.session:tab_of(focused)
	for _, info in ipairs(cx.session:tabs()) do
		if info.id == tab then
			return info.panes == 1 and intercept(cx, tab)
		end
	end
	return false
end)

tern.timer(0, link_cli_and_skill)

Events.install()
Exports.install()
