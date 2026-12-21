--!strict

local serde = require("@lune/serde")
local Stub = require("./stub")
local runner = require("./runner")
local test, eq, same = runner.test, runner.eq, runner.same

local WORKTREE = "/wt/worktrees/app/feat"
local OTHER = "/wt/worktrees/app/fix"
local NBSP = "\194\160"
local CONFIG = Stub.CONFIG
local OPTIONS = "/plugin-data/config.json"

-- The index with WORKTREE (a checkout with `checkout`) and OTHER as managed worktrees.
local function index(checkout: boolean?): { [string]: any }
	return {
		[WORKTREE] = {
			main = "/r/app",
			branch = "feat",
			changed = 0,
			owner = "tern",
			kind = checkout and "checkout" or nil,
		},
		[OTHER] = { main = "/r/app", branch = "fix", changed = 0, owner = "tern" },
	}
end

local function config_with(teardown: string): string
	return Stub.answer("config", { home = "/home/u" }, { teardown = teardown })
end

-- A window with pane 1 of tab 1 in WORKTREE/src, plus `extra` panes, over the index of `index(checkout)`.
local function worktree_window(checkout: boolean?, extra: { Stub.Pane }?, fail: Stub.Fail?): (Stub.Harness, any)
	local panes: { Stub.Pane } = { { pane = 1, tab = 1, cwd = WORKTREE .. "/src" } }
	table.move(extra or {}, 1, #(extra or {}), 2, panes)
	local plugin, cx = Stub.scenario({ panes = panes, root = "/wt/worktrees", index = index(checkout), fail = fail })
	return plugin, cx
end

-- Presses the close key on the last tab of WORKTREE (a checkout with `checkout`), and answers the `config` run of the
-- picker with `config` and `status` (default CONFIG and 0). With `start`, `window_start` runs first, so that the
-- window half records WORKTREE as the worktree of tab 1.
local function close_worktree_tab(config: string?, status: number?, start: boolean?, checkout: boolean?)
	local plugin, cx = worktree_window(checkout)
	if start then
		plugin.handlers.window_start(cx)
	end
	eq(plugin.overrides.close_tab(cx), true, "close_tab result")
	Stub.expect(plugin, cx, { asked = 0, config = Stub.argv("config", {}) }, "before config answers")
	plugin:answer("config", config or CONFIG, status, cx)
	Stub.expect(plugin, cx, { asked = 1, kind = "pick" }, "after config answers")
	return plugin, cx
end

-- Picks Tear down in the close-tab picker for WORKTREE (a checkout with `checkout`), then fails its dry run with
-- `stdout`. Checks that the tab stays, that no real remove starts, and that the failed-teardown picker opens.
local function fail_teardown(stdout: string, checkout: boolean?): (Stub.Harness, any)
	local plugin, cx = close_worktree_tab(nil, nil, nil, checkout)
	Stub.pick(cx, "teardown", 1)
	plugin:answer("remove", stdout, 1, cx)
	Stub.expect(plugin, cx, { asked = 2, kind = "pick", remove = "", tabs = 1, level = "error" }, "after remove fails")
	return plugin, cx
end

-- A `dirty_worktree` answer of `remove` with `fields` in its error.
local function dirty(fields: { [string]: any }): string
	local err: { [string]: any } =
		{ code = "dirty_worktree", message = "dirty", existing = WORKTREE, hardToRebuild = {} }
	for key, value in fields do
		err[key] = value
	end
	return serde.encode("json", { error = err })
end

-- A `dirty_worktree` answer with 12 changes and 3 hard-to-rebuild files.
local DIRTY = (function(): string
	local changes, hard, files = {}, {}, {}
	for i = 1, 12 do
		table.insert(changes, " M c" .. i)
		table.insert(files, " M c" .. i)
	end
	for i = 1, 3 do
		table.insert(hard, "i" .. i)
		table.insert(files, "!! i" .. i)
	end
	return dirty({ files = files, changes = changes, hardToRebuild = hard })
end)()

local REMOVE_VARS = Stub.worktree_vars("feat")
local DELETED = Stub.fixture("remove-deleted", REMOVE_VARS)
-- The answer of a dry run of `remove` for WORKTREE.
local DRY_RUN = Stub.answer("remove-deleted", REMOVE_VARS, { branchDeleted = false, branchKept = nil, dryRun = true })
local DELETING = { level = "info", title = "Deleting worktree feat…" }

test("closing a worktree tab lists Keep worktree first, then Tear down", function()
	local _, cx = close_worktree_tab()
	same(cx.asked[1].opts, {
		placeholder = "Closing worktree tab · …/worktrees/app/feat",
		icon = "branch",
		items = {
			{ id = "keep", label = "Keep worktree", detail = "closes the tab, keeps the worktree", icon = "folder" },
			{
				id = "teardown",
				label = "Tear down",
				detail = "removes worktree, deletes branch if merged",
				icon = "trash",
			},
		},
	}, "opts")
end)

test("closing a tab in the ~/ form of a managed worktree opens the teardown picker", function()
	local plugin, cx = Stub.scenario({
		panes = { { pane = 1, tab = 1, cwd = "~/wt/app/feat/src" } },
		index = { ["/home/u/wt/app/feat"] = { main = "/r/app", branch = "feat", changed = 0, owner = "tern" } },
	})
	eq(plugin.overrides.close_tab(cx), true, "close_tab result")
	plugin:answer("config", CONFIG, 0, cx)
	Stub.expect(plugin, cx, { asked = 1, placeholder = "Closing worktree tab · ~/wt/app/feat" })
end)

-- The Tear down item of the close-tab picker after each `config` answer, for a worktree and a checkout.
runner.cases({
	{
		name = "the Tear down item shows the teardown policy that tern-wt config gives",
		config = config_with("worktree+branch"),
		detail = "removes worktree, deletes branch",
	},
	{
		name = "a failed tern-wt config still opens the close-tab picker, and the Tear down item has no detail",
		config = '{"error":{"code":"config_invalid","message":"bad"}}',
		status = 1,
	},
	{ checkout = true, detail = "removes worktree, deletes branch in main checkout if merged" },
	{ checkout = true, teardown = "worktree+branch", detail = "removes worktree, deletes branch in main checkout" },
	{ checkout = true, teardown = "worktree", detail = "removes worktree, keeps branch in main checkout" },
}, function(case)
	local config = if case.teardown ~= nil then config_with(case.teardown) else case.config
	local _, cx = close_worktree_tab(config, case.status, nil, case.checkout)
	same(
		cx.asked[1].opts.items[2],
		{ id = "teardown", label = "Tear down", icon = "trash", detail = case.detail },
		"item"
	)
end, function(case)
	return case.name or `the Tear down item of a checkout reads "{case.detail}"`
end)

test("a teardown whose answer gives the real path of a checkout deletes the entry of the asked path", function()
	local plugin, cx = close_worktree_tab(nil, nil, nil, true)
	Stub.pick(cx, "teardown", 1)
	local gone = Stub.answer("remove-checkout-gone", { worktree = "/private" .. WORKTREE, repo = "/r/app" }, {})
	plugin:answer("remove", gone, 0, cx)
	plugin:answer("remove", gone, 0, cx)
	eq(plugin.kv.worktreeIndex[WORKTREE], nil, "entry of the asked path")
	eq(plugin.kv.worktreeIndex[OTHER] ~= nil, true, "entry of the other worktree")
end)

-- A dismiss, a pick or a pick err in the close-tab picker (`stage` 1) or the failed-teardown picker (`stage` 2) that
-- runs nothing, and the tabs left.
runner.cases({
	{ name = "dismissing the close-tab picker sends no remove and keeps the tab", stage = 1, tabs = 1 },
	{ name = "Keep worktree closes the tab and sends no remove", stage = 1, id = "keep", tabs = 0 },
	{ name = "a pick err while closing a tab still closes the tab", stage = 1, err = "boom", tabs = 0 },
	{
		name = "a pick err with Tear down picked keeps the worktree and closes the tab",
		stage = 1,
		id = "teardown",
		err = "boom",
		tabs = 0,
	},
	{ name = "dismissing the failed teardown sends nothing and keeps the tab", stage = 2, tabs = 1 },
	{
		name = "a failed-teardown pick err with Force delete picked sends nothing",
		stage = 2,
		id = "force",
		err = "boom",
		tabs = 1,
	},
	{
		name = "a failed-teardown pick err with Retry picked sends nothing",
		stage = 2,
		id = "retry",
		err = "boom",
		tabs = 1,
	},
}, function(case)
	local plugin, cx = close_worktree_tab()
	if case.stage == 2 then
		plugin, cx = fail_teardown(DIRTY)
	end
	Stub.pick(cx, case.id, case.stage, case.err)
	Stub.expect(plugin, cx, { runs = 0, tabs = case.tabs })
	if case.tabs == 0 then
		eq(cx.effects[#cx.effects], "close_tab 1", "last effect")
	end
end)

runner.cases({
	{ name = "Keep worktree closes the tab, and its tab_closed asks no second time", id = "keep" },
	{ name = "Tear down closes the tab after the dry run, and its tab_closed asks no second time", id = "teardown" },
}, function(case)
	local plugin, cx = close_worktree_tab(nil, nil, true)
	Stub.pick(cx, case.id, 1)
	if case.id == "teardown" then
		plugin:answer("remove", DRY_RUN, 0, cx)
		plugin:answer("remove", DELETED, 0, cx)
	end
	Stub.expect(plugin, cx, { tabs = 0, config = "", asked = 1, remove = "" })
end)

test("Keep worktree when the worktree tab does not get focus toasts and runs no close_tab", function()
	local plugin, cx = worktree_window(nil, { { pane = 2, tab = 2, cwd = "/tmp" } }, { focus = true })
	eq(plugin.overrides.close_tab(cx), true, "close_tab result")
	plugin:answer("config", CONFIG, 0, cx)
	cx.focused = 2
	Stub.pick(cx, "keep", 1)
	Stub.expect(plugin, cx, {
		effects = "focus 1 failed",
		title = "Could not focus the worktree tab",
		detail = "Close it by hand",
		tabs = 2,
	})
end)

test("Tear down closes the tab once the dry run passes, before the real remove answers", function()
	local plugin, cx = close_worktree_tab()
	Stub.pick(cx, "teardown", 1)
	Stub.expect(plugin, cx, { remove = Stub.argv("remove-keep-tab-dry-run", REMOVE_VARS), tabs = 1 }, "dry run")
	plugin:answer("remove", DRY_RUN, 0, cx)
	Stub.expect(plugin, cx, { remove = Stub.argv("remove-keep-tab", REMOVE_VARS), tabs = 0, toasts = 1 }, "real run")
	eq(plugin.kv.worktreeIndex[WORKTREE] ~= nil, true, "entry before the real remove answers")
	plugin:answer("remove", DELETED, 0, cx)
	Stub.expect(plugin, cx, { title = "Deleted" .. NBSP .. "worktree and branch", toasts = 2, asked = 1 }, "answer")
	eq(plugin.kv.worktreeIndex[WORKTREE], nil, "entry after the real remove answers")
end)

test("a real remove that fails after the tab closed toasts the failure, opens no picker and keeps the entry", function()
	local plugin, cx = close_worktree_tab()
	Stub.pick(cx, "teardown", 1)
	plugin:answer("remove", DRY_RUN, 0, cx)
	plugin:answer("remove", DIRTY, 1, cx)
	Stub.expect(plugin, cx, { tabs = 0, asked = 1, level = "error", runs = 0 })
	eq(string.sub(Stub.last(cx).title, 1, #"Teardown failed: "), "Teardown failed: ", "toast title")
	eq(plugin.kv.worktreeIndex[WORKTREE] ~= nil, true, "entry of the kept worktree")
end)

test("two teardowns at once each run their dry run, then their real remove", function()
	local plugin, cx = worktree_window(nil, { { pane = 2, tab = 2, cwd = OTHER } })
	eq(plugin.overrides.close_tab(cx), true, "close_tab of tab 1")
	plugin:answer("config", CONFIG, 0, cx)
	cx.focused = 2
	eq(plugin.overrides.close_tab(cx), true, "close_tab of tab 2")
	Stub.expect(plugin, cx, { config = "", asked = 2 }, "one config for both")
	Stub.pick(cx, "teardown", 1)
	Stub.pick(cx, "teardown", 2)
	local dry = plugin:take("remove")
	eq(#dry, 2, "dry runs")
	dry[2]:respond(DRY_RUN, 0, cx)
	dry[1]:respond(DRY_RUN, 0, cx)
	local real = plugin:take("remove")
	eq(table.concat(real[1].argv, " ", 2), Stub.argv("remove-keep-tab", Stub.worktree_vars("fix")), "first real")
	eq(table.concat(real[2].argv, " ", 2), Stub.argv("remove-keep-tab", REMOVE_VARS), "second real")
	real[1]:respond(Stub.fixture("remove-deleted", Stub.worktree_vars("fix")), 0, cx)
	real[2]:respond(DELETED, 0, cx)
	local deleted = "success Deleted" .. NBSP .. "worktree and branch"
	eq(Stub.toast_lines(cx, "deleted"), deleted .. "; " .. deleted, "toasts")
	eq(next(plugin.kv.worktreeIndex), nil, "entries")
end)

-- Each row: the options file text at the first and at the second teardown (nil: no file), and the `config` runs.
runner.cases({
	{ first = "{}", second = "{}", configs = 1 },
	{ first = "{}", second = '{"teardown":"worktree"}', configs = 2 },
	{ first = "{}", configs = 2 },
	{ configs = 1 },
}, function(case)
	local files: { [string]: string } = { [OPTIONS] = case.first }
	local plugin, cx = Stub.scenario({
		panes = { { pane = 1, tab = 1, cwd = WORKTREE .. "/src" }, { pane = 2, tab = 2, cwd = OTHER } },
		root = "/wt/worktrees",
		index = index(),
		files = files,
	})
	eq(plugin.overrides.close_tab(cx), true, "first close_tab")
	plugin:answer("config", config_with("worktree"), 0, cx)
	Stub.pick(cx, "keep", 1)
	files[OPTIONS] = case.second
	cx.focused = 2
	eq(plugin.overrides.close_tab(cx), true, "second close_tab")
	eq(#plugin:pending("config"), case.configs - 1, "config runs of the second teardown")
	if case.configs == 1 then
		eq(cx.asked[2].opts.items[2].detail, "removes worktree, keeps branch", "detail of the kept answer")
	end
end, function(case)
	return `two teardowns with the options file {case.first or "missing"}, then {case.second or "missing"}, run config {case.configs} time(s)`
end)

-- Tear down, then Retry and Force delete after a failed dry run: the `remove` each sends and the toast while it runs.
runner.cases({
	{
		name = "Tear down sends a dry run and shows a deleting toast while remove runs",
		argv = "remove-keep-tab-dry-run",
	},
	{ name = "Retry sends remove again and shows a deleting toast", id = "retry", argv = "remove-keep-tab-dry-run" },
	{
		name = "Force delete sends remove with --force and shows a deleting toast",
		id = "force",
		argv = "remove-keep-tab-force",
	},
}, function(case)
	local plugin, cx = close_worktree_tab()
	if case.id ~= nil then
		plugin, cx = fail_teardown(DIRTY)
	end
	table.clear(cx.toasts)
	Stub.pick(cx, case.id or "teardown", #cx.asked)
	eq(plugin:pending_line("remove"), Stub.argv(case.argv, REMOVE_VARS), "remove argv")
	same(cx.toasts, { DELETING }, "toasts while remove runs")
end)

-- A window whose tab 1 held `live` panes at window start, then a `tab_closed` of tab 1 seen from a window with pane
-- `seen` (default pane 3 in tab 2 at /tmp).
local function closed_elsewhere(live: { Stub.Pane }, seen: Stub.Pane?): (Stub.Harness, any)
	local plugin, liveCx = Stub.scenario({ panes = live, root = "/wt/worktrees", index = index() })
	plugin.handlers.window_start(liveCx)
	local view = seen or { pane = 3, tab = 2, cwd = "/tmp" }
	local cx = Stub.cx({ view }, view.pane)
	plugin.handlers.tab_closed({ tab = 1 }, cx)
	return plugin, cx
end

test("a closed tab with two worktrees asks twice, and Escape keeps both", function()
	local plugin, cx = closed_elsewhere({ { pane = 1, tab = 1, cwd = WORKTREE }, { pane = 2, tab = 1, cwd = OTHER } })
	plugin:answer("config", CONFIG, 0, cx)
	Stub.expect(plugin, cx, { asked = 1, placeholder = "Worktree tab closed · …/worktrees/app/feat" })
	same(
		cx.asked[1].opts.items[1],
		{ id = "keep", label = "Keep worktree", detail = "keeps the worktree", icon = "folder" },
		"items[1]"
	)
	Stub.pick(cx, nil, 1)
	Stub.expect(plugin, cx, { asked = 2, kind = "pick", placeholder = "Worktree tab closed · …/worktrees/app/fix" })
	Stub.pick(cx, nil, 2)
	Stub.expect(plugin, cx, { remove = "", tabs = 1 })
end)

test("a closed tab asks nothing for a worktree with a pane in another tab", function()
	local plugin, cx = closed_elsewhere(
		{ { pane = 1, tab = 1, cwd = WORKTREE }, { pane = 2, tab = 2, cwd = WORKTREE .. "/src" } },
		{ pane = 2, tab = 2, cwd = WORKTREE .. "/src" }
	)
	Stub.expect(plugin, cx, { config = "", asked = 0 })
end)

-- Each failed `remove` answer, the cause in the title of its toast and of the failed-teardown picker, and the detail
-- of Force delete in that picker.
runner.cases({
	{
		name = "a failed teardown toasts the files, ignored ones first in the 10",
		answer = DIRTY,
		cause = "15 files with work to lose:  M c1,  M c2,  M c3,  M c4,  M c5,  M c6,  M c7; "
			.. "ignored, hard to rebuild: i1, i2, i3; and 5 more",
	},
	{
		name = "the failed-teardown picker names the file that stops the teardown, not the worktree path",
		answer = dirty({
			message = WORKTREE .. " has work that removing it would lose",
			files = { "?? .setup-ran" },
			changes = { "?? .setup-ran" },
		}),
		cause = "1 file with work to lose: ?? .setup-ran",
		noSlash = true,
	},
	{
		name = "a failed teardown toasts the changes and the hard-to-rebuild files of the CLI answer",
		answer = Stub.fixture("remove-dirty", { worktree = WORKTREE }),
		cause = "2 files with work to lose: ?? junk.txt; ignored, hard to rebuild: .env",
	},
	{
		name = "a failed teardown reads changes and hardToRebuild, not files",
		answer = Stub.answer("remove-dirty", { worktree = WORKTREE }, function(res: any)
			res.error.files = { "?? other.txt" }
		end),
		cause = "2 files with work to lose: ?? junk.txt; ignored, hard to rebuild: .env",
	},
	{
		name = "a failed teardown counts unpushed and stash entries as commits, not files",
		answer = dirty({ message = "x", files = {}, changes = { "M a.txt", "unpushed 1a2b3c4", "stash 5d6e7f8" } }),
		cause = "1 file and 2 commits with work to lose: M a.txt, unpushed 1a2b3c4, stash 5d6e7f8",
	},
	{
		name = "a failed teardown names the worktree by its folder in the git message and keeps the saved files path",
		answer = serde.encode("json", {
			error = { code = "git_failed", message = `fatal: '{WORKTREE}' is locked`, staging = WORKTREE .. ".carry" },
		}),
		cause = "fatal: 'feat' is locked · Saved files: …/worktrees/app/feat.carry",
	},
	{
		name = "the failed teardown picker of a checkout names its unpushed commit and says that Force delete discards it",
		answer = Stub.fixture("remove-checkout-dirty", { worktree = WORKTREE, commit = "abc1234" }),
		checkout = true,
		cause = "1 commit with work to lose: unpushed abc1234",
		force = "discards uncommitted work and unpushed commits",
	},
}, function(case)
	local _, cx = fail_teardown(case.answer, case.checkout)
	local title = "Teardown failed: " .. case.cause
	same(Stub.last(cx), { level = "error", title = title }, "toast")
	same(cx.asked[2].opts, {
		placeholder = title,
		icon = "branch",
		items = {
			{ id = "retry", label = "Retry", icon = "repeat" },
			{
				id = "force",
				label = "Force delete",
				detail = case.force or "discards uncommitted work",
				icon = "trash",
			},
		},
	}, "opts")
	eq(string.find(title, if case.noSlash then "/" else WORKTREE, 1, true), nil, "path in the placeholder")
end)

-- Each `remove` answer to a Force delete, and the title suffix and the detail of the Deleted worktree toast. Only the
-- deleting toast comes before it.
runner.cases({
	{ name = "a detached worktree", answer = Stub.fixture("remove-detached", REMOVE_VARS), title = "" },
	{ name = "a deleted branch", answer = DELETED, title = " and branch" },
	{
		name = "a branch kept by policy",
		answer = Stub.fixture("remove-kept-policy", REMOVE_VARS),
		title = ", kept branch",
	},
	{
		name = "a branch that is not merged",
		answer = Stub.fixture("remove-kept-not-merged", REMOVE_VARS),
		title = ", kept branch: not merged",
		detail = "merge check failed",
	},
	{
		name = "a branch that git did not delete",
		answer = Stub.answer("remove-kept-policy", REMOVE_VARS, {
			branch = "feat",
			branchKept = "not_deleted",
			warnings = { "branch feat not deleted: error: in use" },
		}),
		title = ", kept branch",
		detail = "branch feat not deleted",
	},
	{
		name = "a not-merged warning with branchKept policy, which branchKept decides",
		answer = Stub.answer(
			"remove-kept-policy",
			REMOVE_VARS,
			{ branch = "feat", warnings = { "kept local branch feat: not merged" } }
		),
		title = ", kept branch",
		detail = "kept local branch feat",
	},
	{
		name = "a checkout whose main checkout branch is deleted",
		answer = Stub.fixture("remove-checkout-gone", REMOVE_VARS),
		title = " and branch",
	},
	{
		name = "a checkout whose main checkout branch is kept",
		answer = Stub.fixture("remove-checkout-not-held", REMOVE_VARS),
		title = ", kept branch",
		detail = "branch feature/x not deleted",
	},
}, function(case)
	local plugin, cx = fail_teardown(DIRTY)
	table.clear(cx.toasts)
	Stub.pick(cx, "force", 2)
	plugin:answer("remove", case.answer, 0, cx)
	local done = { level = "success", title = "Deleted" .. NBSP .. "worktree" .. case.title, detail = case.detail }
	same(cx.toasts, { DELETING, done }, "toasts")
end, function(case)
	return "the Deleted worktree toast after Force delete of " .. case.name .. " says what happened to the branch"
end)

runner.finish()
