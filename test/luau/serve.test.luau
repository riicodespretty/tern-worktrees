--!strict
-- The `tern-wt serve` client of lib/cli.luau: one child for each window, answers matched by id, the one-process path.

local serde = require("@lune/serde")
local Stub = require("./stub")
local runner = require("./runner")
local test, eq, same = runner.test, runner.eq, runner.same

local CLI = "/plugin/bin/tern-wt"

-- Loads lib/cli.luau over a fake cx, with each call as one process when `once`. Returns the harness, the module and
-- the cx.
local function client(once: boolean?): (Stub.Harness, any, any)
	local cx = Stub.cx({ { pane = 1, tab = 1, cwd = "/r/app" } }, 1)
	local plugin = Stub.load({ file = "lib/cli.luau", cx = cx })
	plugin.spawnRaises = once == true
	return plugin, plugin.module, cx
end

-- Calls `cli(args, …, stdin)` and returns the list of its answers, each `{ res, err }`.
local function call(cli: any, args: { string }, stdin: string?): { { any } }
	local answers: { { any } } = {}
	cli.cli(args, function(res: any, err: any)
		table.insert(answers, { res, err })
	end, stdin)
	return answers
end

-- Whether `run` is a one-process run of `tern.process.run`: only those carry `timeout_ms`.
local function one_process(run: Stub.Run): boolean
	return run.opts ~= nil and run.opts.timeout_ms == 120000
end

runner.cases(
	{
		{ stdout = '{"a":1}', res = { a = 1 } },
		{
			stdout = '{"error":{"code":"bad_args","message":"m"}}',
			status = 1,
			stderr = "m",
			code = "bad_args",
			message = "m",
		},
		{ stdout = '{"error":{"code":"x"}}', status = 1, stderr = "boom", code = "x", message = "boom" },
		{ stdout = '{"error":5}', status = 2, code = "cli_failed", message = "tern-wt failed" },
		{ stdout = "{}", status = 1, code = "cli_failed", message = "tern-wt failed" },
		{ stdout = "not json", stderr = "oops", code = "cli_failed", message = "oops" },
		{ stdout = '"text"', code = "cli_failed", message = "tern-wt failed" },
	} :: { any },
	function(row)
		for _, once in { false, true } do
			local plugin, cli, cx = client(once)
			local answers = call(cli, { "list" })
			eq(one_process(plugin.runs[1]), once, "path")
			plugin:answer("list", row.stdout, row.status or 0, cx, row.stderr)
			local err = if row.code ~= nil then { code = row.code, message = row.message } else nil
			same(answers, { { row.res, err } }, if once then "one process" else "serve")
		end
	end,
	function(row)
		return `serve and one process give {row.stdout} with status {row.status or 0} the same answer`
	end
)

