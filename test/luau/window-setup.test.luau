--!strict

local Stub = require("./stub")
local runner = require("./runner")
local test, eq = runner.test, runner.eq

local SETUP_ARGV = Stub.argv("setup", {})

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

runner.finish()
