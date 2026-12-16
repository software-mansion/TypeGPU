import { readFileSync } from 'node:fs';
import { serve } from 'tsflavor/protocol';
import { transform } from './transform.ts';

if (process.argv[2] === '--print') {
  process.stdout.write(transform(readFileSync(0, 'utf8')).text);
} else if (process.argv.length === 2) {
  serve('tgpu', () => (source) => transform(source));
} else {
  console.error('usage: node dist/main.js [--print < file.tgpu]');
  process.exitCode = 1;
}
