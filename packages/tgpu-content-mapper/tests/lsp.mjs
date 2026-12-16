import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { once } from 'node:events';

export async function withServer(file, run) {
  const child = spawn(process.execPath, ['node_modules/ts-native/bin/tsc', '--lsp', '--stdio'], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  // The RC writes "context canceled" to stderr even on a normal shutdown.
  child.stderr.on('data', (chunk) => {
    if (chunk.toString().trim() !== 'context canceled') process.stderr.write(chunk);
  });
  const pending = new Map();
  let buffer = Buffer.alloc(0);
  let nextId = 0;
  function send(message) {
    const body = JSON.stringify({ jsonrpc: '2.0', ...message });
    child.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  }
  function request(method, params) {
    return new Promise((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, ({ result, error }) => {
        pending.delete(id);
        if (error) reject(new Error(JSON.stringify(error)));
        else resolve(result);
      });
      send({ id, method, params });
    });
  }
  child.stdout.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (true) {
      const end = buffer.indexOf('\r\n\r\n');
      if (end < 0) return;
      const length = Number(/Content-Length: (\d+)/i.exec(buffer.toString('ascii', 0, end))[1]);
      if (buffer.length < end + 4 + length) return;
      const msg = JSON.parse(buffer.toString('utf8', end + 4, end + 4 + length));
      buffer = buffer.subarray(end + 4 + length);
      if (msg.method) {
        if (msg.id != null) send({ id: msg.id, result: null });
      } else pending.get(msg.id)?.(msg);
    }
  });
  const timer = setTimeout(() => {
    child.kill();
    throw new Error('Language server timed out');
  }, 20000);
  const uri = pathToFileURL(file).href;
  const text = readFileSync(file, 'utf8');
  function positionOf(source, token, offset = 0) {
    const index = source.indexOf(token);
    assert.notEqual(index, -1, token);
    const lines = source.slice(0, index + offset).split('\n');
    return { line: lines.length - 1, character: lines.at(-1).length };
  }
  async function checkHover(source, token, expected, offset = 0, document = uri) {
    const position = positionOf(source, token, offset);
    const hover = await request('textDocument/hover', {
      textDocument: { uri: document },
      position,
    });
    const actual = hover?.contents.value;
    assert.ok(actual?.includes(expected), `Hover on ${token}: expected ${expected}, got ${actual}`);
    assert.ok(!actual.includes('@typegpu/content-mapper'), actual);
    assert.ok(!actual.includes('__tgpu'), actual);
  }

  try {
    const rootUri = pathToFileURL('.').href;
    const capabilities = await request('initialize', {
      processId: process.pid,
      rootUri,
      workspaceFolders: [{ uri: rootUri, name: 'example' }],
      capabilities: { textDocument: { hover: { contentFormat: ['markdown'] } } },
      initializationOptions: { runExternalCode: true },
    });
    console.log(capabilities.serverInfo);
    send({ method: 'initialized', params: {} });
    send({
      method: 'textDocument/didOpen',
      params: {
        textDocument: {
          uri,
          languageId: file.endsWith('.tsfx') ? 'typescriptreact' : 'typescript',
          version: 1,
          text,
        },
      },
    });
    await run({ uri, text, send, request, positionOf, checkHover });
    await request('shutdown');
    send({ method: 'exit' });
    await once(child, 'exit');
  } finally {
    clearTimeout(timer);
    child.kill();
  }
}
