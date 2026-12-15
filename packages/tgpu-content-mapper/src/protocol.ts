import { readSync, writeFileSync } from 'node:fs';
import { transform, type Output } from './transform.ts';

// TypeScript 7.1 Content Mappers use JSON-RPC framed with UTF-8 byte lengths,
// independent of the coordinate space negotiated for source mappings.
// This process only serves stdio. Blocking reads avoid scheduling a stream
// callback per frame. Reuse the buffer across edits, including pipelined input.
function* messages() {
  let buffer = Buffer.allocUnsafe(64 * 1024);
  let start = 0,
    end = 0;
  while (true) {
    let boundary = buffer.subarray(start, end).indexOf('\r\n\r\n');
    while (boundary === -1) {
      if (start) {
        end = buffer.copy(buffer, 0, start, end);
        start = 0;
      }
      if (end === buffer.length) throw new Error('Content mapper header too long');
      const n = readSync(0, buffer, end, buffer.length - end, null);
      if (!n) {
        if (end) throw new Error('Truncated content mapper header');
        return;
      }
      end += n;
      boundary = buffer.subarray(0, end).indexOf('\r\n\r\n');
    }
    const header = buffer.toString('ascii', start, start + boundary);
    const length = Number(/^Content-Length:[ \t]*(\d+)[ \t]*$/im.exec(header)?.[1]);
    if (!Number.isSafeInteger(length)) throw new Error('Invalid Content-Length');
    start += boundary + 4;
    if (end - start < length) {
      const target = length > buffer.length ? Buffer.allocUnsafe(length) : buffer;
      end = buffer.copy(target, 0, start, end);
      buffer = target;
      start = 0;
      while (end < length) {
        const n = readSync(0, buffer, end, length - end, null);
        if (!n) throw new Error('Truncated content mapper body');
        end += n;
      }
    }
    yield buffer.toString('utf8', start, start + length);
    start += length;
  }
}

// Both JS strings and Oxc's Node bindings use UTF-16. Only UTF-8-only hosts
// need a conversion table. Source ranges can move when specializing parameters.
function byteOffsets(text: string) {
  const offsets = new Uint32Array(text.length + 1);
  let i = 0,
    bytes = 0;
  for (const char of text) {
    i += char.length;
    bytes += Buffer.byteLength(char);
    offsets[i] = bytes;
  }
  return (index: number) => {
    const offset = offsets[index];
    if (offset === undefined) throw new RangeError('Invalid source mapping');
    return offset;
  };
}

function toUtf8(source: string, result: Output) {
  if (source.length === Buffer.byteLength(source)) return;
  const src = byteOffsets(source),
    dst = byteOffsets(result.text);
  for (const m of result.mappings) {
    const length = src(m[2] + m[3]) - src(m[2]);
    m[0] = dst(m[0]);
    m[2] = src(m[2]);
    m[1] = m[3] = length;
  }
}

type Request = {
  id?: string | number | null;
  method: string;
  params?: { positionEncodings?: string[]; content?: string };
};

class Session {
  private utf8 = false;

  handle(body: string) {
    let request: Request;
    try {
      request = JSON.parse(body);
    } catch {
      return { id: null, error: { code: -32700, message: 'Invalid JSON' } };
    }
    if (!request || typeof request !== 'object') {
      return { id: null, error: { code: -32600, message: 'Invalid request' } };
    }
    const { id, method, params } = request;
    if (id === undefined) return;
    switch (method) {
      case 'initialize': {
        const encodings = params?.positionEncodings ?? [];
        this.utf8 = !encodings.includes('utf-16');
        if (this.utf8 && !encodings.includes('utf-8')) {
          return { id, error: { code: -32602, message: 'Expected UTF-16 or UTF-8 offsets' } };
        }
        return {
          id,
          result: { positionEncoding: this.utf8 ? 'utf-8' : 'utf-16', diagnosticSource: 'tgpu' },
        };
      }
      case 'openProject':
        return { id, result: {} };
      case 'closeProject':
        return { id, result: null };
      case 'transform': {
        const source = params?.content;
        if (typeof source !== 'string')
          return { id, error: { code: -32602, message: 'Missing content' } };
        try {
          const output = transform(source);
          if (this.utf8) toUtf8(source, output);
          return { id, result: { extension: '.ts', ...output } };
        } catch (error) {
          return { id, error: { code: -32603, message: String(error) } };
        }
      }
      default:
        return { id, error: { code: -32601, message: 'Unknown method' } };
    }
  }
}

export function serve() {
  const session = new Session();
  for (const body of messages()) {
    const response = session.handle(body);
    if (!response) continue;
    const json = JSON.stringify({ jsonrpc: '2.0', ...response });
    writeFileSync(1, `Content-Length: ${Buffer.byteLength(json)}\r\n\r\n${json}`);
  }
}
