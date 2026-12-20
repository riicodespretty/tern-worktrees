--!strict

local Stub = require("./stub")
local runner = require("./runner")
local test, eq = runner.test, runner.eq

local REPO = "/r/app"
local ISSUE = "https://github.com/acme/app/issues/42"
local ISSUE_REF = '{"ref":{"repo":"acme/app","number":"42","kind":"issue"}}'
local PR_REF = '{"ref":{"repo":"acme/app","number":"7","kind":"pr"}}'
local NULL_REF = '{"ref":null}'
local SPAWN_FAILED = '{"error":{"code":"bad_args","message":"spawn failed"}}'
local NOT_CLONED = '{"error":{"code":"not_cloned","message":"not cloned","path":"/code/acme/app"}}'
local SUGGESTION =
	'{"branch":"fix/42-login","repo":"/r/app","issue":{"number":42,"url":"https://github.com/acme/app/issues/42","title":"Login"},"warnings":[]}'

local function argv(name: string, vars: { [string]: string }): string
	vars.repo = vars.repo or REPO
	return Stub.argv(name, vars)
end

-- Opens the branch picker of REPO and picks `id` in it.
local function picked(id: string): (Stub.Harness, any)
	local plugin, cx = Stub.scenario({})
	plugin:open_branch_picker(cx, Stub.BRANCHES)
	Stub.pick(cx, id, 1)
	return plugin, cx
end

-- Takes the pending clipboard read of `plugin` and answers it with `clipboard` and `status` (default 0).
local function paste(plugin: Stub.Harness, cx: any, clipboard: string, status: number?)
	for i, run in plugin.runs do
		if run.argv[1] == "pbpaste" then
			table.remove(plugin.runs, i)
			run:respond(clipboard, status or 0, cx)
			return
		end
	end
	error("clipboard read pending")
end

-- Opens the branch picker, picks From issue, and answers the clipboard read with `clipboard` and `status`.
local function paste_issue(clipboard: string, status: number?): (Stub.Harness, any)
	local plugin, cx = picked("from-issue")
	paste(plugin, cx, clipboard, status)
	return plugin, cx
end

-- `paste_issue`, then answers `issue-ref` with `parsed`, else with ISSUE_REF for ISSUE and a null ref for other text.
-- A failed or empty clipboard read starts no `issue-ref`, so it gets no answer.
local function choose_issue(clipboard: string, status: number?, parsed: string?): (Stub.Harness, any)
	local plugin, cx = paste_issue(clipboard, status)
	local trimmed = string.match(clipboard, "^%s*(.-)%s*$")
	if (status or 0) == 0 and trimmed ~= "" then
		plugin:answer("issue-ref", parsed or (if trimmed == ISSUE then ISSUE_REF else NULL_REF), 0, cx)
	end
	return plugin, cx
end

-- The issue prompt gets `text`, its `issue-ref` gets `ref` (default ISSUE_REF), and `resolve` gets `resolved`
-- (default the one of REPO).
local function entered(text: string?, ref: string?, resolved: string?): (Stub.Harness, any)
	local plugin, cx = choose_issue(if text == nil then ISSUE else "")
	cx.asked[2].next(text or ISSUE, nil, cx)
	plugin:answer("issue-ref", ref or ISSUE_REF, 0, cx)
	plugin:answer("resolve", resolved or Stub.RESOLVED, 0, cx)
	return plugin, cx
end

-- `entered(ISSUE)`, then the suggestion answer, which opens the branch prompt.
local function suggested(): (Stub.Harness, any)
	local plugin, cx = entered()
	plugin:answer("create", SUGGESTION, 0, cx)
	return plugin, cx
end

