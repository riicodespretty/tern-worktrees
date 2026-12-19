--!strict
-- The issue prompt and the new-branch prompt.

local Types = require("./types")
local State = require("./state")
local Ui = require("./ui")
local Cli = require("./cli")
local Sessions = require("./sessions")
local Create = require("./create")

local localRepos = State.localRepos
local short_path = State.short_path
local choose = Ui.choose
local prompt_text = Ui.prompt_text
local toast_error = Ui.toast_error
local cli_or_else = Cli.cli_or_else
local cli_or_toast = Cli.cli_or_toast
local resolve_sessions = Sessions.resolve_sessions
local create = Create.create

type CliError = Types.CliError
type Repo = Types.Repo
type RootResult = Types.RootResult

type IssueRef = { repo: string?, number: string, kind: "issue" | "pr" }
type SuggestedIssue = { branch: string, repo: string }

-- Parses `text` with `issue-ref`, which reads it on standard input, so no process list shows it. Calls `cb` with the
-- reference, or nil for a text that is not one, and `on_error` when `issue-ref` fails.
local function issue_ref(
	text: string,
	on_error: (cx: WindowCx, err: CliError) -> (),
	cb: (ref: IssueRef?, cx: WindowCx) -> ()
)
	cli_or_else({ "issue-ref", "--stdin" }, on_error, function(res: { ref: IssueRef? }, cx)
		cb(res.ref, cx)
	end, text)
end

local function issue_branch(cx: WindowCx, root: string, issue: string, branch: string, typedName: string?)
	prompt_text(
		cx,
		{ value = typedName or branch, placeholder = "Branch for " .. issue, icon = "branch", action = "create" },
		function(text, cx2, err)
			if err ~= nil or text == nil or text == "" then
				return
			end
			local extra = { "--issue", issue }
			if text ~= branch then
				table.insert(extra, "--branch=" .. text)
			end
			create(cx2, root, extra, text, "new", function(cx3)
				issue_branch(cx3, root, issue, branch, text)
			end)
		end
	)
end

-- The repository of an issue of `nameWithOwner` among `repos`: `root` when its `origin` is `nameWithOwner`, else the
-- first repository with that `origin`, else `root`.
local function issue_root(repos: { Repo }, root: string?, nameWithOwner: string?): string?
	local first: string? = nil
	for _, repo in ipairs(repos) do
		if nameWithOwner ~= nil and repo.origin == nameWithOwner then
			if repo.root == root then
				return root
			end
			first = first or repo.root
		end
	end
	return first or root
end

-- Starts the worktree of the issue or pull request `issue` with the reference `ref`, in the repository of the sessions
-- that has the `origin` of `ref`, else in `root`. A pull request runs `create` at once. For an issue, `create` with
-- `--suggest` gives the branch, and the branch prompt opens with it. When the repository of `ref` is not cloned, it
-- offers to clone it and starts again from the clone. Each other error shows a toast.
local function suggest_issue(cx: WindowCx, root: string?, issue: string, ref: IssueRef?)
	resolve_sessions(cx, function(cx2)
		local nameWithOwner = if ref ~= nil then ref.repo else nil
		local selected = issue_root(localRepos, root, nameWithOwner)
		local function on_issue_error(cx3: WindowCx, err: CliError)
			if err.code ~= "not_cloned" or nameWithOwner == nil then
				toast_error(cx3, err)
				return
			end
			choose(cx3, {
				placeholder = "Repository is not cloned",
				items = {
					{
						id = "clone",
						label = "Clone " .. nameWithOwner,
						detail = short_path(tostring(err.path)),
						icon = "globe",
					},
				},
			}, function(id, _cx4)
				if id == "clone" then
					cli_or_toast({ "clone", nameWithOwner }, function(clone: RootResult, cx5)
						suggest_issue(cx5, clone.root, issue, ref)
					end)
				end
			end)
		end
		if ref ~= nil and ref.kind == "pr" then
			create(cx2, selected, { "--issue", issue }, "#" .. ref.number, "new", nil, on_issue_error)
			return
		end
		local argv = { "create", "--issue", issue, "--no-tab", "--suggest" }
		if selected ~= nil then
			table.insert(argv, "--repo")
			table.insert(argv, selected)
		end
		cli_or_else(argv, on_issue_error, function(res: SuggestedIssue, cx3)
			issue_branch(cx3, res.repo, issue, res.branch)
		end)
	end)
end

-- The longest clipboard text that the issue prompt reads as an issue reference.
local MAX_ISSUE_TEXT = 200

-- Opens the issue prompt from `root`. It reads the clipboard with `pbpaste`, and prefills the prompt only when the
-- clipboard holds the URL of an issue. A clipboard text of more than one line or more than `MAX_ISSUE_TEXT` bytes, or
-- one that `issue-ref` fails to parse, opens the prompt with no value.
local function from_issue(_cx: WindowCx, root: string?)
	local function ask(cx2: WindowCx, value: string?)
		prompt_text(
			cx2,
			{ value = value, placeholder = "GitHub issue URL or #number", icon = "branch", action = "continue" },
			function(issue, _cx3, err)
				if err == nil and issue ~= nil and issue ~= "" then
					issue_ref(issue, toast_error, function(parsed, cx4)
						suggest_issue(cx4, root, issue, parsed)
					end)
				end
			end
		)
	end
	tern.process.run({ "pbpaste" }, { timeout_ms = 2000 }, function(res: ProcessResult, cx2: WindowCx?)
		if cx2 == nil then
			return
		end
		local text = (string.gsub(res.stdout, "^%s*(.-)%s*$", "%1"))
		if res.status ~= 0 or text == "" or #text > MAX_ISSUE_TEXT or string.find(text, "\n", 1, true) ~= nil then
			ask(cx2, nil)
			return
		end
		issue_ref(text, function(cx3)
			ask(cx3, nil)
		end, function(ref, cx3)
			ask(cx3, if ref ~= nil and ref.repo ~= nil and ref.kind == "issue" then text else nil)
		end)
	end)
end

local function new_branch(cx: WindowCx, root: string, repoName: string, defaultBranch: string, typedName: string?)
	prompt_text(cx, {
		value = typedName,
		placeholder = "New branch from " .. defaultBranch .. " in " .. repoName,
		icon = "branch",
		action = "create",
	}, function(text, cx2, err)
		if err ~= nil or text == nil or text == "" then
			return
		end
		create(cx2, root, { "--branch=" .. text, "--new" }, text, "new", function(cx3)
			new_branch(cx3, root, repoName, defaultBranch, text)
		end)
	end)
end

return {
	from_issue = from_issue,
	new_branch = new_branch,
}
