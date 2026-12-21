--!strict
-- Sessions, tabs and the repository of each pane folder.

local Types = require("./types")
local Text = require("./text")
local State = require("./state")
local Ui = require("./ui")
local Cli = require("./cli")
local Index = require("./index")

local function session_index(cx: WindowCx): Types.SessionIndex
	local index: Types.SessionIndex = { byId = {}, byTab = {}, current = nil }
	for _, s in ipairs(cx.session:sessions()) do
		index.byId[s.id] = s
		for _, tab in ipairs(s.tabs) do
			if index.byTab[tab] == nil then
				index.byTab[tab] = s
			end
		end
		if s.current and index.current == nil then
			index.current = s
		end
	end
	return index
end

local function session_of_tab(index: Types.SessionIndex, tab: number?): number?
	if tab == nil then
		return nil
	end
	local session = index.byTab[tab]
	return if session ~= nil then session.id else nil
end

-- The session to switch to before an effect in session `sid`, or nil when no switch is needed. With `strict` false,
-- a switch runs only when the current session is known and is not `sid`. With `strict` true, a switch runs unless the
-- current session is known to be `sid`.
local function switch_for(index: Types.SessionIndex, sid: number, strict: boolean): number?
	local current = index.current
	if current == nil then
		return if strict then sid else nil
	end
	return if current.id ~= sid then sid else nil
end

local function switch_to(cx: WindowCx, sid: number?)
	if sid ~= nil then
		cx.sessions:switch(sid)
	end
end

local function close_tab(cx: WindowCx, tab: number)
	local target: number? = nil
	for _, pane in ipairs(cx.session:panes()) do
		if pane.tab == tab then
			target = pane.pane
			break
		end
	end
	if target == nil then
		return
	end
	local index = session_index(cx)
	local sid = session_of_tab(index, tab)
	switch_to(cx, if sid ~= nil then switch_for(index, sid, false) else nil)
	cx.layout:focus(target)
	local focused = cx.session:focused()
	if focused == nil or cx.session:tab_of(focused) ~= tab then
		cx:toast("error", "Could not focus the worktree tab", "Close it by hand")
		return
	end
	cx:command("close_tab")
end

local function pane_under(cx: WindowCx, path: string, exceptTab: number?): boolean
	for _, pane in ipairs(cx.session:panes()) do
		if (exceptTab == nil or pane.tab ~= exceptTab) and State.is_under(pane.cwd, path) then
			return true
		end
	end
	return false
end

-- Returns each path in `paths` that exists on disk and has no pane under it outside tab `exceptTab`. When `exceptTab`
-- is nil, a path is kept only when no pane in any tab is under it.
local function paths_to_ask(cx: WindowCx, paths: { string }, exceptTab: number?): { string }
	local found: { string } = {}
	for _, path in ipairs(paths) do
		if tern.fs.exists(path) and not pane_under(cx, path, exceptTab) then
			table.insert(found, path)
		end
	end
	return found
end

local function learn_roots(res: Types.ResolveResult)
	for _, r in ipairs(res.repos or {}) do
		if type(r.dir) == "string" then
			State.rootOfDir[r.dir] = if type(r.root) == "string" then r.root else false
		end
	end
end

-- Whether `cwd`, whose repository root is `root`, is the main checkout `root` or a folder in it, not a folder of a
-- linked worktree in the index.
local function in_main_checkout(cwd: string, root: string): boolean
	local path = Index.index_lookup(cwd)
	return State.is_under(cwd, root) and (path == nil or path == root)
end

-- The repositories of each session, from the panes in its tabs. A session of `previous` that is open and has no tab
-- keeps its repositories. A session that closed drops out.
local function repos_of_sessions(
	panes: { PaneInfo },
	index: Types.SessionIndex,
	rootOf: { [string]: string | false },
	previous: { [number]: Types.SessionRepos }
): { [number]: Types.SessionRepos }
	local repos: { [number]: Types.SessionRepos } = {}
	for _, pane in ipairs(panes) do
		local sid = session_of_tab(index, pane.tab)
		local cwd = pane.cwd
		local root = if cwd ~= nil then rootOf[cwd] else nil
		if sid ~= nil and cwd ~= nil and type(root) == "string" then
			local facts = repos[sid]
			if facts == nil then
				facts = { first = root, shown = {}, main = {} }
				repos[sid] = facts
			end
			facts.shown[root] = true
			if in_main_checkout(cwd, root) then
				facts.main[root] = true
			end
		end
	end
	for id, facts in pairs(previous) do
		local entry = index.byId[id]
		if entry ~= nil and #entry.tabs == 0 then
			repos[id] = facts
		end
	end
	return repos
