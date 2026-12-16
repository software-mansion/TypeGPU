import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import MagicString from 'magic-string';
import type { Plugin } from 'vite';
import { emit, loadFlavors, type Flavors, type Options } from './index.ts';

// Supply ordinary .ts/.tsx module ids so later plugins (including TypeGPU)
// see the expanded TypeScript before Vite strips types or lowers JSX.
export default function tsflavor(options: Options): Plugin {
  const sources = new Map<string, string>();
  let flavors: Flavors;
  return {
    name: 'tsflavor',
    enforce: 'pre',
    configResolved(config) {
      flavors = loadFlavors(resolve(config.root, 'tsconfig.json'), options);
    },
    async resolveId(id, importer) {
      if (!/\.tsfx?$/.test(id)) return;
      const resolved = await this.resolve(id, importer, { skipSelf: true });
      if (!resolved || resolved.external) return;
      const virtual = resolved.id + (id.endsWith('.tsfx') ? '.tsx' : '.ts');
      sources.set(virtual, resolved.id);
      return virtual;
    },
    async load(id) {
      const file = sources.get(id);
      if (!file) return;
      this.addWatchFile(file);
      const source = await readFile(file, 'utf8');
      const { edits, diagnostics } = emit(source, file, flavors);
      const error = diagnostics[0];
      if (error) this.error({ message: error.messageText, id: file, pos: error.start });
      const code = new MagicString(source);
      for (const { start, end, text } of edits) {
        if (start === end) code.appendLeft(start, text);
        else code.overwrite(start, end, text);
      }
      return {
        code: code.toString(),
        map: code.generateMap({ source: file, includeContent: true, hires: 'boundary' }),
      };
    },
  };
}
