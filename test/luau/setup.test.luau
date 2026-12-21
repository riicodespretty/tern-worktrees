--!strict

local serde = require("@lune/serde")
local Stub = require("./stub")
local runner = require("./runner")
local test, eq, same = runner.test, runner.eq, runner.same

local PATH = "/wt/worktrees/app/x"
local LINE = "npm ci && npm test"
local CREATE_VARS = Stub.worktree_vars("x")

-- The first warning of the `create` contract fixture `name`: the CLI words for a setup that did not run.
local function setup_warning(name: string): string
	return serde.decode("json", Stub.fixture(name, CREATE_VARS)).warnings[1]
end

-- The `create` answer for branch x. Its setup line is LINE, from the fixture, and is not typed.
local UNTYPED = Stub.fixture("create-setup-no-tab", CREATE_VARS)

-- The shell pane of the new tab that a create opens in a `Stub.scenario({})`, not yet at the prompt.
local SHELL = 2

-- A `Stub.scenario(opts or {})` whose branch picker picked x and whose `create` got `answer` (default UNTYPED), then the
-- `resolve` of the create.
local function created(answer: string?, opts: Stub.Scenario?): (Stub.Harness, any, { Stub.Pane })
	local plugin, cx, panes = Stub.scenario(opts or {})
	plugin:pick_branch(cx, "b:x", Stub.OFFLINE)
	plugin:answer_create(cx, answer or UNTYPED)
	return plugin, cx, panes
end

-- Runs the Carly `create` export for branch x in a `Stub.scenario(opts or {})`. Returns the harness, the cx and the replies.
-- The setup step is the same code for the Carly export and the branch picker; the reply shows its result.
local function carly_create(opts: Stub.Scenario?): (Stub.Harness, any, { any })
	local plugin, cx = Stub.scenario(opts or {})
	local call = Stub.call()
	plugin.exports.create("/r/app", "x", nil, cx, call)
	plugin:answer_create(cx, UNTYPED)
	return plugin, cx, call.replies
end

