--!strict
-- The `setup` run that links `tern-wt` and the skill after each load.

local Types = require("./types")
local State = require("./state")
local Ui = require("./ui")
local Cli = require("./cli")

local short_path = State.short_path
local choose = Ui.choose
local cli = Cli.cli
local cli_or_toast = Cli.cli_or_toast

type SetupResult = Types.SetupResult

local KEPT_OLD_LINK_KEY = "keptOldSkillLink"

-- Toasts the skill link of earlier versions at `path` and asks to remove or keep it, unless kv holds the Keep answer
-- for `path`. Remove runs `setup --remove-old-skill-link`. Keep stores `path` in kv. A cancel stores nothing.
local function offer_old_link_removal(cx: WindowCx, path: string)
	local ok, kept = pcall(tern.kv.get, KEPT_OLD_LINK_KEY)
	if ok and kept == path then
		return
	end
	local shown = short_path(path)
	cx:toast("info", "Old skill link at " .. shown)
	choose(cx, {
		placeholder = "Remove the old skill link at " .. shown .. "?",
		icon = "folder",
		items = {
			{
				id = "remove",
				label = "Remove the old skill link",
				detail = "keeps the folder it points to",
				icon = "trash",
			},
			{ id = "keep", label = "Keep it", detail = "does not ask again", icon = "folder" },
		},
	}, function(id, cx2)
		if id == "remove" then
			cli_or_toast({ "setup", "--remove-old-skill-link" }, function(res: SetupResult, cx3)
				cx3:toast(
					"info",
					if res.oldSkillLink ~= nil then "Removed the old skill link" else "Old skill link already gone"
				)
			end)
		elseif id == "keep" then
			xpcall(tern.kv.set, function(err: any)
				cx2:toast("error", "Could not store the Keep answer", tostring(err))
			end, KEPT_OLD_LINK_KEY, path)
		end
	end)
end

-- Each load of the window half runs `tern-wt setup`: a window start, a reload, and an
-- install into an open window. A timer starts it after the load. It links `tern-wt` and the skill to the copy of the
-- plugin that Tern loaded, and tells the user only when a link changed or setup failed. When the skill link of earlier
-- versions is there, it offers to remove it.
local function link_cli_and_skill()
	cli({ "setup" }, function(res: SetupResult, err, cx)
		if err ~= nil then
			cx:toast("error", "Setup failed: " .. err.message)
			return
		end
		for _, link in ipairs(res.links or {}) do
			if link.action ~= "kept" then
				cx:toast("info", "Linked tern-wt and the tern-worktrees skill")
				break
			end
		end
		if res.oldSkillLink ~= nil then
			offer_old_link_removal(cx, res.oldSkillLink.path)
		end
	end)
end

return {
	link_cli_and_skill = link_cli_and_skill,
}
