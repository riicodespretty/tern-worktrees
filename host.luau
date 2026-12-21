--!strict

-- Gives the worktree variables to a shell that starts in a worktree of the worktree index. The window half writes
-- the index from `tern-wt list --all`. This filter only reads the index from kv.

local State = require("./lib/state")

local INDEX_KEY = "worktreeIndex"

local function with_variables(spec: SpawnSpec): SpawnSpec?
	local index = tern.kv.get(INDEX_KEY)
	if type(index) ~= "table" then
		return nil
	end
	local worktreePath = State.longest_under(index, spec.cwd)
	if worktreePath == nil then
		return nil
	end
	local entry = index[worktreePath]
	if type(entry.main) ~= "string" then
		return nil
	end
	-- NOTE: Tern gives `spec.args` and `spec.env` as read-only tables, which `table.clone` refuses. The worktree
	-- variables replace a variable of the same name in `spec.env`.
	local env: { [string]: string } = {
		TERN_WT_PATH = worktreePath,
		TERN_WT_MAIN = entry.main,
		TERN_WT_BRANCH = if type(entry.branch) == "string" then entry.branch else nil,
	}
	for name, value in spec.env do
		env[name] = env[name] or value
	end
	local args: { string } = {}
	for i = 1, #spec.args do
		args[i] = spec.args[i]
	end
	return { program = spec.program, args = args, cwd = spec.cwd, env = env }
end

tern.on("spawn", function(spec: SpawnSpec): SpawnSpec?
	local ok, result = pcall(with_variables, spec)
	return if ok then result else nil
end)
