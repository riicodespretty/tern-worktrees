--!strict

local Stub = require("./stub")
local runner = require("./runner")
local test, eq = runner.test, runner.eq

local ROOT = "/wt/worktrees"
local WORKTREE = "/wt/worktrees/app/feat"
local CREATE_X_VARS = Stub.worktree_vars("x")
local X = CREATE_X_VARS.worktree

-- A window with pane 1 in `cwd` (default /r/app), the kept worktree root ROOT and the files `files`.
local function window(cwd: string?, files: { [string]: string }?): (Stub.Harness, any)
	local plugin, cx =
		Stub.scenario({ panes = { { pane = 1, tab = 1, cwd = cwd or "/r/app" } }, root = ROOT, files = files })
	return plugin, cx
end

-- Picks x in the branch picker and answers its `create` with `answer`, then the `resolve` after it.
local function create_x(answer: string): (Stub.Harness, any)
	local plugin, cx = window(nil, { [X .. "/.git"] = "" })
	plugin:pick_branch(cx, "b:x", Stub.OFFLINE)
	plugin:answer_create(cx, answer)
	return plugin, cx
end

-- Closes `tab`, with one pane left in `cwd`, and returns the cx of that window, after it answers `config`.
local function close_tab(plugin: Stub.Harness, tab: number, cwd: string): any
	local after = Stub.cx({ { pane = 3, tab = 3, cwd = cwd } }, 3)
	plugin.handlers.tab_closed({ tab = tab }, after)
	plugin:answer("config", Stub.CONFIG, 0, after)
	return after
end

