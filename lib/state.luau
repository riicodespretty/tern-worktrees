--!strict
-- The shared state of the window half: the roots from kv, the tables that several modules read and write, the press count and the hooks that break the require cycles.

local Types = require("./types")
local Text = require("./text")

type Hooks = {
	refresh_branches: (cx: WindowCx, root: string) -> (),
	repo_picker: (cx: WindowCx) -> (),
}

local function env(name: string): string?
	local value = tern.getenv(name)
	return if value == "" then nil else value
end

local HOME = env("HOME")

-- `dir` with a leading `~` or `~/` as the home folder. Tern can give a pane, agent or shell folder in that form.
local function expand_home(dir: string): string
	if HOME ~= nil and (dir == "~" or string.sub(dir, 1, 2) == "~/") then
		return HOME .. string.sub(dir, 2)
	end
	return dir
end

local ROOT_KEY = "worktreeRoot"
local CHECKOUT_ROOT_KEY = "checkoutRoot"

-- The value of kv `key` without a trailing `/`, or nil when kv holds no non-empty string.
local function remembered(key: string): string?
	local ok, value = pcall(tern.kv.get, key)
	if ok and type(value) == "string" and value ~= "" then
		return Text.without_trailing_slash(value)
	end
	return nil
end

local State = {}
-- The worktree root that a `list --all` answer gave last, kept in kv, or nil until the first answer.
State.root = remembered(ROOT_KEY)
-- The folder that holds the ovnfs checkouts, from the `checkoutRoot` of the last `list --all` answer, or nil.
State.checkoutRoot = remembered(CHECKOUT_ROOT_KEY)

-- Sets the worktree root to the root of a `list --all` answer without a trailing `/`, and writes it to kv. Skips a
-- root that is not a string, is empty, or is the same.
local function learn_root(root: any)
	local learned = if type(root) == "string" then Text.without_trailing_slash(root) else nil
	if learned ~= nil and learned ~= "" and learned ~= State.root then
		State.root = learned
		pcall(tern.kv.set, ROOT_KEY, learned)
	end
end

-- Sets the checkout root to `checkoutRoot` without a trailing `/` and writes it to kv. For a value that is not a
-- string, or is empty or `/`, it deletes the checkout root: `list` gives null when ovnfs checkouts are off, or when
-- `ovnfs status` fails before the first checkout.
local function learn_checkout_root(checkoutRoot: any)
	local learned = if type(checkoutRoot) == "string" then Text.without_trailing_slash(checkoutRoot) else nil
	if learned == "" then
		learned = nil
	end
	if learned ~= State.checkoutRoot then
		State.checkoutRoot = learned
		pcall(tern.kv.set, CHECKOUT_ROOT_KEY, learned)
	end
end

-- The count of presses of the New worktree tab command. A press that waits for an answer keeps its count.
State.startCount = 0
-- The functions of modules that require this module, set by window.luau, so that no require cycle exists.
State.hooks = {} :: Hooks
local managed: { [number]: { string } } = {}
local handled: { [string]: boolean } = {}
local reposOfSession: { [number]: Types.SessionRepos } = {}
local localRepos: { Types.Repo } = {}
local queuedErrors: { string } = {}
local rootOfDir: { [string]: string | false } = {}
local cwdOfPane: { [number]: string? } = {}
local resolving: { [string]: boolean } = {}
-- The text of the options file at the last `config` answer (false when it had no file), and the teardown policy of
-- that answer. Nil before the first answer.
State.teardownConfig = nil :: { key: string | false, teardown: string }?
local function flush(cx: WindowCx)
	for _, text in ipairs(queuedErrors) do
		cx:toast("error", text)
	end
	table.clear(queuedErrors)
end

-- Whether `cwd`, with a leading `~` expanded, is `path` or a folder in it. `path` is absolute: it comes from the CLI.
local function is_under(cwd: string?, path: string): boolean
	if cwd == nil then
		return false
	end
	local dir = expand_home(cwd)
	return dir == path or string.sub(dir, 1, #path + 1) == path .. "/"
end

local MAX_PATH = 72

local function short_path(path: string): string
	local short = path
	local root = State.root
	if HOME ~= nil and string.sub(path, 1, #HOME + 1) == HOME .. "/" then
		short = "~" .. string.sub(path, #HOME + 1)
	elseif root ~= nil and string.sub(path, 1, #root + 1) == root .. "/" then
		short = "…/worktrees" .. string.sub(path, #root + 1)
	end
	local length = utf8.len(short) or #short
	if length <= MAX_PATH then
		return short
	end
	local keptChars = MAX_PATH - 1
	local headChars = math.floor(keptChars / 3)
	local tailStartByte = utf8.offset(short, length - (keptChars - headChars) + 1)
		or (#short - (keptChars - headChars) + 1)
	local headEndByte = (utf8.offset(short, headChars + 1) or (headChars + 1)) - 1
	return string.sub(short, 1, headEndByte) .. "…" .. string.sub(short, tailStartByte)
end

local function known_cwd(cwd: string?): string?
	if cwd == nil or cwd == "" then
		return nil
	end
	return cwd
end

-- Tab placement: the repository of each session, where the worktree tab of a `create` answer goes, and the effects
-- that put it there.

State.cwdOfPane = cwdOfPane
State.flush = flush
State.handled = handled
State.is_under = is_under
-- The longest string key of `index` that `cwd`, with a leading `~` expanded, is under, or nil. The window half and the
-- spawn filter in host.luau look up the worktree index with it.
function State.longest_under(index: { [any]: any }, cwd: string?): string?
	local found: string? = nil
	for path in pairs(index) do
		if type(path) == "string" and is_under(cwd, path) and (found == nil or #path > #found) then
			found = path
		end
	end
	return found
end
State.known_cwd = known_cwd
State.learn_checkout_root = learn_checkout_root
State.learn_root = learn_root
State.localRepos = localRepos
State.managed = managed
State.queuedErrors = queuedErrors
State.reposOfSession = reposOfSession
State.resolving = resolving
State.rootOfDir = rootOfDir
State.short_path = short_path

return State
