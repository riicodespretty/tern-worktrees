--!strict

local Stub = require("./stub")
local runner = require("./runner")
local test, eq, same = runner.test, runner.eq, runner.same

local REPO = "/r/app"
local BRANCHES = Stub.BRANCHES
-- A `branches` answer with the main checkout and a worktree of y that is not in the worktree root.
local OUTSIDE_ROOT = Stub.answer("branches-offline", { repo = REPO }, function(answer: any)
	answer.branches = { "main", "y" }
	table.insert(
		answer.worktrees,
		{ branch = "y", path = "/elsewhere/y", managed = false, main = false, kind = "linked" }
	)
end)
local NO_REPOS = Stub.answer("repos", {}, { repos = {} })

-- Opens the branch picker of REPO from a pane in it, answers `branches` with `answer` (default BRANCHES), and
-- returns the harness and the cx.
local function open_branch_picker(answer: string?): (Stub.Harness, any)
	local plugin, cx = Stub.scenario({})
	plugin:open_branch_picker(cx, answer or BRANCHES)
	return plugin, cx
end

-- Opens the repo picker from a window with no pane in a repository, then picks `id` in it when set and answers the
-- `repos` run with `repos`.
local function open_repo_picker(id: string?, repos: string?): (Stub.Harness, any)
	local plugin, cx = Stub.scenario({ panes = { { pane = 1, tab = 1 } } })
	plugin.commands.new.run(cx)
	Stub.expect(plugin, cx, { asked = 1, kind = "pick" }, "repo picker")
	if id ~= nil then
		Stub.pick(cx, id, 1)
		plugin:answer("repos", repos or NO_REPOS, 0, cx)
	end
	return plugin, cx
end

local function choose_new_branch(): (Stub.Harness, any)
	local plugin, cx = open_branch_picker()
	Stub.pick(cx, "new", 1)
	Stub.expect(plugin, cx, { asked = 2, kind = "prompt" }, "new branch prompt")
	return plugin, cx
end

-- The `resolve` answer for the folders of `repos`, each `{ dir, root?, name? }`.
local function resolved(repos: { { any } }): string
	local list = {}
	for _, r in repos do
		table.insert(list, { dir = r[1], root = r[2], name = r[3] })
	end
	return Stub.answer("resolve", { repo = REPO }, { repos = list })
end

-- Each press: the panes, the focused pane, the `resolve` answer and the window changes before the press. Each opens
-- the branch picker of REPO.
runner.cases(
	{
		{
			what = "a focused pane without a cwd uses a repository in the same tab",
			panes = {
				{ pane = 1, tab = 1, cwd = "/r/first" },
				{ pane = 2, tab = 2, cwd = "" },
				{ pane = 3, tab = 2, cwd = REPO },
			},
			repos = { { "/r/first", "/r/first", "first" }, { REPO, REPO, "app" } },
		},
		{
			what = "an agent's own cwd takes priority over another pane in its tab",
			panes = {
				{ pane = 1, tab = 1, cwd = "/r/first" },
				{ pane = 2, tab = 2 },
				{ pane = 3, tab = 2, cwd = "/r/other" },
			} :: { Stub.Pane },
			agents = { { pane = 2, cwd = REPO, state = "idle" } },
			repos = { { "/r/first", "/r/first" }, { "/r/other", "/r/other" }, { REPO, REPO, "app" } },
		},
		{
			what = "a missing pane record uses tab_of to find the first cwd in its tab",
			panes = {
				{ pane = 1, tab = 1, cwd = "/r/first" },
				{ pane = 3, tab = 2, cwd = REPO },
				{ pane = 4, tab = 2, cwd = "/r/other" },
			},
			tabOf2 = true,
			repos = { { "/r/first", "/r/first" }, { REPO, REPO, "app" }, { "/r/other", "/r/other" } },
		},
		{
			what = "a hotkey press opens the repository of the pane that had the focus at the press",
			panes = { { pane = 1, tab = 1, cwd = "/r/first" }, { pane = 2, tab = 2, cwd = REPO } },
			refocus = 1,
			repos = { { "/r/first", "/r/first", "first" }, { REPO, REPO, "app" } },
		},
		{
			what = "a focused pane outside a repository falls back to the session's first repository",
			panes = { { pane = 1, tab = 1, cwd = REPO }, { pane = 2, tab = 2, cwd = "/outside" } },
			repos = { { REPO, REPO, "app" }, { "/outside" } },
		},
	} :: { any },
	function(case)
		return case.what
	end,
	function(case)
		local plugin, cx = Stub.scenario({ panes = case.panes, focused = 2 })
		cx.agentBlocks = case.agents
		if case.tabOf2 then
			cx.session.tab_of = function(_self: any, id: number): number?
				return if id == 2 then 2 else nil
			end
		end
		plugin.commands.new.run(cx)
		cx.focused = case.refocus or cx.focused
		plugin:answer("resolve", resolved(case.repos), 0, cx)
		eq(plugin:pending_line("branches"), Stub.BRANCHES_ARGV, "branches of the press")
		plugin:answer("branches", BRANCHES, 0, cx)
		eq(cx.asked[1].opts.placeholder, "Search branches in app", "branch picker")
	end
)

