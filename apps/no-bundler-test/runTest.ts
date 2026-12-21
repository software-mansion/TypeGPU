/**
 * Loads the packed `typegpu` package in a headless browser, without a bundler, through the import
 * map from the "Using TypeGPU without a bundler" section of the docs.
 *
 * Steps:
 * 1. Prepares `tinyest` and `typegpu` for publishing and packs them, like a release would.
 * 2. Installs the tarballs with npm, which also pulls their dependencies from the registry.
 * 3. Serves that `node_modules` next to a page that uses the import map from the docs, once with
 *    `#env` pointing at `env.prod.js` (as written in the docs), and once at `env.dev.js`.
 * 4. Opens the page in headless Chrome, and checks what the page reported and which files it fetched.
 *
 * Chrome is looked up in `CHROME_PATH`, then in the usual install locations.
 */

import { execFile, execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const repoRoot = path.resolve(import.meta.dirname, '../..');
const docsPage = path.join(repoRoot, 'apps/typegpu-docs/src/content/docs/getting-started.mdx');
const packages = ['tinyest', 'typegpu'];

function findChrome(): string {
  const candidates = [
    process.env.CHROME_PATH,
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ];
  const found = candidates.find((candidate) => candidate && fs.existsSync(candidate));
  if (!found) {
    throw new Error('Could not find Chrome, set CHROME_PATH to its executable');
  }
  return found;
}

function run(cmd: string, args: string[], cwd: string, env?: NodeJS.ProcessEnv) {
  console.log(`$ ${cmd} ${args.join(' ')}`);
  execFileSync(cmd, args, { cwd, stdio: 'inherit', env: { ...process.env, ...env } });
}

/** The import map snippet from the docs, so that this test breaks when the docs go stale. */
function readDocsImportMap(): string {
  const mdx = fs.readFileSync(docsPage, 'utf-8');
  const match = mdx.match(/<script type="importmap">[\s\S]*?<\/script>/);
  if (!match) {
    throw new Error(`Could not find an import map in ${docsPage}`);
  }
  return match[0];
}

function packAndInstall(workDir: string): string {
  const tarballDir = path.join(workDir, 'tarballs');
  fs.mkdirSync(tarballDir);

  // Same steps as `scripts/publish-pkg-pr.ts`, building the `dist` package.json among others
  run(
    'pnpm',
    [
      ...packages.flatMap((name) => ['--filter', name]),
      'run',
      'prepublishOnly',
      '--skip-publish-tag-check',
    ],
    repoRoot,
    { SKIP_TESTS: 'true' },
  );
  for (const name of packages) {
    run('pnpm', ['pack', '--pack-destination', tarballDir], path.join(repoRoot, 'packages', name));
  }

  const siteDir = path.join(workDir, 'site');
  fs.mkdirSync(siteDir);
  const dependencies = Object.fromEntries(
    fs.readdirSync(tarballDir).map((file) => {
      const name = packages.find((pkg) => file.startsWith(`${pkg}-`));
      if (!name) {
        throw new Error(`Unexpected tarball: ${file}`);
      }
      return [name, `file:${path.join(tarballDir, file)}`];
    }),
  );
  fs.writeFileSync(
    path.join(siteDir, 'package.json'),
    JSON.stringify({ name: 'no-bundler-site', private: true, dependencies }, undefined, 2),
  );
  run('npm', ['install', '--no-audit', '--no-fund', '--ignore-scripts'], siteDir);

  return siteDir;
}

function pageHtml(importMap: string): string {
  return `<!doctype html>
<meta charset="utf-8">
<title>TypeGPU without a bundler</title>
${importMap}
<pre id="result">pending</pre>
<script type="module">
  const out = document.getElementById('result');
  try {
    const { tgpu, d } = await import('typegpu');
    const [data, std, common] = await Promise.all([
      import('typegpu/data'),
      import('typegpu/std'),
      import('typegpu/common'),
    ]);
    const double = tgpu.fn([d.f32], d.f32)('(x: f32) -> f32 { return x * 2.0; }');
    const wgsl = tgpu.resolve([double]);
    const checks = {
      'tgpu.fn': typeof tgpu.fn === 'function',
      'typegpu/data': typeof data.vec3f === 'function',
      'typegpu/std': typeof std.mix === 'function',
      'typegpu/common': Object.keys(common).length > 0,
      'tgpu.resolve': wgsl.includes('x * 2.0'),
    };
    const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
    out.textContent = failed.length === 0 ? 'ok' : 'failed checks: ' + failed.join(', ');
  } catch (error) {
    out.textContent = 'error: ' + error.name + ': ' + error.message;
  }
</script>
<script>
  // Import map and module resolution errors don't reach the try/catch above
  addEventListener('error', (event) => {
    document.getElementById('result').textContent = 'error: ' + event.message;
  });
</script>
`;
}

const contentTypes: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.json': 'application/json',
};

