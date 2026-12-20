--!strict

local Stub = require("./stub")
local runner = require("./runner")
local eq = runner.eq

-- Each row gives what it checks, the paths of the index, the cwd, and the index path that the lookup must find (nil
-- for none).
local F = "/r/a/feature"
local CASES: { { any } } = {
	{ "a cwd equal to a worktree path", { F }, F, F },
	{ "a cwd nested in a worktree", { F }, "/r/a/feature/src/lib", F },
	{ "a cwd that only starts with the text of a path", { F }, "/r/a/feat" },
	{ "a path that only starts with the text of the cwd", { "/r/a/feat" }, F },
	{ "the longest of two nested worktree paths", { "/r/b", "/r/b/inner" }, "/r/b/inner/src", "/r/b/inner" },
	{ "the outer of two nested worktree paths", { "/r/b", "/r/b/inner" }, "/r/b/src", "/r/b" },
	{ "a cwd outside every worktree path", { F }, "/tmp" },
	{ "a cwd above a worktree path", { F }, "/r/a" },
	{ "a pane without a cwd", { F } },
	{ "a cwd in the ~/ form of a worktree path", { "/home/u/wt/feature" }, "~/wt/feature/src", "/home/u/wt/feature" },
	{ "a cwd of ~ alone", { "/home/u" }, "~", "/home/u" },
	{ "a cwd of ~ and a user name", { "/home/uu/feature" }, "~u/feature" },
}

-- The worktree index of `paths`, with each path as the branch of its entry.
local function index_of(paths: { string }): { [string]: any }
	local index: { [string]: any } = {}
	for i, path in paths do
		index[path] = { main = "/src/a", branch = path, changed = 0, owner = if i == 1 then "tern" else "omp" }
	end
	return index
end

local function host_lookup(index: { [string]: any }, cwd: string?): string?
	local host = Stub.load({ file = "host.luau", env = Stub.ENV, kv = { worktreeIndex = index } })
	local spawn: any = host.handlers.spawn
	local spec = spawn({ program = "/bin/zsh", args = {}, cwd = cwd, env = {} })
	return if spec ~= nil then spec.env.TERN_WT_PATH else nil
end

local function window_lookup(index: { [string]: any }, cwd: string?): string?
	local segments = Stub.load({ env = Stub.ENV, kv = { worktreeIndex = index } }):status(cwd)
	return if segments ~= nil then segments[1].text else nil
end

runner.cases(CASES, function(case)
	return `host and window find {case[4] or "no worktree"} for {case[1]}`
end, function(case)
	eq(host_lookup(index_of(case[2]), case[3]), case[4], "host TERN_WT_PATH")
	eq(window_lookup(index_of(case[2]), case[3]), case[4], "window segment")
end)

runner.finish()