test("the hotkey opens the focused pane's repository instead of the session's first repository", function()
	local plugin, cx = Stub.scenario({
		panes = { { pane = 1, tab = 1, cwd = "/r/first" }, { pane = 2, tab = 2, cwd = REPO } },
		focused = 2,
	})
	plugin:press(cx, resolved({ { "/r/first", "/r/first", "first" }, { REPO, REPO, "app" } }))
	eq(plugin:pending_line("branches"), Stub.BRANCHES_ARGV, "focused repository branches")
	plugin:answer("branches", BRANCHES, 0, cx)
	Stub.pick(cx, "new", 1)
	eq(cx.asked[2].opts.placeholder, "New branch from main in app", "new branch repository and default")
	cx.asked[2].next("focused-branch", nil, cx)
	eq(
		plugin:pending_line("create"),
		Stub.argv("create-branch-new", { repo = REPO, branch = "focused-branch" }),
		"create"
	)
end)

test("a window start resolves only the folders of the panes, not the folder of an agent", function()
	local plugin, cx = Stub.scenario({
		panes = { { pane = 1, tab = 1, cwd = REPO }, { pane = 2, tab = 2 } } :: { Stub.Pane },
		focused = 2,
	})
	cx.agentBlocks = { { pane = 2, cwd = "/r/lib", state = "idle" } }
	plugin.handlers.window_start(cx)
	eq(plugin:pending_line("resolve"), "resolve " .. REPO, "resolve of the window start")
	plugin:answer("resolve", Stub.RESOLVED, 0, cx)
	eq(plugin:pending_line("branches"), Stub.BRANCHES_ARGV, "branches of the window start")
end)

test("the branch picker lists New branch, From issue, Other repo, Refresh list, then the targets", function()
	local _, cx = open_branch_picker()
	same(cx.asked[1].opts, {
		placeholder = "Search branches in app",
		icon = "branch",
		action = "open",
		items = {
			{ id = "new", label = "New branch…", detail = "from main", icon = "plus" },
			{ id = "from-issue", label = "From issue…", icon = "branch" },
			{ id = "other", label = "Other repo…", icon = "folder" },
			{ id = "refresh", label = "Refresh list", detail = "fetch branches and pull requests", icon = "repeat" },
			{ id = "pr:7", label = "#7 Fix login · fix-login", group = "Pull requests", icon = "merge" },
			{ id = "b:x", label = "x", detail = "worktree", group = "Branches", icon = "branch" },
			{ id = "b:main", label = "main", group = "Branches", icon = "branch" },
		} :: { any },
	}, "opts")
end)

test(
	"the branch picker shows no worktree text for the main checkout, and shows it for a worktree not in the worktree root",
	function()
		local _, cx = open_branch_picker(OUTSIDE_ROOT)
		eq(Stub.item(cx.asked[1], "b:main").detail, nil, "detail of b:main")
		eq(Stub.item(cx.asked[1], "b:y").detail, "worktree", "detail of b:y")
	end
)

runner.cases({
	{
		what = "a branch creates its worktree with --branch=<name>",
		id = "b:x",
		argv = "create-branch",
		vars = { branch = "x" },
	},
	{ what = "a pull request creates its worktree with --pr", id = "pr:7", argv = "create-pr", vars = { pr = "7" } },
}, function(case)
	return "choosing " .. case.what
end, function(case)
	local plugin, cx = open_branch_picker()
	Stub.pick(cx, case.id, 1)
	case.vars.repo = REPO
	eq(plugin:pending_line("create"), Stub.argv(case.argv, case.vars), "create argv")
end)

