--!strict

local Stub = require("./stub")
local runner = require("./runner")
local test, eq = runner.test, runner.eq

local SETUP_ARGV = Stub.argv("setup", {})
local HOME_PANE = { { pane = 1, tab = 1, cwd = "/home/u" } }
local VARS = {
	binLink = "/home/u/.local/bin/tern-wt",
	binTarget = "/p/bin/tern-wt",
	oldLink = "/home/u/.omp/agent/skills/tern-worktrees",
	oldTarget = "/old/skills/tern-worktrees",
	skillLink = "/home/u/.agents/skills/tern-worktrees",
	skillTarget = "/p/skills/tern-worktrees",
}

-- The `setup` answer `name` (default `setup`) with the action `bin` for the CLI link and `skill` for the skill link.
local function setup_answer(bin: string, skill: string, name: string?): string
	return Stub.answer(name or "setup", VARS, function(answer: any)
		answer.links[1].action = bin
		answer.links[2].action = skill
	end)
end

local function toast_lines(cx: any): string
	return Stub.toast_lines(cx, "")
end

-- Loads the window half, checks that the load itself starts no `setup`, that its timer then runs `setup` one time, and
-- that a window start runs no second one, and answers it with `stdout`, `status` and `stderr`. Gives the toasts that the
-- answer added, as `level title` lines.
local function toasts_after_setup(stdout: string, status: number, stderr: string?): string
	local plugin, cx = Stub.scenario({ panes = HOME_PANE })
	eq(plugin:pending_line("setup"), "", "setup calls during the load")
	plugin:tick(0)
	eq(plugin:pending_line("setup"), SETUP_ARGV, "setup calls after the timer")
	plugin.handlers.window_start(cx)
	eq(plugin:pending_line("setup"), SETUP_ARGV, "setup calls after window_start")
	table.clear(cx.toasts)
	plugin:answer("setup", stdout, status, cx, stderr)
	return toast_lines(cx)
end

local LINKED = "info Linked tern-wt and the tern-worktrees skill"

runner.cases({
	{ what = "both links created", bin = "created", skill = "created", toasts = LINKED },
	{ what = "one link replaced", bin = "kept", skill = "replaced", toasts = LINKED },
	{ what = "one link created", bin = "created", skill = "kept", toasts = LINKED },
	{ what = "both links kept", bin = "kept", skill = "kept", toasts = "" },
}, function(case)
	return `loading the window half runs setup, and an answer with {case.what} toasts "{case.toasts}"`
end, function(case)
	eq(toasts_after_setup(setup_answer(case.bin, case.skill), 0), case.toasts, "toasts")
end)

test("a failed setup at load toasts Setup failed with its message", function()
	local message = "/home/u/.local/bin/tern-wt exists and is not a symbolic link"
	local failed = `\{"error":\{"code":"path_conflict","message":"{message}"}}`
	eq(toasts_after_setup(failed, 1), "error Setup failed: " .. message, "toasts")
end)

local FAILED = "error Setup failed: "
runner.cases({
	{ stdout = "{}", stderr = "", status = 1, toasts = FAILED .. "tern-wt failed" },
	{ stdout = "{}", stderr = "boom\n", status = 1, toasts = FAILED .. "boom\n" },
	{ stdout = "", stderr = "", status = -1, toasts = FAILED .. "tern-wt failed" },
	{ stdout = "Error: x", stderr = "boom\n", status = 1, toasts = FAILED .. "boom\n" },
	{ stdout = "Error: x", stderr = "", status = 1, toasts = FAILED .. "tern-wt failed" },
	{ stdout = '{"error":{"code":"git_failed","message":""}}', stderr = "\n", status = 1, toasts = FAILED },
}, function(case)
	local shown_stderr = (string.gsub(case.stderr, "\n", "\\n"))
	local shown_toasts = (string.gsub(case.toasts, "\n", "\\n"))
	return `a failed setup with stdout {case.stdout}, stderr "{shown_stderr}" and status {case.status} toasts "{shown_toasts}"`
end, function(case)
	eq(toasts_after_setup(case.stdout, case.status, case.stderr), case.toasts, "toasts")
end)

