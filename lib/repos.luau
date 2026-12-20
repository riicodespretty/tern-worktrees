--!strict
-- The repository picker, the GitHub pickers and the start of the New worktree tab command.

local Types = require("./types")
local State = require("./state")
local Ui = require("./ui")
local Cli = require("./cli")
local Sessions = require("./sessions")
local Branches = require("./branches")

local function github_picker(cx: WindowCx)
	cx:toast("info", "Loading GitHub repos…")
	Cli.cli_or_toast({ "repos" }, function(res: Types.ReposResult, reposCx)
		local items: { PickItem } = {}
		for _, r in ipairs(res.repos or {}) do
			local nameWithOwner = r.nameWithOwner
			table.insert(items, {
				id = "gh:" .. nameWithOwner,
				label = nameWithOwner,
				detail = if type(r.description) == "string" and r.description ~= "" then r.description else nil,
				group = string.match(nameWithOwner, "^([^/]+)/") or nameWithOwner,
				icon = "globe",
			})
		end
		if #items == 0 then
			reposCx:toast("info", "No GitHub repositories")
			return
		end
		Ui.choose(reposCx, {
			placeholder = "Search GitHub repositories",
			icon = "globe",
			action = "clone",
			items = items,
		}, function(id)
			local nameWithOwner = if id ~= nil then string.match(id, "^gh:(.*)$") else nil
			if nameWithOwner == nil then
				return
			end
			Cli.cli_or_toast({ "clone", nameWithOwner }, function(clone: Types.RootResult, cloneCx)
				Branches.branch_picker(cloneCx, clone.root)
			end)
		end)
	end)
end

local function make_repo(owner: string, name: string, visibility: string)
	Cli.cli_or_toast(
		{ "new-repo", owner .. "/" .. name, "--visibility", visibility },
		function(newRepo: Types.RootResult, createdCx)
			Branches.branch_picker(createdCx, newRepo.root)
		end
	)
end

local function ask_visibility(cx: WindowCx, owner: string, name: string)
	Ui.choose(cx, {
		placeholder = "Visibility of " .. owner .. "/" .. name,
		action = "create",
		items = {
			{ id = "private", label = "Private", icon = "lock" },
			{ id = "public", label = "Public", icon = "globe" },
		},
	}, function(id)
		if id ~= nil then
			make_repo(owner, name, id)
		end
	end)
end

local function ask_name(cx: WindowCx, owner: string)
	Ui.prompt_text(cx, {
		placeholder = "Name of the new repository under " .. owner,
		icon = "folder-plus",
		action = "continue",
	}, function(text, nameCx, err)
		if err == nil and text ~= nil and text ~= "" then
			ask_visibility(nameCx, owner, text)
		end
	end)
end

local function ask_owner(cx: WindowCx, ownerNames: { string })
	local owners: { PickItem } = {}
	for _, o in ipairs(ownerNames) do
		table.insert(owners, { id = o, label = o, icon = "user" })
	end
	if #owners == 0 then
		cx:toast("info", "No GitHub owners")
		return
	end
	Ui.choose(
		cx,
		{ placeholder = "Search owners", icon = "user", action = "choose", items = owners },
		function(id, ownerCx)
			if id ~= nil then
				ask_name(ownerCx, id)
			end
		end
	)
end

local function new_repo(_cx: WindowCx)
	Cli.cli_or_toast({ "repos" }, function(res: Types.ReposResult, reposCx)
		ask_owner(reposCx, res.owners or {})
	end)
end

local function repo_picker(cx: WindowCx)
	local items: { PickItem } = {}
	for _, r in ipairs(State.localRepos) do
		table.insert(items, {
			id = "local:" .. r.root,
			label = r.name,
			detail = State.short_path(r.root),
			group = "Open sessions",
			icon = "folder",
		})
	end
	table.insert(items, { id = "github", label = "Browse GitHub repos…", group = "GitHub", icon = "globe" })
	table.insert(items, { id = "newrepo", label = "Create new GitHub repo…", group = "GitHub", icon = "folder-plus" })
	Ui.choose(
		cx,
		{ placeholder = "Search repositories", icon = "folder", action = "open", items = items },
		function(id, cx2)
			if id == nil then
				return
			end
			local root = string.match(id, "^local:(.*)$")
			if root ~= nil then
				Branches.branch_picker(cx2, root)
			elseif id == "github" then
				github_picker(cx2)
			elseif id == "newrepo" then
				new_repo(cx2)
			end
		end
	)
end

local function start(cx: WindowCx)
	State.startCount += 1
	local started = State.startCount
	State.flush(cx)
	local cwd = Sessions.focused_cwd(cx)
	Sessions.resolve_sessions(cx, function(cx2)
		if State.startCount ~= started then
			return
		end
		local root = Sessions.selected_root(cx2, cwd)
		if root ~= nil then
			Branches.branch_picker(cx2, root)
		else
			repo_picker(cx2)
		end
	end, cwd)
end

return {
	repo_picker = repo_picker,
	start = start,
}
