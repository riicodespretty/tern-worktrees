--!strict
-- The hotkeys of the New worktree tab command, from the options file.

local State = require("./state")

local queuedErrors = State.queuedErrors

local DEFAULT_KEYS = { "cmd+shift+w" }
local configWarned = false
local function warn_config()
	if not configWarned then
		configWarned = true
		table.insert(queuedErrors, "tern-worktrees: invalid config.json, using defaults")
	end
end

-- The string entries of the list `keys`, and whether an entry was dropped: `keys` is no table, holds a key that is no
-- list index, or holds an entry that is no string.
local function string_keys(keys: any): ({ string }, boolean)
	local valid: { string } = {}
	if type(keys) ~= "table" then
		return valid, true
	end
	local entries = 0
	for _ in pairs(keys) do
		entries += 1
	end
	local dropped = entries ~= #keys
	for _, key in ipairs(keys) do
		if type(key) == "string" then
			table.insert(valid, key)
		else
			dropped = true
		end
	end
	return valid, dropped
end

-- The hotkeys of the New worktree tab command, from the options file.
local function new_tab_keys(): { string }
	local path = tern.plugin.data .. "/config.json"
	if not tern.fs.exists(path) then
		return DEFAULT_KEYS
	end
	local ok, decoded = pcall(function()
		return tern.json.decode(tern.fs.read(path))
	end)
	if not ok or type(decoded) ~= "table" then
		warn_config()
		return DEFAULT_KEYS
	end
	local hotkeys = decoded.hotkeys
	if hotkeys ~= nil and type(hotkeys) ~= "table" then
		warn_config()
	end
	local keys: any = if type(hotkeys) == "table" then hotkeys.new else nil
	if keys == nil then
		return DEFAULT_KEYS
	end
	local valid, dropped = string_keys(keys)
	if dropped then
		warn_config()
	end
	if not dropped or #valid > 0 then
		return valid
	end
	return DEFAULT_KEYS
end

return {
	new_tab_keys = new_tab_keys,
}
