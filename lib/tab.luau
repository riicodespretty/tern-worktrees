--!strict
-- Tab placement and the setup line of a new worktree tab.

local Types = require("./types")
local Text = require("./text")
local State = require("./state")
local Index = require("./index")
local Sessions = require("./sessions")

local basename = Text.basename
local sentence_case = Text.sentence_case
local is_under = State.is_under
local reposOfSession = State.reposOfSession
local rebuild_managed = Index.rebuild_managed
local set_entry = Index.set_entry
local worktree_kind = Index.worktree_kind
local resolve_sessions = Sessions.resolve_sessions
local session_index = Sessions.session_index
local session_of_tab = Sessions.session_of_tab
local switch_for = Sessions.switch_for
local switch_to = Sessions.switch_to

type CreateResult = Types.CreateResult
type SessionIndex = Types.SessionIndex
type SessionRepos = Types.SessionRepos

-- Where the worktree tab goes:
-- - `open`: a pane in the worktree has a tab. The plugin focuses it, after a switch to `switch` when set.
-- - `new_tab`: the repository session `session` has a tab. A new tab opens there, after a switch to `switch` when
--   set, with the parked pane `parked` when it moves, else with a new shell.
-- - `empty_session`: the repository session `session` has no tab. A new tab opens there, after a switch to `switch`
--   when set, and the parked pane `parked` goes into it in place of its shell.
-- - `new_session`: the repository has no session. A new session named `name` opens, and the parked pane `parked`
--   goes into its first tab in place of its shell.
type Placement =
	{ kind: "open", pane: number, tab: number?, switch: number? }
	| { kind: "new_tab", session: number, switch: number?, parked: number? }
	| { kind: "empty_session", session: number, switch: number?, parked: number? }
	| { kind: "new_session", name: string, parked: number? }

-- The rank of the open session `info`, with the repositories `facts`, as the session of the repository `repo`: 1 when
-- a pane in its tabs is in the main checkout, 2 when its name is the name of the repository, 3 when a pane in its
-- tabs is in the repository, else nil.
local function session_rank(repo: string, info: SessionInfo, facts: SessionRepos?): number?
	if facts ~= nil and facts.main[repo] then
		return 1
	elseif info.name == basename(repo) then
		return 2
	elseif facts ~= nil and facts.shown[repo] then
		return 3
	end
	return nil
end

-- Where the worktree tab of `path`, in the repository `repo`, goes. The repository session is the open session with
-- the best rank, and of those the lowest id. Reads facts only and runs no effect.
local function place(
	path: string,
	repo: string,
	panes: { PaneInfo },
	index: SessionIndex,
	repoOf: { [number]: SessionRepos }
): Placement
	local parked: number? = nil
	for _, pane in ipairs(panes) do
		if is_under(pane.cwd, path) then
			if pane.parked then
				parked = parked or pane.pane
			else
				local sid = session_of_tab(index, pane.tab)
				local switch = if sid ~= nil then switch_for(index, sid, false) else nil
				return { kind = "open", pane = pane.pane, tab = pane.tab, switch = switch }
			end
		end
	end
	local sid: number? = nil
	local best = math.huge
	for id, info in pairs(index.byId) do
		local rank = session_rank(repo, info, repoOf[id])
		if rank ~= nil and (rank < best or (rank == best and sid ~= nil and id < sid)) then
			sid, best = id, rank
		end
	end
	if sid == nil then
		return { kind = "new_session", name = basename(repo), parked = parked }
	end
	local switch = switch_for(index, sid, true)
	if #index.byId[sid].tabs == 0 then
		return { kind = "empty_session", session = sid, switch = switch, parked = parked }
	end
	return { kind = "new_tab", session = sid, switch = switch, parked = parked }
end

