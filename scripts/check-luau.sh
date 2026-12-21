#!/bin/sh
# Usage: sh scripts/check-luau.sh [--types]
# Gets types/tern.d.luau when it is missing or its sha256 is not TERN_TYPES_SHA256, then
# type-checks, lints and measures the Luau files. --types only gets the types.
set -eu

# The Tern plugin types of the tag v1.0.0, pinned to its commit.
TERN_TYPES=https://raw.githubusercontent.com/stencil-hq/tern/02e75c17b911e9dcbce7e77285e505fcf335d7f8/app/tern-plugins/types/tern.d.luau
TERN_TYPES_SHA256=1348d3668663ac0f6c1299e9bd1453bc238684e5a809b9e1e2b4c700bd1f769d

ls ./*.luau >/dev/null 2>&1 || exit 0

sha256() { if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d ' ' -f 1; }

types=types/tern.d.luau
if [ ! -f "$types" ] || [ "$(sha256 "$types")" != "$TERN_TYPES_SHA256" ]; then
	rm -f "$types" && mkdir -p types
	curl -fsSL -o "$types.part" "$TERN_TYPES" || { rm -f "$types.part" && echo "cannot get the Tern types" >&2 && exit 1; }
	got=$(sha256 "$types.part")
	[ "$got" = "$TERN_TYPES_SHA256" ] || {
		rm -f "$types.part"
		echo "cannot get the Tern types: $TERN_TYPES has sha256 $got, not $TERN_TYPES_SHA256" >&2
		exit 1
	}
	mv "$types.part" "$types"
fi
[ "${1-}" != --types ] || exit 0

fail=

luau-lsp analyze --platform=standard --flag:LuauSolverV2=false --definitions=@tern="$types" ./*.luau lib/*.luau || fail=1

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
