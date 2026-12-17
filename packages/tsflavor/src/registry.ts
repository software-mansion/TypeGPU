import { readFileSync } from 'node:fs';
import { createRequire, findPackageJSON } from 'node:module';
import { resolve } from 'node:path';
import type { Flavor } from './index.ts';

export type Options = { flavors?: readonly string[] | Record<string, string> };

export interface Flavors {
  enabled: ReadonlyMap<string, Flavor>;
  directives: ReadonlyMap<string, Flavor>;
  missingDirective(name: string): string | undefined;
  missingMacro(name: string): string;
}

// These are discovery hints, never module specifiers to execute.
const known = new Map([
  ['use gpu', '@typegpu/content-mapper'],
  ['use tsover', 'tsover'],
  ['use comptime', 'comptime'],
]);

interface Manifest {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  tsflavor?: { directives?: Record<string, string> };
}

function manifest(name: string, config: string): Manifest | undefined {
  try {
    const file = findPackageJSON(name, config);
    if (file?.endsWith('package.json')) return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    // An optional dependency may be missing or only partially installed.
    // Discovery must not break unrelated files during package installation.
  }
  return undefined;
}

// Do not import dependency entry points, even to discover their metadata.
// Use the nearest package's direct dependencies, including packages which
// don't export their package.json subpath.
function advertised(config: string) {
  const hints = new Map<string, Set<string>>();
  const pkg = manifest('./', config);
  if (!pkg) return hints;
  const deps = {
    ...pkg.dependencies,
    ...pkg.devDependencies,
    ...pkg.peerDependencies,
    ...pkg.optionalDependencies,
  };
  for (const dep of Object.keys(deps)) {
    if (!packageName.test(dep)) continue;
    const entries = manifest(dep, config)?.tsflavor?.directives;
    for (const [directive, target] of Object.entries(entries ?? {})) {
      if (typeof target !== 'string' || !packageName.test(target)) continue;
      const owners = hints.get(directive) ?? new Set<string>();
      owners.add(target);
      hints.set(directive, owners);
    }
  }
  return hints;
}

const packageName = /^(?:@[\w.-]+\/)?[\w-][\w.-]*$/;

export function loadFlavors(configFileName: string, options?: unknown): Flavors {
  const config = resolve(configFileName || 'tsconfig.json');
  const require = createRequire(config);
  const entries = (options as Options | undefined)?.flavors ?? [];
  if (typeof entries !== 'object') throw new Error('Expected tsflavor options.flavors');
  const pairs = Array.isArray(entries)
    ? entries.map((name) => [name, name + '/$tsflavor'] as const)
    : Object.entries(entries);
  const enabled = new Map<string, Flavor>();
  const directives = new Map<string, Flavor>();
  for (const [name, specifier] of pairs) {
    if (typeof name !== 'string' || !packageName.test(name) || typeof specifier !== 'string')
      throw new Error('Invalid flavor registration: ' + name);
    // This is the only module load. Only explicit project configuration
    // can provide the specifier, never imports, directives or manifests.
    const flavor: Flavor = require(specifier).default;
    if (!flavor?.directives && !flavor?.macros)
      throw new Error(specifier + ' must default-export a flavor with directives or macros');
    for (const directive of Object.keys(flavor.directives ?? {})) {
      const current = directives.get(directive);
      if (current && current !== flavor)
        throw new Error('Conflicting flavors for "' + directive + '"');
      directives.set(directive, flavor);
    }
    enabled.set(name, flavor);
  }

  let hints: ReturnType<typeof advertised> | undefined;
  function missing(usage: string, name: string) {
    const hint = manifest(name, config)
      ? 'Enable it in tsflavor options.flavors.'
      : 'The package is not installed.';
    return `${usage} requires the "${name}" flavor. ${hint}`;
  }
  return {
    enabled,
    directives,
    missingDirective(name) {
      hints ??= advertised(config);
      const candidates = hints.get(name);
      if (candidates && candidates.size > 1)
        return `Multiple packages advertise "${name}": ${[...candidates].join(', ')}. Configure one flavor explicitly.`;
      const owner = candidates?.values().next().value ?? known.get(name);
      return owner ? missing('"' + name + '"', owner) : undefined;
    },
    missingMacro(name) {
      if (!packageName.test(name)) return 'Macro imports require a package name before /$macro.';
      return missing('Import from "' + name + '/$macro"', name);
    },
  };
}
