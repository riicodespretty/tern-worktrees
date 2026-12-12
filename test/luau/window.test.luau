--!strict

local Stub = require("./stub")
local runner = require("./runner")
local test, eq = runner.test, runner.eq

local ROOT = "/wt/worktrees"
local WORKTREE = "/wt/worktrees/app/feat"
local CONFIG = Stub.fixture("config", { home = "/home/u" })
local LIST_ALL_ARGV = Stub.argv("list-all", {})
local SETUP_ARGV = Stub.argv("setup", {})

type OwnerCase = {
	what: string,
	entry: { [string]: any },
	panes: { Stub.Pane },
	exists: boolean,
	asks: boolean,
}

local function entry_with(owner: string?): { [string]: any }
	return { main = "/r/app", branch = "feat", changed = 0, owner = owner }
end

for _, case in
	{
		{
			what = "owner tern",
			entry = entry_with("tern"),
			panes = { { pane = 1, tab = 1, cwd = WORKTREE } },
			exists = true,
			asks = true,
		},
		{
			what = "owner tern and a cwd nested in the worktree",
			entry = entry_with("tern"),
			panes = { { pane = 1, tab = 1, cwd = WORKTREE .. "/src" } },
			exists = true,
			asks = true,
		},
		{
			what = "owner omp",
			entry = entry_with("omp"),
			panes = { { pane = 1, tab = 1, cwd = WORKTREE } },
			exists = true,
			asks = false,
		},
		{
			what = "no owner",
			entry = entry_with(nil),
			panes = { { pane = 1, tab = 1, cwd = WORKTREE } },
			exists = true,
			asks = false,
		},
		{
			what = "an unknown owner",
			entry = entry_with("orca"),
			panes = { { pane = 1, tab = 1, cwd = WORKTREE } },
			exists = true,
			asks = false,
		},
		{
			what = "owner tern and a deleted folder",
			entry = entry_with("tern"),
			panes = { { pane = 1, tab = 1, cwd = WORKTREE } },
			exists = false,
			asks = false,
		},
		{
			what = "owner tern and a pane of another tab in the worktree",
			entry = entry_with("tern"),
			panes = { { pane = 1, tab = 1, cwd = WORKTREE .. "/src" }, { pane = 2, tab = 2, cwd = WORKTREE } },
			exists = true,
			asks = false,
		},
	} :: { OwnerCase }
