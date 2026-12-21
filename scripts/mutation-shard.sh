#!/bin/sh
# Usage: sh scripts/mutation-shard.sh <index> <count>
# Prints the --mutate list of shard <index> (from 0) of <count> shards: the tracked files
# that the "mutate" globs of stryker.config.json select, largest first, dealt in turn to
# the shards. The shards of one commit together hold each file one time.
set -eu
usage() { echo "usage: sh scripts/mutation-shard.sh <index> <count>" >&2 && exit 2; }
[ $# = 2 ] && [ "$1" -ge 0 ] 2> /dev/null && [ "$2" -gt "$1" ] 2> /dev/null || usage
jq -r '.mutate[] | if startswith("!") then ":(glob,exclude)" + .[1:] else ":(glob)" + . end' stryker.config.json \
  | xargs git ls-files --format='%(objectsize) %(path)' -- \
  | LC_ALL=C sort -k1,1nr -k2,2 \
  | awk -v i="$1" -v n="$2" '(NR - 1) % n == i { printf "%s%s", sep, $2; sep = "," } END { print "" }'