test("each open of the branch picker starts one warm, whose answer or error shows nothing", function()
	local plugin, cx = open_branch_picker()
	eq(plugin:pending_line("warm"), Stub.WARM_ARGV, "warm after the first open")
	local toasts = #cx.toasts
	plugin:answer("warm", '{"warmed":"/wt/.pool/app","reason":"created"}', 0, cx)
	eq(#cx.toasts, toasts, "toasts after the warm answer")
	plugin:press(cx)
	eq(plugin:pending_line("warm"), Stub.WARM_ARGV, "warm after the second open")
	toasts = #cx.toasts
	plugin:answer("warm", Stub.FAILED, 1, cx)
	Stub.expect(plugin, cx, { warm = "", asked = 2, toasts = toasts })
end)

test("dismissing the branch picker runs nothing", function()
	local plugin, cx = open_branch_picker()
	Stub.pick(cx, nil, 1)
	Stub.expect(plugin, cx, { runs = 1, warm = Stub.WARM_ARGV, asked = 1 })
end)

test("Other repo opens the repo picker", function()
	local plugin, cx = open_branch_picker()
	Stub.pick(cx, "other", 1)
	Stub.expect(plugin, cx, { asked = 2, placeholder = "Search repositories" })
end)

runner.cases({
	{ name = "a picker error shows a toast and runs nothing", title = "Picker failed", detail = "picker gone" },
	{ name = "a prompt error shows a toast and runs no create", title = "Prompt failed", detail = "prompt gone" },
}, function(case)
	return case.name
end, function(case)
	local plugin, cx
	if case.title == "Picker failed" then
		plugin, cx = open_branch_picker()
	else
		plugin, cx = choose_new_branch()
	end
	cx.asked[#cx.asked].next(nil, case.detail, cx)
	Stub.expect(
		plugin,
		cx,
		{ runs = 1, warm = Stub.WARM_ARGV, level = "error", title = case.title, detail = case.detail }
	)
end)

test("a picker callback with a nil cx returns at once", function()
	local plugin, cx = open_branch_picker()
	local picker = cx.asked[1]
	local toastsBefore = #cx.toasts
	picker.next(Stub.item(picker, "b:x"), nil, nil)
	picker.next(nil, "picker gone", nil)
	Stub.expect(plugin, cx, { runs = 1, warm = Stub.WARM_ARGV, toasts = toastsBefore })
end)

test("New branch prompts for the name of a branch from the default branch", function()
	local _, cx = choose_new_branch()
	same(
		cx.asked[2].opts,
		{ placeholder = "New branch from main in app", icon = "branch", action = "create" },
		"prompt"
	)
end)

test("New branch creates the typed branch as one --branch=<name> argument", function()
	local plugin, cx = choose_new_branch()
	cx.asked[2].next("-bad", nil, cx)
	eq(plugin:pending_line("create"), Stub.argv("create-branch-new", { repo = REPO, branch = "-bad" }), "create argv")
end)

test(
	"a create names the branch in a reusing or creating toast while it runs, and the main checkout in an opening one",
	function()
		for _, case in
			{
				{ id = "b:x", title = "Reusing worktree x…" },
				{ id = "b:main", title = "Opening main checkout…" },
				{ id = "pr:7", title = "Creating worktree fix-login…" },
			}
		do
			local _, cx = open_branch_picker()
			Stub.pick(cx, case.id, 1)
			eq(Stub.last(cx).title, case.title, case.id)
		end
		local _, cx = choose_new_branch()
		cx.asked[2].next("feat/y", nil, cx)
		eq(Stub.last(cx).title, "Creating worktree feat/y…", "new branch")
	end
)

test("New branch shows the CLI's bad_args reason and prompts again with the name", function()
	local plugin, cx = choose_new_branch()
	cx.asked[2].next("bad..name", nil, cx)
	plugin:answer("create", '{"error":{"code":"bad_args","message":"invalid branch name: bad..name"}}', 1, cx)
	Stub.expect(plugin, cx, {
		level = "error",
		title = "invalid branch name: bad..name",
		asked = 3,
		kind = "prompt",
		value = "bad..name",
		placeholder = "New branch from main in app",
	})
end)

test("New branch shows another CLI error and prompts no more", function()
	local plugin, cx = choose_new_branch()
	cx.asked[2].next("feat", nil, cx)
	plugin:answer("create", Stub.FAILED, 1, cx)
	Stub.expect(plugin, cx, { title = "fetch failed", asked = 2 })
end)

test("New branch runs no create when the prompt is dismissed or empty", function()
	local plugin, cx = choose_new_branch()
	cx.asked[2].next(nil, nil, cx)
	cx.asked[2].next("", nil, cx)
	cx.asked[2].next("feat", nil, nil)
	Stub.expect(plugin, cx, { create = "", asked = 2 })
end)

test("the repo picker groups open sessions and GitHub", function()
	local _, cx = open_repo_picker()
	local opts = cx.asked[1].opts
	same({ opts.placeholder, opts.icon, opts.action }, { "Search repositories", "folder", "open" }, "opts")
	eq(Stub.item(cx.asked[1], "github").group, "GitHub", "github group")
	eq(Stub.item(cx.asked[1], "newrepo").group, "GitHub", "newrepo group")
end)

test("GitHub repositories open a clone picker grouped by owner", function()
	local plugin, cx = open_repo_picker()
	Stub.pick(cx, "github", 1)
	eq(plugin:pending_line("repos"), Stub.argv("repos", {}), "repos argv")
	plugin:answer("repos", Stub.fixture("repos", {}), 0, cx)
	eq(#cx.asked, 2, "pickers and prompts opened")
	local opts = cx.asked[2].opts
	same({ opts.placeholder, opts.icon, opts.action }, { "Search GitHub repositories", "globe", "clone" }, "opts")
	same(
		opts.items[1],
		{ id = "gh:me/aoyama", label = "me/aoyama", detail = "Main app", group = "me", icon = "globe" },
		"item"
	)
	cx.asked[2].next(opts.items[1], nil, cx)
	eq(plugin:pending_line("clone"), Stub.argv("clone", { nameWithOwner = "me/aoyama" }), "clone argv")
end)

test("an empty GitHub repository list opens no picker", function()
	local plugin, cx = open_repo_picker("github")
	Stub.expect(plugin, cx, { asked = 1, level = "info", title = "No GitHub repositories" })
end)

test("an empty owner list opens no picker", function()
	local plugin, cx = open_repo_picker("newrepo", Stub.answer("repos", {}, { owners = {}, repos = {} }))
	Stub.expect(plugin, cx, { asked = 1, toasts = 1 })
end)

test("owner, name and visibility create the repository", function()
	local plugin, cx = open_repo_picker("newrepo")
	local owner = cx.asked[2]
	same(
		owner.opts,
		{ placeholder = "Search owners", icon = "user", action = "choose", items = owner.opts.items },
		"owner"
	)
	Stub.pick(cx, "me", 2)
	eq(cx.asked[3].kind, "prompt", "name request kind")
	same(
		cx.asked[3].opts,
		{ placeholder = "Name of the new repository under me", icon = "folder-plus", action = "continue" },
		"name"
	)
	cx.asked[3].next("n", nil, cx)
	same(cx.asked[4].opts, {
		placeholder = "Visibility of me/n",
		action = "create",
		items = {
			{ id = "private", label = "Private", icon = "lock" },
			{ id = "public", label = "Public", icon = "globe" },
		},
	}, "visibility")
	Stub.pick(cx, "private", 4)
	eq(
		plugin:pending_line("new-repo"),
		Stub.argv("new-repo", { nameWithOwner = "me/n", visibility = "private" }),
		"argv"
	)
end)

test("an empty repository name ends the flow", function()
	local plugin, cx = open_repo_picker("newrepo")
	Stub.pick(cx, "me", 2)
	cx.asked[3].next("", nil, cx)
	cx.asked[3].next(nil, nil, cx)
	Stub.expect(plugin, cx, { asked = 3 })
end)

-- Answers the request `n` of `cx` with a dismiss, an error, and each of `ids` with an error.
local function dismiss_and_fail(cx: any, n: number, ids: { string })
	Stub.pick(cx, nil, n)
	Stub.pick(cx, nil, n, "gone")
	for _, id in ids do
		Stub.pick(cx, id, n, "gone")
	end
end

test("dismissing or failing the GitHub repository picker clones nothing", function()
	local plugin, cx = open_repo_picker("github", Stub.fixture("repos", {}))
	dismiss_and_fail(cx, 2, { "gh:me/aoyama" })
	Stub.expect(plugin, cx, { clone = "" })
end)

test("dismissing or failing the visibility picker makes no repository", function()
	local plugin, cx = open_repo_picker("newrepo")
	Stub.pick(cx, "me", 2)
	cx.asked[3].next("n", nil, cx)
	dismiss_and_fail(cx, 4, { "private" })
	Stub.expect(plugin, cx, { ["new-repo"] = "" })
end)

test("dismissing or failing the repo picker runs nothing", function()
	local plugin, cx = open_repo_picker()
	dismiss_and_fail(cx, 1, { "github", "newrepo" })
	Stub.expect(plugin, cx, { runs = 0, asked = 1 })
end)

test("a bad_args error of a chosen branch shows a toast and prompts nothing", function()
	local plugin, cx = open_branch_picker()
	Stub.pick(cx, "b:x", 1)
	plugin:answer("create", '{"error":{"code":"bad_args","message":"bad branch name x"}}', 1, cx)
	Stub.expect(plugin, cx, { asked = 1, level = "error", title = "bad branch name x" })
end)

runner.finish()
