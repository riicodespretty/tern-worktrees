#!/bin/sh
# Usage: sh scripts/release-paths.sh <kind> <base> <head>
# Prints each path of "git diff --no-renames --name-only <base> <head>" that
# <kind> does not permit. A rename gives its old and its new path, so a
# rename out of a permitted path fails. The kind "release" permits a path
# that ends in ".md", and
# "plugin.toml". The kind "wiki-sync" permits a path that starts with "docs/".
# Exits 0 when no path is printed, and 1 after the line
# "<kind>: <count> paths are not permitted" and the paths. Exits 2 for a wrong
# argument count, an unknown kind, or a commit that git cannot read.
set -eu

usage() {
  echo "usage: sh scripts/release-paths.sh <release|wiki-sync> <base> <head>" >&2
  exit 2
}

[ "$#" -eq 3 ] || usage

kind=$1
base=$2
head=$3

case $kind in
  release | wiki-sync) ;;
  *) usage ;;
esac

for rev in "$base" "$head"; do
  git rev-parse --verify --quiet "$rev^{commit}" > /dev/null || usage
done

permitted() {
  case $kind:$1 in
    release:*.md | release:plugin.toml | wiki-sync:docs/*) return 0 ;;
  esac
  return 1
}

paths=$(git -c core.quotePath=false diff --no-renames --name-only "$base" "$head")

refused=$(printf '%s\n' "$paths" | while IFS= read -r path; do
  [ -z "$path" ] || permitted "$path" || printf '%s\n' "$path"
done)

[ -n "$refused" ] || exit 0

count=$(printf '%s\n' "$refused" | wc -l | tr -d ' ')
echo "$kind: $count paths are not permitted"
printf '%s\n' "$refused"
exit 1
