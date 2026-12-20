--!strict
-- The `create` run behind the branch picker, the issue prompt and the worktree rows.

local Types = require("./types")
local Text = require("./text")
local State = require("./state")
local Ui = require("./ui")
local Cli = require("./cli")
local Tab = require("./tab")

-- The progress toast of each kind of `create`, with the branch name for `%s`.
local PROGRESS: { [Types.CreateKind]: string } = {
	relocate = "Relocating worktree %s…",
	main = "Opening main checkout…",
	worktree = "Reusing worktree %s…",
	new = "Creating worktree %s…",
}

local function create(
	cx: WindowCx,
	root: string?,
	extra: { string },
	name: string,
	kind: Types.CreateKind,
	retry: ((cx: WindowCx) -> ())?,
	notCloned: ((cx: WindowCx, err: Types.CliError) -> ())?
)
	local args = { "create" }
	if root ~= nil then
		table.insert(args, "--repo")
		table.insert(args, root)
	end
	table.insert(args, "--no-tab")
	table.move(extra, 1, #extra, #args + 1, args)
	if kind == "relocate" then
		table.insert(args, "--relocate")
	end
	cx:toast("info", string.format(PROGRESS[kind], name))
	Cli.cli(args, function(res: Types.CreateResult, err, cx2)
		if err ~= nil then
			if err.code == "not_cloned" and notCloned ~= nil then
				notCloned(cx2, err)
			elseif err.code == "bad_args" and retry ~= nil then
				cx2:toast("error", err.message)
				retry(cx2)
			elseif err.code == "worktree_exists_elsewhere" then
				local existing = tostring(err.existing)
				cx2:toast("info", "Worktree of " .. name .. " is outside the worktree root")
				Ui.choose(cx2, {
					placeholder = "Worktree of this branch is at " .. State.short_path(existing),
					items = {
						{
							id = "relocate",
							label = "Relocate to " .. State.short_path(tostring(err.target)),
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
				cx2:toast("error", title, Ui.dirty_summary(Ui.list_dirty_files(err)))
			else
				Ui.toast_error(cx2, err)
			end
			return
		end
		Tab.worktree_opened(cx2, res, function(cx3)
			local parts: { string } = { res.path }
			local warnings = Text.join_or_nil(res.warnings, "; ")
			if warnings then
				table.insert(parts, warnings)
			end
			if type(res.carried) == "table" and #res.carried > 0 then
				table.insert(parts, "carried " .. #res.carried .. " ignored file(s)")
			end
			local title = if res.owner == "main"
				then "Opened main checkout"
				else Text.sentence_case(tostring(res.status)) .. Text.NO_BREAK_SPACE .. "worktree"
			cx3:toast("success", title, Text.elide_start(table.concat(parts, " · "), Text.MAX_TOAST_DETAIL))
		end)
	end)
end

return {
	create = create,
}
