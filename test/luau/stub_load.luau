--!strict
-- The fake `tern` of the Luau tests, and the loader that runs a plugin file and the modules it requires.

local fs = require("@lune/fs")
local luau = require("@lune/luau")
local serde = require("@lune/serde")

local StubCx = require("./stub_cx")

local PLUGIN_DIR = "/plugin"
local DATA_DIR = "/plugin-data"

export type Run = {
	argv: { string },
	-- The options of `tern.process.run`, such as `stdin`.
	opts: any,
	cb: (result: any, cx: any) -> (),
	-- Calls `cb` with `stdout`, `stderr` (default empty) and `status` (default 0), and passes `cx` as given, also when
	-- it is nil.
	respond: (self: Run, stdout: string, status: number?, cx: any?, stderr: string?) -> (),
}
export type Timer = { at: number, fn: (cx: any) -> (), cancelled: boolean }
-- A fake `tern.process.spawn` child of `tern-wt serve`. Each request line that `write` gets becomes a Run, whose
-- `respond` writes the answer line. `say` writes a line of its own. `exit` ends it. `closed` tells whether
-- `close_stdin` ran. `write` raises once stdin is closed or the child ended, as in Tern; `close_stdin` raises once the
-- child ended, which the Tern types do not rule out.
export type Child = {
	argv: { string },
	lines: { string },
	ended: boolean,
	closed: boolean,
	write: (self: Child, data: string) -> (),
	close_stdin: (self: Child) -> (),
	say: (self: Child, line: string, cx: any?) -> (),
	exit: (self: Child, cx: any?) -> (),
}
export type Options = {
	file: string?,
	env: { [string]: string }?,
	files: { [string]: string }?,
	kv: { [string]: any }?,
	cx: any?,
}
export type Harness = {
	commands: { [string]: any },
	overrides: { [string]: (cx: any) -> any },
	handlers: { [string]: (...any) -> () },
	exports: { [string]: (...any) -> ...any },
	runs: { Run },
	-- The `serve` children, in the order they started. With `spawnRaises`, `tern.process.spawn` and `child:write` raise,
	-- as in Carly's VM, so each CLI call runs as one process.
	children: { Child },
	spawnRaises: boolean,
	-- What the loaded file returned.
	module: any,
	kv: { [string]: any },
	clock: number,
	timers: { Timer },
	-- The `tern.chrome.status` formatter, the widgets that `tern.chrome.widget` registered by id, and how many times
	-- `tern.chrome.refresh` ran.
	formatter: ((pane: any) -> any)?,
	widgets: { [string]: any },
	refreshes: number,
	answer: (self: Harness, verb: string, stdout: string, status: number?, cx: any?, stderr: string?) -> (),
	take: (self: Harness, verb: string) -> { Run },
	press: (self: Harness, cx: any, resolved: string?) -> (),
	open_branch_picker: (self: Harness, cx: any, branches: string, resolved: string?) -> any,
	pick_branch: (self: Harness, cx: any, id: string, branches: string, resolved: string?) -> (),
	answer_create: (self: Harness, cx: any, answer: string, resolved: string?) -> (),
	tick: (self: Harness, ms: number) -> (),
	pending: (self: Harness, verb: string) -> { string },
	pending_line: (self: Harness, verb: string) -> string,
	status: (self: Harness, cwd: string?) -> any,
	view: (self: Harness, id: string, cwd: string?) -> any,
}

local StubLoad = {}

-- Returns the item that has `id` from the pick `request`. Raises an error when no item has that id.
function StubLoad.item(request: any, id: string): any
	for _, it in request.opts.items do
		if it.id == id then
			return it
		end
	end
	error("no item " .. id, 0)
end

local function respond(self: Run, stdout: string, status: number?, cx: any?, stderr: string?)
	self.cb({ stdout = stdout, stderr = stderr or "", status = status or 0 }, cx)
end