-- Unparks `parked` and moves it to a new tab of session `sid`. Returns that tab, or nil when the pane did not move.
-- A pane that unparks and does not move parks again.
local function move_parked(cx: WindowCx, parked: number?, sid: number): number?
	if parked == nil or not cx.layout:unpark(parked) then
		return nil
	end
	local tab = cx.layout:move_to_new_tab(parked, sid)
	if tab == nil then
		cx.layout:park(parked)
	end
	return tab
end

-- Puts the parked pane `parked` into the new tab `freshTab` in place of its shells. Returns the tab of the worktree
-- and its new shell: the tab of `parked` and no shell when it unparks, else `freshTab` and its first pane.
local function fill_fresh_tab(cx: WindowCx, freshTab: number?, parked: number?): (number?, number?)
	if freshTab == nil then
		return nil, nil
	end
	if parked ~= nil then
		local shells: { number } = {}
		for _, pane in ipairs(cx.session:panes()) do
			if pane.tab == freshTab then
				table.insert(shells, pane.pane)
			end
		end
		if cx.layout:unpark(parked) then
			for _, shell in ipairs(shells) do
				cx.layout:close(shell)
			end
			return cx.session:tab_of(parked), nil
		end
	end
	for _, pane in ipairs(cx.session:panes()) do
		if pane.tab == freshTab then
			return freshTab, pane.pane
		end
	end
	return freshTab, nil
end

-- The outcome of `open_tab`:
-- - `shell`: a new shell opened in the tab, in the pane `pane`.
-- - `no_shell`: no new shell opened; `reason` tells why.
type TabOutcome = { kind: "shell", pane: number } | { kind: "no_shell", reason: string }

-- Opens or focuses the tab of the worktree of `res`. Returns a TabOutcome: the pane of a new shell in the tab, or the
-- reason that no new shell opened: no tab opened, the tab was open before, or the tab holds no new shell.
local function open_tab(cx: WindowCx, res: CreateResult): TabOutcome
	local path = res.path
	local plan = place(path, res.repo, cx.session:panes(), session_index(cx), reposOfSession)
	local tab: number? = nil
	local shellPane: number? = nil
	if plan.kind == "open" then
		switch_to(cx, plan.switch)
		cx.layout:focus(plan.pane)
		tab = plan.tab
	elseif plan.kind == "new_tab" then
		switch_to(cx, plan.switch)
		tab = move_parked(cx, plan.parked, plan.session)
		if tab == nil then
			shellPane = cx.layout:new_tab({ cwd = path })
			tab = if shellPane ~= nil then cx.session:tab_of(shellPane) else nil
		end
	elseif plan.kind == "empty_session" then
		switch_to(cx, plan.switch)
		local pane = cx.layout:new_tab({ cwd = path })
		tab, shellPane = fill_fresh_tab(cx, if pane ~= nil then cx.session:tab_of(pane) else nil, plan.parked)
	else
		local created = cx.sessions:create({ name = plan.name, cwd = path })
		reposOfSession[created.id] = { first = res.repo, shown = { [res.repo] = true }, main = {} }
		local info = session_index(cx).byId[created.id]
		tab, shellPane = fill_fresh_tab(cx, if info ~= nil then info.tabs[1] else nil, plan.parked)
	end
	if tab ~= nil and plan.kind ~= "open" then
		cx.layout:name_tab(tab, res.branch)
	end
	if tab ~= nil then
		rebuild_managed(cx.session:panes())
	end
	if shellPane ~= nil then
		return { kind = "shell", pane = shellPane }
	elseif tab == nil then
		return { kind = "no_shell", reason = "no tab opened" }
	elseif plan.kind == "open" then
		return { kind = "no_shell", reason = "the tab was open before" }
	end
	return { kind = "no_shell", reason = "no new shell in the tab" }
end

local SETUP_POLL_MS = 200
local SETUP_PROMPT_MS = 30000