async function serve(rootDir: string, requested: string[]) {
  const server = http.createServer((req, res) => {
    const urlPath = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
    requested.push(urlPath);
    const filePath = path.join(rootDir, urlPath === '/' ? 'index.html' : urlPath);
    if (
      !filePath.startsWith(rootDir) ||
      !fs.existsSync(filePath) ||
      fs.statSync(filePath).isDirectory()
    ) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {
      'content-type': contentTypes[path.extname(filePath)] ?? 'application/octet-stream',
    });
    fs.createReadStream(filePath).pipe(res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Server has no port');
  }
  return { server, url: `http://127.0.0.1:${address.port}/` };
}

async function loadPage(chrome: string, url: string, userDataDir: string): Promise<string> {
  const { stdout } = await execFileAsync(
    chrome,
    [
      '--headless',
      '--no-sandbox',
      '--disable-gpu',
      `--user-data-dir=${userDataDir}`,
      '--virtual-time-budget=10000',
      '--dump-dom',
      url,
    ],
    { timeout: 60_000 },
  );
  const result = stdout.match(/<pre id="result">([\s\S]*?)<\/pre>/)?.[1];
  if (result === undefined) {
    throw new Error(`The page didn't render a result:\n${stdout}`);
  }
  return result;
}

const variants = [
  { name: 'production', envFile: 'env.prod.js' },
  { name: 'development', envFile: 'env.dev.js' },
];

async function main() {
  const chrome = findChrome();
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'typegpu-no-bundler-'));
  const siteDir = packAndInstall(workDir);

  const docsImportMap = readDocsImportMap();
  if (!docsImportMap.includes('shared/env.prod.js')) {
    throw new Error("The import map in the docs doesn't point `#env` at `shared/env.prod.js`");
  }

  const failures: string[] = [];
  for (const variant of variants) {
    const importMap = docsImportMap.replace('shared/env.prod.js', `shared/${variant.envFile}`);
    fs.writeFileSync(path.join(siteDir, 'index.html'), pageHtml(importMap));

    const requested: string[] = [];
    const { server, url } = await serve(siteDir, requested);
    try {
      const result = await loadPage(chrome, url, path.join(workDir, `chrome-${variant.name}`));
      const envFiles = requested
        .filter((file) => file.startsWith('/node_modules/typegpu/shared/env'))
        .map((file) => path.basename(file));

      console.log(`\n[${variant.name}] result: ${result}`);
      console.log(`[${variant.name}] env modules fetched: ${envFiles.join(', ') || '(none)'}`);

      if (result !== 'ok') {
        failures.push(`${variant.name}: ${result}`);
      }
      if (envFiles.length !== 1 || envFiles[0] !== variant.envFile) {
        failures.push(
          `${variant.name}: expected only ${variant.envFile} to be fetched, got: ${envFiles.join(', ') || '(none)'}`,
        );
      }
    } finally {
      server.close();
    }
  }

  fs.rmSync(workDir, { recursive: true, force: true });

  if (failures.length > 0) {
    console.error(
      `\nTypeGPU failed to load without a bundler:\n${failures.map((f) => `- ${f}`).join('\n')}`,
    );
    process.exit(1);
  }
  console.log('\nTypeGPU loads without a bundler 🎉');
}

await main();
