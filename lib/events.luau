--!strict
-- The window events that keep the worktree index, the managed tabs and the branches fresh.

local State = require("./state")
local Index = require("./index")
local Sessions = require("./sessions")
local Branches = require("./branches")
local Teardown = require("./teardown")

-- After a shell command or an agent turn ends in pane `paneId`: refreshes the worktree rows of its folder, and the
-- worktree index when the folder is in an indexed worktree.
local function after_pane_work(cx: WindowCx, paneId: number)
	local cwd: string? = State.cwdOfPane[paneId]
	if cwd == nil then
		local pane = cx.session:pane(paneId)
		cwd = if pane ~= nil then pane.cwd else nil
	end
	Branches.refresh_dir(cx, cwd)
	if Index.index_lookup(cwd) ~= nil then
		Index.refresh_index()
	end
end

local function install()
	tern.on("window_start", function(cx: WindowCx)
		Index.refresh_managed(cx)
		for _, pane in ipairs(cx.session:panes()) do
			Branches.remember_cwd(pane.pane, pane.cwd)
		end
		Sessions.resolve_sessions(cx, function(cx2)
			for _, repo in ipairs(State.localRepos) do
				State.hooks.refresh_branches(cx2, repo.root)
			end
		end)
		Index.list_all()
	end)

	for _, name in ipairs({ "tab_created", "pane_created" }) do
		tern.on(name, function(_ev: any, cx: WindowCx)
			Index.refresh_managed(cx)
			for _, pane in ipairs(cx.session:panes()) do
				if Index.unknown_worktree_dir(pane.cwd) then
					Index.refresh_index()
					return
				end
			end
		end)
	end

	tern.on("cwd", function(ev: CwdEvent, cx: WindowCx)
		Index.refresh_managed(cx)
		Branches.remember_cwd(ev.pane, ev.path)
		if ev.pane == cx.session:focused() then
			Branches.refresh_dir(cx, ev.path)
		end
		if Index.unknown_worktree_dir(ev.path) then
			Index.refresh_index()
		end
	end)

	tern.on("focus", function(ev: FocusEvent, cx: WindowCx)
		Index.refresh_managed(cx)
		local pane = cx.session:pane(ev.pane)
		if pane ~= nil then
			Branches.remember_cwd(ev.pane, pane.cwd)
			if ev.pane == cx.session:focused() then
				Branches.refresh_dir(cx, pane.cwd)
			end
			if Index.in_roots(pane.cwd) or Index.index_lookup(pane.cwd) ~= nil then
				Index.refresh_index()
			end
		end
	end)

	for _, name in ipairs({ "command_finished", "agent_finished" }) do
		tern.on(name, function(ev: { pane: number }, cx: WindowCx)
			after_pane_work(cx, ev.pane)
		end)
	end

	tern.on("pane_closed", function(ev: { pane: number }, _cx: WindowCx)
		State.cwdOfPane[ev.pane] = nil
	end)

	tern.on("tab_closed", function(ev: TabEvent, cx: WindowCx)
		State.flush(cx)
		local paths = State.managed[ev.tab]
		State.managed[ev.tab] = nil
		if paths == nil then
			return
		end
		local unhandled: { string } = {}
		for _, path in ipairs(paths) do
			if not State.handled[path] then
				table.insert(unhandled, path)
			end
			State.handled[path] = nil
		end
		local open = Sessions.paths_to_ask(cx, unhandled, nil)
		if #open > 0 then
			Teardown.ask_teardown(cx, nil, open)
		end
	end)
end

return {
	install = install,
}
