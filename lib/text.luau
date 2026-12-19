--!strict
-- Text helpers of the window half: names, paths, toasts and hashes.

local NO_BREAK_SPACE = "\194\160"

local function without_trailing_slash(dir: string): string
	return (string.gsub(dir, "/+$", ""))
end

local function basename(path: string): string
	return string.match(path, "([^/]+)/*$") or path
end

local function join_or_nil(list: any, sep: string): string?
	if type(list) ~= "table" or #list == 0 then
		return nil
	end
	return table.concat(list, sep)
end

local function sentence_case(text: string): string
	return string.upper(string.sub(text, 1, 1)) .. string.sub(text, 2)
end

local MAX_TOAST_DETAIL = 50

local function elide_start(text: string, max: number): string
	local length = utf8.len(text) or #text
	if length <= max then
		return text
	end
	local tailStartByte = utf8.offset(text, length - (max - 1) + 1) or (#text - (max - 1) + 1)
	return "…" .. string.sub(text, tailStartByte)
end

local function replace_plain(text: string, old: string, new: string): string
	if old == "" then
		return text
	end
	local parts: { string } = {}
	local start = 1
	while true do
		local from, to = string.find(text, old, start, true)
		if from == nil or to == nil then
			break
		end
		table.insert(parts, string.sub(text, start, from - 1))
		table.insert(parts, new)
		start = to + 1
	end
	table.insert(parts, string.sub(text, start))
	return table.concat(parts)
end

local function fnv1a(text: string): string
	local h = 2166136261
	for i = 1, #text do
		h = bit32.bxor(h, string.byte(text, i))
		h = (h * 403 + bit32.lshift(h, 24)) % 4294967296
	end
	return string.format("%08x", h)
end

return {
	MAX_TOAST_DETAIL = MAX_TOAST_DETAIL,
	NO_BREAK_SPACE = NO_BREAK_SPACE,
	basename = basename,
	elide_start = elide_start,
	fnv1a = fnv1a,
	join_or_nil = join_or_nil,
	replace_plain = replace_plain,
	sentence_case = sentence_case,
	without_trailing_slash = without_trailing_slash,
}
