--!strict
-- The pull requests and branches of a `branches` answer as picker items and worktree rows.

local Types = require("./types")

type BranchesResult = Types.BranchesResult
type Checkout = Types.Checkout

-- One pull request or branch of a `branches` answer, as the branch picker, the worktree rows and `create` see it.
-- `pickId` is the id of the picker item. The worktree row id is a hash of `rowKey`. `branch` is the branch name that
-- the progress toast shows.
type BranchTarget = {
	pickId: string,
	rowKey: string,
	branch: string,
	createArgs: { string },
	checkout: Checkout,
	pickLabel: string,
	rowLabel: string,
	detail: string?,
	group: string,
	icon: string,
}

-- The targets of `res`: the pull requests, then the branches, each in the order of `res`.
local function branch_targets(res: BranchesResult): { BranchTarget }
	local checkouts: { [string]: Checkout } = {}
	for _, w in ipairs(res.worktrees or {}) do
		if type(w.branch) == "string" then
			checkouts[w.branch] = if w.main == true then "main" else "worktree"
		end
	end
	local targets: { BranchTarget } = {}
	for _, pr in ipairs(res.prs or {}) do
		local n = tostring(pr.number)
		local branch = tostring(pr.branch)
		local label = "#" .. n .. " " .. tostring(pr.title)
		table.insert(targets, {
			pickId = "pr:" .. n,
			rowKey = "pr:" .. n,
			branch = branch,
			createArgs = { "--pr", n },
			checkout = checkouts[branch] or "new",
			pickLabel = label .. " · " .. branch,
			rowLabel = label,
			detail = nil,
			group = "Pull requests",
			icon = "merge",
		})
	end
	for _, branch in ipairs(res.branches or {}) do
		local checkout: Checkout = checkouts[branch] or "new"
		local inWorktree = checkout == "worktree"
		table.insert(targets, {
			pickId = "b:" .. branch,
			rowKey = branch,
			branch = branch,
			createArgs = { "--branch=" .. branch },
			checkout = checkout,
			pickLabel = branch,
			rowLabel = branch .. (if inWorktree then " · worktree" else ""),
			detail = if inWorktree then "worktree" else nil,
			group = "Branches",
			icon = "branch",
		})
	end
	return targets
end

-- The items of the branch picker: `New branch…` from `defaultBranch`, `From issue…`, `Other repo…`, `Refresh list`,
-- then one item for each of `targets`.
local function branch_picker_items(defaultBranch: string, targets: { BranchTarget }): { PickItem }
	local items: { PickItem } = {
		{ id = "new", label = "New branch…", detail = "from " .. defaultBranch, icon = "plus" },
		{ id = "from-issue", label = "From issue…", icon = "branch" },
		{ id = "other", label = "Other repo…", icon = "folder" },
		{ id = "refresh", label = "Refresh list", detail = "fetch branches and pull requests", icon = "repeat" },
	}
	for _, target in ipairs(targets) do
		table.insert(items, {
			id = target.pickId,
			label = target.pickLabel,
			detail = target.detail,
			group = target.group,
			icon = target.icon,
		})
	end
	return items
end

-- Whether the branch picker shows the same items for `a` and `b`, in the same order: the same ids, labels, dim text
-- and groups.
local function same_branch_picker_items(a: BranchesResult, b: BranchesResult): boolean
	local itemsA = branch_picker_items(tostring(a.default), branch_targets(a))
	local itemsB = branch_picker_items(tostring(b.default), branch_targets(b))
	if #itemsA ~= #itemsB then
		return false
	end
	for i, x in ipairs(itemsA) do
		local y = itemsB[i]
		if x.id ~= y.id or x.label ~= y.label or x.detail ~= y.detail or x.group ~= y.group then
			return false
		end
	end
	return true
end

return {
	branch_picker_items = branch_picker_items,
	branch_targets = branch_targets,
	same_branch_picker_items = same_branch_picker_items,
}
