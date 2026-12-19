--!strict

local serde = require("@lune/serde")
local Stub = require("./stub")
local runner = require("./runner")
local test, eq = runner.test, runner.eq

local BRANCHES = Stub.fixture("branches-offline", { repo = "/r/app" })
local ELSEWHERE = Stub.fixture("create-elsewhere", Stub.ELSEWHERE_VARS)

-- Picks `x` in the branch picker of /r/app and answers its `create` with ELSEWHERE. `kv` defaults to a kept
-- worktree root of /wt/worktrees.
local function open_relocate(kv: { [string]: any }?): (Stub.Harness, any)
	local cx = Stub.cx({ { pane = 1, tab = 1, cwd = "/r/app" } }, 1)
	local plugin = Stub.load({ env = Stub.ENV, kv = kv or { worktreeRoot = "/wt/worktrees" } })
	plugin:pick_branch(cx, "b:x", BRANCHES)
	plugin:answer("create", ELSEWHERE, 1, cx)
	eq(#cx.asked, 2, "pickers and prompts opened")
	eq(cx.asked[2].kind, "pick", "request kind")
	return plugin, cx
end

test("relocate asks with one Relocate item", function()
	local _, cx = open_relocate()
	local opts = cx.asked[2].opts
	eq(opts.placeholder, `Worktree of this branch is at {Stub.ELSEWHERE_VARS.existing}`, "placeholder")
	eq(#opts.items, 1, "items")
	eq(opts.items[1].id, "relocate", "items[1].id")
	eq(opts.items[1].label, "Relocate to …/worktrees/app/x", "items[1].label")
	eq(opts.items[1].icon, "folder", "items[1].icon")
end)

test("without a worktree root the Relocate item shows the whole target path", function()
	local _, cx = open_relocate({})
	eq(cx.asked[2].opts.items[1].label, "Relocate to /wt/worktrees/app/x", "items[1].label")
end)

test("a worktree outside the root replaces the create toast before the relocate picker", function()
	local _, cx = open_relocate()
	eq(cx.toasts[#cx.toasts].title, "Worktree of x is outside the worktree root", "toast title")
end)

test("dismissing relocate sends no create", function()
	local plugin, cx = open_relocate()
	cx.asked[2].next(nil, nil, cx)
	eq(#plugin:pending("create"), 0, "create calls")
end)

test("a relocate pick err sends no create", function()
	local plugin, cx = open_relocate()
	cx.asked[2].next(Stub.item(cx.asked[2], "relocate"), "boom", cx)
	eq(#plugin:pending("create"), 0, "create calls")
end)

test("Relocate sends create with --relocate", function()
	local plugin, cx = open_relocate()
	cx.asked[2].next(Stub.item(cx.asked[2], "relocate"), nil, cx)
	local creates = plugin:pending("create")
	eq(#creates, 1, "create calls")
	eq(creates[1], Stub.argv("create-branch-relocate", { repo = "/r/app", branch = "x" }), "create argv")
end)

test("a relocate of a worktree with work to lose toasts its files", function()
	local plugin, cx = open_relocate()
	cx.asked[2].next(Stub.item(cx.asked[2], "relocate"), nil, cx)
	plugin:answer("create", Stub.fixture("relocate-dirty", { worktree = "/old/app/x" }), 1, cx)
	local toast = cx.toasts[#cx.toasts]
	eq(toast.level, "error", "toast level")
	eq(toast.title, "Cannot relocate: uncommitted changes", "toast title")
	eq(toast.detail, "1 file with work to lose: ?? junk.txt", "toast detail")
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

test("a create that finds an earlier checkout with work to lose toasts its files, not a relocate", function()
	local cx = Stub.cx({ { pane = 1, tab = 1, cwd = "/r/app" } }, 1)
	local plugin = Stub.load({ env = Stub.ENV, kv = { worktreeRoot = "/wt/worktrees" } })
	plugin:pick_branch(cx, "b:x", BRANCHES)
	plugin:answer("create", dirty_answer("/c/app-x has work that finishing it would lose"), 1, cx)
	local toast = cx.toasts[#cx.toasts]
	eq(toast.level, "error", "toast level")
	eq(toast.title, "Cannot finish the earlier worktree of x: it has work to lose", "toast title")
	eq(toast.detail, "1 file with work to lose: ?? junk.txt", "toast detail")
end)

test("a dirty_worktree of a create that opens the main checkout toasts the message of the CLI", function()
	local cx = Stub.cx({ { pane = 1, tab = 1, cwd = "/r/app" } }, 1)
	local plugin = Stub.load({ env = Stub.ENV, kv = { worktreeRoot = "/wt/worktrees" } })
	plugin:pick_branch(cx, "b:main", BRANCHES)
	plugin:answer("create", dirty_answer("/r/app has work to lose"), 1, cx)
	local toast = cx.toasts[#cx.toasts]
	eq(toast.level, "error", "toast level")
	eq(toast.title, "/r/app has work to lose", "toast title")
end)

test("a failed relocate toasts the error and the saved files", function()
	local plugin, cx = open_relocate()
	cx.asked[2].next(Stub.item(cx.asked[2], "relocate"), nil, cx)
	local staging = "/tmp/tern-wt-carry-a"
	plugin:answer("create", Stub.fixture("relocate-staging", { staging = staging }), 1, cx)
	local toast = cx.toasts[#cx.toasts]
	eq(toast.level, "error", "toast level")
	eq(toast.title, `fake gh: no fixture; the carried files stay in {staging}`, "toast title")
	eq(toast.detail, `Saved files: {staging}`, "toast detail")
end)

runner.finish()