end

-- The first known `cwd` of the entries of `list` that `match` accepts, or nil.
local function first_known(list: { any }, match: (entry: any) -> boolean): string?
	for _, entry in ipairs(list) do
		local cwd = if match(entry) then State.known_cwd(entry.cwd) else nil
		if cwd ~= nil then
			return cwd
		end
	end
	return nil
end

-- The working directory of the pane with the focus: its own, else the one of its agent, else the first known one of
-- another pane in its tab. Nil when none is known.
local function focused_cwd(cx: WindowCx): string?
	local focused = cx.session:focused()
	if focused == nil then
		return nil
	end
	local pane = cx.session:pane(focused)
	local tab = if pane ~= nil and pane.tab ~= nil then pane.tab else cx.session:tab_of(focused)
	return (if pane ~= nil then State.known_cwd(pane.cwd) else nil)
		or first_known(cx.agents:list(), function(agent)
			return agent.pane == focused
		end)
		or first_known(cx.session:panes(), function(other)
			return tab ~= nil and other.tab == tab
		end)
end

-- The repository root that the branch picker opens for: the root of `cwd`, the result of `focused_cwd` at the press,
-- else the first repository of the current session. Nil when neither is known.
local function selected_root(cx: WindowCx, cwd: string?): string?
	local root = if cwd ~= nil then State.rootOfDir[cwd] else nil
	if type(root) == "string" then
		return root
	end
	local cur = session_index(cx).current
	local facts = if cur ~= nil then State.reposOfSession[cur.id] else nil
	return if facts ~= nil then facts.first else nil
end

-- Whether the root of `cwd` is known: from an earlier `resolve` answer, else from the main checkout of its worktree in
-- the index, which it then keeps.
local function known_root(cwd: string): boolean
	if State.rootOfDir[cwd] == nil then
		local _, entry = Index.index_lookup(cwd)
		if entry ~= nil then
			State.rootOfDir[cwd] = entry.main
		end
	end
	return State.rootOfDir[cwd] ~= nil
end

-- Sets the repositories of each session from the panes of `cx` and the known roots.
local function learn_sessions(cx: WindowCx)
	local repos = repos_of_sessions(cx.session:panes(), session_index(cx), State.rootOfDir, State.reposOfSession)
	table.clear(State.reposOfSession)
	for id, facts in pairs(repos) do
		State.reposOfSession[id] = facts
	end
end

-- Resolves the folder of each pane, and `extra` when no pane has it, then runs `cb`. With `cached`, it resolves only
-- the folders whose root is not known, keeps the local repositories, and runs `cb` at once when none is left.
local function resolve_sessions(cx: WindowCx, cb: (cx: WindowCx) -> (), extra: string?, cached: boolean?)
	local cwds: { string } = {}
	local seen: { [string]: boolean } = {}
	for _, pane in ipairs(cx.session:panes()) do
		local cwd = State.known_cwd(pane.cwd)
		if cwd ~= nil and not seen[cwd] then
			seen[cwd] = true
			if not (cached and known_root(cwd)) then
				table.insert(cwds, cwd)
			end
		end
	end
	if extra ~= nil and not seen[extra] then
		table.insert(cwds, extra)
	end
	local function answered(res: Types.ResolveResult, cx2: WindowCx)
		learn_roots(res)
		if not cached then
			table.clear(State.localRepos)
			local listedRoots: { [string]: boolean } = {}
			for _, r in ipairs(res.repos or {}) do
				local repoRoot = r.root
				if type(repoRoot) == "string" and not listedRoots[repoRoot] then
					listedRoots[repoRoot] = true
					table.insert(
						State.localRepos,
						{ root = repoRoot, name = r.name or Text.basename(repoRoot), origin = r.origin }
					)
				end
			end
		end
		learn_sessions(cx2)
		cb(cx2)
	end
	if #cwds == 0 and cached and next(seen) ~= nil then
		answered({ repos = {} }, cx)
	elseif #cwds == 0 then
		table.clear(State.reposOfSession)
		table.clear(State.localRepos)
		cb(cx)
	else
		table.insert(cwds, 1, "resolve")
		Cli.cli_or_else(cwds, function(cx2, err)
			Ui.toast_error(cx2, err)
			cb(cx2)
		end, answered)
	end
end

return {
	close_tab = close_tab,
	focused_cwd = focused_cwd,
	learn_roots = learn_roots,
	paths_to_ask = paths_to_ask,
	resolve_sessions = resolve_sessions,
	selected_root = selected_root,
	session_index = session_index,
	session_of_tab = session_of_tab,
	switch_for = switch_for,
	switch_to = switch_to,
}
