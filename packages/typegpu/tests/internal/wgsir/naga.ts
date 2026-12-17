import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function findNaga(): boolean {
  try {
    execFileSync('naga', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

export const hasNaga = findNaga();

/** Validates WGSL with Naga. Returns the diagnostic, or `undefined` when the code is valid. */
export function naga(code: string): string | undefined {
  const dir = mkdtempSync(join(tmpdir(), 'wgsir-naga-'));
  const file = join(dir, 'module.wgsl');
  try {
    writeFileSync(file, code);
    execFileSync('naga', [file], { stdio: 'pipe' });
    return undefined;
  } catch (error) {
    const { stderr, stdout } = error as { stderr?: Buffer; stdout?: Buffer };
    return `${stderr?.toString() ?? ''}${stdout?.toString() ?? ''}` || String(error);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Validates many modules, `parallel` Naga processes at a time. */
export async function nagaAll(
  codes: readonly string[],
  parallel = 6,
): Promise<(string | undefined)[]> {
  const dir = mkdtempSync(join(tmpdir(), 'wgsir-naga-'));
  const results: (string | undefined)[] = codes.map(() => undefined);
  let next = 0;
  const worker = async () => {
    while (next < codes.length) {
      const index = next++;
      const file = join(dir, `${index}.wgsl`);
      writeFileSync(file, codes[index] as string);
      results[index] = await new Promise<string | undefined>((resolve) => {
        execFile('naga', [file], (error, stdout, stderr) => {
          resolve(error ? `${stderr}${stdout}` || error.message : undefined);
        });
      });
    }
  };
  try {
    await Promise.all(Array.from({ length: parallel }, worker));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return results;
}
