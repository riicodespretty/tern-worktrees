--!strict

local failures = 0
local count = 0

local function show(value: any): string
	return if type(value) == "string" then string.format("%q", value) else tostring(value)
end

local Runner = {}

function Runner.test(name: string, fn: () -> ())
	count += 1
	local ok: boolean, err: any = pcall(fn)
	if ok then
		print("ok   " .. name)
	else
		failures += 1
		print("FAIL " .. name .. "\n     " .. tostring(err))
	end
end

function Runner.eq(actual: any, expected: any, label: string)
	if actual ~= expected then
		error(label .. ": expected " .. show(expected) .. ", got " .. show(actual), 2)
	end
end

-- Checks that `actual` and `expected` hold the same keys and values, tables compared key by key at each depth.
function Runner.same(actual: any, expected: any, label: string)
	if type(actual) ~= "table" or type(expected) ~= "table" then
		Runner.eq(actual, expected, label)
		return
	end
	for key, value in expected do
		Runner.same(actual[key], value, label .. "." .. tostring(key))
	end
	for key, value in actual do
		if expected[key] == nil then
			Runner.eq(value, nil, label .. "." .. tostring(key))
		end
	end
end

-- Runs one test for each of `rows` with `fn(row)` as its body, named by `name(row)`, else by `row.name`.
function Runner.cases(rows: { any }, fn: (row: any) -> (), name: ((row: any) -> string)?)
	for _, row in rows do
		Runner.test(if name ~= nil then name(row) else row.name, function()
			fn(row)
		end)
	end
end

function Runner.finish()
	print(string.format("%d tests, %d failed", count, failures))
	if failures > 0 then
		error(string.format("%d of %d tests failed", failures, count), 0)
	end
end

return Runner
