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

local NO_PROMPT = setup_warning("create-setup-no-prompt")
local OPEN_BEFORE = setup_warning("create-setup-open-before")
local NO_TAB = "setup not run: no tab opened"

-- The `create` answer for branch x. Its setup line is LINE, from the fixture, and is not typed.
local UNTYPED = Stub.fixture("create-setup-no-tab", CREATE_VARS)

-- The shell pane of the new tab that a create opens in a `Stub.window()`, not yet at the prompt.
local SHELL = 2

-- The window options of a tab that was open before, and of a create that opens no tab.
local OPEN_TAB = { extra = { { pane = 2, tab = 2, cwd = PATH, at_prompt = true } } }
local NO_NEW_TAB = { fail = { new_tab = true } }

-- A `Stub.window(opts)` whose branch picker picked x and whose `create` got `answer` (default UNTYPED), then the
-- `resolve` of the create.
local function created(answer: string?, opts: Stub.WindowOptions?): (Stub.Harness, any, { Stub.Pane })
	local plugin, cx, panes = Stub.window(opts)
	plugin:pick_branch(cx, "b:x", Stub.OFFLINE)
	plugin:answer_create(cx, answer or UNTYPED)
	return plugin, cx, panes
end

-- Checks that nothing was typed and no setup toast showed, after `ms` more (default 31 s).
local function quiet(plugin: Stub.Harness, cx: any, ms: number?)
	plugin:tick(ms or 31000)
	eq(#cx.typed, 0, "typed")
	eq(#Stub.setup_toasts(cx), 0, "setup toasts")
end

test("type_setup polls, then types the line once the shell is at its prompt", function()
	local plugin, cx = created()
	eq(#cx.typed, 0, "typed before the prompt")
	plugin:tick(200)
	eq(#cx.typed, 0, "typed after one poll without a prompt")
	Stub.pane(cx, SHELL).at_prompt = true
	plugin:tick(200)
	same(cx.typed, { { pane = SHELL, text = LINE .. "\r" } }, "typed at the prompt")
	plugin:tick(30000)
	eq(#cx.typed, 1, "typed once")
	eq(#Stub.setup_toasts(cx), 0, "setup toasts")
end)

test("type_setup toasts the line when no prompt shows in 30 s", function()
	local plugin, cx = created()
	plugin:tick(29800)
	eq(#Stub.setup_toasts(cx), 0, "setup toasts before 30 s")
	plugin:tick(200)
	same(
		Stub.setup_toasts(cx),
		{ { level = "error", title = "Setup not run: no shell prompt in 30 s", detail = LINE } },
		"setup toasts at 30 s"
	)
	plugin:tick(1000)
	eq(#Stub.setup_toasts(cx), 1, "setup toasts after 31 s")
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

test("type_setup stops when the pane is gone", function()
	local plugin, cx, panes = created()
	local shell = Stub.pane(cx, SHELL)
	table.remove(panes, table.find(panes, shell))
	plugin:tick(200)
	shell.at_prompt = true
	table.insert(panes, shell)
	quiet(plugin, cx)
end)

test("type_setup stops when its timer gets no cx", function()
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
		name = "a tab that was open before gets the open-before toast and no typing",
		opts = OPEN_TAB,
		title = "the tab was open before",
	},
	{
		name = "a create that opens no tab gets the no-tab toast and no typing",
		opts = NO_NEW_TAB,
		title = "no tab opened",
	},
}, function(case)
	return case.name
end, function(case)
	local plugin, cx = created(nil, case.opts)
	same(
		Stub.setup_toasts(cx),
		{ { level = "error", title = "Setup not run: " .. case.title, detail = LINE } },
		"setup toasts"
	)
	plugin:tick(31000)
	eq(#cx.typed, 0, "typed")
end)

-- Runs the Carly `create` export for branch x in a `Stub.window(opts)`. Returns the harness, the cx and the replies.
local function carly_create(opts: Stub.WindowOptions?): (Stub.Harness, any, { any })
	local plugin, cx = Stub.window(opts)
	local call = Stub.call()
	plugin.exports.create("/r/app", "x", nil, cx, call)
	plugin:answer_create(cx, UNTYPED)
	return plugin, cx, call.replies
end

test("a Carly create whose tab fails to open types nothing", function()
	local plugin, cx = Stub.window()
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

test("a Carly create replies typed = true after the tick that types the line", function()
	local plugin, cx, replies = carly_create()
	plugin:tick(200)
	eq(#replies, 0, "replies before the prompt")
	Stub.pane(cx, SHELL).at_prompt = true
	plugin:tick(200)
	eq(#cx.typed, 1, "typed")
	eq(#replies, 1, "replies after the prompt")
	same(replies[1].setup, { line = LINE, typed = true }, "setup")
	eq(#replies[1].warnings, 0, "warnings")
	plugin:tick(31000)
	eq(#replies, 1, "replies at the end")
end)

test("a Carly create replies typed = false with the warning when no prompt shows in 30 s", function()
	local plugin, cx, replies = carly_create()
	plugin:tick(29800)
	eq(#replies, 0, "replies before 30 s")
	plugin:tick(200)
	eq(#replies, 1, "replies at 30 s")
	eq(replies[1].setup.typed, false, "setup typed")
	eq(replies[1].warnings[1], NO_PROMPT, "warning")
	eq(#cx.typed, 0, "typed")
end)

test("a Carly create replies typed = false with no warning when the pane is gone", function()
	local plugin, cx, replies = carly_create()
	local panes = cx.session:panes()
	table.remove(panes, table.find(panes, Stub.pane(cx, SHELL)))
	plugin:tick(200)
	eq(#replies, 1, "replies")
	eq(replies[1].setup.typed, false, "setup typed")
	eq(#replies[1].warnings, 0, "warnings")
	plugin:tick(31000)
	eq(#replies, 1, "replies at the end")
end)

runner.cases({
	{
		name = "a Carly create into a tab that was open before replies at once with the warning",
		opts = OPEN_TAB,
		warning = OPEN_BEFORE,
	},
	{
		name = "a Carly create that opens no tab replies at once with the no-tab warning",
		opts = NO_NEW_TAB,
		warning = NO_TAB,
	},
}, function(case)
	return case.name
end, function(case)
	local plugin, cx, replies = carly_create(case.opts)
	eq(#replies, 1, "replies")
	eq(replies[1].setup.typed, false, "setup typed")
	eq(replies[1].warnings[1], case.warning, "warning")
	plugin:tick(31000)
	eq(#cx.typed, 0, "typed")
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