-- The standard input of the one pending `issue-ref` run of `plugin`.
local function issue_ref_stdin(plugin: Stub.Harness): string?
	eq(plugin:pending_line("issue-ref"), Stub.argv("issue-ref", {}), "issue-ref argv")
	local opts = plugin.runs[#plugin.runs].opts
	return if opts ~= nil then opts.stdin else nil
end

-- Runs the issue palette command in a window with `panes` and answers its `resolve` with `resolved` when set.
local function palette(panes: { Stub.Pane }, resolved: string?): (Stub.Harness, any)
	local plugin, cx = Stub.scenario({ panes = panes })
	cx.focused = if #panes > 0 then 2 else nil
	plugin.commands["from-issue"].run(cx)
	if resolved ~= nil then
		plugin:answer("resolve", resolved, 0, cx)
	end
	return plugin, cx
end

test("From issue prefills only an issue URL from the clipboard", function()
	local _, cx = choose_issue(ISSUE .. "\n")
	eq(cx.asked[2].opts.value, ISSUE, "issue prefill")
	local _, other = choose_issue("private clipboard text")
	eq(other.asked[2].opts.value, nil, "unrelated clipboard is not exposed")
	local failed, failedCx = choose_issue(ISSUE, 1)
	Stub.expect(failed, failedCx, { ["issue-ref"] = "", value = false }, "failed clipboard read")
end)

-- Clipboard reads that open the issue prompt with no `issue-ref` run and no value.
for _, group in
	{
		{ what = "an empty or failed clipboard read", rows = { { "", 0 }, { ISSUE, 1 } } :: { { any } } },
		{
			what = "a long or multi-line clipboard",
			rows = { { string.rep("x", 300), 0 }, { ISSUE .. "\n" .. ISSUE, 0 } } :: { { any } },
		},
	}
do
	test(group.what .. " opens the issue prompt with no issue-ref", function()
		for _, row in group.rows do
			local plugin, cx = paste_issue(row[1], row[2])
			Stub.expect(plugin, cx, {
				["issue-ref"] = "",
				kind = "prompt",
				placeholder = "GitHub issue URL or #number",
				value = false,
			}, row[1])
		end
	end)
end

test("a failed issue-ref of the clipboard opens the issue prompt with no toast", function()
	local plugin, cx = paste_issue("private clipboard text")
	local toasts = #cx.toasts
	plugin:answer("issue-ref", SPAWN_FAILED, 1, cx)
	Stub.expect(plugin, cx, { toasts = toasts, kind = "prompt", value = false })
end)

runner.cases({ "- item", "--secret", "a password 0123" }, function(clipboard)
	return "From issue gives the clipboard text " .. clipboard .. " to issue-ref on standard input"
end, function(clipboard)
	local plugin, cx = paste_issue(clipboard)
	eq(issue_ref_stdin(plugin), clipboard, "issue-ref stdin")
	plugin:answer("issue-ref", NULL_REF, 0, cx)
	eq(cx.asked[2].opts.value, nil, "unrelated clipboard is not exposed")
end)

test("the text of the issue prompt goes to issue-ref on standard input", function()
	local plugin, cx = choose_issue("")
	cx.asked[2].next(ISSUE, nil, cx)
	eq(issue_ref_stdin(plugin), ISSUE, "issue-ref stdin")
	plugin:answer("issue-ref", SPAWN_FAILED, 1, cx)
	Stub.expect(plugin, cx, { title = "spawn failed", resolve = "" })
end)

test("From issue suggests then creates the edited branch while retaining issue metadata", function()
	local plugin, cx = entered()
	eq(plugin:pending_line("create"), argv("issue-suggest", { issue = ISSUE }), "suggest argv")
	plugin:answer("create", SUGGESTION, 0, cx)
	Stub.expect(plugin, cx, { value = "fix/42-login", create = "" })
	cx.asked[3].next("fix/42-custom", nil, cx)
	eq(
		plugin:pending_line("create"),
		argv("issue-edited-create", { issue = ISSUE, branch = "fix/42-custom" }),
		"edited"
	)
end)

test("accepting the suggested issue branch leaves branch selection to the CLI", function()
	local plugin, cx = suggested()
	cx.asked[3].next("fix/42-login", nil, cx)
	eq(plugin:pending_line("create"), argv("issue-create", { issue = ISSUE }), "no branch override")
end)

test("cancelling either issue prompt creates no worktree", function()
	local plugin, cx = choose_issue("")
	cx.asked[2].next(nil, nil, cx)
	cx.asked[2].next("", nil, cx)
	eq(plugin:pending_line("resolve"), "", "no resolve after cancellation")
	cx.asked[2].next(ISSUE, nil, cx)
	plugin:answer("issue-ref", ISSUE_REF, 0, cx)
	plugin:answer("resolve", Stub.RESOLVED, 0, cx)
	plugin:answer("create", SUGGESTION, 0, cx)
	cx.asked[3].next(nil, nil, cx)
	cx.asked[3].next("", nil, cx)
	eq(plugin:pending_line("create"), "", "no create after branch cancellation")
end)

runner.cases({
	{
		what = "select an open repository session by origin rather than folder name",
		resolved = '{"repos":[{"dir":"/r/app","root":"/r/app","name":"app","origin":"other/app"},{"dir":"/r/renamed","root":"/r/renamed","name":"renamed","origin":"acme/app"}]}',
		repo = "/r/renamed",
	},
	{
		what = "preserve the current checkout when several sessions share its origin",
		resolved = '{"repos":[{"dir":"/r/other","root":"/r/other","name":"other","origin":"acme/app"},{"dir":"/r/app","root":"/r/app","name":"app","origin":"acme/app"}]}',
		repo = REPO,
	},
}, function(case)
	return "issue URLs " .. case.what
end, function(case)
	local plugin = entered(nil, nil, case.resolved)
	eq(plugin:pending_line("create"), argv("issue-suggest", { issue = ISSUE, repo = case.repo }), "suggest argv")
end)

test("a missing issue repository offers a clone and resumes after cloning", function()
	local plugin, cx = entered()
	plugin:answer("create", NOT_CLONED, 1, cx)
	eq(Stub.item(cx.asked[3], "clone").label, "Clone acme/app", "clone offer")
	eq(plugin:pending_line("clone"), "", "no silent clone")
	Stub.pick(cx, "clone", 3)
	eq(plugin:pending_line("clone"), Stub.argv("clone", { nameWithOwner = "acme/app" }), "existing clone flow")
	plugin:answer("clone", '{"root":"/code/acme/app"}', 0, cx)
	plugin:answer("resolve", Stub.RESOLVED, 0, cx)
	eq(plugin:pending_line("create"), argv("issue-suggest", { issue = ISSUE, repo = "/code/acme/app" }), "after clone")
end)

test("pull request URLs use the PR create flow without a branch prompt", function()
	local url = "https://github.com/acme/app/pull/7/files?x=1#diff"
	local plugin, cx = entered(url, PR_REF)
	eq(plugin:pending_line("create"), argv("issue-create", { issue = url }), "PR create argv")
	Stub.expect(plugin, cx, { asked = 2, level = "info", title = "Creating worktree #7…" })
	plugin:answer_create(cx, Stub.fixture("create-created", Stub.worktree_vars("x")))
	eq(Stub.last(cx).level, "success", "success toast")
end)

test("a PR URL offers Relocate and preserves its arguments", function()
	local url = "https://github.com/acme/app/pull/7"
	local plugin, cx = entered(url, PR_REF)
	plugin:answer(
		"create",
		'{"error":{"code":"worktree_exists_elsewhere","message":"outside","existing":"/elsewhere/pr","target":"/worktrees/pr"}}',
		1,
		cx
	)
	eq(cx.asked[3] ~= nil, true, "Relocate picker opened")
	Stub.pick(cx, "relocate", 3)
	eq(plugin:pending_line("create"), argv("issue-create-relocate", { issue = url }), "relocate argv")
end)

test("the issue palette command opens its prompt for the repository of another pane in the tab", function()
	local plugin, cx = palette(
		{ { pane = 1, tab = 1, cwd = "/r/first" }, { pane = 2, tab = 2 }, { pane = 3, tab = 2, cwd = REPO } },
		'{"repos":[{"dir":"/r/first","root":"/r/first"},{"dir":"/r/app","root":"/r/app","name":"app","origin":"acme/app"}]}'
	)
	paste(plugin, cx, "")
	eq(cx.asked[1].kind, "prompt", "palette prompt")
	cx.asked[1].next("#42", nil, cx)
	plugin:answer("issue-ref", '{"ref":{"repo":null,"number":"42","kind":"issue"}}', 0, cx)
	plugin:answer("resolve", Stub.RESOLVED, 0, cx)
	eq(plugin:pending_line("create"), argv("issue-suggest", { issue = "#42" }), "short issue context")
end)

test("a failed issue suggestion reports the error without a branch prompt", function()
	local plugin, cx = entered()
	plugin:answer("create", '{"error":{"code":"gh_failed","message":"issue unavailable"}}', 1, cx)
	Stub.expect(plugin, cx, { title = "issue unavailable", asked = 2 })
end)

test("an invalid edited issue branch is offered again with the user's text", function()
	local plugin, cx = suggested()
	local invalid = '{"error":{"code":"bad_args","message":"invalid branch"}}'
	cx.asked[3].next("bad..branch", nil, cx)
	plugin:answer("create", invalid, 1, cx)
	eq(cx.asked[4].opts.value, "bad..branch", "retry branch")
	cx.asked[4].next("bad..branch", nil, cx)
	local edited = argv("issue-edited-create", { issue = ISSUE, branch = "bad..branch" })
	eq(plugin:pending_line("create"), edited, "unchanged retry keeps override")
	plugin:answer("create", invalid, 1, cx)
	cx.asked[5].next("fix/42-retry", nil, cx)
	edited = argv("issue-edited-create", { issue = ISSUE, branch = "fix/42-retry" })
	eq(plugin:pending_line("create"), edited, "retry retains issue")
end)

test("declining the clone offer performs no clone or create", function()
	local plugin, cx = entered()
	plugin:answer("create", NOT_CLONED, 1, cx)
	Stub.pick(cx, nil, 3)
	Stub.expect(plugin, cx, { clone = "", create = "" })
end)

test("the issue palette accepts a URL without a current repository", function()
	local plugin, cx = palette({})
	paste(plugin, cx, ISSUE)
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
	local url = "https://github.com/acme/app/pull/7"
	local plugin, cx = palette({})
	paste(plugin, cx, "")
	cx.asked[1].next(url, nil, cx)
	plugin:answer("issue-ref", PR_REF, 0, cx)
	eq(plugin:pending_line("create"), Stub.argv("issue-create-no-repo", { issue = url }), "PR without repo")
	plugin:answer("create", NOT_CLONED, 1, cx)
	Stub.pick(cx, "clone", 2)
	plugin:answer("clone", '{"root":"/code/acme/app"}', 0, cx)
	eq(plugin:pending_line("create"), argv("issue-create", { repo = "/code/acme/app", issue = url }), "PR after clone")
end)

test("an issue URL entered in the New branch prompt starts no issue-ref run", function()
	local plugin, cx = picked("new")
	Stub.expect(plugin, cx, { asked = 2, kind = "prompt" })
	cx.asked[2].next(ISSUE, nil, cx)
	Stub.expect(plugin, cx, { ["issue-ref"] = "", create = argv("create-branch-new", { branch = ISSUE }) })
end)

runner.finish()
