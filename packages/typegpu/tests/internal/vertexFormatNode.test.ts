import { describe, expect, it } from 'vitest';
import { formatToWGSLType } from '../../src/data/vertexFormatData.ts';
import { vertexFormats, vertexFormatNode } from '../../src/shared/vertexFormat.ts';
import * as wgsir from '../../src/wgsir/index.ts';

describe('vertexFormatNode', () => {
  it('agrees with formatToWGSLType for every vertex format', () => {
    for (const format of vertexFormats) {
      expect([format, vertexFormatNode(format)]).toStrictEqual([
        format,
        wgsir.nodeOf(formatToWGSLType[format]),
      ]);
    }
  });
});
