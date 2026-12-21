--!strict
-- Pickers, prompts and error toasts, and the text of a `dirty_worktree` error.

local Types = require("./types")
local Text = require("./text")
local State = require("./state")

-- The `:next` callback of a `cx:pick` or `cx:prompt` request. It returns at once when its `cx` is nil. Else it shows
-- `err`, when set, in an error toast titled `title`, then calls `cb`.
local function settle<T>(
	title: string,
	cb: (result: T?, cx: WindowCx, err: string?) -> ()
): (result: T?, err: string?, cx: WindowCx?) -> ()
	return function(result: T?, err: string?, cx: WindowCx?)
		if cx == nil then
			return
		end
		if err ~= nil then
			cx:toast("error", title, err)
		end
		cb(result, cx, err)
	end
end

local function choose(cx: WindowCx, opts: PickOptions, cb: (id: string?, cx: WindowCx, err: string?) -> ())
	cx:pick(opts):next(settle("Picker failed", function(item: PickItem?, cx2: WindowCx, err: string?)
		cb(if err == nil and item ~= nil then item.id else nil, cx2, err)
	end))
end

-- Asks for a text with `opts`, and calls `cb` only with a text that is not empty: a dismiss, an empty text or an error
-- (shown in a toast) ends the flow.
local function prompt_text(cx: WindowCx, opts: PromptOptions, cb: (text: string, cx: WindowCx) -> ())
	cx:prompt(opts):next(settle("Prompt failed", function(text: string?, cx2: WindowCx, err: string?)
		if err == nil and text ~= nil and text ~= "" then
			cb(text, cx2)
		end
	end))
end

local MAX_LISTED_FILES = 10

local function staging_line(err: Types.CliError): string?
	if type(err.staging) == "string" then
		return "Saved files: " .. err.staging
	end
	return nil
end

local function toast_error(cx: WindowCx, err: Types.CliError)
	cx:toast("error", err.message, staging_line(err))
end

type DirtyListing = { changes: { string }, ignored: { string }, omitted: number, commits: number }

-- True for an entry of `changes` that names a commit: `unpushed <commit>`, `stash <commit>` or `<sub>: unpushed <commit>`.
local function is_commit(entry: string): boolean
	return string.find(entry, "^unpushed ") ~= nil
		or string.find(entry, "^stash ") ~= nil
		or string.find(entry, ": unpushed ") ~= nil
end

-- The entries of a `dirty_worktree` error `err` that a toast shows: its `changes`, its `hardToRebuild` files as
-- `ignored`, how many of them the cap leaves out, and how many of all `changes` name a commit.
local function list_dirty_files(err: Types.CliError): DirtyListing
	local shown: DirtyListing = { changes = {}, ignored = {}, omitted = 0, commits = 0 }
	local changes: { string } = {}
	local ignored: { string } = {}
	if type(err.changes) == "table" then
		for _, entry in ipairs(err.changes) do
			local text = tostring(entry)
			table.insert(changes, text)
			if is_commit(text) then
				shown.commits += 1
			end
		end
	end
	if type(err.hardToRebuild) == "table" then
		for _, file in ipairs(err.hardToRebuild) do
			table.insert(ignored, tostring(file))
		end
	end
	local ignoredShown = math.min(#ignored, MAX_LISTED_FILES)
	local changesShown = math.min(#changes, MAX_LISTED_FILES - ignoredShown)
	table.move(changes, 1, changesShown, 1, shown.changes)
	table.move(ignored, 1, ignoredShown, 1, shown.ignored)
	shown.omitted = #changes + #ignored - changesShown - ignoredShown
	return shown
end

local function dirty_summary(shown: DirtyListing): string
	local parts: { string } = {}
	if #shown.changes > 0 then
		table.insert(parts, table.concat(shown.changes, ", "))
	end
	if #shown.ignored > 0 then
		table.insert(parts, "ignored, hard to rebuild: " .. table.concat(shown.ignored, ", "))
	end
	if shown.omitted > 0 then
		table.insert(parts, "and " .. shown.omitted .. " more")
	end
	local total = #shown.changes + #shown.ignored + shown.omitted
	if total == 0 then
		return ""
	end
	local counts: { string } = {}
	local files = total - shown.commits
	if files > 0 then
		table.insert(counts, files .. (if files == 1 then " file" else " files"))
	end
	if shown.commits > 0 then
		table.insert(counts, shown.commits .. (if shown.commits == 1 then " commit" else " commits"))
	end
	return table.concat(counts, " and ") .. " with work to lose: " .. table.concat(parts, "; ")
end

-- The cause of a failed `remove` of the worktree at `path`: the files with work to lose of a `dirty_worktree`, else
-- the message with the folder name of the worktree in place of `path`, then the saved files when there are some.
local function failure_message(err: Types.CliError, path: string): string
	local summary = if err.code == "dirty_worktree" then dirty_summary(list_dirty_files(err)) else ""
	local parts: { string } = {
		if summary ~= "" then summary else Text.replace_plain(err.message, path, Text.basename(path)),
	}
	local saved = staging_line(err)
	if saved ~= nil then
		table.insert(parts, Text.replace_plain(saved, path, State.short_path(path)))
	end
	return table.concat(parts, " · ")
end

return {
	choose = choose,
	dirty_summary = dirty_summary,
	failure_message = failure_message,
	list_dirty_files = list_dirty_files,
	prompt_text = prompt_text,
	toast_error = toast_error,
}
