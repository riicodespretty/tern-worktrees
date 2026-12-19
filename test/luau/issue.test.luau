--!strict

local Stub = require("./stub")
local runner = require("./runner")
local test, eq = runner.test, runner.eq

local REPO = "/r/app"
-- The `branches` answer of the CLI for REPO with a worktree of x and the pull request 7.
local BRANCHES = Stub.fixture("branches", Stub.worktree_vars("x"))
-- Opens the branch picker of REPO from a pane in it, answers `branches` with `answer` (default BRANCHES), and
-- returns the harness and the cx.
local function open_branch_picker(answer: string?): (Stub.Harness, any)
	local cx = Stub.cx({ { pane = 1, tab = 1, cwd = REPO } }, 1)
	local plugin = Stub.load({ env = Stub.ENV })
	plugin:open_branch_picker(cx, answer or BRANCHES)
	return plugin, cx
end

local function choose_new_branch(): (Stub.Harness, any)
	local plugin, cx = open_branch_picker()
	local picker = cx.asked[1]
	picker.next(Stub.item(picker, "new"), nil, cx)
	eq(#cx.asked, 2, "pickers and prompts opened")
	eq(cx.asked[2].kind, "prompt", "request kind")
	return plugin, cx
end

local function last_title(cx: any): string
	return cx.toasts[#cx.toasts].title
end

local ISSUE = "https://github.com/acme/app/issues/42"
local ISSUE_REF = '{"ref":{"repo":"acme/app","number":"42","kind":"issue"}}'
local PR_REF = '{"ref":{"repo":"acme/app","number":"7","kind":"pr"}}'
local SUGGESTION =
	'{"branch":"fix/42-login","repo":"/r/app","issue":{"number":42,"url":"https://github.com/acme/app/issues/42","title":"Login"},"warnings":[]}'

-- Opens the branch picker, picks From issue, and answers the clipboard read with `clipboard` and `status` (default 0).
local function paste_issue(clipboard: string, status: number?): (Stub.Harness, any)
	local plugin, cx = open_branch_picker()
	local picker = cx.asked[1]
	picker.next(Stub.item(picker, "from-issue"), nil, cx)
	eq(plugin.runs[1].argv[1], "pbpaste", "clipboard process")
	local paste = table.remove(plugin.runs, 1)
	assert(paste ~= nil, "clipboard read pending")
	paste:respond(clipboard, status or 0, cx)
	return plugin, cx
end

-- `paste_issue`, then answers `issue-ref` with `parsed`, else with ISSUE_REF for ISSUE and a null ref for other text.
-- A failed or empty clipboard read starts no `issue-ref`, so it gets no answer.
local function choose_issue(clipboard: string, status: number?, parsed: string?): (Stub.Harness, any)
	local plugin, cx = paste_issue(clipboard, status)
	local trimmed = string.match(clipboard, "^%s*(.-)%s*$")
	if (status or 0) == 0 and trimmed ~= "" then
		plugin:answer("issue-ref", parsed or (if trimmed == ISSUE then ISSUE_REF else '{"ref":null}'), 0, cx)
	end
	return plugin, cx
end

test("From issue prefills only an issue URL from the clipboard", function()
	local _, cx = choose_issue(ISSUE .. "\n")
	eq(cx.asked[2].opts.value, ISSUE, "issue prefill")
	local _, other = choose_issue("private clipboard text")
	eq(other.asked[2].opts.value, nil, "unrelated clipboard is not exposed")
	local failed, failedCx = choose_issue(ISSUE, 1)
	eq(#failed:pending("issue-ref"), 0, "no parse of a failed clipboard read")
	eq(failedCx.asked[2].opts.value, nil, "failed clipboard read")
end)

test("an empty or failed clipboard read opens the issue prompt with no issue-ref", function()
	for _, case in { { text = "", status = 0 }, { text = ISSUE, status = 1 } } do
		local plugin, cx = paste_issue(case.text, case.status)
		eq(#plugin:pending("issue-ref"), 0, "issue-ref runs")
		eq(cx.asked[2].kind, "prompt", "issue prompt")
		eq(cx.asked[2].opts.placeholder, "GitHub issue URL or #number", "issue prompt placeholder")
	end
end)

test("a long or multi-line clipboard opens the issue prompt with no issue-ref", function()
	for _, text in { string.rep("x", 300), ISSUE .. "\n" .. ISSUE } do
		local plugin, cx = paste_issue(text)
		eq(#plugin:pending("issue-ref"), 0, "issue-ref runs")
		eq(cx.asked[2].kind, "prompt", "issue prompt")
		eq(cx.asked[2].opts.value, nil, "issue prefill")
	end
end)

test("a failed issue-ref of the clipboard opens the issue prompt with no toast", function()
	local plugin, cx = paste_issue("private clipboard text")
	local toasts = #cx.toasts
	plugin:answer("issue-ref", '{"error":{"code":"bad_args","message":"spawn failed"}}', 1, cx)
	eq(#cx.toasts, toasts, "toasts")
	eq(cx.asked[2].kind, "prompt", "issue prompt")
	eq(cx.asked[2].opts.value, nil, "issue prefill")
end)

-- The standard input of the one pending `issue-ref` run of `plugin`.
local function issue_ref_stdin(plugin: Stub.Harness): string?
	eq(plugin:pending_line("issue-ref"), Stub.argv("issue-ref", {}), "issue-ref argv")
	local opts = plugin.runs[#plugin.runs].opts
	return if opts ~= nil then opts.stdin else nil
end

for _, clipboard in { "- item", "--secret", "a password 0123" } do
	test("From issue gives the clipboard text " .. clipboard .. " to issue-ref on standard input", function()
		local plugin, cx = paste_issue(clipboard)
		eq(issue_ref_stdin(plugin), clipboard, "issue-ref stdin")
		plugin:answer("issue-ref", '{"ref":null}', 0, cx)
		eq(cx.asked[2].opts.value, nil, "unrelated clipboard is not exposed")
	end)
end

test("the text of the issue prompt goes to issue-ref on standard input", function()
	local plugin, cx = choose_issue("")
	cx.asked[2].next(ISSUE, nil, cx)
	eq(issue_ref_stdin(plugin), ISSUE, "issue-ref stdin")
	plugin:answer("issue-ref", '{"error":{"code":"bad_args","message":"spawn failed"}}', 1, cx)
	eq(last_title(cx), "spawn failed", "error toast")
	eq(#plugin:pending("resolve"), 0, "no suggestion after a failed parse")
end)

test("From issue suggests then creates the edited branch while retaining issue metadata", function()
	local plugin, cx = choose_issue(ISSUE)
	cx.asked[2].next(ISSUE, nil, cx)
	plugin:answer("issue-ref", ISSUE_REF, 0, cx)
	plugin:answer("resolve", Stub.RESOLVED, 0, cx)
	eq(plugin:pending_line("create"), Stub.argv("issue-suggest", { issue = ISSUE, repo = REPO }), "suggest argv")
	plugin:answer("create", SUGGESTION, 0, cx)
	eq(cx.asked[3].opts.value, "fix/42-login", "derived branch")
	eq(#plugin:pending("create"), 0, "suggestion creates no worktree")
	cx.asked[3].next("fix/42-custom", nil, cx)
	eq(
		plugin:pending_line("create"),
		Stub.argv("issue-edited-create", { repo = REPO, issue = ISSUE, branch = "fix/42-custom" }),
		"edited branch argv"
	)
end)

test("accepting the suggested issue branch leaves branch selection to the CLI", function()
	local plugin, cx = choose_issue(ISSUE)
	cx.asked[2].next(ISSUE, nil, cx)
	plugin:answer("issue-ref", ISSUE_REF, 0, cx)
	plugin:answer("resolve", Stub.RESOLVED, 0, cx)
	plugin:answer("create", SUGGESTION, 0, cx)
	cx.asked[3].next("fix/42-login", nil, cx)
	eq(plugin:pending_line("create"), Stub.argv("issue-create", { repo = REPO, issue = ISSUE }), "no branch override")
end)

test("cancelling either issue prompt creates no worktree", function()
	local plugin, cx = choose_issue("")
	cx.asked[2].next(nil, nil, cx)
	cx.asked[2].next("", nil, cx)
	eq(#plugin:pending("resolve"), 0, "no resolve after cancellation")
	cx.asked[2].next(ISSUE, nil, cx)
	plugin:answer("issue-ref", ISSUE_REF, 0, cx)
	plugin:answer("resolve", Stub.RESOLVED, 0, cx)
	plugin:answer("create", SUGGESTION, 0, cx)
	cx.asked[3].next(nil, nil, cx)
	cx.asked[3].next("", nil, cx)
	eq(#plugin:pending("create"), 0, "no create after branch cancellation")
end)

test("issue URLs select an open repository session by origin rather than folder name", function()
	local plugin, cx = choose_issue(ISSUE)
	cx.asked[2].next(ISSUE, nil, cx)
	plugin:answer("issue-ref", ISSUE_REF, 0, cx)
	plugin:answer(
		"resolve",
		'{"repos":[{"dir":"/r/app","root":"/r/app","name":"app","origin":"other/app"},{"dir":"/r/renamed","root":"/r/renamed","name":"renamed","origin":"acme/app"}]}',
		0,
		cx
	)
	eq(
		plugin:pending_line("create"),
		Stub.argv("issue-suggest", { issue = ISSUE, repo = "/r/renamed" }),
		"matching origin"
	)
end)

test("issue URLs preserve the current checkout when several sessions share its origin", function()
	local plugin, cx = choose_issue(ISSUE)
	cx.asked[2].next(ISSUE, nil, cx)
	plugin:answer("issue-ref", ISSUE_REF, 0, cx)
	plugin:answer(
		"resolve",
		'{"repos":[{"dir":"/r/other","root":"/r/other","name":"other","origin":"acme/app"},{"dir":"/r/app","root":"/r/app","name":"app","origin":"acme/app"}]}',
		0,
		cx
	)
	eq(plugin:pending_line("create"), Stub.argv("issue-suggest", { issue = ISSUE, repo = REPO }), "current root")
end)

test("a missing issue repository offers a clone and resumes after cloning", function()
	local plugin, cx = choose_issue(ISSUE)
	cx.asked[2].next(ISSUE, nil, cx)
	plugin:answer("issue-ref", ISSUE_REF, 0, cx)
	plugin:answer("resolve", Stub.RESOLVED, 0, cx)
	plugin:answer("create", '{"error":{"code":"not_cloned","message":"not cloned","path":"/code/acme/app"}}', 1, cx)
	local picker = cx.asked[3]
	eq(Stub.item(picker, "clone").label, "Clone acme/app", "clone offer")
	eq(#plugin:pending("clone"), 0, "no silent clone")
	picker.next(Stub.item(picker, "clone"), nil, cx)
	eq(plugin:pending_line("clone"), Stub.argv("clone", { nameWithOwner = "acme/app" }), "existing clone flow")
	plugin:answer("clone", '{"root":"/code/acme/app"}', 0, cx)
	plugin:answer("resolve", Stub.RESOLVED, 0, cx)
	eq(
		plugin:pending_line("create"),
		Stub.argv("issue-suggest", { issue = ISSUE, repo = "/code/acme/app" }),
		"suggestion after clone"
	)
end)

test("pull request URLs use the PR create flow without a branch prompt", function()
	local plugin, cx = choose_issue("")
	local url = "https://github.com/acme/app/pull/7/files?x=1#diff"
	cx.asked[2].next(url, nil, cx)
	plugin:answer("issue-ref", PR_REF, 0, cx)
	plugin:answer("resolve", Stub.RESOLVED, 0, cx)
	eq(plugin:pending_line("create"), Stub.argv("issue-create", { repo = REPO, issue = url }), "PR create argv")
	eq(#cx.asked, 2, "no editable issue branch prompt")
	eq(cx.toasts[#cx.toasts].level, "info", "progress toast")
	eq(last_title(cx), "Creating worktree #7…", "progress toast title")
	plugin:answer_create(cx, Stub.fixture("create-created", Stub.worktree_vars("x")))
	eq(cx.toasts[#cx.toasts].level, "success", "success toast")
end)

test("a PR URL offers Relocate and preserves its arguments", function()
	local plugin, cx = choose_issue("")
	local url = "https://github.com/acme/app/pull/7"
	cx.asked[2].next(url, nil, cx)
	plugin:answer("issue-ref", PR_REF, 0, cx)
	plugin:answer("resolve", Stub.RESOLVED, 0, cx)
	plugin:answer(
		"create",
		'{"error":{"code":"worktree_exists_elsewhere","message":"outside","existing":"/elsewhere/pr","target":"/worktrees/pr"}}',
		1,
		cx
	)
	eq(cx.asked[3] ~= nil, true, "Relocate picker opened")
	cx.asked[3].next(Stub.item(cx.asked[3], "relocate"), nil, cx)
	eq(plugin:pending_line("create"), Stub.argv("issue-create-relocate", { repo = REPO, issue = url }), "relocate argv")
end)

test("the issue palette command opens its prompt for the repository of another pane in the tab", function()
	local cx = Stub.cx({
		{ pane = 1, tab = 1, cwd = "/r/first" },
		{ pane = 2, tab = 2 },
		{ pane = 3, tab = 2, cwd = REPO },
	}, 2)
	local plugin = Stub.load({ env = Stub.ENV })
	plugin.commands["from-issue"].run(cx)
	plugin:answer(
		"resolve",
		'{"repos":[{"dir":"/r/first","root":"/r/first"},{"dir":"/r/app","root":"/r/app","name":"app","origin":"acme/app"}]}',
		0,
		cx
	)
	local paste = table.remove(plugin.runs, 1)
	assert(paste ~= nil and paste.argv[1] == "pbpaste", "clipboard read pending")
	paste:respond("", 0, cx)
	eq(cx.asked[1].kind, "prompt", "palette prompt")
	cx.asked[1].next("#42", nil, cx)
	plugin:answer("issue-ref", '{"ref":{"repo":null,"number":"42","kind":"issue"}}', 0, cx)
	plugin:answer("resolve", Stub.RESOLVED, 0, cx)
	eq(plugin:pending_line("create"), Stub.argv("issue-suggest", { issue = "#42", repo = REPO }), "short issue context")
end)

test("a failed issue suggestion reports the error without a branch prompt", function()
	local plugin, cx = choose_issue(ISSUE)
	cx.asked[2].next(ISSUE, nil, cx)
	plugin:answer("issue-ref", ISSUE_REF, 0, cx)
	plugin:answer("resolve", Stub.RESOLVED, 0, cx)
	plugin:answer("create", '{"error":{"code":"gh_failed","message":"issue unavailable"}}', 1, cx)
	eq(cx.toasts[#cx.toasts].title, "issue unavailable", "suggestion error")
	eq(#cx.asked, 2, "no branch prompt")
end)

test("an invalid edited issue branch is offered again with the user's text", function()
	local plugin, cx = choose_issue(ISSUE)
	cx.asked[2].next(ISSUE, nil, cx)
	plugin:answer("issue-ref", ISSUE_REF, 0, cx)
	plugin:answer("resolve", Stub.RESOLVED, 0, cx)
	plugin:answer("create", SUGGESTION, 0, cx)
	cx.asked[3].next("bad..branch", nil, cx)
	plugin:answer("create", '{"error":{"code":"bad_args","message":"invalid branch"}}', 1, cx)
	eq(cx.asked[4].opts.value, "bad..branch", "retry branch")
	cx.asked[4].next("bad..branch", nil, cx)
	eq(
		plugin:pending_line("create"),
		Stub.argv("issue-edited-create", { repo = REPO, issue = ISSUE, branch = "bad..branch" }),
		"unchanged retry keeps override"
	)
	plugin:answer("create", '{"error":{"code":"bad_args","message":"invalid branch"}}', 1, cx)
	cx.asked[5].next("fix/42-retry", nil, cx)
	eq(
		plugin:pending_line("create"),
		Stub.argv("issue-edited-create", { repo = REPO, issue = ISSUE, branch = "fix/42-retry" }),
		"retry retains issue"
	)
end)

test("declining the clone offer performs no clone or create", function()
	local plugin, cx = choose_issue(ISSUE)
	cx.asked[2].next(ISSUE, nil, cx)
	plugin:answer("issue-ref", ISSUE_REF, 0, cx)
	plugin:answer("resolve", Stub.RESOLVED, 0, cx)
	plugin:answer("create", '{"error":{"code":"not_cloned","message":"not cloned","path":"/code/acme/app"}}', 1, cx)
	cx.asked[3].next(nil, nil, cx)
	eq(#plugin:pending("clone"), 0, "clone not run")
	eq(#plugin:pending("create"), 0, "create not run")
end)

test("the issue palette accepts a URL without a current repository", function()
	local cx = Stub.cx({}, nil)
	local plugin = Stub.load({ env = Stub.ENV })
	plugin.commands["from-issue"].run(cx)
	local paste = table.remove(plugin.runs, 1)
	assert(paste ~= nil, "clipboard read pending")
	paste:respond(ISSUE, 0, cx)
	plugin:answer("issue-ref", ISSUE_REF, 0, cx)
	cx.asked[1].next(ISSUE, nil, cx)
	plugin:answer("issue-ref", ISSUE_REF, 0, cx)
	eq(
		plugin:pending_line("create"),
		Stub.argv("issue-suggest-no-repo", { issue = ISSUE }),
		"URL resolves without repo"
	)
end)

test("a pull request clipboard value is not used as an issue prefill", function()
	local _, cx = choose_issue("https://github.com/acme/app/pull/7", 0, PR_REF)
	eq(cx.asked[2].opts.value, nil, "only issue URLs prefill")
end)

test("a PR URL without a repository offers a clone and resumes the common create flow", function()
	local cx = Stub.cx({}, nil)
	local plugin = Stub.load({ env = Stub.ENV })
	local url = "https://github.com/acme/app/pull/7"
	plugin.commands["from-issue"].run(cx)
	local paste = table.remove(plugin.runs, 1)
	assert(paste ~= nil, "clipboard read pending")
	paste:respond("", 0, cx)
	cx.asked[1].next(url, nil, cx)
	plugin:answer("issue-ref", PR_REF, 0, cx)
	eq(plugin:pending_line("create"), Stub.argv("issue-create-no-repo", { issue = url }), "PR without repo")
	plugin:answer("create", '{"error":{"code":"not_cloned","message":"not cloned","path":"/code/acme/app"}}', 1, cx)
	cx.asked[2].next(Stub.item(cx.asked[2], "clone"), nil, cx)
	plugin:answer("clone", '{"root":"/code/acme/app"}', 0, cx)
	eq(
		plugin:pending_line("create"),
		Stub.argv("issue-create", { repo = "/code/acme/app", issue = url }),
		"PR after clone"
	)
end)

test("an issue URL entered in the New branch prompt starts no issue-ref run", function()
	local plugin, cx = choose_new_branch()
	cx.asked[2].next(ISSUE, nil, cx)
	eq(#plugin:pending("issue-ref"), 0, "issue-ref runs")
	eq(plugin:pending_line("create"), Stub.argv("create-branch-new", { repo = REPO, branch = ISSUE }), "create argv")
end)

runner.finish()