-- Checks that nothing was typed and no setup toast showed, after `ms` more (default 31 s).
local function quiet(plugin: Stub.Harness, cx: any, ms: number?)
	plugin:tick(ms or 31000)
	eq(#cx.typed, 0, "typed")
	eq(#Stub.setup_toasts(cx), 0, "setup toasts")
end

test("setup polls, types the line once the shell is at its prompt, and the Carly create then replies typed", function()
	local plugin, cx, replies = carly_create()
	plugin:tick(200)
	eq(#cx.typed + #replies, 0, "typed and replies after one poll without a prompt")
	Stub.pane(cx, SHELL).at_prompt = true
	plugin:tick(200)
	same(cx.typed, { { pane = SHELL, text = LINE .. "\r" } }, "typed at the prompt")
	same(replies[1].setup, { line = LINE, typed = true }, "setup")
	eq(#replies[1].warnings, 0, "warnings")
	plugin:tick(31000)
	eq(#cx.typed + #replies, 2, "typed once and replied once")
	eq(#Stub.setup_toasts(cx), 0, "setup toasts")
end)

test("with no prompt in 30 s, setup toasts the line and the Carly create replies with the warning", function()
	local plugin, cx, replies = carly_create()
	plugin:tick(29800)
	eq(#replies + #Stub.setup_toasts(cx), 0, "replies and setup toasts before 30 s")
	plugin:tick(200)
	same(
		Stub.setup_toasts(cx),
		{ { level = "error", title = "Setup not run: no shell prompt in 30 s", detail = LINE } },
		"setup toasts at 30 s"
	)
	same(
		{ replies[1].setup.typed, replies[1].warnings[1] } :: { any },
		{ false, setup_warning("create-setup-no-prompt") } :: { any },
		"reply"
	)
	plugin:tick(1000)
	eq(#replies + #Stub.setup_toasts(cx), 2, "one reply and one setup toast after 31 s")
	eq(#cx.typed, 0, "typed")
end)

test("one tick of 31 s runs each setup poll on time, so the setup toast shows at 30 s", function()
	local plugin, cx = created()
	local toast = cx.toast
	local toast_clocks: { number } = {}
	cx.toast = function(self: any, level: string, title: string, detail: string?)
		if string.sub(title, 1, #"Setup not run") == "Setup not run" then
			table.insert(toast_clocks, plugin.clock)
		end
		toast(self, level, title, detail)
	end
	plugin:tick(31000)
	same(toast_clocks, { 30000 }, "clocks of the setup toasts")
end)

test("a create whose setup is null types nothing and shows no setup toast", function()
	local plugin, cx = created(Stub.fixture("create-created", CREATE_VARS))
	Stub.pane(cx, SHELL).at_prompt = true
	quiet(plugin, cx)
end)

test("setup stops when the pane is gone, and the Carly create replies typed = false with no warning", function()
	local plugin, cx, replies = carly_create()
	local panes = cx.session:panes()
	local shell = Stub.pane(cx, SHELL)
	table.remove(panes, table.find(panes, shell))
	plugin:tick(200)
	same({ #replies, replies[1].setup.typed, #replies[1].warnings } :: { any }, { 1, false, 0 } :: { any }, "reply")
	shell.at_prompt = true
	table.insert(panes, shell)
	quiet(plugin, cx)
	eq(#replies, 1, "replies at the end")
end)

test("setup stops when its timer gets no cx", function()
	local plugin, cx = created()
	local polls = 0
	for i = #plugin.timers, 1, -1 do
		local timer = plugin.timers[i]
		if timer.at == 200 then
			polls += 1
			table.remove(plugin.timers, i)
			timer.fn(nil)
		end
	end
	eq(polls, 1, "pending polls")
	Stub.pane(cx, SHELL).at_prompt = true
	quiet(plugin, cx)
end)

runner.cases({
	{
		name = "a create into a tab that was open before toasts the line, types nothing and replies with the warning",
		opts = { extra = { { pane = 2, tab = 2, cwd = PATH, at_prompt = true } } },
		warning = setup_warning("create-setup-open-before"),
		title = "the tab was open before",
	},
	{
		name = "a create that opens no tab toasts the line, types nothing and replies with the no-tab warning",
		opts = { fail = { new_tab = true } },
		warning = "setup not run: no tab opened",
		title = "no tab opened",
	},
}, function(case)
	local plugin, cx, replies = carly_create(case.opts)
	same(
		{ #replies, replies[1].setup.typed, replies[1].warnings[1] } :: { any },
		{ 1, false, case.warning } :: { any },
		"reply"
	)
	same(
		Stub.setup_toasts(cx),
		{ { level = "error", title = "Setup not run: " .. case.title, detail = LINE } },
		"setup toasts"
	)
	plugin:tick(31000)
	eq(#cx.typed, 0, "typed")
end)

test("a Carly create whose tab fails to open types nothing", function()
	local plugin, cx = Stub.scenario({})
	cx.layout.new_tab = function(_self: any, _opts: any): number?
		error("no tab", 0)
	end
	local call = Stub.call()
	plugin.exports.create("/r/app", "x", nil, cx, call)
	plugin:answer_create(cx, UNTYPED)
	local replied = call.replies[1]
	eq(replied ~= nil and replied.warnings[1], "tab not opened: no tab", "warning")
	quiet(plugin, cx)
end)

-- The success toast of a create whose answer is the reused worktree at `path`.
local function create_toast(path: string): any
	local _, cx = created(
		`\{"branch":"x","carried":[],"owner":"tern","path":"{path}","repo":"/r/app","setup":null,"status":"reused","warnings":[]}`
	)
	for _, t in cx.toasts do
		if t.level == "success" then
			return t
		end
	end
	error("no create toast")
end

test("a create toast starts its title with a capital and keeps a short path whole", function()
	same(create_toast(PATH), { level = "success", title = "Reused\194\160worktree", detail = PATH }, "toast")
end)

test("a create toast cuts a long detail at its start and keeps its end", function()
	local detail = create_toast("/wt/worktrees/app/" .. string.rep("very-long-folder-", 4) .. "end").detail
	eq(utf8.len(detail), 50, "detail length")
	eq(string.sub(detail, 1, #"…"), "…", "detail start")
	eq(string.sub(detail, -#"folder-end"), "folder-end", "detail end")
end)

runner.finish()
