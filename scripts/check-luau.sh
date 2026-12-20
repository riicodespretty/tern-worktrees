#!/bin/sh
set -eu

ls *.luau >/dev/null 2>&1 || exit 0

fail=

if [ ! -f types/tern.d.luau ]; then
	mkdir -p types
	curl -fsSL https://raw.githubusercontent.com/stencil-hq/tern/v1.0.0/app/tern-plugins/types/tern.d.luau -o types/tern.d.luau || {
		rm -f types/tern.d.luau
		echo "cannot get the Tern types" >&2
		exit 1
	}
fi

luau-lsp analyze --platform=standard --flag:LuauSolverV2=false --definitions=@tern=types/tern.d.luau *.luau lib/*.luau || fail=1

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
(cd "$tmp" && HOME="$tmp" lune setup >/dev/null)
sed "s#~/#$tmp/#" "$tmp/.luaurc" > "$tmp/lune.luaurc"
luau-lsp analyze --platform=standard --flag:LuauSolverV2=false --base-luaurc="$tmp/lune.luaurc" test/luau/*.luau || fail=1

selene window.luau host.luau lib test/luau || fail=1

for f in *.luau lib/*.luau test/luau/*.luau; do
	awk -v f="$f" '!/^[[:space:]]*$/ && !/^[[:space:]]*--/ { n++ } END { if (n > 500) { print f ": " n " code lines (max 500)"; exit 1 } }' "$f" || fail=1
done

[ -z "$fail" ]
