--!strict

local Stub = require("./stub")
local runner = require("./runner")
local test, eq, same = runner.test, runner.eq, runner.same

local NEW = "plugin.tern-worktrees.new"
local FEAT = "/wt/worktrees/app/feat"
local OMP = "/wt/7-abc1234"
local CLEAN = "/wt/worktrees/app/clean"
local DETACHED = "/wt/8-def5678"

-- A `list --all` answer with the given rows, each `{path, branch, changed, owner}`. A nil branch means a detached
-- `HEAD`. Each row is a copy of the first worktree of the `list-all` fixture, with these values set.
local function listed(rows: { { any } }): string
	local vars = { root = "/wt/worktrees", repo = "/r/app", feat = FEAT, omp = OMP }
	return Stub.answer("list-all", vars, function(answer: any)
		local entry = answer.worktrees[1]
		local items: { any } = {}
		for _, row in rows do
			local item = table.clone(entry)
			item.path, item.branch, item.changed, item.dirty, item.owner = row[1], row[2], row[3], row[3] > 0, row[4]
			table.insert(items, item)
		end
		answer.worktrees = items
	end)
end

local LISTED = listed({
	{ FEAT, "feat", 2, "tern" },
	{ OMP, "omp/fix", 1, "omp" },
	{ CLEAN, "clean", 0, "tern" },
	{ DETACHED, nil, 0, "omp" },
})

-- Starts a window with one pane in `cwd` (default FEAT/src), and answers its `list --all` with `answer`.
local function started(answer: string, cwd: string?): (Stub.Harness, any)
	local plugin, cx = Stub.scenario({
		panes = { { pane = 1, tab = 1, cwd = cwd or FEAT .. "/src" } },
		fail = { new_tab = true },
		start = true,
		answers = { { "list", answer } },
	})
	return plugin, cx
end