do
	local files = if case.exists then { [WORKTREE .. "/.git"] = "" } else {}
	local function load(): Stub.Harness
		return Stub.load({
			env = Stub.ENV,
			files = files,
			kv = { worktreeRoot = ROOT, worktreeIndex = { [WORKTREE] = case.entry } },
		})
	end

	test(`close_tab {if case.asks then "asks" else "does not ask"} for a worktree with {case.what}`, function()
		local cx = Stub.cx(case.panes, 1)
		local plugin = load()
		eq(plugin.overrides.close_tab(cx), case.asks, "close_tab result")
		plugin:answer("config", CONFIG, 0, cx)
		eq(#cx.asked, if case.asks then 1 else 0, "pickers and prompts opened")
	end)

	test(`tab_closed {if case.asks then "asks" else "does not ask"} for a worktree with {case.what}`, function()
		local before = Stub.cx(case.panes, 1)
		local otherPanes: { Stub.Pane } = {}
		for _, pane in case.panes do
			if pane.tab ~= 1 then
				table.insert(otherPanes, pane)
			end
		end
		local after = Stub.cx(otherPanes, if #otherPanes > 0 then otherPanes[1].pane else nil)
		local plugin = load()
		plugin.handlers.window_start(before)
		plugin.handlers.tab_closed({ tab = 1 }, after)
		plugin:answer("config", CONFIG, 0, after)
		eq(#after.asked, if case.asks then 1 else 0, "pickers and prompts opened")
	end)
end

type ClosePaneCase = { what: string, panes: { Stub.Pane }, asks: boolean }

for _, case in
	{
		{ what = "one pane in the tab", panes = { { pane = 1, tab = 1, cwd = WORKTREE } }, asks = true },
		{
			what = "two panes of the worktree in the tab",
			panes = { { pane = 1, tab = 1, cwd = WORKTREE }, { pane = 2, tab = 1, cwd = WORKTREE } },
			asks = false,
		},
	} :: { ClosePaneCase }
do
	test(`close_pane {if case.asks then "asks" else "does not ask"} for a worktree with {case.what}`, function()
		local cx = Stub.cx(case.panes, 1)
		local plugin = Stub.load({
			env = Stub.ENV,
			files = { [WORKTREE .. "/.git"] = "" },
			kv = { worktreeRoot = ROOT, worktreeIndex = { [WORKTREE] = entry_with("tern") } },
		})
		eq(plugin.overrides.close_pane(cx), case.asks, "close_pane result")
		plugin:answer("config", CONFIG, 0, cx)
		eq(#cx.asked, if case.asks then 1 else 0, "pickers and prompts opened")
	end)
end

test("a list --all answer gives the worktree root without a trailing slash", function()
	local cx = Stub.cx({ { pane = 1, tab = 1, cwd = "/r/app/feat" } }, 1)
	local plugin = Stub.load({ env = Stub.ENV, files = { ["/r/app/feat/.git"] = "" } })
	plugin.handlers.window_start(cx)
	plugin:answer(
		"list",
		'{"root":"/r/","worktrees":[{"path":"/r/app/feat","repo":"/src/app","branch":"feat","dirty":false,'
			.. '"changed":0,"owner":"tern"}]}'
	)
	eq(plugin.kv.worktreeRoot, "/r", "remembered worktree root")
	eq(plugin.overrides.close_tab(cx), true, "close_tab result")
	plugin:answer("config", CONFIG, 0, cx)
	eq(#cx.asked, 1, "pickers and prompts opened")
end)

test("without a kept worktree root the window half has no ~/.tern-wt/worktrees root", function()
	local OLD = "/home/u/.tern-wt/worktrees/app/x"
	local cx = Stub.cx({ { pane = 1, tab = 1, cwd = OLD } }, 1)
	local plugin = Stub.load({ env = Stub.ENV, files = { [OLD .. "/.git"] = "gitdir: /src/app/.git/worktrees/x\n" } })
	eq(plugin:status(OLD), nil, "segments in the old default root")
	plugin.handlers.cwd({ pane = 1, path = OLD }, cx)
	eq(#plugin:pending("list"), 0, "list runs for a cwd in the old default root")
	eq(plugin.overrides.close_tab(cx), false, "close_tab result")
	eq(#cx.asked, 0, "pickers and prompts opened")
end)

local FEAT = "/wt/worktrees/app/feat"
local OMP = "/wt/7-abc1234"
local LISTED = Stub.fixture("list-all", { root = ROOT, repo = "/r/app", feat = FEAT, omp = OMP })
local BRANCHES = Stub.fixture("branches-offline", { repo = "/r/app" })
local REMOVED = Stub.answer("remove-kept-policy", Stub.worktree_vars("feat"), { branch = "feat" })
local CREATE_X_VARS = Stub.worktree_vars("x")
local CREATED = Stub.fixture("create-created", CREATE_X_VARS)

-- Starts a window with one pane in `cwd`, and answers its `list --all` with LISTED.
local function started(cwd: string): (Stub.Harness, any)
	local cx = Stub.cx({ { pane = 1, tab = 1, cwd = cwd } }, 1)
	local plugin = Stub.load({ env = Stub.ENV })
	plugin.handlers.window_start(cx)
	plugin:answer("list", LISTED, 0, cx)
	return plugin, cx
end

test("window_start writes the worktree index from list --all", function()
	local cx = Stub.cx({ { pane = 1, tab = 1, cwd = "/home/u" } }, 1)
	local plugin = Stub.load({ env = Stub.ENV })
	plugin.handlers.window_start(cx)
	eq(plugin:pending_line("list"), LIST_ALL_ARGV, "list calls")
	plugin:answer("list", LISTED, 0, cx)
	local feat = plugin.kv.worktreeIndex[FEAT]
	eq(feat.main, "/r/app", "main of feat")
	eq(feat.branch, "feat", "branch of feat")
	eq(feat.changed, 3, "changed of feat")
	eq(feat.owner, "tern", "owner of feat")
	eq(feat.kind, "linked", "kind of feat")
	local omp = plugin.kv.worktreeIndex[OMP]
	eq(omp.main, "/r/app", "main of the omp-owned worktree")
	eq(omp.branch, nil, "branch of the detached omp-owned worktree")
	eq(omp.changed, 0, "changed of the omp-owned worktree")
	eq(omp.owner, "omp", "owner of the omp-owned worktree")
end)

-- A `tern-wt setup` answer with the action `bin` for the CLI link and `skill` for the skill link.
local function setup_answer(bin: string, skill: string): string
	local vars = {
		binLink = "/home/u/.local/bin/tern-wt",
		binTarget = "/p/bin/tern-wt",
		skillLink = "/home/u/.agents/skills/tern-worktrees",
		skillTarget = "/p/skills/tern-worktrees",
	}
	return Stub.answer("setup", vars, function(answer: any)
		answer.links[1].action = bin
		answer.links[2].action = skill
	end)
end

-- Loads the window half, checks that the load itself starts no `setup`, that its timer then runs `setup` one time, and
-- that a window start runs no second one, and answers it with `stdout`, `status` and `stderr`. Gives the toasts that the
-- answer added, as `level title` lines.
local function toasts_after_setup(stdout: string, status: number, stderr: string?): string
	local cx = Stub.cx({ { pane = 1, tab = 1, cwd = "/home/u" } }, 1)
	local plugin = Stub.load({ env = Stub.ENV })
	eq(#plugin:pending("setup"), 0, "setup calls during the load")
	plugin:tick(0)
	eq(plugin:pending_line("setup"), SETUP_ARGV, "setup calls after the timer")
	plugin.handlers.window_start(cx)
	eq(plugin:pending_line("setup"), SETUP_ARGV, "setup calls after window_start")
	local before = #cx.toasts
	plugin:answer("setup", stdout, status, cx, stderr)
	local lines: { string } = {}
	for i = before + 1, #cx.toasts do
		table.insert(lines, cx.toasts[i].level .. " " .. cx.toasts[i].title)
	end
	return table.concat(lines, "; ")
end

local LINKED = "info Linked tern-wt and the tern-worktrees skill"

for _, case in
	{
		{ what = "both links created", bin = "created", skill = "created", toasts = LINKED },
		{ what = "one link replaced", bin = "kept", skill = "replaced", toasts = LINKED },
		{ what = "one link created", bin = "created", skill = "kept", toasts = LINKED },
		{ what = "both links kept", bin = "kept", skill = "kept", toasts = "" },
	}
do
	test(`loading the window half runs setup, and an answer with {case.what} toasts "{case.toasts}"`, function()
		eq(toasts_after_setup(setup_answer(case.bin, case.skill), 0), case.toasts, "toasts")
	end)
end

test("a failed setup at load toasts Setup failed with its message", function()
	local failed =
		'{"error":{"code":"path_conflict","message":"/home/u/.local/bin/tern-wt exists and is not a symbolic link"}}'
	eq(
		toasts_after_setup(failed, 1),
		"error Setup failed: /home/u/.local/bin/tern-wt exists and is not a symbolic link",
		"toasts"
	)
end)

for _, case in
	{
		{ stdout = "{}", stderr = "", status = 1, toasts = "error Setup failed: tern-wt failed" },
		{ stdout = "{}", stderr = "boom\n", status = 1, toasts = "error Setup failed: boom\n" },
		{ stdout = "", stderr = "", status = -1, toasts = "error Setup failed: tern-wt failed" },
		{ stdout = "Error: x", stderr = "boom\n", status = 1, toasts = "error Setup failed: boom\n" },
		{ stdout = "Error: x", stderr = "", status = 1, toasts = "error Setup failed: tern-wt failed" },
		{
			stdout = '{"error":{"code":"git_failed","message":""}}',
			stderr = "\n",
			status = 1,
			toasts = "error Setup failed: ",
		},
	}
do
	local shown_stderr = (string.gsub(case.stderr, "\n", "\\n"))
	local shown_toasts = (string.gsub(case.toasts, "\n", "\\n"))
	test(
		`a failed setup with stdout {case.stdout}, stderr "{shown_stderr}" and status {case.status} toasts "{shown_toasts}"`,
		function()
			eq(toasts_after_setup(case.stdout, case.status, case.stderr), case.toasts, "toasts")
		end
	)
end

local OLD_LINK_VARS = {
	binLink = "/home/u/.local/bin/tern-wt",
	binTarget = "/p/bin/tern-wt",
	oldLink = "/home/u/.omp/agent/skills/tern-worktrees",
	oldTarget = "/old/skills/tern-worktrees",
	skillLink = "/home/u/.agents/skills/tern-worktrees",
	skillTarget = "/p/skills/tern-worktrees",
}

-- The `setup` answer `name` with both links kept, so only the skill link of earlier versions can show a toast.
local function old_link_answer(name: string): string
	return Stub.answer(name, OLD_LINK_VARS, function(answer: any)
		answer.links[1].action = "kept"
		answer.links[2].action = "kept"
	end)
end

-- Loads the window half over `kv`, runs its setup timer and answers `setup` with the skill link of earlier versions.
-- Gives the harness and the cx.
local function load_with_old_link(kv: { [string]: any }): (Stub.Harness, any)
	local cx = Stub.cx({ { pane = 1, tab = 1, cwd = "/home/u" } }, 1)
	local plugin = Stub.load({ env = Stub.ENV, kv = kv })
	plugin:tick(0)
	plugin:answer("setup", old_link_answer("setup-old-skill-link"), 0, cx)
	return plugin, cx
end

local OLD_LINK_TOAST = "info Old skill link at ~/.omp/agent/skills/tern-worktrees"

-- The toasts of `cx` as `level title` lines, joined with "; ".
local function toast_lines(cx: any): string
	local lines: { string } = {}
	for _, t in cx.toasts do
		table.insert(lines, t.level .. " " .. t.title)
	end
	return table.concat(lines, "; ")
end

test("a setup answer with the skill link of earlier versions toasts it and asks to remove or keep it", function()
	local _, cx = load_with_old_link({})
	eq(toast_lines(cx), OLD_LINK_TOAST, "toasts")
	eq(#cx.asked, 1, "pickers")
	local ids: { string } = {}
	for _, it in cx.asked[1].opts.items do
		table.insert(ids, it.id .. " " .. it.label)
	end
	eq(table.concat(ids, "; "), "remove Remove the old skill link; keep Keep it", "items")
end)

test("Remove runs setup with --remove-old-skill-link and toasts the result", function()
	local kv = {}
	local plugin, cx = load_with_old_link(kv)
	cx.asked[1].next(Stub.item(cx.asked[1], "remove"), nil, cx)
	eq(plugin:pending_line("setup"), Stub.argv("setup-remove-old-skill-link", {}), "setup calls after Remove")
	plugin:answer("setup", old_link_answer("setup-old-skill-link-removed"), 0, cx)
	eq(toast_lines(cx), OLD_LINK_TOAST .. "; info Removed the old skill link", "toasts")
	eq(#cx.asked, 1, "pickers")
	eq(kv.keptOldSkillLink, nil, "kept answer")
end)

test("Remove toasts that the link is already gone when setup found none", function()
	local plugin, cx = load_with_old_link({})
	cx.asked[1].next(Stub.item(cx.asked[1], "remove"), nil, cx)
	plugin:answer("setup", setup_answer("kept", "kept"), 0, cx)
	eq(toast_lines(cx), OLD_LINK_TOAST .. "; info Old skill link already gone", "toasts")
end)

test("a failed Remove toasts the error of setup", function()
	local plugin, cx = load_with_old_link({})
	cx.asked[1].next(Stub.item(cx.asked[1], "remove"), nil, cx)
	plugin:answer("setup", '{"error":{"code":"path_conflict","message":"/home/u/.omp cannot be used"}}', 1, cx)
	eq(toast_lines(cx), OLD_LINK_TOAST .. "; error /home/u/.omp cannot be used", "toasts")
end)

test("Keep stores the answer, and a later load shows neither the toast nor the picker", function()
	local kv = {}
	local plugin, cx = load_with_old_link(kv)
	cx.asked[1].next(Stub.item(cx.asked[1], "keep"), nil, cx)
	eq(#plugin:pending("setup"), 0, "setup calls after Keep")
	eq(kv.keptOldSkillLink, OLD_LINK_VARS.oldLink, "kept answer")
	local _, again = load_with_old_link(kv)
	eq(toast_lines(again), "", "toasts of the next load")
	eq(#again.asked, 0, "pickers of the next load")
end)

test("a Keep whose kv write fails toasts the error", function()
	local kv: { [string]: any } = setmetatable({}, {
		__newindex = function()
			error("disk full", 0)
		end,
	}) :: any
	local _, cx = load_with_old_link(kv)
	cx.asked[1].next(Stub.item(cx.asked[1], "keep"), nil, cx)
	eq(toast_lines(cx), OLD_LINK_TOAST .. "; error Could not store the Keep answer", "toasts")
	eq(cx.toasts[#cx.toasts].detail, "disk full", "detail")
end)

test("a cancelled choice stores nothing, so the next load asks again", function()
	local kv = {}
	local _, cx = load_with_old_link(kv)
	cx.asked[1].next(nil, nil, cx)
	eq(kv.keptOldSkillLink, nil, "kept answer")
	local _, again = load_with_old_link(kv)
	eq(toast_lines(again), OLD_LINK_TOAST, "toasts of the next load")
	eq(#again.asked, 1, "pickers of the next load")
end)

-- Runs the `list` export and answers it with `stdout` and status 1. Gives the error that the call raised.
local function list_failure(stdout: string): string
	local cx = Stub.cx({ { pane = 1, tab = 1, cwd = "/home/u" } }, 1)
	local plugin = Stub.load({ env = Stub.ENV })
	plugin.exports.list(cx, Stub.call())
	local ok, err = pcall(plugin.answer :: any, plugin, "list", stdout, 1, cx)
	eq(ok, false, "list answer raised")
	return tostring(err)
end

for _, case in
	{
		{ stdout = '{"error":{"code":"git_failed"}}', raised = "call:fail git_failed: tern-wt failed" },
		{ stdout = '{"error":"boom"}', raised = "call:fail cli_failed: tern-wt failed" },
		{ stdout = '{"error":{"message":"boom"}}', raised = "call:fail cli_failed: boom" },
	}
do
	test(`a failed list with stdout {case.stdout} raises "{case.raised}"`, function()
		eq(list_failure(case.stdout), case.raised, "raised")
	end)
end

-- Counts the teardown pickers that a close of tab 2 opens, after the plugin made tab 2 from a `create` answer with
-- `owner`.
local function pickers_after_close_of_created_tab(owner: string): number
	local X = CREATE_X_VARS.worktree
	local panes: { Stub.Pane } = { { pane = 1, tab = 1, cwd = "/r/app" } }
	local cx = Stub.cx(panes, 1)
	local plugin = Stub.load({ env = Stub.ENV, files = { [X .. "/.git"] = "" }, kv = { worktreeRoot = ROOT } })
	plugin:pick_branch(cx, "b:x", BRANCHES)
	plugin:answer_create(cx, Stub.answer("create-created", CREATE_X_VARS, { owner = owner }))
	local after = Stub.cx({ { pane = 1, tab = 1, cwd = "/r/app" } }, 1)
	local before = #after.asked
	plugin.handlers.tab_closed({ tab = 2 }, after)
	plugin:answer("config", CONFIG, 0, after)
	return #after.asked - before
end

test("a create answer with owner tern makes a worktree tab, and owner omp does not", function()
	eq(pickers_after_close_of_created_tab("tern"), 1, "pickers after a close of the tab of owner tern")
	eq(pickers_after_close_of_created_tab("omp"), 0, "pickers after a close of the tab of owner omp")
end)

test("a create answer with kind checkout writes kind checkout to the worktree index", function()
	local X = CREATE_X_VARS.worktree
	local cx = Stub.cx({ { pane = 1, tab = 1, cwd = "/r/app" } }, 1)
	local plugin = Stub.load({ env = Stub.ENV, files = { [X .. "/.git"] = "" }, kv = { worktreeRoot = ROOT } })
	plugin:pick_branch(cx, "b:x", BRANCHES)
	plugin:answer_create(cx, Stub.fixture("create-checkout", CREATE_X_VARS))
	local entry = plugin.kv.worktreeIndex[X]
	eq(entry.kind, "checkout", "kind of the created entry")
	eq(entry.owner, "tern", "owner of the created entry")
	eq(entry.branch, "x", "branch of the created entry")
end)

-- Picks `main` in the branch picker of a window with pane 1 in `cwd`, a dir of /r/app, then answers the `create` with
-- the main checkout of /r/app and the `resolve` after it.
local function create_main_checkout(cwd: string): (Stub.Harness, any)
	local cx = Stub.cx({ { pane = 1, tab = 1, cwd = cwd } }, 1)
	local plugin = Stub.load({ env = Stub.ENV, files = { ["/r/app/.git"] = "" }, kv = { worktreeRoot = ROOT } })
	local resolved = `\{"repos":[\{"dir":"{cwd}","root":"/r/app","name":"app"}]}`
	plugin:pick_branch(cx, "b:main", BRANCHES, resolved)
	plugin:answer_create(cx, Stub.fixture("create-main-checkout", { repo = "/r/app" }), resolved)
	return plugin, cx
end

-- The last toast of `cx` as `level title · detail`.
local function last_toast(cx: any): string
	local t = cx.toasts[#cx.toasts]
	return `{t.level} {t.title} · {t.detail}`
end

-- Closes `tab`, with one pane left in /tmp, and checks that the close runs no `config` and opens no picker.
local function expect_no_close_picker(plugin: Stub.Harness, tab: number)
	local after = Stub.cx({ { pane = 3, tab = 3, cwd = "/tmp" } }, 3)
	local configs = #plugin:pending("config")
	plugin.handlers.tab_closed({ tab = tab }, after)
	eq(#plugin:pending("config"), configs, "config calls after the close")
	eq(#after.asked, 0, "pickers after the close")
end

test("a create answer with owner main focuses the tab of the main checkout and writes no index entry", function()
	local plugin, cx = create_main_checkout("/r/app")
	eq(table.concat(cx.effects, "; "), "focus 1", "effects")
	eq((plugin.kv.worktreeIndex or {})["/r/app"], nil, "index entry of the main checkout")
	eq(last_toast(cx), "success Opened main checkout · /r/app", "toast")
	eq(plugin.overrides.close_tab(cx), false, "close_tab result")
	expect_no_close_picker(plugin, 1)
end)

test("a create answer with owner main opens a tab for the main checkout when no tab shows it", function()
	local plugin, cx = create_main_checkout(WORKTREE)
	eq(table.concat(cx.effects, "; "), "new_tab → tab 2, pane 2; name_tab 2 main", "effects")
	eq((plugin.kv.worktreeIndex or {})["/r/app"], nil, "index entry of the main checkout")
	eq(last_toast(cx), "success Opened main checkout · /r/app", "toast")
	expect_no_close_picker(plugin, 2)
end)

test("the Carly create export replies with the main checkout answer and writes no index entry", function()
	local cx = Stub.cx({ { pane = 1, tab = 1, cwd = "/r/app" } }, 1)
	local plugin = Stub.load({ env = Stub.ENV, kv = { worktreeRoot = ROOT } })
	local call = Stub.call()
	plugin.exports.create("/r/app", "main", nil, cx, call)
	plugin:answer_create(cx, Stub.fixture("create-main-checkout", { repo = "/r/app" }))
	local replied = call.replies[1]
	eq(replied ~= nil and `{replied.owner} {replied.path} {replied.status}`, "main /r/app reused", "reply")
	eq((plugin.kv.worktreeIndex or {})["/r/app"], nil, "index entry of the main checkout")
	eq(table.concat(cx.effects, "; "), "focus 1", "effects")
end)

-- The argv that each Carly export sends, and the argv with each optional flag that the export takes.
for _, case in
	{
		{
			what = "create export passes the branch as one --branch=<name> argument",
			verb = "create",
			run = function(plugin: Stub.Harness, cx: any)
				plugin.exports.create("/r/app", "-x", nil, cx, Stub.call())
			end,
			argv = Stub.argv("create-branch", { repo = "/r/app", branch = "-x" }),
		},
		{
			what = "create export with new true adds --new",
			verb = "create",
			run = function(plugin: Stub.Harness, cx: any)
				plugin.exports.create("/r/app", "y", true, cx, Stub.call())
			end,
			argv = Stub.argv("create-branch-new", { repo = "/r/app", branch = "y" }),
		},
		{
			what = "list export sends list",
			verb = "list",
			run = function(plugin: Stub.Harness, cx: any)
				plugin.exports.list(cx, Stub.call())
			end,
			argv = Stub.argv("list", {}),
		},
		{
			what = "remove export sends remove",
			verb = "remove",
			run = function(plugin: Stub.Harness, cx: any)
				plugin.exports.remove(WORKTREE, nil, cx, Stub.call())
			end,
			argv = Stub.argv("remove", { worktree = WORKTREE }),
		},
		{
			what = "remove export with force true adds --force",
			verb = "remove",
			run = function(plugin: Stub.Harness, cx: any)
				plugin.exports.remove(WORKTREE, true, cx, Stub.call())
			end,
			argv = Stub.argv("remove-force", { worktree = WORKTREE }),
		},
		{
			what = "remove export with closeBusyTabs true adds --close-busy-tabs",
			verb = "remove",
			run = function(plugin: Stub.Harness, cx: any)
				plugin.exports.remove(WORKTREE, nil, true, cx, Stub.call())
			end,
			argv = Stub.argv("remove-close-busy-tabs", { worktree = WORKTREE }),
		},
		{
			what = "remove export with closeBusyTabs false sends remove",
			verb = "remove",
			run = function(plugin: Stub.Harness, cx: any)
				plugin.exports.remove(WORKTREE, nil, false, cx, Stub.call())
			end,
			argv = Stub.argv("remove", { worktree = WORKTREE }),
		},
		{
			what = "remove export with the string true as closeBusyTabs sends remove",
			verb = "remove",
			run = function(plugin: Stub.Harness, cx: any)
				plugin.exports.remove(WORKTREE, nil, "true", cx, Stub.call())
			end,
			argv = Stub.argv("remove", { worktree = WORKTREE }),
		},
		{
			what = "remove export with force and closeBusyTabs true adds both flags",
			verb = "remove",
			run = function(plugin: Stub.Harness, cx: any)
				plugin.exports.remove(WORKTREE, true, true, cx, Stub.call())
			end,
			argv = Stub.argv("remove-force-close-busy-tabs", { worktree = WORKTREE }),
		},
	}
do
	test(`the Carly {case.what}`, function()
		local cx = Stub.cx({ { pane = 1, tab = 1, cwd = "/r/app" } }, 1)
		local plugin = Stub.load({ env = Stub.ENV, kv = { worktreeRoot = ROOT } })
		case.run(plugin, cx)
		eq(plugin:pending_line(case.verb), case.argv, `{case.verb} argv`)
	end)
end

-- A `branches` answer where the main checkout holds feat, the head branch of pull request 7, and a worktree holds x.
local CHECKOUTS = Stub.answer("branches", Stub.worktree_vars("x"), function(answer: any)
	answer.branches = { "main", "feat", "x" }
	answer.prs[1].title, answer.prs[1].branch = "T", "feat"
	answer.worktrees[1].branch = "feat"
end)

-- The `level title` of the last toast after `start` runs the pending `create` of a window with pane 1 in /r/app.
local function progress_toast(start: (plugin: Stub.Harness, cx: any) -> ()): string
	local cx = Stub.cx({ { pane = 1, tab = 1, cwd = "/r/app" } }, 1)
	local plugin = Stub.load({ env = Stub.ENV, kv = { worktreeRoot = ROOT } })
	start(plugin, cx)
	eq(#plugin:pending("create"), 1, "create calls")
	local t = cx.toasts[#cx.toasts]
	return `{t.level} {t.title}`
end

-- Picks the item `id` in the branch picker of /r/app with CHECKOUTS.
local function pick(id: string): (plugin: Stub.Harness, cx: any) -> ()
	return function(plugin, cx)
		plugin:pick_branch(cx, id, CHECKOUTS)
	end
end

-- Runs the worktree row `title` of /r/app with CHECKOUTS.
local function run_row(title: string): (plugin: Stub.Harness, cx: any) -> ()
	return function(plugin, cx)
		plugin.handlers.cwd({ pane = 1, path = "/r/app" }, cx)
		plugin:answer("resolve", Stub.RESOLVED, 0, cx)
		plugin:answer("branches", CHECKOUTS, 0, cx)
		for _, spec in plugin.commands do
			if spec.group == "Worktrees" and spec.title == title then
				spec.run(cx)
			end
		end
	end
end

-- Picks x in the branch picker of /r/app with CHECKOUTS. Answers the `create` call with `create-elsewhere`, then
-- picks Relocate in the picker that follows.
local function relocate(plugin: Stub.Harness, cx: any)
	pick("b:x")(plugin, cx)
	plugin:answer("create", Stub.fixture("create-elsewhere", Stub.ELSEWHERE_VARS), 1, cx)
	local picker = cx.asked[#cx.asked]
	picker.next(Stub.item(picker, "relocate"), nil, cx)
end

for _, case in
	{
		{
			what = "the branch of the main checkout in the branch picker",
			start = pick("b:feat"),
			toast = "info Opening main checkout…",
		},
		{
			what = "a pull request of that branch in the branch picker",
			start = pick("pr:7"),
			toast = "info Opening main checkout…",
		},
		{
			what = "the worktree row of that branch",
			start = run_row("app: feat"),
			toast = "info Opening main checkout…",
		},
		{
			what = "the worktree row of that pull request",
			start = run_row("app: #7 T"),
			toast = "info Opening main checkout…",
		},
		{ what = "a branch with a worktree", start = pick("b:x"), toast = "info Reusing worktree x…" },
		{ what = "a branch with no checkout", start = pick("b:main"), toast = "info Creating worktree main…" },
		{ what = "a branch after the Relocate pick", start = relocate, toast = "info Relocating worktree x…" },
	}
do
	test(`a create of {case.what} toasts "{case.toast}" before the answer`, function()
		eq(progress_toast(case.start), case.toast, "progress toast")
	end)
end

test("a tab that the plugin did not open becomes a worktree tab after one list --all", function()
	local X = "/wt/worktrees/app/x"
	local panes: { Stub.Pane } = { { pane = 1, tab = 1, cwd = "/r/app" } }
	local cx = Stub.cx(panes, 1)
	local plugin = Stub.load({ env = Stub.ENV, files = { [X .. "/.git"] = "" } })
	plugin.handlers.window_start(cx)
	plugin:answer("list", LISTED, 0, cx)
	plugin:tick(2000)
	table.insert(panes, { pane = 2, tab = 2, cwd = X })
	plugin.handlers.tab_created({ tab = 2 }, cx)
	eq(#plugin:pending("list"), 1, "list runs after the tab opened")
	plugin:answer(
		"list",
		'{"root":"/wt/worktrees","worktrees":[{"path":"/wt/worktrees/app/x","repo":"/r/app","branch":"x",'
			.. '"dirty":false,"changed":0,"owner":"tern"}]}',
		0,
		cx
	)
	local after = Stub.cx({ { pane = 1, tab = 1, cwd = "/r/app" } }, 1)
	plugin.handlers.tab_closed({ tab = 2 }, after)
	plugin:answer("config", CONFIG, 0, after)
	eq(#after.asked, 1, "pickers after a close of the tab")
end)

test("a pane in the repository folder of the worktree root starts no repeating list --all", function()
	local panes: { Stub.Pane } = { { pane = 1, tab = 1, cwd = "/r/app" } }
	local cx = Stub.cx(panes, 1)
	local plugin = Stub.load({ env = Stub.ENV })
	plugin.handlers.window_start(cx)
	plugin:answer("list", LISTED, 0, cx)
	plugin:tick(2000)
	table.insert(panes, { pane = 2, tab = 2, cwd = ROOT .. "/app" })
	plugin.handlers.tab_created({ tab = 2 }, cx)
	plugin:answer("list", LISTED, 0, cx)
	plugin:tick(2000)
	plugin:tick(2000)
	eq(#plugin:pending("list"), 0, "list runs after two ticks of 2 s")
end)

for _, event in { "tab_created", "pane_created" } do
	for _, case in
		{
			{ what = "only in indexed worktrees", cwds = { FEAT, FEAT .. "/src" } },
			{ what = "only outside the worktree root", cwds = { "/home/u", "/tmp/x" } },
		}
	do
		test(`{event} with new panes {case.what} starts no list --all`, function()
			local panes: { Stub.Pane } = { { pane = 1, tab = 1, cwd = "/r/app" } }
			local cx = Stub.cx(panes, 1)
			local plugin = Stub.load({ env = Stub.ENV })
			plugin.handlers.window_start(cx)
			plugin:answer("list", LISTED, 0, cx)
			plugin:tick(2000)
			for i, cwd in case.cwds do
				table.insert(panes, { pane = i + 1, tab = 2, cwd = cwd })
			end
			plugin.handlers[event]({ tab = 2 }, cx)
			plugin:tick(2000)
			eq(#plugin:pending("list"), 0, "list runs")
		end)
	end
end

test("command_finished events within 2 s start one list --all and one trailing run", function()
	local plugin, cx = started(FEAT .. "/src")
	plugin:tick(2000)
	plugin.handlers.command_finished({ pane = 1 }, cx)
	plugin.handlers.command_finished({ pane = 1 }, cx)
	eq(#plugin:pending("list"), 1, "list runs after two events")
	plugin:answer("list", LISTED, 0, cx)
	eq(#plugin:pending("list"), 0, "list runs right after the answer")
	plugin.handlers.command_finished({ pane = 1 }, cx)
	plugin.handlers.focus({ pane = 1 }, cx)
	plugin:tick(1999)
	eq(#plugin:pending("list"), 0, "list runs before 2 s")
	plugin:tick(1)
	eq(plugin:pending_line("list"), LIST_ALL_ARGV, "trailing run")
	plugin:answer("list", LISTED, 0, cx)
	plugin:tick(2000)
	eq(#plugin:pending("list"), 0, "list runs after the trailing run")
end)

test("a refresh while list --all runs past 2 s waits for its answer", function()
	local plugin, cx = started(FEAT .. "/src")
	plugin:tick(2000)
	plugin.handlers.command_finished({ pane = 1 }, cx)
	plugin:tick(2500)
	plugin.handlers.command_finished({ pane = 1 }, cx)
	eq(#plugin:pending("list"), 1, "list runs in flight")
	plugin:answer("list", LISTED, 0, cx)
	eq(plugin:pending_line("list"), LIST_ALL_ARGV, "run after the answer")
end)

test("command_finished outside the index starts no list", function()
	local plugin, cx = started("/home/u")
	plugin:tick(2000)
	plugin.handlers.command_finished({ pane = 1 }, cx)
	plugin:tick(2000)
	eq(#plugin:pending("list"), 0, "list runs")
end)

test("agent_finished in an indexed worktree starts one list --all", function()
	local plugin, cx = started(FEAT .. "/src")
	plugin:tick(2000)
	plugin.handlers.agent_finished({ pane = 1, result = "done" }, cx)
	eq(plugin:pending_line("list"), LIST_ALL_ARGV, "list calls")
end)

test("agent_finished outside the index starts no list", function()
	local plugin, cx = started("/home/u")
	plugin:tick(2000)
	plugin.handlers.agent_finished({ pane = 1, result = "done" }, cx)
	plugin:tick(2000)
	eq(#plugin:pending("list"), 0, "list runs")
end)

test("a tab that another window opened becomes a worktree tab when one of its panes gets focus", function()
	local panes: { Stub.Pane } = { { pane = 1, tab = 1, cwd = "/r/app" } }
	local cx = Stub.cx(panes, 1)
	local plugin = Stub.load({
		env = Stub.ENV,
		files = { [WORKTREE .. "/.git"] = "" },
		kv = { worktreeRoot = ROOT, worktreeIndex = { [WORKTREE] = entry_with("tern") } },
	})
	plugin.handlers.window_start(cx)
	table.insert(panes, { pane = 2, tab = 2, cwd = WORKTREE })
	plugin.handlers.focus({ pane = 2, tab = 2 }, cx)
	local after = Stub.cx({ { pane = 1, tab = 1, cwd = "/r/app" } }, 1)
	plugin.handlers.tab_closed({ tab = 2 }, after)
	plugin:answer("config", CONFIG, 0, after)
	eq(#after.asked, 1, "pickers after a close of the tab")
end)

test("a focus shows the queued error of an invalid options file", function()
	local cx = Stub.cx({ { pane = 1, tab = 1, cwd = "/r/app" } }, 1)
	local plugin = Stub.load({ env = Stub.ENV, files = { ["/plugin-data/config.json"] = "{" } })
	plugin.handlers.focus({ pane = 1, tab = 1 }, cx)
	local toast = cx.toasts[#cx.toasts]
	eq(toast ~= nil and toast.title, "tern-worktrees: invalid config.json, using defaults", "toast after the focus")
end)

test("a focus in the root on a folder that the index lacks starts a list --all, and one outside does not", function()
	local plugin, cx = started("/home/u")
	plugin:tick(2000)
	cx.session:panes()[1].cwd = "/wt/worktrees/app/new"
	plugin.handlers.focus({ pane = 1, tab = 1 }, cx)
	eq(#plugin:pending("list"), 1, "list runs for a pane in the root that the index lacks")
	plugin:answer("list", LISTED, 0, cx)
	plugin:tick(2000)
	cx.session:panes()[1].cwd = "/home/u/new"
	plugin.handlers.focus({ pane = 1, tab = 1 }, cx)
	eq(#plugin:pending("list"), 0, "list runs for a pane outside the root")
end)

test("a cwd under the root that is not in the index starts a list, and one in the index does not", function()
	local plugin, cx = started("/home/u")
	plugin:tick(2000)
	plugin.handlers.cwd({ pane = 1, path = FEAT .. "/src" }, cx)
	eq(#plugin:pending("list"), 0, "list runs for a cwd in the index")
	plugin.handlers.cwd({ pane = 1, path = "/wt/worktrees/app/new" }, cx)
	eq(#plugin:pending("list"), 1, "list runs for a new worktree")
	plugin:answer("list", LISTED, 0, cx)
	plugin:tick(2000)
	plugin.handlers.cwd({ pane = 1, path = "/home/u/new" }, cx)
	eq(#plugin:pending("list"), 0, "list runs for a cwd outside the root")
end)

local CHECKOUT_ROOT = "/c"
local CHECKOUT = "/c/app-x"
local CHECKOUT_LISTED = Stub.fixture(
	"list-all-checkout",
	{ root = ROOT, checkoutRoot = CHECKOUT_ROOT, repo = "/r/app", feat = FEAT, checkout = CHECKOUT }
)
-- A `list --all` answer with the checkout root `checkoutRoot` (a JSON value) and no worktree.
local function empty_list(checkoutRoot: string): string
	return `\{"root":"{ROOT}","checkoutRoot":{checkoutRoot},"worktrees":[]}`
end

test("a list --all answer gives the checkout root without a trailing slash", function()
	local cx = Stub.cx({ { pane = 1, tab = 1, cwd = "/home/u" } }, 1)
	local plugin = Stub.load({ env = Stub.ENV })
	plugin.handlers.window_start(cx)
	plugin:answer("list", empty_list('"/c/"'), 0, cx)
	eq(plugin.kv.checkoutRoot, CHECKOUT_ROOT, "remembered checkout root")
end)

test("a list --all answer with checkoutRoot null deletes the checkout root, so a cwd there starts no list", function()
	local cx = Stub.cx({ { pane = 1, tab = 1, cwd = "/home/u" } }, 1)
	local plugin = Stub.load({ env = Stub.ENV, kv = { worktreeRoot = ROOT, checkoutRoot = CHECKOUT_ROOT } })
	plugin.handlers.window_start(cx)
	plugin:answer("list", empty_list("null"), 0, cx)
	eq(plugin.kv.checkoutRoot, nil, "kept checkout root")
	plugin:tick(2000)
	plugin.handlers.cwd({ pane = 1, path = CHECKOUT }, cx)
	eq(#plugin:pending("list"), 0, "list runs for a cwd in the old checkout root")
end)

test("a cwd in the checkout root that is not in the index starts a list, and one in the index does not", function()
	local cx = Stub.cx({ { pane = 1, tab = 1, cwd = "/home/u" } }, 1)
	local plugin = Stub.load({ env = Stub.ENV })
	plugin.handlers.window_start(cx)
	plugin:answer("list", empty_list('"/c"'), 0, cx)
	plugin:tick(2000)
	plugin.handlers.cwd({ pane = 1, path = CHECKOUT }, cx)
	eq(#plugin:pending("list"), 1, "list runs for a checkout that the index lacks")
	plugin:answer("list", CHECKOUT_LISTED, 0, cx)
	eq(plugin.kv.worktreeIndex[CHECKOUT].kind, "checkout", "kind of the checkout row")
	eq(plugin.kv.worktreeIndex[CHECKOUT].owner, "tern", "owner of the checkout row")
	eq(plugin.kv.worktreeIndex[FEAT].kind, "linked", "kind of the linked row")
	plugin:tick(2000)
	plugin.handlers.cwd({ pane = 1, path = CHECKOUT .. "/src" }, cx)
	eq(#plugin:pending("list"), 0, "list runs for a cwd in an indexed checkout")
end)

test("a tab in a checkout that the plugin did not open becomes a worktree tab after one list --all", function()
	local panes: { Stub.Pane } = { { pane = 1, tab = 1, cwd = "/r/app" } }
	local cx = Stub.cx(panes, 1)
	local plugin = Stub.load({ env = Stub.ENV, files = { [CHECKOUT .. "/.git"] = "" } })
	plugin.handlers.window_start(cx)
	plugin:answer("list", empty_list('"/c"'), 0, cx)
	plugin:tick(2000)
	table.insert(panes, { pane = 2, tab = 2, cwd = CHECKOUT })
	plugin.handlers.tab_created({ tab = 2 }, cx)
	eq(#plugin:pending("list"), 1, "list runs after the tab opened")
	plugin:answer("list", CHECKOUT_LISTED, 0, cx)
	local after = Stub.cx({ { pane = 1, tab = 1, cwd = "/r/app" } }, 1)
	plugin.handlers.tab_closed({ tab = 2 }, after)
	plugin:answer("config", CONFIG, 0, after)
	eq(#after.asked, 1, "pickers after a close of the tab")
end)

test(
	"a cwd into a new worktree after a list --all whose callback Tern dropped for 120 s starts one list --all",
	function()
		local cx = Stub.cx({ { pane = 1, tab = 1, cwd = "/home/u" } }, 1)
		local plugin = Stub.load({ env = Stub.ENV, kv = { worktreeRoot = ROOT } })
		plugin.handlers.window_start(cx)
		local dropped = plugin:take("list")[1]
		eq(table.concat(dropped.argv, " ", 2), LIST_ALL_ARGV, "dropped run")
		dropped:respond(LISTED, 0, nil)
		plugin:tick(120001)
		plugin.handlers.cwd({ pane = 1, path = "/wt/worktrees/app/new" }, cx)
		eq(plugin:pending_line("list"), LIST_ALL_ARGV, "list runs after the cwd")
		plugin:answer("list", LISTED, 0, cx)
		dropped:respond('{"root":"/wt/worktrees","worktrees":[]}', 0, cx)
		eq(plugin.kv.worktreeIndex[FEAT].branch, "feat", "entry after the late answer of the dropped run")
		eq(#plugin:pending("list"), 0, "list runs after the late answer")
	end
)

for _, lost in { "fails", "is dropped" } do
	test(`after a window_start list --all that {lost}, a refresh list --all remembers the root`, function()
		local cx = Stub.cx({ { pane = 1, tab = 1, cwd = FEAT .. "/src" } }, 1)
		local plugin = Stub.load({
			env = Stub.ENV,
			kv = { worktreeIndex = { [FEAT] = { main = "/r/app", branch = "feat", changed = 3, owner = "tern" } } },
		})
		plugin.handlers.window_start(cx)
		if lost == "fails" then
			plugin.handlers.focus({ pane = 1 }, cx)
			plugin:answer("list", '{"error":{"code":"cli_failed","message":"x"}}', 1, cx)
			plugin:tick(2000)
		else
			plugin:take("list")[1]:respond(LISTED, 0, nil)
			plugin:tick(120001)
			plugin.handlers.focus({ pane = 1 }, cx)
		end
		plugin:answer("list", LISTED, 0, cx)
		eq(plugin.kv.worktreeRoot, ROOT, "remembered worktree root")
		plugin:tick(2000)
		plugin.handlers.cwd({ pane = 1, path = ROOT .. "/app/new" }, cx)
		eq(#plugin:pending("list"), 1, "list runs for a new worktree")
	end)
end

for _, case in
	{
		{ what = 'with root "/"', stdout = '{"root":"/","worktrees":[]}', status = 0 },
		{ what = "with no root", stdout = '{"worktrees":[]}', status = 0 },
		{ what = "with an error", stdout = '{"error":{"code":"cli_failed","message":"x"}}', status = 1 },
	}
do
	test(`a list --all answer {case.what} keeps the kept root`, function()
		local cx = Stub.cx({ { pane = 1, tab = 1, cwd = "/home/u" } }, 1)
		local plugin = Stub.load({ env = Stub.ENV, kv = { worktreeRoot = ROOT } })
		plugin.handlers.window_start(cx)
		plugin:answer("list", case.stdout, case.status, cx)
		eq(plugin.kv.worktreeRoot, ROOT, "kept worktree root")
	end)
end

for _, gap in { 10, 0 } do
	test(`an entry from a create answer {gap} ms after a list --all started survives its answer`, function()
		local cx = Stub.cx({ { pane = 1, tab = 1, cwd = "/r/app" } }, 1, { fail = { new_tab = true } })
		local plugin = Stub.load({ env = Stub.ENV })
		plugin.handlers.window_start(cx)
		plugin:tick(gap)
		plugin:pick_branch(cx, "b:x", BRANCHES)
		plugin:answer_create(cx, CREATED)
		plugin:answer("list", LISTED, 0, cx)
		eq(plugin.kv.worktreeIndex["/wt/worktrees/app/x"].branch, "x", "entry from the create answer")
		eq(plugin.kv.worktreeIndex[FEAT].branch, "feat", "entry from list")
	end)
end

test("list --all rows without a string path or repo write no index entry", function()
	local cx = Stub.cx({ { pane = 1, tab = 1, cwd = "/home/u" } }, 1)
	local plugin = Stub.load({ env = Stub.ENV })
	plugin.handlers.window_start(cx)
	plugin:answer(
		"list",
		'{"root":"/wt/worktrees","worktrees":['
			.. '{"path":"/wt/worktrees/app/norepo","branch":"x","changed":0},'
			.. '{"path":5,"repo":"/r/app","branch":"y","changed":0},'
			.. '{"path":"/wt/worktrees/app/feat","repo":"/r/app","branch":"feat","changed":0}]}',
		0,
		cx
	)
	local stored = plugin.kv.worktreeIndex
	eq(stored["/wt/worktrees/app/norepo"], nil, "entry of the row without repo")
	eq(stored[5], nil, "entry of the row with a number path")
	eq(stored[FEAT].main, "/r/app", "entry of the well-formed row")
end)

test("a remove deletes the index entry", function()
	local plugin, cx = started(FEAT .. "/src")
	local call = Stub.call()
	plugin.exports.remove(FEAT, nil, cx, call)
	plugin:answer("remove", REMOVED, 0, cx)
	eq(plugin.kv.worktreeIndex[FEAT], nil, "removed entry")
	eq(plugin.kv.worktreeIndex[OMP].main, "/r/app", "other entry")
end)

test("a teardown from the close-tab picker deletes the index entry", function()
	local cx = Stub.cx({ { pane = 1, tab = 1, cwd = FEAT .. "/src" } }, 1)
	local plugin = Stub.load({ env = Stub.ENV, files = { [FEAT .. "/.git"] = "" }, cx = cx })
	plugin.handlers.window_start(cx)
	plugin:answer("list", LISTED, 0, cx)
	eq(plugin.overrides.close_tab(cx), true, "close_tab result")
	plugin:answer("config", CONFIG, 0, cx)
	cx.asked[1].next(Stub.item(cx.asked[1], "teardown"), nil, cx)
	plugin:answer("remove", REMOVED, 0, cx)
	eq(plugin.kv.worktreeIndex[FEAT], nil, "removed entry")
end)

-- Starts a window over the shared `kv`, with a pane in /r/app, and answers its `list --all` with LISTED.
local function window_over(kv: { [string]: any }): (Stub.Harness, any)
	local cx = Stub.cx({ { pane = 1, tab = 1, cwd = "/r/app" } }, 1, { fail = { new_tab = true } })
	local plugin = Stub.load({ env = Stub.ENV, kv = kv })
	plugin.handlers.window_start(cx)
	plugin:answer("list", LISTED, 0, cx)
	return plugin, cx
end

-- Creates the worktree of `branch` in /wt/worktrees/app from the branch picker of the window that `plugin` loaded.
local function create_in(plugin: Stub.Harness, cx: any, branch: string)
	plugin:pick_branch(
		cx,
		"b:" .. branch,
		Stub.answer("branches-offline", { repo = "/r/app" }, { branches = { branch } })
	)
	plugin:answer_create(cx, Stub.fixture("create-created", Stub.worktree_vars(branch)))
end

test("a create or remove in one window keeps the entries that another window wrote to kv", function()
	local X, Y = "/wt/worktrees/app/x", "/wt/worktrees/app/y"
	local kv: { [string]: any } = {}
	local a, cxA = window_over(kv)
	local b, cxB = window_over(kv)
	create_in(a, cxA, "x")
	create_in(b, cxB, "y")
	eq(kv.worktreeIndex[X] ~= nil, true, "X in kv after B's create")
	eq(kv.worktreeIndex[Y] ~= nil, true, "Y in kv after B's create")
	local call = Stub.call()
	b.exports.remove(FEAT, nil, cxB, call)
	b:answer("remove", REMOVED, 0, cxB)
	eq(kv.worktreeIndex[FEAT], nil, "FEAT in kv after B's remove")
	eq(kv.worktreeIndex[X] ~= nil, true, "X in kv after B's remove")
	local host = Stub.load({ file = "host.luau", env = Stub.ENV, kv = kv })
	local spawn: any = host.handlers.spawn
	local spec = spawn({ program = "/bin/zsh", args = { "-l" }, cwd = X .. "/src", env = {} })
	eq(spec ~= nil and spec.env.TERN_WT_PATH, X, "TERN_WT_PATH of a new shell in X")
end)

runner.finish()
