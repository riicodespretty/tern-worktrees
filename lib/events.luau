--!strict
-- The window events that keep the worktree index, the managed tabs and the branches fresh.

local State = require("./state")
local Index = require("./index")
local Sessions = require("./sessions")
local Branches = require("./branches")
local Teardown = require("./teardown")

local cwdOfPane = State.cwdOfPane
local flush = State.flush
local handled = State.handled
local localRepos = State.localRepos
local managed = State.managed
local in_roots = Index.in_roots
local index_lookup = Index.index_lookup
local list_all = Index.list_all
local refresh_index = Index.refresh_index
local refresh_managed = Index.refresh_managed
local unknown_worktree_dir = Index.unknown_worktree_dir
local paths_to_ask = Sessions.paths_to_ask
local resolve_sessions = Sessions.resolve_sessions
local refresh_dir = Branches.refresh_dir
local remember_cwd = Branches.remember_cwd
local ask_teardown = Teardown.ask_teardown

-- After a shell command or an agent turn ends in pane `paneId`: refreshes the worktree rows of its folder, and the
-- worktree index when the folder is in an indexed worktree.
local function after_pane_work(cx: WindowCx, paneId: number)
	local cwd: string? = cwdOfPane[paneId]
	if cwd == nil then
		local pane = cx.session:pane(paneId)
		cwd = if pane ~= nil then pane.cwd else nil
	end
	refresh_dir(cx, cwd)
	if index_lookup(cwd) ~= nil then
		refresh_index()
	end
end

local function install()
	tern.on("window_start", function(cx: WindowCx)
		refresh_managed(cx)
		for _, pane in ipairs(cx.session:panes()) do
			remember_cwd(pane.pane, pane.cwd)
		end
		resolve_sessions(cx, function(cx2)
			for _, repo in ipairs(localRepos) do
				State.hooks.refresh_branches(cx2, repo.root)
			end
		end)
		list_all()
	end)

	for _, name in ipairs({ "tab_created", "pane_created" }) do
		tern.on(name, function(_ev: any, cx: WindowCx)
			refresh_managed(cx)
			for _, pane in ipairs(cx.session:panes()) do
				if unknown_worktree_dir(pane.cwd) then
					refresh_index()
					return
				end
			end
		end)
	end

	tern.on("cwd", function(ev: CwdEvent, cx: WindowCx)
		refresh_managed(cx)
		remember_cwd(ev.pane, ev.path)
		if ev.pane == cx.session:focused() then
			refresh_dir(cx, ev.path)
		end
		if unknown_worktree_dir(ev.path) then
			refresh_index()
		end
	end)

	tern.on("focus", function(ev: FocusEvent, cx: WindowCx)
		refresh_managed(cx)
		local pane = cx.session:pane(ev.pane)
		if pane ~= nil then
			remember_cwd(ev.pane, pane.cwd)
			if ev.pane == cx.session:focused() then
				refresh_dir(cx, pane.cwd)
			end
			if in_roots(pane.cwd) or index_lookup(pane.cwd) ~= nil then
				refresh_index()
			end
		end
	end)

	tern.on("command_finished", function(ev: CommandFinishedEvent, cx: WindowCx)
		after_pane_work(cx, ev.pane)
	end)

	tern.on("agent_finished", function(ev: AgentFinishedEvent, cx: WindowCx)
		after_pane_work(cx, ev.pane)
	end)

	tern.on("pane_closed", function(ev: { pane: number }, _cx: WindowCx)
		cwdOfPane[ev.pane] = nil
	end)

	tern.on("tab_closed", function(ev: TabEvent, cx: WindowCx)
		flush(cx)
		local paths = managed[ev.tab]
		managed[ev.tab] = nil
		if paths == nil then
			return
		end
		local unhandled: { string } = {}
		for _, path in ipairs(paths) do
			if not handled[path] then
				table.insert(unhandled, path)
			end
			handled[path] = nil
		end
		local open = paths_to_ask(cx, unhandled, nil)
		if #open > 0 then
			ask_teardown(cx, nil, open)
		end
	end)
end

return {
	install = install,
}
