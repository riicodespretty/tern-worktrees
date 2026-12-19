--!strict
-- Runs of `tern-wt` and their JSON answers.

local Types = require("./types")
local Ui = require("./ui")

local toast_error = Ui.toast_error

type CliCb<T> = Types.CliCb<T>
type CliError = Types.CliError

local CLI = tern.plugin.dir .. "/bin/tern-wt"
local CLI_OPTIONS = { timeout_ms = 120000 }

-- Returns the `error` of the envelope of a failed run, or a new table when there is no `error`. It writes a string
-- `code` and a string `message` into the result when they are missing.
local function cli_error(decodedError: any, stderr: string): CliError
	local err: CliError = if type(decodedError) == "table" then decodedError else {} :: any
	if type(err.code) ~= "string" then
		err.code = "cli_failed"
	end
	if type(err.message) ~= "string" then
		err.message = if stderr ~= "" then stderr else "tern-wt failed"
	end
	return err
end

-- Runs `tern-wt` with `args`, and with `stdin`, when set, on its standard input.
local function cli<T>(args: { string }, cb: CliCb<T>, stdin: string?)
	local options: ProcessOptions = if stdin == nil
		then CLI_OPTIONS
		else { timeout_ms = CLI_OPTIONS.timeout_ms, stdin = stdin }
	tern.process.run({ CLI, table.unpack(args) }, options, function(r: ProcessResult, cx: WindowCx?)
		if cx == nil then
			return
		end
		local ok, decoded = pcall(tern.json.decode, r.stdout)
		if not ok or type(decoded) ~= "table" then
			cb(nil :: any, cli_error(nil, r.stderr), cx)
		elseif r.status ~= 0 then
			cb(nil :: any, cli_error(decoded.error, r.stderr), cx)
		else
			cb(decoded :: any, nil, cx)
		end
	end)
end

-- Whether a run that started at `startedAt` can still answer: it started at most the timeout of `cli` before.
local function in_flight(startedAt: number?): boolean
	return startedAt ~= nil and tern.now() - startedAt <= CLI_OPTIONS.timeout_ms
end

local function cli_or_else<T>(
	args: { string },
	on_error: (cx: WindowCx, err: CliError) -> (),
	cb: (res: T, cx: WindowCx) -> (),
	stdin: string?
)
	cli(args, function(res: T, err: CliError?, cx: WindowCx)
		if err ~= nil then
			on_error(cx, err)
			return
		end
		cb(res, cx)
	end, stdin)
end

local function cli_or_toast<T>(args: { string }, cb: (res: T, cx: WindowCx) -> ())
	cli_or_else(args, toast_error, cb)
end

return {
	cli = cli,
	cli_or_else = cli_or_else,
	cli_or_toast = cli_or_toast,
	in_flight = in_flight,
}
