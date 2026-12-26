#!/bin/sh
# Runs all cases in three processes
cd "$(dirname "$0")" || exit 1
out=$(mktemp -d)
for i in 1 2 3; do node run.ts "$@" --shard $i/3 > "$out/$i" 2>&1 & done
wait
cat "$out"/1 "$out"/2 "$out"/3
rm -r "$out"
