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

local NO_BREAK_SPACE = Text.NO_BREAK_SPACE
local basename = Text.basename
local handled = State.handled
local short_path = State.short_path
local choose = Ui.choose
local failure_message = Ui.failure_message
local cli = Cli.cli
local is_checkout = Index.is_checkout
local managed_by_tab = Index.managed_by_tab
local close_tab = Sessions.close_tab
local paths_to_ask = Sessions.paths_to_ask
local worktree_torn_down = Tab.worktree_torn_down

type ConfigResult = Types.ConfigResult
type RemoveResult = Types.RemoveResult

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

local function deleted_title(res: RemoveResult): string
	local title = "Deleted" .. NO_BREAK_SPACE .. "worktree"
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
local function short_warnings(res: RemoveResult): string?
	local parts: { string } = {}
	local warnings = res.warnings or {}
	for i = if res.branchKept == "not_merged" then 2 else 1, #warnings do
		local w = warnings[i]
		table.insert(parts, string.match(w, "^(.-): ") or w)
	end
	return if #parts > 0 then table.concat(parts, "; ") else nil
end

local function run_remove(
	cx: WindowCx,
	path: string,
	force: boolean,
	done: (cx: WindowCx) -> (),
	stop: (cx: WindowCx) -> ()
)
	local args = { "remove", path, "--keep-tab" }
	if force then
		table.insert(args, "--force")
	end
	local entry = Index.entry(path)
	local name = if entry ~= nil and entry.branch ~= nil then entry.branch else basename(path)
	cx:toast("info", "Deleting worktree " .. name .. "…")
	cli(args, function(res: RemoveResult, err, cx2)
		if err ~= nil then
			local title = "Teardown failed: " .. failure_message(err, path)
			cx2:toast("error", title)
			choose(cx2, {
				placeholder = title,
				icon = "branch",
				items = {
					{ id = "retry", label = "Retry", icon = "repeat" },
					{
						id = "force",
						label = "Force delete",
						detail = if is_checkout(path)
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
		cx2:toast("success", deleted_title(res), short_warnings(res))
		worktree_torn_down(cx2, res.removed, path, res.repo)
		done(cx2)
	end)
end

local function confirm_teardown(cx: WindowCx, tab: number?, paths: { string }, index: number, teardown: string?)
	local path = paths[index]
	if path == nil then
		if tab ~= nil then
			close_tab(cx, tab)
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
			handled[path] = true
		end
		advance(cx2)
	end
	local placeholderPrefix = if tab ~= nil then "Closing worktree tab · " else "Worktree tab closed · "
	local keepDetail = if tab ~= nil then "closes the tab, keeps the worktree" else "keeps the worktree"
	local texts: { [string]: string } = if is_checkout(path) then CHECKOUT_POLICY else POLICY
	local teardownDetail = if teardown ~= nil then texts[teardown] else nil
	choose(cx, {
		placeholder = placeholderPrefix .. short_path(path),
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

-- Opens the teardown picker for `paths` with the text of the teardown policy from `tern-wt config` as the detail of
-- the Tear down item: the text of `CHECKOUT_POLICY` for a checkout, else of `POLICY`. When `config` fails, the item has
-- no detail line.
local function ask_teardown(_cx: WindowCx, tab: number?, paths: { string })
	cli({ "config" }, function(res: ConfigResult, err, cx2)
		confirm_teardown(cx2, tab, paths, 1, if err == nil then res.teardown else nil)
	end)
end

local function intercept(cx: WindowCx, tab: number?): boolean
	if tab == nil then
		return false
	end
	local paths = paths_to_ask(cx, managed_by_tab(cx.session:panes())[tab] or {}, tab)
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
