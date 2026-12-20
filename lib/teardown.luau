--!strict
-- The teardown picker and the `remove` run behind it.

local Types = require("./types")
local Text = require("./text")
local State = require("./state")
local Ui = require("./ui")
local Cli = require("./cli")
local Index = require("./index")
local Sessions = require("./sessions")
local Tab = require("./tab")

local POLICY = {
	worktree = "removes worktree, keeps branch",
	["worktree+merged-branch"] = "removes worktree, deletes branch if merged",
	["worktree+branch"] = "removes worktree, deletes branch",
}
-- The text of each teardown policy for a checkout: `ovnfs rm` removes the branch of a checkout with the checkout, so
-- only a branch of that name in the main checkout can stay.
local CHECKOUT_POLICY = {
	worktree = "removes worktree, keeps branch in main checkout",
	["worktree+merged-branch"] = "removes worktree, deletes branch in main checkout if merged",
	["worktree+branch"] = "removes worktree, deletes branch in main checkout",
}

local function deleted_title(res: Types.RemoveResult): string
	local title = "Deleted" .. Text.NO_BREAK_SPACE .. "worktree"
	if type(res.branch) ~= "string" then
		return title
	end
	if res.branchDeleted then
		return title .. " and branch"
	end
	if res.branchKept == "not_merged" then
		return title .. ", kept branch: not merged"
	end
	return title .. ", kept branch"
end

-- The detail line of the Deleted worktree toast: the head of each warning of `res`, without the first warning when
-- `branchKept` is `not_merged`.
local function short_warnings(res: Types.RemoveResult): string?
	local parts: { string } = {}
	local warnings = res.warnings or {}
	for i = if res.branchKept == "not_merged" then 2 else 1, #warnings do
		local w = warnings[i]
		table.insert(parts, string.match(w, "^(.-): ") or w)
	end
	return if #parts > 0 then table.concat(parts, "; ") else nil
end

local function torn_down(cx: WindowCx, path: string, res: Types.RemoveResult)
	cx:toast("success", deleted_title(res), short_warnings(res))
	Tab.worktree_torn_down(cx, res.removed, path, res.repo)
end

-- Tears down `path`. With `force`, it runs `remove --force` and calls `done` after its answer. Without it, a dry run
-- checks each refusal first; once it passes, `done` runs at once and the real `remove` runs behind it, and a failure
-- of that run only shows a toast. A refusal shows a toast and the picker Retry / Force delete, or `stop` on a dismiss.
local function run_remove(
	cx: WindowCx,
	path: string,
	force: boolean,
	done: (cx: WindowCx) -> (),
	stop: (cx: WindowCx) -> ()
)
	local args = { "remove", path, "--keep-tab", if force then "--force" else "--dry-run" }
	local entry = Index.entry(path)
	local name = if entry ~= nil and entry.branch ~= nil then entry.branch else Text.basename(path)
	cx:toast("info", "Deleting worktree " .. name .. "…")
	Cli.cli(args, function(res: Types.RemoveResult, err, cx2)
		if err ~= nil then
			local title = "Teardown failed: " .. Ui.failure_message(err, path)
			cx2:toast("error", title)
			Ui.choose(cx2, {
				placeholder = title,
				icon = "branch",
				items = {
					{ id = "retry", label = "Retry", icon = "repeat" },
					{
						id = "force",
						label = "Force delete",
						detail = if Index.is_checkout(path)
							then "discards uncommitted work and unpushed commits"
							else "discards uncommitted work",
						icon = "trash",
					},
				},
			}, function(id, cx3)
				if id == "retry" then
					run_remove(cx3, path, false, done, stop)
				elseif id == "force" then
					run_remove(cx3, path, true, done, stop)
				else
					stop(cx3)
				end
			end)
			return
		end
		if force then
			torn_down(cx2, path, res)
			done(cx2)
			return
		end
		done(cx2)
		Cli.cli({ "remove", path, "--keep-tab" }, function(real: Types.RemoveResult, realErr, cx3)
			if realErr ~= nil then
				cx3:toast("error", "Teardown failed: " .. Ui.failure_message(realErr, path))
			else
				torn_down(cx3, path, real)
			end
		end)
	end)
end

local function confirm_teardown(cx: WindowCx, tab: number?, paths: { string }, index: number, teardown: string?)
	local path = paths[index]
	if path == nil then
		if tab ~= nil then
			Sessions.close_tab(cx, tab)
		end
		return
	end
	local function advance(cx2: WindowCx)
		confirm_teardown(cx2, tab, paths, index + 1, teardown)
	end
	local function stop(cx2: WindowCx)
		if tab == nil then
			advance(cx2)
		end
	end
	local function mark_handled_then_next(cx2: WindowCx)
		if tab ~= nil then
			State.handled[path] = true
		end
		advance(cx2)
	end
	local placeholderPrefix = if tab ~= nil then "Closing worktree tab · " else "Worktree tab closed · "
	local keepDetail = if tab ~= nil then "closes the tab, keeps the worktree" else "keeps the worktree"
	local texts: { [string]: string } = if Index.is_checkout(path) then CHECKOUT_POLICY else POLICY
	local teardownDetail = if teardown ~= nil then texts[teardown] else nil
	Ui.choose(cx, {
		placeholder = placeholderPrefix .. State.short_path(path),
		icon = "branch",
		items = {
			{ id = "keep", label = "Keep worktree", detail = keepDetail, icon = "folder" },
			{
				id = "teardown",
				label = "Tear down",
				detail = teardownDetail,
				icon = "trash",
			},
		},
	}, function(id, cx2, pickErr)
		if id == "teardown" then
			run_remove(cx2, path, false, mark_handled_then_next, stop)
		elseif pickErr ~= nil or id == "keep" then
			mark_handled_then_next(cx2)
		else
			stop(cx2)
		end
	end)
end

local OPTIONS_FILE = tern.plugin.data .. "/config.json"

-- Opens the teardown picker for `paths` with the text of the teardown policy from `tern-wt config` as the detail of
-- the Tear down item: the text of `CHECKOUT_POLICY` for a checkout, else of `POLICY`. When `config` fails, the item has
-- no detail line. `config` runs only when the text of the options file differs from the one of its last answer.
local function ask_teardown(cx: WindowCx, tab: number?, paths: { string })
	local ok, text = pcall(tern.fs.read, OPTIONS_FILE)
	local key: string | false = if ok then text else false
	local cached = State.teardownConfig
	if cached ~= nil and cached.key == key then
		confirm_teardown(cx, tab, paths, 1, cached.teardown)
		return
	end
	Cli.cli({ "config" }, function(res: Types.ConfigResult, err, cx2)
		if err == nil then
			State.teardownConfig = { key = key, teardown = res.teardown }
		end
		confirm_teardown(cx2, tab, paths, 1, if err == nil then res.teardown else nil)
	end)
end

local function intercept(cx: WindowCx, tab: number?): boolean
	if tab == nil then
		return false
	end
	local paths = Sessions.paths_to_ask(cx, Index.managed_by_tab(cx.session:panes())[tab] or {}, tab)
	if #paths == 0 then
		return false
	end
	ask_teardown(cx, tab, paths)
	return true
end

return {
	ask_teardown = ask_teardown,
	intercept = intercept,
}
