--!strict

local Stub = require("./stub")
local runner = require("./runner")
local test, eq = runner.test, runner.eq

local PATH = "/wt/worktrees/app/x"
local BRANCHES = Stub.OFFLINE
-- The `create` answer for branch x, with an untyped setup line.
local CREATED = Stub.fixture("create-setup-no-tab", Stub.worktree_vars("x"))
local NEW_TAB = "new_tab → tab 2, pane 2; name_tab 2 x"

-- Resolves /r/app from a `cwd` event of pane 1, answers its `branches`, and runs the worktree row of x.
local function run_row(plugin: Stub.Harness, cx: any)
	plugin.handlers.cwd({ pane = 1, path = "/r/app" }, cx)
	plugin:answer("resolve", Stub.RESOLVED, 0, cx)
	plugin:answer("branches", BRANCHES, 0, cx)
	Stub.rows(plugin)["app: x"].run(cx)
end

test("a worktree row of a repository first seen after window start opens its tab in that session", function()
	local plugin, cx, panes = Stub.scenario({
		panes = { { pane = 1, tab = 1, cwd = "/home/u" } },
		start = true,
		answers = {
			{
				"resolve",
				Stub.answer("resolve", { repo = "/home/u" }, function(answer: any)
					answer.repos[1].root, answer.repos[1].name = nil, nil
				end),
			},
		},
	})
	panes[1].cwd = "/r/app"
	run_row(plugin, cx)
	plugin:answer_create(cx, CREATED)
	eq(#cx.records, 1, "sessions")
	eq(Stub.effects(cx), NEW_TAB, "effects")
end)

test("a create from the branch picker whose tab step raises still refreshes and toasts", function()
	local plugin, cx = Stub.scenario({})
	cx.layout.new_tab = function(_self: any, _opts: any): number?
		error("no tab", 0)
	end
	plugin:pick_branch(cx, "b:x", BRANCHES)
	plugin:answer_create(cx, CREATED)
	eq(plugin:pending_line("branches"), Stub.OFFLINE_ARGV, "branches calls after the create")
	local success = Stub.toast_lines(cx, "created")
	eq(success, "success Created\194\160worktree", "success toast")
	for _, t in cx.toasts do
		if t.level == "success" then
			eq(t.detail, PATH .. " · tab not opened: no tab", "success toast detail")
		end
	end
	plugin:tick(31000)
	eq(#cx.typed, 0, "typed")
	eq(#Stub.setup_toasts(cx), 0, "setup toasts")
end)

-- Each create entry, run over a `Stub.scenario({})` up to its pending `create`.
runner.cases({
	{
		what = "the branch picker",
		run = function(plugin: Stub.Harness, cx: any)
			plugin:pick_branch(cx, "b:x", BRANCHES)
		end,
	},
	{ what = "a worktree row", run = run_row },
	{
		what = "Relocate",
		run = function(plugin: Stub.Harness, cx: any)
			plugin:pick_branch(cx, "b:x", BRANCHES)
			plugin:answer("create", Stub.fixture("create-elsewhere", Stub.ELSEWHERE_VARS), 1, cx)
			Stub.pick(cx, "relocate")
		end,
	},
	{
		what = "New branch",
		run = function(plugin: Stub.Harness, cx: any)
			plugin:open_branch_picker(cx, BRANCHES)
			Stub.pick(cx, "new")
			cx.asked[#cx.asked].next("x", nil, cx)
		end,
	},
	{
		what = "From issue",
		run = function(plugin: Stub.Harness, cx: any)
			plugin:open_branch_picker(cx, BRANCHES)
			Stub.pick(cx, "from-issue")
			for i, run in plugin.runs do
				if run.argv[1] == "pbpaste" then
					table.remove(plugin.runs, i)
					run:respond("", 0, cx)
					break
				end
			end
			cx.asked[#cx.asked].next("#42", nil, cx)
			plugin:answer("issue-ref", '{"ref":{"repo":null,"number":"42","kind":"issue"}}', 0, cx)
			plugin:answer("resolve", Stub.RESOLVED, 0, cx)
			local suggestion =
				'{"branch":"x","repo":"/r/app","issue":{"number":42,"url":"u","title":"t"},"warnings":[]}'
			plugin:answer("create", suggestion, 0, cx)
			cx.asked[#cx.asked].next("x", nil, cx)
		end,
	},
	{
		what = "the Carly export",
		run = function(plugin: Stub.Harness, cx: any)
			plugin.exports.create("/r/app", "x", nil, cx, Stub.call())
		end,
	},
}, function(entry)
	local plugin, cx = Stub.scenario({})
	entry.run(plugin, cx)
	eq(plugin:pending_line("create") ~= "", true, "create pending")
	eq(plugin:pending_line("resolve"), "", "resolve calls before the create answer")
	local before = #plugin.runs
	plugin:answer("create", CREATED, 0, cx)
	local indexed = (plugin.kv.worktreeIndex or {})[PATH]
	eq(indexed ~= nil and indexed.owner, "tern", "index entry owner")
	if entry.what == "the Carly export" then
		eq(plugin:pending_line("resolve"), Stub.argv("resolve", { dir = "/r/app" }), "resolve after the create answer")
		eq(#cx.effects, 0, "effects before resolve answers")
		plugin:answer("resolve", Stub.RESOLVED, 0, cx)
	else
		-- The create answer leaves the runs before it, less the create, plus the `branches` refresh of the new tab.
		eq(#plugin.runs, before, "runs after the create answer")
	end
	Stub.expect(plugin, cx, { resolve = "", effects = NEW_TAB }, "after the tab opens")
end, function(entry)
	return if entry.what == "the Carly export"
		then "a create from the Carly export resolves the unknown pane folder, after it writes the index entry"
		else `a create from {entry.what} opens its tab with no CLI call after create, its pane folders known`
end)

test("a create resolves only the pane folders whose root is not known", function()
	local plugin, cx = Stub.scenario({ extra = { { pane = 2, tab = 2, cwd = "/r/other" } } })
	plugin:pick_branch(cx, "b:x", BRANCHES, Stub.fixture("resolve", { repo = "/r/app" }))
	plugin:answer("create", CREATED, 0, cx)
	eq(plugin:pending_line("resolve"), Stub.argv("resolve", { dir = "/r/other" }), "resolve after the create answer")
end)

test("a create whose setup cannot run shows the success toast first, then the setup toast, which stays", function()
	local plugin, cx = Stub.scenario({ extra = { { pane = 2, tab = 2, cwd = PATH, at_prompt = true } } })
	plugin:open_branch_picker(cx, BRANCHES)
	table.clear(cx.toasts)
	Stub.pick(cx, "b:x")
	plugin:answer_create(cx, CREATED)
	plugin:tick(31000)
	local want =
		"info Creating worktree x…; success Created\194\160worktree; error Setup not run: the tab was open before"
	eq(Stub.toast_lines(cx, ""), want, "toasts")
end)

runner.finish()