-- The file that `require(path)` in `file` loads: `path` starts with `./` or `../` and names a `.luau` file without its
-- suffix, relative to the folder of `file`. It raises for a path that leaves the plugin folder, as Tern does.
local function required_file(file: string, path: string): string
	assert(string.sub(path, 1, 2) == "./" or string.sub(path, 1, 3) == "../", `require: {path} needs ./ or ../`)
	local parts = string.split(file, "/")
	table.remove(parts)
	for _, segment in string.split(path, "/") do
		if segment == ".." then
			assert(#parts > 0, `require: {path} leaves the plugin folder`)
			table.remove(parts)
		elseif segment ~= "." then
			table.insert(parts, segment)
		end
	end
	return table.concat(parts, "/") .. ".luau"
end

-- The bytecode of each plugin file, compiled once for the test file: the files do not change while it runs.
local bytecodeOfFile: { [string]: string } = {}

local function compiled(file: string): string
	local bytecode = bytecodeOfFile[file]
	if bytecode == nil then
		bytecode = luau.compile(fs.readFile(file))
		bytecodeOfFile[file] = bytecode
	end
	return bytecode
end

-- The globals of Lune, which the fake Tern gives each plugin file on purpose.
-- selene: allow(global_usage)
local global_environment = _G

-- Loads and runs `opts.file` (default `window.luau`) in a new environment with a fake `tern`, and runs each module that
-- it requires once in this load. `defaultResolved` is the `resolve` answer of `press` and `answer_create` when the test
-- gives none. Returns the commands, overrides, handlers and exports that the file registered, with the fake CLI runs, kv, clock and timers.
function StubLoad.load(opts: Options, defaultResolved: string): Harness
	local env: { [string]: string } = opts.env or {}
	local files: { [string]: string } = opts.files or {}
	local defaultCx = opts.cx
	local formatting = false
	-- Runs a chrome formatter with `pane`. `tern.chrome.refresh` raises an error while it runs, as it does in Tern.
	local function run_formatter(fn: (pane: any) -> any, pane: any): any
		formatting = true
		local ok, result = pcall(fn, pane)
		formatting = false
		if not ok then
			error(result, 0)
		end
		return result
	end
	local loaded: Harness = {
		commands = {},
		overrides = {},
		handlers = {},
		exports = {},
		runs = {},
		children = {},
		spawnRaises = false,
		kv = opts.kv or {},
		clock = 0,
		timers = {},
		widgets = {},
		refreshes = 0,
		answer = function(self: Harness, verb: string, stdout: string, status: number?, cx: any?, stderr: string?)
			local answerCx = cx or defaultCx or StubCx.last()
			for _, run in self:take(verb) do
				run:respond(stdout, status, answerCx, stderr)
			end
		end,
		-- Removes the runs of `verb` that are pending and returns them, in the order they started.
		take = function(self: Harness, verb: string): { Run }
			local taken: { Run } = {}
			for i = #self.runs, 1, -1 do
				if self.runs[i].argv[2] == verb then
					table.insert(taken, 1, table.remove(self.runs, i) :: Run)
				end
			end
			return taken
		end,
		-- Presses the new-worktree hotkey over `cx` and answers its `resolve` with `resolved` (default `defaultResolved`).
		press = function(self: Harness, cx: any, resolved: string?)
			self.commands.new.run(cx)
			self:answer("resolve", resolved or defaultResolved, 0, cx)
		end,
		-- Presses the hotkey and answers the `branches` run with the text in `branches`. Raises an error unless one new
		-- pick opened. Returns that pick.
		open_branch_picker = function(self: Harness, cx: any, branches: string, resolved: string?): any
			local before = #cx.asked
			self:press(cx, resolved)
			self:answer("branches", branches, 0, cx)
			local picker = cx.asked[#cx.asked]
			assert(#cx.asked == before + 1 and picker.kind == "pick", "no new branch picker")
			return picker
		end,
		-- Opens the branch picker and picks the item `id`. Raises an error unless one more `create` is pending.
		pick_branch = function(self: Harness, cx: any, id: string, branches: string, resolved: string?)
			local picker = self:open_branch_picker(cx, branches, resolved)
			local creates = #self:pending("create")
			picker.next(StubLoad.item(picker, id), nil, cx)
			assert(#self:pending("create") == creates + 1, "no create after the pick of " .. id)
		end,
		-- Answers `create` with `answer` and status 0, then the `resolve` after it with `resolved` (default
		-- `defaultResolved`).
		answer_create = function(self: Harness, cx: any, answer: string, resolved: string?)
			self:answer("create", answer, 0, cx)
			self:answer("resolve", resolved or defaultResolved, 0, cx)
		end,
		-- Moves the fake clock forward by `ms`. Each timer that becomes due in that interval fires at its own due time,
		-- earliest first. This includes a timer that a callback sets during the tick.
		tick = function(self: Harness, ms: number)
			local target = self.clock + ms
			while true do
				local dueIndex: number? = nil
				for i, timer in self.timers do
					if timer.at <= target and (dueIndex == nil or timer.at < self.timers[dueIndex].at) then
						dueIndex = i
					end
				end
				if dueIndex == nil then
					self.clock = target
					return
				end
				local timer = table.remove(self.timers, dueIndex) :: Timer
				self.clock = math.max(self.clock, timer.at)
				if not timer.cancelled then
					timer.fn(defaultCx or StubCx.last())
				end
			end
		end,
		-- Returns one line for each run of `verb` that `answer` or `take` did not remove yet, in order. A line holds the
		-- arguments after the binary, joined with spaces.
		pending = function(self: Harness, verb: string): { string }
			local lines: { string } = {}
			for _, run in self.runs do
				if run.argv[2] == verb then
					table.insert(lines, table.concat(run.argv, " ", 2))
				end
			end
			return lines
		end,
		-- Returns the lines of `pending` for `verb`, joined with "; ".
		pending_line = function(self: Harness, verb: string): string
			return table.concat(self:pending(verb), "; ")
		end,
		-- Runs the status formatter for a focused pane in `cwd`.
		status = function(self: Harness, cwd: string?): any
			local formatter = self.formatter
			assert(formatter ~= nil, "no status formatter registered")
			return run_formatter(formatter, { pane = 1, cwd = cwd, program = "zsh", busy = false })
		end,
		-- Runs the `render` of widget `id` for a focused pane in `cwd`, or for no focused pane when `cwd` is nil.
		view = function(self: Harness, id: string, cwd: string?): any
			local spec = self.widgets[id]
			assert(spec ~= nil, `no widget {id} registered`)
			return run_formatter(
				spec.render,
				if cwd == nil then nil else { pane = 1, cwd = cwd, program = "zsh", busy = false }
			)
		end,
	}
	if opts.cx ~= nil then
		opts.cx.plugin = loaded
	end

	local fakeTern = {
		plugin = { dir = PLUGIN_DIR, data = DATA_DIR },
		fs = {
			read = function(path: string, _max: number?): string
				local text = files[path]
				if text == nil then
					error("no such file: " .. path, 2)
				end
				return text
			end,
			exists = function(path: string): boolean
				if files[path] ~= nil then
					return true
				end
				for name in files do
					if string.sub(name, 1, #path + 1) == path .. "/" then
						return true
					end
				end
				return false
			end,
		},
		getenv = function(name: string): string?
			return env[name]
		end,
		kv = {
			get = function(key: string): any
				return loaded.kv[key]
			end,
			-- Stores a JSON copy, as Tern's kv.json does.
			set = function(key: string, value: any)
				loaded.kv[key] = if value == nil then nil else serde.decode("json", serde.encode("json", value))
			end,
		},
		command = function(spec: any)
			loaded.commands[spec.id] = spec
		end,
		override = function(name: string, fn: (cx: any) -> any)
			loaded.overrides[name] = fn
		end,
		on = function(name: string, fn: (...any) -> ())
			loaded.handlers[name] = fn
		end,
		carly = {
			export = function(name: string, _meta: any, fn: (...any) -> ...any)
				loaded.exports[name] = fn
			end,
		},
		process = {
			run = function(argv: { string }, runOpts: any, cb: (result: any, cx: any) -> ())
				table.insert(loaded.runs, { argv = argv, opts = runOpts, cb = cb, respond = respond })
			end,
			spawn = function(argv: { string }, spawnOpts: any): Child
				if loaded.spawnRaises then
					error("tern.process.spawn: not in this VM", 2)
				end
				local child: Child = {
					argv = argv,
					lines = {},
					ended = false,
					closed = false,
					write = function(self: Child, data: string)
						assert(not self.ended and not self.closed and not loaded.spawnRaises, "write: stdin closed")
						table.insert(self.lines, data)
						local request = serde.decode("json", data)
						local function answer(result: any, cx: any)
							local line = { id = request.id, code = result.status, stdout = result.stdout }
							line.stderr = result.stderr
							spawnOpts.stdout(serde.encode("json", line), cx)
						end
						local runArgv = { argv[1], table.unpack(request.argv) }
						local run = { argv = runArgv, opts = { stdin = request.input }, cb = answer, respond = respond }
						table.insert(loaded.runs, run)
					end,
					close_stdin = function(self: Child)
						assert(not self.ended, "close_stdin: the child ended")
						self.closed = true
					end,
					say = function(_self: Child, line: string, cx: any?)
						spawnOpts.stdout(line, cx or defaultCx or StubCx.last())
					end,
					exit = function(self: Child, cx: any?)
						self.ended = true
						spawnOpts.exit({ pid = 1, status = -1, stderr = "" }, cx or defaultCx or StubCx.last())
					end,
				}
				table.insert(loaded.children, child)
				return child
			end,
		},
		json = {
			encode = function(value: any): string
				return serde.encode("json", value)
			end,
			decode = function(text: string): any
				return serde.decode("json", text)
			end,
			array = function(list: { any }): { any }
				return list
			end,
		},
		now = function(): number
			return loaded.clock
		end,
		timer = function(ms: number, fn: (cx: any) -> ()): any
			local timer: Timer = { at = loaded.clock + ms, fn = fn, cancelled = false }
			table.insert(loaded.timers, timer)
			return {
				cancel = function(_self: any)
					timer.cancelled = true
				end,
			}
		end,
		chrome = {
			status = function(fn: (pane: any) -> any)
				loaded.formatter = fn
			end,
			-- Raises on a bad id, a missing name or a missing render, as Tern does.
			widget = function(id: string, spec: any)
				assert(string.match(id, "^[a-z][a-z0-9%-]*$") ~= nil and #id <= 32, `tern.chrome.widget: bad id {id}`)
				assert(
					type(spec) == "table" and type(spec.name) == "string" and type(spec.render) == "function",
					"tern.chrome.widget: missing name or render"
				)
				loaded.widgets[id] = spec
			end,
			refresh = function()
				if formatting then
					error("tern.chrome.refresh called from a formatter", 2)
				end
				loaded.refreshes += 1
			end,
		},
	}

	local modules: { [string]: any } = {}
	local loading: { [string]: boolean } = {}
	local function run_file(file: string): any
		local environment: { [string]: any } = setmetatable({ tern = fakeTern }, { __index = global_environment }) :: any
		environment.require = function(path: string): any
			local requiredFile = required_file(file, path)
			if modules[requiredFile] == nil then
				assert(not loading[requiredFile], `require cycle at {requiredFile}`)
				loading[requiredFile] = true
				modules[requiredFile] = run_file(requiredFile)
				loading[requiredFile] = nil
			end
			return modules[requiredFile]
		end
		return luau.load(compiled(file), { debugName = file, environment = environment })()
	end
	loaded.module = run_file(opts.file or "window.luau")
	return loaded
end

return StubLoad
