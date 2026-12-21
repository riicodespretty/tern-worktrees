--!strict
-- Runs of `tern-wt` and their JSON answers: each through one long-lived `tern-wt serve` child, else as one process.

local Types = require("./types")
local Ui = require("./ui")

type CliCb<T> = Types.CliCb<T>

local CLI = tern.plugin.dir .. "/bin/tern-wt"
local TIMEOUT_MS = 120000
local CLI_OPTIONS = { timeout_ms = TIMEOUT_MS }

-- Calls `cb` with the answer of a run that ended with `status`: the decoded `stdout`, else the `error` of its envelope
-- or a new table, with a string `code` and a string `message` written in when they are missing.
local function finish<T>(cb: CliCb<T>, stdout: string, status: number, stderr: string, cx: WindowCx)
	local ok, decoded = pcall(tern.json.decode, stdout)
	local answer = if ok and type(decoded) == "table" then decoded else nil
	if answer ~= nil and status == 0 then
		cb(answer :: any, nil, cx)
		return
	end
	local err: Types.CliError = if answer ~= nil and type(answer.error) == "table" then answer.error else {} :: any
	if type(err.code) ~= "string" then
		err.code = "cli_failed"
	end
	if type(err.message) ~= "string" then
		err.message = if stderr ~= "" then stderr else "tern-wt failed"
	end
	cb(nil :: any, err, cx)
end

-- Runs `tern-wt` with `args` as one process, with `stdin`, when set, on its standard input. The Carly exports use it:
-- `tern.process.spawn` raises in Carly's VM.
local function cli_once<T>(args: { string }, cb: CliCb<T>, stdin: string?)
	local options: ProcessOptions = if stdin == nil then CLI_OPTIONS else { timeout_ms = TIMEOUT_MS, stdin = stdin }
	tern.process.run({ CLI, table.unpack(args) }, options, function(r: ProcessResult, cx: WindowCx?)
		if cx ~= nil then
			finish(cb, r.stdout, r.status, r.stderr, cx)
		end
	end)
end

-- A call sent to the `serve` child of generation `child`, and the timer of its time limit.
type Waiting = { args: { string }, cb: CliCb<any>, stdin: string?, child: number, timer: TimerHandle }

local server: Child? = nil
local generation = 0
local lastId = 0
local waiting: { [number]: Waiting } = {}

-- Removes the waiting call `id`, when there is one, with its timer, and returns it.
local function take(id: any): Waiting?
	local call = waiting[id]
	if call ~= nil then
		waiting[id] = nil
		call.timer:cancel()
	end
	return call
end

-- An answer line of `serve`: `{ id, code, stdout, stderr }`. A line that is not one, or has no waiting call, is dropped.
local function on_line(line: string, cx: WindowCx?)
	local ok, reply = pcall(tern.json.decode, line)
	local call = if ok and type(reply) == "table" then take(reply.id) else nil
	if call ~= nil and cx ~= nil then
		finish(call.cb, reply.stdout or "", reply.code or 1, reply.stderr or "", cx)
	end
end

-- The child of generation `child` ended: the next call starts a new child, and each call that waits for this one runs
-- once as one process.
local function on_exit(child: number)
	if generation == child then
		server = nil
	end
	for id, call in waiting do
		if call.child == child then
			take(id)
			cli_once(call.args, call.cb, call.stdin)
		end
	end
end

-- Closes the standard input of the current `serve` child, when there is one, so that the next call starts a new child:
-- the old one answers its waiting calls and then ends, at the latest 5 s after TIMEOUT_MS, when each of those calls has
-- failed here, and it ends the runs that still have no answer. The child can have ended before its `exit` callback came,
-- so a failed close is ignored.
local function retire()
	local child = server
	server = nil
	if child ~= nil then
		pcall(child.close_stdin, child)
	end
end

-- Runs `tern-wt` with `args`, and with `stdin`, when set, on its standard input. It sends the run to the `serve`
-- child, which it starts on first use. When the child cannot start or take the request, the run goes as one process.
-- A run with no answer after TIMEOUT_MS fails as a killed process does, and retires its child when that child is the
-- current one: a stuck run holds one of the 8 process slots of `serve`, so new calls go to a new child.
local function cli<T>(args: { string }, cb: CliCb<T>, stdin: string?)
	lastId += 1
	local id = lastId
	local sent = pcall(function()
		if server == nil then
			generation += 1
			local child = generation
			server = tern.process.spawn({ CLI, "serve" }, {
				split = "lines",
				stdout = on_line,
				exit = function()
					on_exit(child)
				end,
			})
		end
		(server :: Child):write(tern.json.encode({ id = id, argv = args, input = stdin }) .. "\n")
		waiting[id] = {
			args = args,
			cb = cb :: CliCb<any>,
			stdin = stdin,
			child = generation,
			timer = tern.timer(TIMEOUT_MS, function(cx: WindowCx?)
				local call = take(id)
				if call == nil then
					return
				end
				if call.child == generation then
					retire()
				end
				if cx ~= nil then
					finish(cb, "", -1, "", cx)
				end
			end),
		}
	end)
	if not sent then
		server = nil
		cli_once(args, cb, stdin)
	end
end

-- Lets the `serve` child end before a reload: closing its standard input makes it finish the requests it holds, such
-- as a `remove` past its trash move, and exit, at the latest 5 s after TIMEOUT_MS. No waiting call answers after this.
local function stop()
	for id in waiting do
		take(id)
	end
	retire()
end

-- Whether a run that started at `startedAt` can still answer: it started at most the timeout of `cli` before.
local function in_flight(startedAt: number?): boolean
	return startedAt ~= nil and tern.now() - startedAt <= TIMEOUT_MS
end

local function cli_or_else<T>(
	args: { string },
	on_error: (cx: WindowCx, err: Types.CliError) -> (),
	cb: (res: T, cx: WindowCx) -> (),
	stdin: string?
)
	cli(args, function(res: T, err: Types.CliError?, cx: WindowCx)
		if err ~= nil then
			on_error(cx, err)
			return
		end
		cb(res, cx)
	end, stdin)
end

local function cli_or_toast<T>(args: { string }, cb: (res: T, cx: WindowCx) -> ())
	cli_or_else(args, Ui.toast_error, cb)
end

return {
	cli = cli,
	cli_once = cli_once,
	cli_or_else = cli_or_else,
	cli_or_toast = cli_or_toast,
	in_flight = in_flight,
	stop = stop,
}
