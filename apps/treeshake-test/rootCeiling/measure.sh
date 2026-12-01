#!/bin/zsh
# Upper bound of moving root methods to free functions (e.g. `createTexture(root, ...)`).
#
# Temporarily replaces the given groups of TgpuRootImpl methods with stubs, builds typegpu with
# plain tsc (no version inlining, so compare only against a "" run), measures the given
# scenarios, and restores init.ts. Bundles that use a stubbed method would crash at runtime;
# only stub features the scenario doesn't call.
#
# Usage: ./measure.sh "<group,group,...>" <scenario>...
#   groups: render, compute, texture, sampler, querySet, encoder
#   e.g.   ./measure.sh "" buffersOnly && ./measure.sh "render,compute" buffersOnly
HERE=${0:A:h}
R=${HERE:h:h:h}
F=$R/packages/typegpu/src/core/root/init.ts
BACKUP=$(mktemp)
cp $F $BACKUP
trap 'cp $BACKUP $F' EXIT
python3 $HERE/stubRootMethods.py $F "$1"
(cd $R/packages/typegpu && npx tsc -p tsconfig.build.json >/dev/null 2>&1; true)
cp $BACKUP $F
cd $HERE/..
shift
for s in "$@"; do printf "%-16s " $s; node analyze.ts $s 0 2>/dev/null | grep total; done
echo "Note: dist/ is now a stub build. Run 'pnpm --filter typegpu build' before other measurements."
