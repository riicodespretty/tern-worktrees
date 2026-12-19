--!strict
-- The `create` run behind the branch picker, the issue prompt and the worktree rows.

local Types = require("./types")
local Text = require("./text")
local State = require("./state")
local Ui = require("./ui")
local Cli = require("./cli")
local Tab = require("./tab")

local MAX_TOAST_DETAIL = Text.MAX_TOAST_DETAIL
local NO_BREAK_SPACE = Text.NO_BREAK_SPACE
local elide_start = Text.elide_start
local join_or_nil = Text.join_or_nil
local sentence_case = Text.sentence_case
local short_path = State.short_path
local choose = Ui.choose
local dirty_summary = Ui.dirty_summary
local list_dirty_files = Ui.list_dirty_files
local toast_error = Ui.toast_error
local cli = Cli.cli
local worktree_opened = Tab.worktree_opened

type CliError = Types.CliError
type CreateKind = Types.CreateKind
type CreateResult = Types.CreateResult

local function create(
	cx: WindowCx,
	root: string?,
	extra: { string },
	name: string,
	kind: CreateKind,
	retry: ((cx: WindowCx) -> ())?,
	notCloned: ((cx: WindowCx, err: CliError) -> ())?
)
	local args = { "create" }
	if root ~= nil then
		table.insert(args, "--repo")
		table.insert(args, root)
	end
	table.insert(args, "--no-tab")
	for _, a in ipairs(extra) do
		table.insert(args, a)
	end
	if kind == "relocate" then
		table.insert(args, "--relocate")
		cx:toast("info", "Relocating worktree " .. name .. "…")
	elseif kind == "main" then
		cx:toast("info", "Opening main checkout…")
	elseif kind == "worktree" then
		cx:toast("info", "Reusing worktree " .. name .. "…")
	else
		cx:toast("info", "Creating worktree " .. name .. "…")
	end
	cli(args, function(res: CreateResult, err, cx2)
		if err ~= nil then
			if err.code == "not_cloned" and notCloned ~= nil then
				notCloned(cx2, err)
			elseif err.code == "bad_args" and retry ~= nil then
				cx2:toast("error", err.message)
				retry(cx2)
			elseif err.code == "worktree_exists_elsewhere" then
				local existing = tostring(err.existing)
				cx2:toast("info", "Worktree of " .. name .. " is outside the worktree root")
				choose(cx2, {
					placeholder = "Worktree of this branch is at " .. short_path(existing),
					items = {
						{
							id = "relocate",
							label = "Relocate to " .. short_path(tostring(err.target)),
							icon = "folder",
						},
					},
				}, function(id, cx3)
					if id == "relocate" then
						create(cx3, root, extra, name, "relocate", nil, notCloned)
					end
				end)
			elseif err.code == "dirty_worktree" and (kind == "relocate" or kind == "new") then
				local title = if kind == "relocate"
					then "Cannot relocate: uncommitted changes"
					else "Cannot finish the earlier worktree of " .. name .. ": it has work to lose"
				cx2:toast("error", title, dirty_summary(list_dirty_files(err)))
			else
				toast_error(cx2, err)
			end
			return
		end
		worktree_opened(cx2, res, function(cx3)
			local parts: { string } = { res.path }
			local warnings = join_or_nil(res.warnings, "; ")
			if warnings then
				table.insert(parts, warnings)
			end
			if type(res.carried) == "table" and #res.carried > 0 then
				table.insert(parts, "carried " .. #res.carried .. " ignored file(s)")
			end
			local title = if res.owner == "main"
				then "Opened main checkout"
				else sentence_case(tostring(res.status)) .. NO_BREAK_SPACE .. "worktree"
			cx3:toast("success", title, elide_start(table.concat(parts, " · "), MAX_TOAST_DETAIL))
		end)
	end)
end

return {
	create = create,
}
