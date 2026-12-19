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

return Stub
