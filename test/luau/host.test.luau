--!strict

local Stub = require("./stub")
local runner = require("./runner")
local test, eq, same = runner.test, runner.eq, runner.same

local INDEX = {
	["/r/a/feature"] = { main = "/src/a", branch = "feature", changed = 0 },
	["/r/7-abc1234"] = { main = "/src/a", changed = 0 },
}
local DAEMON = { TERN_PANE = "7", TERN_WINDOW_KEY = "w" }

-- Tern 0.8.0 passes `args` as a read-only table that `table.clone` refuses ("table has a protected metatable").
local function read_only(list: { string }): { string }
	return setmetatable({}, {
		__index = list,
		__len = function()
			return #list
		end,
		__metatable = "read-only",
	}) :: any
end

local function spawn_in(cwd: string, kv: { [string]: any }?): any
	local plugin = Stub.load({ file = "host.luau", env = { HOME = "/r" }, kv = kv or { worktreeIndex = INDEX } })
	return plugin.handlers.spawn({
		program = "/bin/zsh",
		args = read_only({ "-l" }),
		cwd = cwd,
		env = table.clone(DAEMON),
	})
end

-- The worktree variables and the daemon variables of a shell in `path`, on `branch`.
local function env_of(path: string, branch: string?): { [string]: string }
	local env = table.clone(DAEMON)
	env.TERN_WT_PATH, env.TERN_WT_MAIN, env.TERN_WT_BRANCH = path, "/src/a", branch
	return env
end

test("a shell at a worktree path gets the worktree variables", function()
	same(spawn_in("/r/a/feature").env, env_of("/r/a/feature", "feature"), "env")
end)

test("a detached HEAD gives no TERN_WT_BRANCH", function()
	same(spawn_in("/r/7-abc1234").env, env_of("/r/7-abc1234"), "env")
end)

test("the program, the arguments, the cwd and the daemon variables are kept", function()
	local spec = spawn_in("/r/a/feature/src")
	same(
		spec,
		{ program = "/bin/zsh", args = { "-l" }, cwd = "/r/a/feature/src", env = env_of("/r/a/feature", "feature") },
		"spec"
	)
end)

local RAISING: { [string]: any } = setmetatable({}, {
	__index = function()
		error("kv.json is not JSON")
	end,
}) :: any

runner.cases(
	{
		{ "no index gives nothing", {} },
		{ "a kv read that raises gives nothing", RAISING },
		{
			"an entry without a string main gives nothing",
			{ worktreeIndex = { ["/r/a/feature"] = { main = 1, branch = "feature" } } },
		},
		{ "an entry that is not a table gives nothing", { worktreeIndex = { ["/r/a/feature"] = "feature" } } },
	} :: { { any } },
	function(case)
		eq(spawn_in("/r/a/feature", case[2]), nil, "spec")
	end,
	function(case)
		return case[1]
	end
)

test("a key that is not a string is skipped and a string key still matches", function()
	local index: { [any]: any } =
		{ [7] = { main = "/src/x" }, ["/r/a/feature"] = { main = "/src/a", branch = "feature" } }
	local spec = spawn_in("/r/a/feature/src", { worktreeIndex = index })
	eq(spec ~= nil and spec.env.TERN_WT_PATH, "/r/a/feature", "TERN_WT_PATH")
end)

test("a leading ~ is expanded with HOME and the cwd is kept as given", function()
	local spec = spawn_in("~/a/feature")
	eq(spec.env.TERN_WT_PATH, "/r/a/feature", "TERN_WT_PATH")
	eq(spec.cwd, "~/a/feature", "cwd")
end)

runner.finish()
