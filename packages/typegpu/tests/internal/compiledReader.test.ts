import { afterEach, describe, expect } from 'vitest';
import { d, readFromArrayBuffer, setGlobalJITPreference } from 'typegpu';
import { it } from 'typegpu-testing-utility';
import { getCompiledReader } from '../../src/data/compiledIO.ts';

const hasFloat16 = 'getFloat16' in DataView.prototype;

describe('compiled reader', () => {
  const Inner = d.struct({ a: d.vec2u, b: d.arrayOf(d.f32, 2) });
  const schemas = {
    scalars: d.arrayOf(d.i32, 5),
    vectors: d.struct({ a: d.vec2f, b: d.vec3i, c: d.vec4u, d: d.vec3f }),
    halves: d.struct({ a: d.f16, b: d.vec3h, c: d.vec2h }),
    matrices: d.struct({ a: d.mat2x2f, b: d.mat3x3f, c: d.mat4x4f }),
    nested: d.arrayOf(d.struct({ list: d.arrayOf(Inner, 2), other: d.arrayOf(d.vec3f, 3) }), 2),
    attributes: d.struct({ a: d.align(32, d.u32), b: d.size(24, d.vec2f), c: d.atomic(d.u32) }),
    packed: d.unstruct({ a: d.unorm8x4, b: d.float32x2 }),
  };
  // Packed formats, and halves where DataView cannot read them, keep the default reader
  const compiles = (name: string) => name !== 'packed' && (name !== 'halves' || hasFloat16);

  afterEach(() => {
    setGlobalJITPreference('auto');
  });

  it.each(Object.entries(schemas))('matches the default reader for %s', (name, schema) => {
    expect(getCompiledReader(schema) !== null).toBe(compiles(name));

    const offset = 16;
    const buffer = new ArrayBuffer(offset + d.sizeOf(schema));
    new Uint8Array(buffer).forEach((_, i, bytes) => {
      bytes[i] = (i * 7) % 60;
    });

    const compiled = readFromArrayBuffer(buffer, schema, offset);
    setGlobalJITPreference('disabled');
    expect(compiled).toStrictEqual(readFromArrayBuffer(buffer, schema, offset));
  });

  it.each([NaN, Infinity, -Infinity])('rejects %s like the default reader', (value) => {
    const buffer = new Float32Array([0, 0, value, 0, 1, 2, value, 4]).buffer;
    for (const schema of [d.struct({ a: d.u32, v: d.vec4f }), d.mat2x2f]) {
      setGlobalJITPreference('auto');
      expect(() => readFromArrayBuffer(buffer, schema)).toThrow();
      setGlobalJITPreference('disabled');
      expect(() => readFromArrayBuffer(buffer, schema)).toThrow();
    }
  });

  it.each([
    ['mat3x3f, whose last padding word is read', d.mat3x3f],
    ['vec3f array, whose last padding is skipped', d.arrayOf(d.vec3f, 2)],
    ['struct with trailing padding', d.struct({ a: d.u32, b: d.vec3f })],
  ] as const)('accepts and rejects short buffers like the default reader: %s', (_, schema) => {
    const read = (bytes: number) => {
      try {
        return readFromArrayBuffer(new ArrayBuffer(bytes), schema);
      } catch (error) {
        return error instanceof RangeError ? 'RangeError' : error;
      }
    };
    const sizes = Array.from({ length: 4 }, (_, i) => d.sizeOf(schema) - 4 * i);
    const compiled = sizes.map(read);
    setGlobalJITPreference('disabled');
    expect(compiled).toStrictEqual(sizes.map(read));
    expect(compiled).toContain('RangeError');
  });
});
