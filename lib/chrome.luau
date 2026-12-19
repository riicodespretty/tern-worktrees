--!strict
-- The worktree segment and the worktree widget.

local Index = require("./index")

local index_lookup = Index.index_lookup

-- What the worktree segment and the worktree widget show for a pane in `cwd`: the branch, plus ` · <n>` and the
-- warning tone when the worktree has `n` changed files. A click opens the branch picker. Nil when `cwd` is in no
-- worktree of the index. It reads only the worktree index.
local function worktree_view(cwd: string?): WidgetView?
	local _, entry = index_lookup(cwd)
	if entry == nil then
		return nil
	end
	local branch = entry.branch or "detached"
	local changed = entry.changed > 0
	return {
		text = if changed then branch .. " · " .. entry.changed else branch,
		icon = "branch",
		tone = if changed then "warn" else "muted",
		command = "plugin.tern-worktrees.new",
	}
end

local function install()
	-- The worktree segment shows the worktree view of the focused pane in the Plugin segments widget.
	tern.chrome.status(function(pane: StatusPaneInfo): { StatusSegment }?
		local view = worktree_view(pane.cwd)
		return if view ~= nil then { view :: StatusSegment } else nil
	end)

	-- The worktree widget shows the same view. The user places it in the widget bar as `tern-worktrees/worktree`.
	tern.chrome.widget("worktree", {
		name = "Worktree",
		description = "Branch and changed files of the focused worktree",
		icon = "branch",
		render = function(pane: StatusPaneInfo?): WidgetView?
			return worktree_view(if pane ~= nil then pane.cwd else nil)
		end,
	})
end

return {
	install = install,
}