test("the first call starts one serve child, and answers out of order reach their own call", function()
	local plugin, cli, cx = client()
	eq(#plugin.children, 0, "children before a call")
	local first = call(cli, { "list" })
	local second = call(cli, { "config" })
	eq(#plugin.children, 1, "children")
	same(plugin.children[1].argv, { CLI, "serve" }, "child argv")
	same(serde.decode("json", plugin.children[1].lines[2]), { id = 2, argv = { "config" } }, "second request")
	plugin:answer("config", '{"teardown":"worktree"}', 0, cx)
	plugin:answer("list", '{"worktrees":[]}', 0, cx)
	same(first, { { { worktrees = {} } } }, "list answer")
	same(second, { { { teardown = "worktree" } } }, "config answer")
end)

test("a line that is not an answer, or answers no waiting call, is dropped", function()
	local plugin, cli, cx = client()
	local answers = call(cli, { "list" })
	local child = plugin.children[1]
	for _, line in { "", "{", "[1]", '{"id":"1"}', '{"id":99,"code":0,"stdout":"{}","stderr":""}' } do
		child:say(line, cx)
	end
	eq(#answers, 0, "answers after the other lines")
	plugin:answer("list", "{}", 0, cx)
	eq(#answers, 1, "answers after the answer line")
end)

test("the standard input of a call goes in its request, and to the one process", function()
	for _, once in { false, true } do
		local plugin, cli = client(once)
		call(cli, { "issue-ref", "--stdin" }, "#42")
		eq(plugin.runs[1].opts.stdin, "#42", if once then "one process" else "serve")
	end
end)

test(
	"calls that wait when the child exits run once each as one process, and the next call starts a new child",
	function()
		local plugin, cli, cx = client()
		local first = call(cli, { "list" })
		local second = call(cli, { "config" })
		local child = plugin.children[1]
		local lost = plugin:take("list")
		plugin:take("config")
		child:exit(cx)
		eq(#plugin.runs, 2, "one-process runs")
		eq(one_process(plugin.runs[1]) and one_process(plugin.runs[2]), true, "path of the runs")
		lost[1]:respond("{}", 0, cx)
		plugin:answer("list", '{"a":1}', 0, cx)
		plugin:answer("config", '{"b":2}', 0, cx)
		same(first, { { { a = 1 } } }, "list answer")
		same(second, { { { b = 2 } } }, "config answer")
		plugin:tick(120000)
		eq(#first + #second, 2, "answers after the time limit")
		call(cli, { "list" })
		eq(#plugin.children, 2, "children after the next call")
	end
)

test("a call made after the child ended and before its exit runs once as one process", function()
	local plugin, cli, cx = client()
	call(cli, { "list" })
	local child = plugin.children[1]
	child.ended = true
	local late = call(cli, { "config" })
	eq(one_process(plugin:take("config")[1]), true, "path of the late call")
	child:exit(cx)
	call(cli, { "list" })
	eq(#plugin.children, 2, "children")
	eq(plugin:pending_line("config"), "", "config runs")
	eq(#late, 0, "answers of the late call before its run answers")
end)

test("a call with no answer after 120 s fails as a killed process, and its late answer is dropped", function()
	local plugin, cli, cx = client()
	local answers = call(cli, { "list" })
	local run = plugin:take("list")[1]
	plugin:tick(119999)
	eq(#answers, 0, "answers before the limit")
	plugin:tick(1)
	local timedOut: { any } = { nil, { code = "cli_failed", message = "tern-wt failed" } }
	same(answers, { timedOut }, "answer at the limit")
	run:respond("{}", 0, cx)
	eq(#answers, 1, "answers after the late answer")
end)

test("a call with no answer after 120 s retires its child, so the next call starts a new one", function()
	local plugin, cli = client()
	call(cli, { "list" })
	plugin:tick(1000)
	call(cli, { "config" })
	plugin:tick(119000)
	eq(plugin.children[1].closed, true, "stdin of the timed-out child")
	call(cli, { "repos" })
	eq(#plugin.children, 2, "children after the next call")
	same(serde.decode("json", plugin.children[2].lines[1]).argv, { "repos" }, "request of the new child")
	plugin:tick(1000)
	eq(plugin.children[2].closed, false, "stdin of the new child after an old call timed out")
end)

test("a retired child still answers its waiting calls, and its exit runs none of them again", function()
	local plugin, cli, cx = client()
	local first = call(cli, { "list" })
	plugin:tick(1000)
	local second = call(cli, { "config" })
	plugin:tick(119000)
	eq(plugin:pending_line("config"), "config", "runs of the waiting call after the retire")
	plugin:answer("config", '{"b":2}', 0, cx)
	same(second, { { { b = 2 } } }, "late answer of the retired child")
	plugin:take("list")
	plugin.children[1]:exit(cx)
	eq(#plugin.runs, 0, "one-process runs after the exit")
	plugin:tick(120000)
	eq(#first + #second, 2, "answers")
end)

test("a call that times out after its child ended and before its exit still fails", function()
	local plugin, cli = client()
	local answers = call(cli, { "list" })
	plugin.children[1].ended = true
	plugin:tick(120000)
	local timedOut: { any } = { nil, { code = "cli_failed", message = "tern-wt failed" } }
	same(answers, { timedOut }, "answer at the limit")
end)

test("unload closes the standard input of the serve child, so it finishes its requests and ends", function()
	local plugin, cx = Stub.scenario({})
	plugin:press(cx)
	plugin.handlers.unload(cx)
	eq(plugin.children[1].closed, true, "stdin")
end)

test("no waiting call answers after stop, by its answer, the exit of the child or its time limit", function()
	local plugin, cli, cx = client()
	local answers = call(cli, { "list" })
	local run = plugin:take("list")[1]
	cli.stop()
	eq(plugin.children[1].closed, true, "stdin")
	run:respond("{}", 0, cx)
	plugin.children[1]:exit(cx)
	plugin:tick(120000)
	eq(#answers, 0, "answers")
	eq(#plugin.runs, 0, "one-process runs")
end)

test("the Carly exports run tern-wt as one process while a serve child runs", function()
	local plugin, cx = Stub.scenario({})
	plugin:press(cx)
	local lines = #plugin.children[1].lines
	plugin.exports.list(cx, Stub.call())
	local run = plugin:take("list")[1]
	eq(one_process(run), true, "path of list")
	eq(#plugin.children[1].lines, lines, "request lines")
end)

runner.finish()
