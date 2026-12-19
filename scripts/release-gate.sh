#!/bin/sh
# Usage: sh scripts/release-gate.sh <commit> <owner/name>
# Exits 0 only when the newest "Mutation testing" check run of <commit> is a success.
# Waits for that run first when it is still in progress.
set -eu

if [ "$#" -ne 2 ]; then
  echo "usage: sh scripts/release-gate.sh <commit> <owner/name>" >&2
  exit 2
fi

commit=$1
repo=$2
check="Mutation testing"

newest() {
  gh api "repos/$repo/commits/$commit/check-runs?check_name=Mutation%20testing&filter=all&per_page=100" \
    --jq '.check_runs | sort_by(.started_at) | last // empty | "\(.id) \(.status) \(.conclusion // "none") \(.details_url)"'
}

run=$(newest)

if [ -z "$run" ]; then
  echo "commit $commit: no \"$check\" check run"
  exit 1
fi

read -r id status conclusion details <<EOF
$run
EOF

if [ "$status" != completed ]; then
  workflow_run=$(printf '%s\n' "$details" | sed -n 's|.*/actions/runs/\([0-9]*\).*|\1|p')
  echo "commit $commit: \"$check\" is $status, waiting for run $workflow_run"
  gh run watch "$workflow_run" --repo "$repo" > /dev/null || true
  conclusion=$(gh api "repos/$repo/check-runs/$id" --jq '.conclusion // "none"')
fi

echo "commit $commit: \"$check\" $conclusion"
[ "$conclusion" = success ]