test("a create answer with owner tern makes a worktree tab, and owner omp does not", function()
	for _, row in { { "tern", 1 }, { "omp", 0 } } :: { { any } } do
		local plugin = create_x(Stub.answer("create-created", CREATE_X_VARS, { owner = row[1] }))
		eq(#close_tab(plugin, 2, "/r/app").asked, row[2], "pickers after a close of the tab of owner " .. row[1])
	end
end)

test("a create answer with kind checkout writes kind checkout to the worktree index", function()
	local plugin = create_x(Stub.fixture("create-checkout", CREATE_X_VARS))
	local entry = plugin.kv.worktreeIndex[X]
	runner.same({ entry.kind, entry.owner, entry.branch }, { "checkout", "tern", "x" }, "created entry")
end)

-- Picks `main` in the branch picker of a window with pane 1 in `cwd`, a dir of /r/app, then answers the `create` with
-- the main checkout of /r/app and the `resolve` after it.
local function create_main_checkout(cwd: string): (Stub.Harness, any)
	local plugin, cx = window(cwd, { ["/r/app/.git"] = "" })
	local resolved = `\{"repos":[\{"dir":"{cwd}","root":"/r/app","name":"app"}]}`
	plugin:pick_branch(cx, "b:main", Stub.OFFLINE, resolved)
	plugin:answer_create(cx, Stub.fixture("create-main-checkout", { repo = "/r/app" }), resolved)
	return plugin, cx
end

-- Checks the effects, the toast and the missing index entry of a create of the main checkout, then that a close of
-- `tab` runs no `config` and opens no picker.
local function main_opened(plugin: Stub.Harness, cx: any, effects: string, tab: number)
	Stub.expect(plugin, cx, { effects = effects, level = "success", title = "Opened main checkout", detail = "/r/app" })
	eq((plugin.kv.worktreeIndex or {})["/r/app"], nil, "index entry of the main checkout")
	local after = Stub.cx({ { pane = 3, tab = 3, cwd = "/tmp" } }, 3)
	local configs = #plugin:pending("config")
	plugin.handlers.tab_closed({ tab = tab }, after)
	eq(#plugin:pending("config"), configs, "config calls after the close")
	eq(#after.asked, 0, "pickers after the close")
end

test("a create answer with owner main focuses the tab of the main checkout and writes no index entry", function()
	local plugin, cx = create_main_checkout("/r/app")
	eq(plugin.overrides.close_tab(cx), false, "close_tab result")
	main_opened(plugin, cx, "focus 1", 1)
end)

test("a create answer with owner main opens a tab for the main checkout when no tab shows it", function()
	local plugin, cx = create_main_checkout(WORKTREE)
	main_opened(plugin, cx, "new_tab → tab 2, pane 2; name_tab 2 main", 2)
end)

test("the Carly create export replies with the main checkout answer and writes no index entry", function()
	local plugin, cx = window()
	local call = Stub.call()
	plugin.exports.create("/r/app", "main", nil, cx, call)
	plugin:answer_create(cx, Stub.fixture("create-main-checkout", { repo = "/r/app" }))
	local replied = call.replies[1]
	eq(replied ~= nil and `{replied.owner} {replied.path} {replied.status}`, "main /r/app reused", "reply")
	eq((plugin.kv.worktreeIndex or {})["/r/app"], nil, "index entry of the main checkout")
	eq(Stub.effects(cx), "focus 1", "effects")
end)

-- The argv that each Carly export sends, and the argv with each optional flag that the export takes. Each row: what
-- it checks, the argv name in argv.json, and the arguments of the export before the cx.
local function row(what: string, argv: string, ...: any): any
	return { what = what, argv = argv, args = table.pack(...) }
end
local W = WORKTREE
runner.cases({
	row("create export passes the branch as one --branch=<name> argument", "create-branch", "/r/app", "-x", nil),
	row("create export with new true adds --new", "create-branch-new", "/r/app", "y", true),
	row("list export sends list", "list"),
	row("remove export sends remove", "remove", W, nil),
	row("remove export with force true adds --force", "remove-force", W, true),
	row("remove export with closeBusyTabs true adds --close-busy-tabs", "remove-close-busy-tabs", W, nil, true),
	row("remove export with closeBusyTabs false sends remove", "remove", W, nil, false),
	row("remove export with the string true as closeBusyTabs sends remove", "remove", W, nil, "true"),
	row(
		"remove export with force and closeBusyTabs true adds both flags",
		"remove-force-close-busy-tabs",
		W,
		true,
		true
	),
}, function(case)
	local plugin, cx = window()
	local verb = string.match(case.what, "^(%a+)") :: string
	local args, n = case.args, case.args.n
	args[n + 1], args[n + 2] = cx, Stub.call()
	plugin.exports[verb](table.unpack(args, 1, n + 2))
	local vars = if verb == "create" then { repo = "/r/app", branch = args[2] } else { worktree = WORKTREE }
	eq(plugin:pending_line(verb), Stub.argv(case.argv, vars), `{verb} argv`)
end, function(case)
	return `the Carly {case.what}`
end)

-- A `branches` answer where the main checkout holds feat, the head branch of pull request 7, and a worktree holds x.
local CHECKOUTS = Stub.answer("branches", Stub.worktree_vars("x"), function(answer: any)
	answer.branches = { "main", "feat", "x" }
	answer.prs[1].title, answer.prs[1].branch = "T", "feat"
	answer.worktrees[1].branch = "feat"
end)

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
		Stub.rows(plugin)[title].run(cx)
	end
end

-- Picks x in the branch picker of /r/app with CHECKOUTS. Answers the `create` call with `create-elsewhere`, then
-- picks Relocate in the picker that follows.
local function relocate(plugin: Stub.Harness, cx: any)
	pick("b:x")(plugin, cx)
	plugin:answer("create", Stub.fixture("create-elsewhere", Stub.ELSEWHERE_VARS), 1, cx)
	Stub.pick(cx, "relocate")
end

local OPENING = "Opening main checkout…"
runner.cases({
	{ what = "the branch of the main checkout in the branch picker", start = pick("b:feat"), toast = OPENING },
	{ what = "a pull request of that branch in the branch picker", start = pick("pr:7"), toast = OPENING },
	{ what = "the worktree row of that branch", start = run_row("app: feat"), toast = OPENING },
	{ what = "the worktree row of that pull request", start = run_row("app: #7 T"), toast = OPENING },
	{ what = "a branch with a worktree", start = pick("b:x"), toast = "Reusing worktree x…" },
	{ what = "a branch with no checkout", start = pick("b:main"), toast = "Creating worktree main…" },
	{ what = "a branch after the Relocate pick", start = relocate, toast = "Relocating worktree x…" },
}, function(case)
	local plugin, cx = window()
	case.start(plugin, cx)
	eq(#plugin:pending("create"), 1, "create calls")
	Stub.expect(plugin, cx, { level = "info", title = case.toast }, "progress toast")
end, function(case)
	return `a create of {case.what} toasts "info {case.toast}" before the answer`
end)

runner.finish()