-- Loads the window half over `kv`, runs its setup timer and answers `setup` with the skill link of earlier versions,
-- with both links kept. Gives the harness and the cx.
local function load_with_old_link(kv: { [string]: any }): (Stub.Harness, any)
	local plugin, cx = Stub.scenario({ panes = HOME_PANE, kv = kv })
	plugin:tick(0)
	plugin:answer("setup", setup_answer("kept", "kept", "setup-old-skill-link"), 0, cx)
	return plugin, cx
end

local OLD_LINK_TOAST = "info Old skill link at ~/.omp/agent/skills/tern-worktrees"

-- `load_with_old_link`, then the pick `id` in its picker and the answer `setup` to it, when set.
local function picked(id: string?, setup: string?, status: number?): (Stub.Harness, any, { [string]: any })
	local kv = {}
	local plugin, cx = load_with_old_link(kv)
	Stub.pick(cx, id, 1)
	if setup ~= nil then
		plugin:answer("setup", setup, status or 0, cx)
	end
	return plugin, cx, kv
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
	Stub.pick(cx, "remove", 1)
	eq(plugin:pending_line("setup"), Stub.argv("setup-remove-old-skill-link", {}), "setup calls after Remove")
	plugin:answer("setup", setup_answer("kept", "kept", "setup-old-skill-link-removed"), 0, cx)
	eq(toast_lines(cx), OLD_LINK_TOAST .. "; info Removed the old skill link", "toasts")
	eq(#cx.asked, 1, "pickers")
	eq(kv.keptOldSkillLink, nil, "kept answer")
end)

runner.cases({
	{
		name = "Remove toasts that the link is already gone when setup found none",
		setup = setup_answer("kept", "kept"),
		toast = "info Old skill link already gone",
	},
	{
		name = "a failed Remove toasts the error of setup",
		setup = '{"error":{"code":"path_conflict","message":"/home/u/.omp cannot be used"}}',
		status = 1,
		toast = "error /home/u/.omp cannot be used",
	},
}, function(case)
	return case.name
end, function(case)
	local _, cx = picked("remove", case.setup, case.status)
	eq(toast_lines(cx), OLD_LINK_TOAST .. "; " .. case.toast, "toasts")
end)

test("Keep stores the answer, and a later load shows neither the toast nor the picker", function()
	local plugin, _, kv = picked("keep")
	eq(plugin:pending_line("setup"), "", "setup calls after Keep")
	eq(kv.keptOldSkillLink, VARS.oldLink, "kept answer")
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
	Stub.pick(cx, "keep", 1)
	eq(toast_lines(cx), OLD_LINK_TOAST .. "; error Could not store the Keep answer", "toasts")
	eq(Stub.last(cx).detail, "disk full", "detail")
end)

test("a cancelled choice stores nothing, so the next load asks again", function()
	local _, _, kv = picked(nil)
	eq(kv.keptOldSkillLink, nil, "kept answer")
	local _, again = load_with_old_link(kv)
	eq(toast_lines(again), OLD_LINK_TOAST, "toasts of the next load")
	eq(#again.asked, 1, "pickers of the next load")
end)

runner.cases({
	{ stdout = '{"error":{"code":"git_failed"}}', raised = "call:fail git_failed: tern-wt failed" },
	{ stdout = '{"error":"boom"}', raised = "call:fail cli_failed: tern-wt failed" },
	{ stdout = '{"error":{"message":"boom"}}', raised = "call:fail cli_failed: boom" },
}, function(case)
	return `a failed list with stdout {case.stdout} raises "{case.raised}"`
end, function(case)
	local plugin, cx = Stub.scenario({ panes = HOME_PANE })
	plugin.exports.list(cx, Stub.call())
	local ok, err = pcall(plugin.answer :: any, plugin, "list", case.stdout, 1, cx)
	eq(ok, false, "list answer raised")
	eq(tostring(err), case.raised, "raised")
end)

runner.finish()