-- Types `line` into the shell of `outcome` when the shell shows its prompt. It polls every SETUP_POLL_MS, for a
-- maximum of SETUP_PROMPT_MS, and stops when the shell pane is gone. When `outcome` is `no_shell`, it only shows
-- the line in a toast with `outcome.reason`.
-- `done` runs once with the result: true once the line is typed, false with the toast text when it gives up, and
-- false with no text when the pane or the cx is gone.
local function type_setup(
	cx: WindowCx,
	outcome: TabOutcome,
	line: string,
	done: (typed: boolean, warning: string?) -> ()
)
	local function give_up(cx2: WindowCx, warning: string)
		cx2:toast("error", sentence_case(warning), line)
		done(false, warning)
	end
	if outcome.kind == "no_shell" then
		give_up(cx, "setup not run: " .. outcome.reason)
		return
	end
	local pane = outcome.pane
	local deadline = tern.now() + SETUP_PROMPT_MS
	local function poll(cx2: WindowCx?)
		if cx2 == nil then
			done(false, nil)
			return
		end
		local info = cx2.session:pane(pane)
		if info == nil then
			done(false, nil)
			return
		end
		if info.at_prompt then
			cx2:run(pane, line .. "\r")
			done(true, nil)
		elseif tern.now() >= deadline then
			give_up(cx2, "setup not run: no shell prompt in " .. SETUP_PROMPT_MS // 1000 .. " s")
		else
			tern.timer(SETUP_POLL_MS, poll)
		end
	end
	poll(cx)
end

-- The CLI made, reused or relocated the worktree of `res`, or gave the main checkout. Writes the entry of a worktree in
-- the worktree index, resolves the sessions, opens or focuses its tab, refreshes its repository, runs `opened`, then
-- starts to type its setup line. The main checkout gets no entry.
-- `opened`, when set, runs once with the cx that `resolve_sessions` gave. `settled`, when set, runs once when the
-- setup step ends, or at once when `open_tab` raises or `res.setup` is nil. Then `res.warnings` and, when `res.setup`
-- is set, `res.setup.typed` hold the result.
-- An `open_tab` that raises adds the warning `tab not opened: <error>`, and then no setup step runs.
local function worktree_opened(
	cx: WindowCx,
	res: CreateResult,
	opened: ((cx: WindowCx) -> ())?,
	settled: ((res: CreateResult) -> ())?
)
	local function add_warning(text: string)
		res.warnings = res.warnings or {}
		table.insert(res.warnings, text)
	end
	local function finish()
		if settled ~= nil then
			settled(res)
		end
	end
	if res.owner ~= "main" then
		set_entry(res.path, {
			main = res.repo,
			branch = res.branch,
			changed = 0,
			owner = res.owner,
			kind = worktree_kind(res.kind),
		})
	end
	resolve_sessions(cx, function(cx2)
		local ok, outcomeOrErr = pcall(open_tab, cx2, res)
		if not ok then
			add_warning("tab not opened: " .. tostring(outcomeOrErr))
		end
		State.hooks.refresh_branches(cx2, res.repo)
		if opened ~= nil then
			opened(cx2)
		end
		local setup = res.setup
		if not ok or setup == nil then
			finish()
			return
		end
		type_setup(cx2, outcomeOrErr :: TabOutcome, setup.line, function(typed, warning)
			setup.typed = typed
			if warning ~= nil then
				add_warning(warning)
			end
			finish()
		end)
	end)
end

-- The CLI tore down the worktree at `removed` in the repository `repo`: deletes its index entry and refreshes `repo`.
-- `asked` is the path that the window passed to `remove`. The CLI gives `removed` as a real path, and an index key of
-- a checkout under a mount behind a symbolic link differs from it, so the entry of `asked` goes too.
local function worktree_torn_down(cx: WindowCx, removed: string, asked: string, repo: string)
	set_entry(removed, nil)
	if asked ~= removed then
		set_entry(asked, nil)
	end
	State.hooks.refresh_branches(cx, repo)
end

return {
	worktree_opened = worktree_opened,
	worktree_torn_down = worktree_torn_down,
}
