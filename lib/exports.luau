--!strict
-- The Carly exports `create`, `list` and `remove`.

local Types = require("./types")
local Cli = require("./cli")
local Tab = require("./tab")

local cli = Cli.cli
local cli_or_else = Cli.cli_or_else
local worktree_opened = Tab.worktree_opened
local worktree_torn_down = Tab.worktree_torn_down

type CliCb<T> = Types.CliCb<T>
type CliError = Types.CliError
type CreateResult = Types.CreateResult
type ListResult = Types.ListResult
type RemoveResult = Types.RemoveResult

local function export_args(...: any): ({ any }, WindowCx, any)
	local n = select("#", ...)
	local cx, call = select(n - 1, ...)
	local args: { any } = {}
	for i = 1, n - 2 do
		args[i] = (select(i, ...))
	end
	return args, cx, call
end

local function err_text(err: CliError): string
	return err.code .. ": " .. err.message
end

local function reply_to<T>(call: any): CliCb<T>
	return function(res, err, _cx)
		if err ~= nil then
			call:fail(err_text(err))
		else
			call:reply(res)
		end
	end
end

local function install()
	tern.carly.export("create", {
		sig = "(repo: string, branch: string, new: boolean?) -> {branch: string, carried: {string}, kind: string?, owner: string, path: string, repo: string, setup: {line: string, typed: boolean}?, status: string, warnings: {string}}",
		doc = "Create or reuse a worktree for branch in repo (a dir inside the repo) and open it as a tab. When the main checkout holds branch, it opens the main checkout where it is, with owner main. kind is linked for a linked worktree, checkout for an ovnfs copy-on-write checkout, and null for the main checkout. For a new worktree, setup is the line of setup commands of its repository: the reply comes once the tab's shell prompt shows and the line is typed (typed true), or once that is given up after at most 30 s (typed false, with a setup not run warning).",
	}, function(...: any): ...any
		local args, _cx, call = export_args(...)
		local repo, branch, isNew = args[1], args[2], args[3]
		if type(repo) ~= "string" or type(branch) ~= "string" then
			error("create: repo and branch must be strings", 0)
		end
		local argv = { "create", "--repo", repo, "--no-tab", "--branch=" .. branch }
		if isNew == true then
			table.insert(argv, "--new")
		end
		cli_or_else(argv, function(_cx, err)
			call:fail(err_text(err))
		end, function(res: CreateResult, cx2)
			worktree_opened(cx2, res, nil, function(settledRes)
				call:reply(settledRes)
			end)
		end)
		return call:wait(120000)
	end)

	tern.carly.export("list", {
		sig = "() -> {worktrees: {any}}",
		doc = "List the managed worktrees: the linked worktrees in the worktree root and the checkouts, each with its kind.",
	}, function(...: any): ...any
		local _args, _cx, call = export_args(...)
		local reply: CliCb<ListResult> = reply_to(call)
		cli({ "list" }, reply)
		return call:wait(120000)
	end)

	tern.carly.export("remove", {
		sig = "(path: string, force: boolean?, closeBusyTabs: boolean?) -> {removed: string}",
		doc = "Tear down the managed worktree at path under the teardown policy, and close its tabs. A tab that runs a program refuses with busy_tabs unless closeBusyTabs is true. Ask the user before you set it. Force discards uncommitted work, and for a checkout also each commit of its HEAD, branches and tags that no remote and no local branch or tag of the main checkout holds, and its stash entries. It does not close busy tabs.",
	}, function(...: any): ...any
		local args, _cx, call = export_args(...)
		local path, force, closeBusyTabs = args[1], args[2], args[3]
		if type(path) ~= "string" then
			error("remove: path must be a string", 0)
		end
		local argv = { "remove", path }
		if force == true then
			table.insert(argv, "--force")
		end
		if closeBusyTabs == true then
			table.insert(argv, "--close-busy-tabs")
		end
		cli(argv, function(res: RemoveResult, err, cx2)
			if err == nil then
				worktree_torn_down(cx2, res.removed, path, res.repo)
			end
			reply_to(call)(res, err, cx2)
		end)
		return call:wait(120000)
	end)
end

return {
	install = install,
}
