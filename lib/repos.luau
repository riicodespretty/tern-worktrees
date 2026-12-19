--!strict
-- The repository picker, the GitHub pickers and the start of the New worktree tab command.

local Types = require("./types")
local State = require("./state")
local Ui = require("./ui")
local Cli = require("./cli")
local Sessions = require("./sessions")
local Branches = require("./branches")

local flush = State.flush
local localRepos = State.localRepos
local short_path = State.short_path
local choose = Ui.choose
local prompt_text = Ui.prompt_text
local cli_or_toast = Cli.cli_or_toast
local focused_cwd = Sessions.focused_cwd
local resolve_sessions = Sessions.resolve_sessions
local selected_root = Sessions.selected_root
local branch_picker = Branches.branch_picker

type ReposResult = Types.ReposResult
type RootResult = Types.RootResult

local function github_picker(cx: WindowCx)
	cx:toast("info", "Loading GitHub repos…")
	cli_or_toast({ "repos" }, function(res: ReposResult, reposCx)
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
		choose(reposCx, {
			placeholder = "Search GitHub repositories",
			icon = "globe",
			action = "clone",
			items = items,
		}, function(id)
			local nameWithOwner = if id ~= nil then string.match(id, "^gh:(.*)$") else nil
			if nameWithOwner == nil then
				return
			end
			cli_or_toast({ "clone", nameWithOwner }, function(clone: RootResult, cloneCx)
				branch_picker(cloneCx, clone.root)
			end)
		end)
	end)
end

local function make_repo(owner: string, name: string, visibility: string)
	cli_or_toast(
		{ "new-repo", owner .. "/" .. name, "--visibility", visibility },
		function(newRepo: RootResult, createdCx)
			branch_picker(createdCx, newRepo.root)
		end
	)
end

local function ask_visibility(cx: WindowCx, owner: string, name: string)
	choose(cx, {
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
	prompt_text(cx, {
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
	choose(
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
	cli_or_toast({ "repos" }, function(res: ReposResult, reposCx)
		ask_owner(reposCx, res.owners or {})
	end)
end

local function repo_picker(cx: WindowCx)
	local items: { PickItem } = {}
	for _, r in ipairs(localRepos) do
		table.insert(items, {
			id = "local:" .. r.root,
			label = r.name,
			detail = short_path(r.root),
			group = "Open sessions",
			icon = "folder",
		})
	end
	table.insert(items, { id = "github", label = "Browse GitHub repos…", group = "GitHub", icon = "globe" })
	table.insert(items, { id = "newrepo", label = "Create new GitHub repo…", group = "GitHub", icon = "folder-plus" })
	choose(
		cx,
		{ placeholder = "Search repositories", icon = "folder", action = "open", items = items },
		function(id, cx2)
			if id == nil then
				return
			end
			local root = string.match(id, "^local:(.*)$")
			if root ~= nil then
				branch_picker(cx2, root)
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
	flush(cx)
	local cwd = focused_cwd(cx)
	resolve_sessions(cx, function(cx2)
		if State.startCount ~= started then
			return
		end
		local root = selected_root(cx2, cwd)
		if root ~= nil then
			branch_picker(cx2, root)
		else
			repo_picker(cx2)
		end
	end, cwd)
end

return {
	repo_picker = repo_picker,
	start = start,
}
