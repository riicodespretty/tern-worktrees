#!/bin/sh
# Usage: sh scripts/ci.sh [--print-groups] --all | <base> <head>
# Selects the check groups from the paths that "git diff --name-only <base> <head>"
# prints (every group with --all), runs them at the same time with one log each,
# prints each log in a ::group:: block, and exits 1 when a group failed.
# --print-groups prints the selected group names and runs nothing.
# A path selects each group that reads it: the tests read skills/, lib/ and test/,
# the Luau checks read test/fixtures/ and the configs of stylua, selene and luau-lsp,
# and stylua and lint:prose skip the files that .gitignore lists.
# A path that git C-quotes (a quote, a backslash or a control byte) selects every group.
set -u
usage() { echo "usage: sh scripts/ci.sh [--print-groups] --all | <base> <head>" >&2 && exit 2; }
print= && [ "${1-}" = --print-groups ] && print=1 && shift
groups=check
case $#:${1-} in 1:--all) paths='' groups="check test luau prose" ;; 2:*) paths=$(git -c core.quotePath=false diff --no-renames --name-only "$1" "$2") || usage ;; *) usage ;; esac
while IFS= read -r p; do
  case $p in \"*) groups="$groups test luau prose" ;; esac
  case $p in .github/* | scripts/* | package.json | bun.lock | patches/*) groups="$groups test luau prose" ;; esac
  case $p in *.ts | *.json | *.toml | bin/* | test/* | skills/* | lib/*) groups="$groups test" ;; esac
  case $p in *.lua | *.luau | *.luaurc | selene.toml | stylua.toml | tern.yml | *.styluaignore | test/fixtures/* | *.gitignore) groups="$groups luau" ;; esac
  case $p in *.md | *.ts | .vale.ini | styles/* | *.gitignore) groups="$groups prose" ;; esac
done <<EOF
$paths
EOF
on() { case " $groups " in *" $1 "*) return 0 ;; *) return 1 ;; esac; }
run() { case $1 in check) vp check ;; test) vp test --coverage ;; luau) vp run check:luau && vp run test:luau ;; prose) vp run lint:prose ;; esac; }
if [ -n "$print" ]; then
  for g in check test luau prose; do on "$g" && echo "$g"; done
  exit 0
fi
logs=$(mktemp -d) && trap 'rm -rf "$logs"' EXIT
for g in check test luau prose; do
  if on "$g"; then (run "$g" > "$logs/$g" 2>&1; echo $? > "$logs/$g.code") & else echo "$g: skipped, no changed path selects it"; fi
done
wait
fail=0
for g in check test luau prose; do
  on "$g" || continue
  code=$(cat "$logs/$g.code")
  echo "::group::$g (exit $code)" && cat "$logs/$g" && echo "::endgroup::"
  [ "$code" = 0 ] || { echo "::error::$g failed with exit $code" && fail=1; }
done
exit "$fail"
