--!strict
-- A fake `tern` and a fake WindowCx for lune.

local fs = require("@lune/fs")
local serde = require("@lune/serde")

local StubCx = require("./stub_cx")
local StubLoad = require("./stub_load")

local CONTRACT_DIR = "test/fixtures/contract/"

export type Pane = StubCx.Pane
export type Fail = StubCx.Fail
export type SessionRecord = StubCx.SessionRecord
export type CxOptions = StubCx.CxOptions
export type Run = StubLoad.Run
export type Timer = StubLoad.Timer
export type Call = {
	replies: { any },
	reply: (self: Call, res: any) -> (),
	fail: (self: Call, err: string) -> (),
	wait: (self: Call, ms: number) -> any,
}
export type Options = StubLoad.Options
export type Harness = StubLoad.Harness

-- The overrides of `Stub.answer`: top-level keys and their values, or a function that changes the decoded answer.
export type Fields = { [string]: any } | (res: any) -> ()

-- The options of `Stub.window`: the panes after pane 1, the effects that fail, and the values of `cx.settings`.
export type WindowOptions = { extra: { Pane }?, fail: Fail?, settings: { [string]: any }? }

local Stub = {}

-- Returns a fake WindowCx for the panes in `panes`. See `StubCx.cx` in stub_cx.luau.
Stub.cx = StubCx.cx

-- A fake Carly call. `reply` adds its result to `replies`. `fail` raises the error "call:fail <err>". `wait` returns nil.
function Stub.call(): Call
	local call: Call = {
		replies = {},
		reply = function(self: Call, res: any)
			table.insert(self.replies, res)
		end,
		fail = function(_self: Call, err: string)
			error("call:fail " .. err, 0)
		end,
		wait = function(_self: Call, _ms: number): any
			return nil
		end,
	}
	return call
end

-- Returns the item that has `id` from the pick `request`. Raises an error when no item has that id.
Stub.item = StubLoad.item

-- Returns `text` with each `{{key}}` replaced by `vars[key]`. When a placeholder has no value, it raises an error that
-- starts with `file`.
local function fill(file: string, text: string, vars: { [string]: string }): string
	return (
		string.gsub(text, "{{([%w_]+)}}", function(key: string): string
			local value = vars[key]
			if value == nil then
				error(file .. ": no value for {{" .. key .. "}}", 0)
			end
			return value
		end)
	)
end

-- The fixture test/fixtures/contract/<name>.json as JSON text, with each `{{key}}` replaced by `vars[key]`.
-- It raises when a placeholder has no value. Paths are relative to the repository root, where `vp run test:luau` runs.
function Stub.fixture(name: string, vars: { [string]: string }): string
	return fill(name .. ".json", fs.readFile(CONTRACT_DIR .. name .. ".json"), vars)
end

local ARGV: { [string]: { string } } = serde.decode("json", fs.readFile(CONTRACT_DIR .. "argv.json"))

-- The argv of the plugin call `name` in test/fixtures/contract/argv.json, as one line of `pending`: the arguments after
-- the binary, joined with spaces. It replaces each `{{key}}` with `vars[key]`. It raises when argv.json has no call
-- `name`, or when a placeholder of the call has no value.
function Stub.argv(name: string, vars: { [string]: string }): string
	local argv: { string }? = ARGV[name]
	if argv == nil then
		error("argv.json: no call " .. name, 0)
	end
	return fill("argv.json", table.concat(argv, " "), vars)
end

-- The `resolve` answer of the CLI for /r/app.
Stub.RESOLVED = Stub.fixture("resolve", { repo = "/r/app" })

-- The environment of a test window: HOME is /home/u.
Stub.ENV = { HOME = "/home/u" }

-- The fixture vars of the `create-elsewhere` answer for branch x of /r/app: its worktree is at /old/app/x, and the
-- target is /wt/worktrees/app/x.
Stub.ELSEWHERE_VARS = { branch = "x", existing = "/old/app/x", target = "/wt/worktrees/app/x" }

-- Loads and runs `opts.file` (default `window.luau`) and the modules it requires in a new environment with a fake
-- `tern`. See `StubLoad.load` in stub_load.luau.
function Stub.load(opts: Options): Harness
	return StubLoad.load(opts, Stub.RESOLVED)
end

