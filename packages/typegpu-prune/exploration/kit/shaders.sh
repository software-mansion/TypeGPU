#!/bin/sh
# Shows how the shaders of one case differ from the ones of full TypeGPU
cd "$(dirname "$0")" || exit 1
dir=$(node run.ts "$@" --keep 2>/dev/null | tail -1)
case "$dir" in */.run-*) ;; *) exit 1 ;; esac
cat > "$dir/dump.ts" <<'TS'
import { writeFileSync } from 'node:fs';
import { installMockGpu } from '../../../test/utils/mockGpu.ts';
const [dir, name] = process.argv.slice(2);
const log = installMockGpu();
await import(`${dir}/${name}.mjs`);
await (globalThis as { result?: unknown }).result;
const code = log.filter(({ kind }) => kind === 'shaderModule').map(({ desc }) => desc.code);
writeFileSync(
  `${dir}/${name}.wgsl`,
  code.map((text: string) => text.replace(/\/\/.*$/gm, '').replace(/\s+/g, '').replace(/[;{}]/g, '$&\n')).join('\n---\n'),
);
process.exit(0);
TS
for name in dev pruned; do node "$dir/dump.ts" "$dir/0" $name 2>/dev/null & done
wait
diff "$dir/0/dev.wgsl" "$dir/0/pruned.wgsl"
rm -r "$dir"
