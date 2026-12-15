// Measure the protocol boundary, including JSON, pipes and response decoding.
// Pass another executable (e.g. a release build from the Rust revision) to compare.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const cases = [
  'example/flow.tgpu',
  'example/polymorphic.tgpu',
  '../typegpu-sdf/src/3d.ts',
  '../typegpu-sdf/src/jumpFlood.ts',
].map((path) => [path.split('/').pop(), readFileSync(path, 'utf8')]);
const command =
  process.argv.length > 2 ? process.argv.slice(2) : [process.execPath, 'dist/main.js'];

function client() {
  const child = spawn(command[0], command.slice(1), { stdio: ['pipe', 'pipe', 'inherit'] });
  const chunks = child.stdout[Symbol.asyncIterator]();
  let id = 0;
  async function request(method, params) {
    const body = JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params });
    child.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
    // Only one request outstanding, so no frame can contain the next reply.
    let bytes = Buffer.alloc(0);
    let offset = 0,
      end = 0;
    do {
      const { value, done } = await chunks.next();
      assert.ok(!done, 'Mapper exited without replying');
      bytes = bytes.length ? Buffer.concat([bytes, value]) : value;
      if (!offset) {
        const separator = bytes.indexOf('\r\n\r\n');
        if (separator < 0) continue;
        offset = separator + 4;
        end =
          offset + Number(/Content-Length: (\d+)/i.exec(bytes.toString('ascii', 0, separator))[1]);
      }
    } while (!end || bytes.length < end);
    const response = JSON.parse(bytes.toString('utf8', offset));
    assert.equal(response.id, id);
    assert.ok(!response.error, JSON.stringify(response.error));
    return response.result;
  }
  return {
    async start() {
      await request('initialize', { positionEncodings: ['utf-8', 'utf-16'] });
      await request('openProject', {
        projectHandle: 'p',
        configFileName: 'tsconfig.json',
        compilerOptions: {},
      });
    },
    transform: (fileName, content) =>
      request('transform', { projectHandle: 'p', fileName, content }),
    async close() {
      const exit = once(child, 'exit');
      await request('closeProject', { projectHandle: 'p' });
      child.stdin.end();
      assert.equal((await exit)[0], 0);
    },
  };
}

function report(label, times) {
  times.sort((a, b) => a - b);
  const p = (q) => times[Math.ceil(times.length * q) - 1].toFixed(3);
  console.log(`${label} (n=${times.length}) median ${p(0.5)} ms, p95 ${p(0.95)} ms`);
}

const cold = [];
for (let i = 0; i < 15; i++) {
  const start = performance.now();
  const mapper = client();
  await mapper.start();
  const result = await mapper.transform(...cases[0]);
  cold.push(performance.now() - start);
  assert.match(result.text, /__tgpu\.binary/);
  await mapper.close();
}
report('Startup through first flow.tgpu response', cold);
const mapper = client();
await mapper.start();
for (const [file, source] of cases) {
  const times = [];
  for (let i = 0; i < 550; i++) {
    const content = source + '\n// edit ' + i;
    const start = performance.now();
    const result = await mapper.transform(file, content);
    if (i >= 50) times.push(performance.now() - start);
    assert.match(result.text, /__tgpu\./);
    assert.ok(result.text.includes('// edit ' + i));
  }
  report(file, times);
}
await mapper.close();
