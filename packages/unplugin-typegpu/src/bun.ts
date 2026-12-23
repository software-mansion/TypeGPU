import { getEarlyPruneRegex, resolveOptions, type Options } from './core/common.ts';
import { unpluginFactory } from './core/factory.ts';
import { createFilterForId } from './core/filter.ts';
import type { UnpluginBuildContext, UnpluginContext } from 'unplugin';

export default (rawOptions?: Options): Bun.BunPlugin => {
  const options = resolveOptions(rawOptions);
  const earlyPruneRegex = getEarlyPruneRegex(options.unstable_obfuscate);
  const include = options.include;
  if (!(include instanceof RegExp)) {
    throw new Error(
      `Unsupported 'include' options in Bun plugin. Please provide a single regular expression`,
    );
  }

  const rawPlugin = unpluginFactory(rawOptions, { framework: 'bun' });
  const filter = createFilterForId(rawPlugin.transform.filter.id);
  const transformContext = {
    warn: (message: string) => console.warn(`[unplugin-typegpu] ${message}`),
  } as UnpluginBuildContext & UnpluginContext;

  return {
    name: 'unplugin-typegpu',
    setup(build) {
      build.onLoad({ filter: include }, async (args) => {
        const codeIn = await Bun.file(args.path).text();

        if (filter && !filter(args.path)) {
          return {
            contents: codeIn,
            loader: args.loader,
          };
        }

        // Pruning early before more expensive operations
        if (options.earlyPruning && earlyPruneRegex.every((pattern) => !pattern.test(codeIn))) {
          return {
            contents: codeIn,
            loader: args.loader,
          };
        }

        const result = rawPlugin.transform.handler.call(transformContext, codeIn, args.path);

        return {
          contents: result?.code ?? codeIn,
          loader: args.loader,
        };
      });
    },
  };
};