-- The one segment the formatter gives for `cwd`.
local function segment_of(plugin: Stub.Harness, cwd: string): any
	local segments = plugin:status(cwd)
	eq(segments ~= nil and #segments, 1, `segments for {cwd}`)
	return segments[1]
end

-- The view of each worktree of LISTED, which the worktree segment and the worktree widget both show.
local function view(text: string, tone: string): { [string]: string }
	return { text = text, icon = "branch", tone = tone, command = NEW }
end
local VIEWS: { [string]: { [string]: string } } = {
	[FEAT] = view("feat · 2", "warn"),
	[OMP] = view("omp/fix · 1", "warn"),
	[CLEAN] = view("clean", "muted"),
	[DETACHED] = view("detached", "muted"),
}

for _, surface in
	{
		{
			read = segment_of,
			names = {
				{ "a managed worktree shows its branch and its number of changed files", { FEAT } },
				{ "an omp-owned worktree shows its branch and its number of changed files", { OMP } },
				{ "a worktree without changed files shows its branch alone, muted", { CLEAN, DETACHED } },
			} :: { { any } },
		},
		{
			read = function(plugin: Stub.Harness, cwd: string): any
				return plugin:view("worktree", cwd)
			end,
			names = {
				{ "the Worktree widget shows the branch and the number of changed files", { FEAT, OMP } },
				{ "the Worktree widget shows a clean or detached worktree muted", { CLEAN, DETACHED } },
			} :: { { any } },
		},
	} :: { any }
do
	for _, row in surface.names do
		test(row[1], function()
			local plugin = started(LISTED)
			for _, cwd in row[2] do
				same(surface.read(plugin, cwd), VIEWS[cwd], cwd)
			end
		end)
	end
end

test("clicking the worktree segment opens the focused pane's repository", function()
	local plugin, cx = Stub.scenario({
		panes = { { pane = 1, tab = 1, cwd = "/r/first" }, { pane = 2, tab = 2, cwd = FEAT } },
		focused = 2,
		start = true,
		answers = { { "list", LISTED }, { "resolve", '{"repos":[]}' } },
	})
	local command = string.match(segment_of(plugin, FEAT).command, "^plugin%.tern%-worktrees%.(.+)$") :: string
	plugin.commands[command].run(cx)
	plugin:answer(
		"resolve",
		'{"repos":[{"dir":"/r/first","root":"/r/first","name":"first"},{"dir":"/wt/worktrees/app/feat","root":"/r/app","name":"app"}]}',
		0,
		cx
	)
	eq(plugin:pending_line("branches"), Stub.BRANCHES_ARGV, "clicked repository branches")
end)

test("the formatter and the widget render never call refresh", function()
	local plugin = started(LISTED)
	local before = plugin.refreshes
	for _, cwd in { FEAT, FEAT .. "/src", OMP, DETACHED, "/home/u" } do
		plugin:status(cwd)
		plugin:view("worktree", cwd)
	end
	plugin:view("worktree", nil)
	eq(plugin.refreshes, before, "refreshes while formatting")
end)

test("the Worktree widget offers its name and branch icon", function()
	local plugin = started(LISTED)
	eq(plugin.widgets.worktree.name, "Worktree", "name")
	eq(plugin.widgets.worktree.icon, "branch", "icon")
end)

test("the Worktree widget shows nothing outside the index or with no focused pane", function()
	local plugin = started(LISTED)
	eq(plugin:view("worktree", "/home/u"), nil, "view outside the index")
	eq(plugin:view("worktree", nil), nil, "view with no focused pane")
end)

test("refresh runs once after list --all adds the first entries", function()
	local plugin = started(LISTED)
	eq(plugin.refreshes, 1, "refreshes")
end)

local ONCE, NEVER = { count = 1, word = "once" }, { count = 0, word = "never" }

runner.cases(
	{
		{ what = "a count change", refresh = ONCE, rows = { { FEAT, "feat", 3, "tern" } } },
		{ what = "a branch change", refresh = ONCE, rows = { { FEAT, "other", 2, "tern" } } },
		{
			what = "an added entry",
			refresh = ONCE,
			rows = { { FEAT, "feat", 2, "tern" }, { "/wt/worktrees/app/new", "new", 0, "tern" } },
		},
		{ what = "a removed entry", refresh = ONCE, rows = {} },
		{ what = "an identical index", refresh = NEVER, rows = { { FEAT, "feat", 2, "tern" } } },
	} :: { { what: string, refresh: { count: number, word: string }, rows: { { any } } } },
	function(case)
		local plugin, cx = started(listed({ { FEAT, "feat", 2, "tern" } }))
		local before = plugin.refreshes
		plugin:tick(2000)
		plugin.handlers.command_finished({ pane = 1 }, cx)
		plugin:answer("list", listed(case.rows), 0, cx)
		eq(plugin.refreshes - before, case.refresh.count, "refreshes")
	end,
	function(case)
		return `refresh runs {case.refresh.word} after {case.what} in list --all`
	end
)

test("refresh runs once after a create adds an entry", function()
	local plugin, cx = started(LISTED, "/r/app")
	plugin:pick_branch(cx, "b:x", Stub.OFFLINE)
	local before = plugin.refreshes
	plugin:answer("create", Stub.fixture("create-created", Stub.worktree_vars("x")), 0, cx)
	eq(plugin.refreshes - before, 1, "refreshes")
	eq(segment_of(plugin, "/wt/worktrees/app/x").text, "x", "text in the new worktree")
end)

runner.cases({
	{ what = "a worktree in the index", path = FEAT, refresh = ONCE },
	{ what = "a path the index lacks", path = "/wt/worktrees/app/gone", refresh = NEVER },
}, function(case)
	local plugin, cx = started(LISTED)
	local before = plugin.refreshes
	Stub.remove(
		plugin,
		cx,
		case.path,
		Stub.answer("remove-kept-policy", { repo = "/r/app", worktree = case.path }, { branch = "feat" })
	)
	eq(plugin.refreshes - before, case.refresh.count, "refreshes")
end, function(case)
	return `refresh runs {case.refresh.word} after a remove of {case.what}`
end)

runner.finish()