-- A window with pane 1 in tab 1 at /r/app, then `opts.extra`, with pane 1 focused. The effects of `opts.fail` fail, and
-- `cx.settings` holds `opts.settings`. Loads the window half with `Stub.ENV` over that cx. Returns the harness, the
-- cx and its panes.
function Stub.window(opts: WindowOptions?): (Harness, any, { Pane })
	local options: WindowOptions = opts or {}
	local panes: { Pane } = { { pane = 1, tab = 1, cwd = "/r/app" } }
	local extra: { Pane } = options.extra or {}
	for _, p in extra do
		table.insert(panes, p)
	end
	local cx = Stub.cx(panes, 1, { fail = options.fail, settings = options.settings })
	return Stub.load({ env = Stub.ENV, cx = cx }), cx, panes
end

-- The toasts of `cx` whose title starts with "Setup not run".
function Stub.setup_toasts(cx: any): { any }
	local found: { any } = {}
	for _, t in cx.toasts do
		if string.sub(t.title, 1, #"Setup not run") == "Setup not run" then
			table.insert(found, t)
		end
	end
	return found
end

-- Returns the fixture `name` as JSON text. It fills in `vars` the same way `Stub.fixture` does. Then it sets each
-- top-level key of `fields` to its value, or, when `fields` is a function, calls it with the decoded answer to change.
function Stub.answer(name: string, vars: { [string]: string }, fields: Fields): string
	local res = serde.decode("json", Stub.fixture(name, vars))
	if type(fields) == "function" then
		fields(res)
	else
		for key, value in fields do
			res[key] = value
		end
	end
	return serde.encode("json", res)
end

-- Returns the fixture vars of the managed worktree of `branch` in /r/app: `branch`, `repo` (/r/app) and `worktree`
-- (/wt/worktrees/app/<branch>).
function Stub.worktree_vars(branch: string): { [string]: string }
	return { branch = branch, repo = "/r/app", worktree = "/wt/worktrees/app/" .. branch }
end

-- The answers and argvs that several test files share. BRANCHES is the online `branches` answer for /r/app with a
-- worktree of x and the pull request 7. OFFLINE is the offline answer for /r/app with no worktree.
Stub.BRANCHES = Stub.fixture("branches", Stub.worktree_vars("x"))
Stub.OFFLINE = Stub.fixture("branches-offline", { repo = "/r/app" })
Stub.FAILED = '{"error":{"code":"git_failed","message":"fetch failed"}}'
Stub.BRANCHES_ARGV = Stub.argv("branches", { repo = "/r/app" })
Stub.OFFLINE_ARGV = Stub.argv("branches-offline", { repo = "/r/app" })
Stub.WARM_ARGV = Stub.argv("warm", { repo = "/r/app" })
Stub.CONFIG = Stub.fixture("config", { home = "/home/u" })

-- The options of `Stub.scenario`. Each field is optional:
-- - `panes` (default pane 1 in tab 1 at /r/app) and `focused` (default the first pane), `sessions`, `current`, `fail`
--   and `settings`: the fake window, as `Stub.cx` takes them.
-- - `kv` and `files`: the kv store and the files of the fake Tern. `index` sets kv `worktreeIndex`, and `root` sets kv
--   `worktreeRoot`. Each index path also gets a `<path>/.git` file, so that it exists.
-- - `env` (default `Stub.ENV`) and `file` (default window.luau).
-- - `start`: runs `window_start`. `answers`: then answers each `{ verb, stdout, status? }` in order.
export type Scenario = {
	panes: { Pane }?,
	focused: number?,
	sessions: { SessionRecord }?,
	current: number?,
	fail: Fail?,
	settings: { [string]: any }?,
	kv: { [string]: any }?,
	files: { [string]: string }?,
	index: { [string]: any }?,
	root: string?,
	env: { [string]: string }?,
	file: string?,
	start: boolean?,
	answers: { { any } }?,
}

-- Builds the window of `spec` and loads the plugin over it. Returns the harness, the cx and its panes.
function Stub.scenario(spec: Scenario): (Harness, any, { Pane })
	local panes: { Pane } = spec.panes or { { pane = 1, tab = 1, cwd = "/r/app" } }
	local kv: { [string]: any } = spec.kv or {}
	local files: { [string]: string } = spec.files or {}
	if spec.index ~= nil then
		kv.worktreeIndex = spec.index
		for path in spec.index do
			files[path .. "/.git"] = files[path .. "/.git"] or ""
		end
	end
	if spec.root ~= nil then
		kv.worktreeRoot = spec.root
	end
	local cx = Stub.cx(panes, spec.focused or (if panes[1] ~= nil then panes[1].pane else nil), {
		sessions = spec.sessions,
		current = spec.current,
		fail = spec.fail,
		settings = spec.settings,
	})
	local plugin = Stub.load({ file = spec.file, env = spec.env or Stub.ENV, files = files, kv = kv, cx = cx })
	if spec.start then
		plugin.handlers.window_start(cx)
	end
	for _, a in (spec.answers or {}) :: { { any } } do
		plugin:answer(a[1], a[2], a[3] or 0, cx)
	end
	return plugin, cx, panes
end

-- Picks the item `id` (nil for a dismiss) in the request `n` of `cx` (default the last one), with the error `err`.
function Stub.pick(cx: any, id: string?, n: number?, err: string?)
	local request = cx.asked[n or #cx.asked]
	request.next(if id ~= nil then Stub.item(request, id) else nil, err, cx)
end

-- The last toast of `cx`.
function Stub.last(cx: any): any
	return cx.toasts[#cx.toasts]
end

-- The toasts of `cx` whose title holds `needle` (any case), each as its level and title, joined by "; ".
function Stub.toast_lines(cx: any, needle: string): string
	local lines: { string } = {}
	for _, t in cx.toasts do
		if string.find(string.lower(t.title), needle, 1, true) then
			table.insert(lines, t.level .. " " .. t.title)
		end
	end
	return table.concat(lines, "; ")
end

-- The effects of `cx`, joined by "; ".
function Stub.effects(cx: any): string
	return table.concat(cx.effects, "; ")
end

-- The pane `id` of `cx`. Raises when it has none.
function Stub.pane(cx: any, id: number): Pane
	for _, p in cx.session:panes() do
		if p.pane == id then
			return p
		end
	end
	error("no pane " .. id)
end

-- The worktree rows that `plugin` registered, by title.
function Stub.rows(plugin: Harness): { [string]: any }
	local found: { [string]: any } = {}
	for _, spec in plugin.commands do
		if spec.group == "Worktrees" then
			found[spec.title] = spec
		end
	end
	return found
end

local OBSERVERS: { [string]: (plugin: Harness, cx: any) -> any } = {
	asked = function(_plugin, cx)
		return #cx.asked
	end,
	kind = function(_plugin, cx)
		return cx.asked[#cx.asked].kind
	end,
	placeholder = function(_plugin, cx)
		return cx.asked[#cx.asked].opts.placeholder
	end,
	value = function(_plugin, cx)
		return cx.asked[#cx.asked].opts.value
	end,
	title = function(_plugin, cx)
		return Stub.last(cx).title
	end,
	level = function(_plugin, cx)
		return Stub.last(cx).level
	end,
	detail = function(_plugin, cx)
		return Stub.last(cx).detail
	end,
	toasts = function(_plugin, cx)
		return #cx.toasts
	end,
	effects = function(_plugin, cx)
		return Stub.effects(cx)
	end,
	tabs = function(_plugin, cx)
		return #cx.session:tabs()
	end,
	typed = function(_plugin, cx)
		return #cx.typed
	end,
	runs = function(plugin, _cx)
		return #plugin.runs
	end,
}

-- Checks each key of `want` against what the window and the harness show: `asked` (the count of pickers and
-- prompts), `kind`, `placeholder` and `value` (of the last request), `title`, `level` and `detail` (of the last
-- toast), `toasts` (the count), `effects` (joined), `tabs`, `typed` and `runs` (counts). Any other key is a CLI verb,
-- checked against `plugin:pending_line(verb)`.
function Stub.expect(plugin: Harness, cx: any, want: { [string]: any }, label: string?)
	local keys: { string } = {}
	for key in want do
		table.insert(keys, key)
	end
	table.sort(keys)
	for _, key in keys do
		local observe = OBSERVERS[key]
		local actual = if observe ~= nil then observe(plugin, cx) else plugin:pending_line(key)
		local expected = want[key]
		if expected == false then
			expected = nil
		end
		if actual ~= expected then
			local show = function(v: any): string
				return if type(v) == "string" then string.format("%q", v) else tostring(v)
			end
			error(`{if label then label .. ": " else ""}{key}: expected {show(expected)}, got {show(actual)}`, 2)
		end
	end
end

-- Runs the Carly `remove` of `path` over `cx` and answers it with `answer`. Returns the replies.
function Stub.remove(plugin: Harness, cx: any, path: string, answer: string, status: number?): { any }
	local call = Stub.call()
	plugin.exports.remove(path, nil, cx, call)
	plugin:answer("remove", answer, status or 0, cx)
	return call.replies
end

return Stub
