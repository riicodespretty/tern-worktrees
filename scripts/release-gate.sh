#!/bin/sh
# Usage: sh scripts/release-gate.sh <commit> <owner/name>
# First waits for each unfinished run of ci.yml on develop for <commit>, other
# than the run of GITHUB_RUN_ID. When it finds no such run and no
# "Mutation testing" check run, it looks again every 10 s, at most 12 times,
# and waits for a run that a look finds. Then exits 0 only when the newest
# completed "Mutation testing" check run of <commit> that did not skip is a
# success.
set -eu

usage() {
  echo "usage: sh scripts/release-gate.sh <commit> <owner/name>" >&2
  exit 2
}

[ "$#" -eq 2 ] || usage

commit=$1
repo=$2

case $commit in
  '' | *[!0-9a-f]*) usage ;;
esac
if [ "${#commit}" -lt 7 ] || [ "${#commit}" -gt 40 ]; then
  usage
fi

case $repo in
  */*/* | /* | */ | .* | */.* | *[!A-Za-z0-9_./-]*) usage ;;
  */*) ;;
  *) usage ;;
esac

own=${GITHUB_RUN_ID:-}
case $own in
  *[!0-9]*) own= ;;
esac

check="Mutation testing"

unfinished_runs() {
  gh api --paginate "repos/$repo/actions/runs?head_sha=$commit&branch=develop&per_page=100" \
    --jq ".workflow_runs[] | select(.path == \".github/workflows/ci.yml\" and .status != \"completed\" and (.id | tostring) != \"$own\") | .id"
}

check_runs() {
  gh api --paginate "repos/$repo/commits/$commit/check-runs?check_name=Mutation%20testing&filter=all&per_page=100" \
    --jq '.check_runs[] | select(.app.slug == "github-actions" and .conclusion != "skipped") | "\(.started_at // "-") \(.status) \(.conclusion // "none")"'
}

watch_unfinished() {
  waited=
  for run_id in $(unfinished_runs); do
    waited=yes
    echo "commit $commit: waiting for CI run $run_id"
    gh run watch "$run_id" --repo "$repo" --exit-status > /dev/null || true
  done
}

looks=12
look=0

watch_unfinished
runs=$(check_runs)

while [ -z "$runs" ] && [ -z "$waited" ] && [ "$look" -lt "$looks" ]; do
  look=$((look + 1))
  echo "commit $commit: waiting for a CI run on develop ($look of $looks)"
  sleep 10
  watch_unfinished
  runs=$(check_runs)
done

if [ -z "$runs" ]; then
  echo "commit $commit: no \"$check\" check run that ran"
  exit 1
fi

pending=$(printf '%s\n' "$runs" | awk '$2 != "completed"')
if [ -n "$pending" ]; then
  echo "commit $commit: \"$check\" did not finish: $pending"
  exit 1
fi

conclusion=$(printf '%s\n' "$runs" | sort | tail -n 1 | awk '{ print $3 }')
echo "commit $commit: \"$check\" $conclusion"
[ "$conclusion" = success ]
