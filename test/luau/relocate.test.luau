--!strict

local serde = require("@lune/serde")
local Stub = require("./stub")
local runner = require("./runner")
local test, eq, same = runner.test, runner.eq, runner.same

local ELSEWHERE = Stub.fixture("create-elsewhere", Stub.ELSEWHERE_VARS)

-- Picks `branch` (default x) in the branch picker of /r/app and answers its `create` with `answer` (default
-- ELSEWHERE) and status 1. `kv` defaults to a kept worktree root of /wt/worktrees.
local function picked(answer: string?, branch: string?, kv: { [string]: any }?): (Stub.Harness, any)
	local plugin, cx = Stub.scenario({ kv = kv or { worktreeRoot = "/wt/worktrees" } })
	plugin:pick_branch(cx, "b:" .. (branch or "x"), Stub.OFFLINE)
	plugin:answer("create", answer or ELSEWHERE, 1, cx)
	return plugin, cx
end

-- `picked` with ELSEWHERE, which opens the relocate picker.
local function open_relocate(kv: { [string]: any }?): (Stub.Harness, any)
	local plugin, cx = picked(nil, nil, kv)
	Stub.expect(plugin, cx, { asked = 2, kind = "pick" }, "relocate picker")
	return plugin, cx
end

-- `open_relocate`, then Relocate, whose `create` gets `answer` with status 1.
local function relocated(answer: string): (Stub.Harness, any)
	local plugin, cx = open_relocate()
	Stub.pick(cx, "relocate", 2)
	plugin:answer("create", answer, 1, cx)
	return plugin, cx
end

test("relocate asks with one Relocate item", function()
	local _, cx = open_relocate()
	same(cx.asked[2].opts, {
		placeholder = `Worktree of this branch is at {Stub.ELSEWHERE_VARS.existing}`,
		items = { { id = "relocate", label = "Relocate to …/worktrees/app/x", icon = "folder" } },
	}, "opts")
end)

test("without a worktree root the Relocate item shows the whole target path", function()
	local _, cx = open_relocate({})
	eq(cx.asked[2].opts.items[1].label, "Relocate to /wt/worktrees/app/x", "items[1].label")
end)

test("a worktree outside the root replaces the create toast before the relocate picker", function()
	local _, cx = open_relocate()
	eq(Stub.last(cx).title, "Worktree of x is outside the worktree root", "toast title")
end)

runner.cases(
	{
		{ name = "dismissing relocate sends no create" },
		{ name = "a relocate pick err sends no create", id = "relocate", err = "boom" },
	} :: { { name: string, id: string?, err: string? } },
	function(case)
		return case.name
	end,
	function(case)
		local plugin, cx = open_relocate()
		Stub.pick(cx, case.id, 2, case.err)
		eq(plugin:pending_line("create"), "", "create calls")
	end
)

test("Relocate sends create with --relocate", function()
	local plugin, cx = open_relocate()
	Stub.pick(cx, "relocate", 2)
	eq(plugin:pending_line("create"), Stub.argv("create-branch-relocate", { repo = "/r/app", branch = "x" }), "argv")
end)

-- A `dirty_worktree` answer of `create` with the `changes` and `files` `{ "?? junk.txt" }` and `message`.
local function dirty_answer(message: string): string
	local files = { "?? junk.txt" }
	return serde.encode("json", {
		error = {
			code = "dirty_worktree",
			message = message,
			changes = files,
			existing = "/c/app-x",
			files = files,
			hardToRebuild = {},
		},
	})
end

local JUNK = "1 file with work to lose: ?? junk.txt"
local STAGING = "/tmp/tern-wt-carry-a"

-- Each failed `create` and the error toast it shows.
runner.cases(
	{
		{
			name = "a relocate of a worktree with work to lose toasts its files",
			run = function()
				return relocated(Stub.fixture("relocate-dirty", { worktree = "/old/app/x" }))
			end,
			toast = { title = "Cannot relocate: uncommitted changes", detail = JUNK },
		},
		{
			name = "a create that finds an earlier checkout with work to lose toasts its files, not a relocate",
			run = function()
				return picked(dirty_answer("/c/app-x has work that finishing it would lose"))
			end,
			toast = { title = "Cannot finish the earlier worktree of x: it has work to lose", detail = JUNK },
		},
		{
			name = "a dirty_worktree of a create that opens the main checkout toasts the message of the CLI",
			run = function()
				return picked(dirty_answer("/r/app has work to lose"), "main")
			end,
			toast = { title = "/r/app has work to lose" },
		},
		{
			name = "a failed relocate toasts the error and the saved files",
			run = function()
				return relocated(Stub.fixture("relocate-staging", { staging = STAGING }))
			end,
			toast = {
				title = `fake gh: no fixture; the carried files stay in {STAGING}`,
				detail = `Saved files: {STAGING}`,
			},
		},
	} :: { any },
	function(case)
		return case.name
	end,
	function(case)
		local _, cx = case.run()
		case.toast.level = "error"
		same(Stub.last(cx), case.toast, "toast")
	end
)

runner.finish()
