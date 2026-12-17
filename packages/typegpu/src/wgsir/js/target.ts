import type { lowerRaw } from '../lowerRaw.ts';
import * as ir from '../index.ts';
import type { Target } from '../flatten/shared.ts';
import { lowerEntryIo } from '../passes/entryIo.ts';
import { removePointers } from '../passes/pointers.ts';
import { flattenLowered, originalRecords, trackCopies } from '../passes/flattenLowered.ts';
import { jsPrinter } from './printer.ts';

/** Pass lowerRaw explicitly for WGSL sources so pure TGSL users don't pay for the parser. */
export function createJsTarget(parse?: typeof lowerRaw): Target {
  return {
    languageKey: 'js',
    flatten(module, state) {
      const origins = new Map<ir.RootNode, ir.RootNode>();
      const parsed = parse?.(module, undefined, origins) ?? module;
      const fields = new Map<ir.ExternalValueNode, string>();
      const io = lowerEntryIo(parsed, {
        access(slot, _stage, direction) {
          const key = slot.member ?? slot.param?.[2] ?? 'value';
          const object = direction === 'in' ? '$input' : '$output';
          const field: ir.ExternalValueNode = [ir.externalValueKind, slot.type, object];
          fields.set(field, `${object}[${JSON.stringify(key)}]`);
          return field;
        },
      });
      const direct = removePointers(io.module);
      trackCopies(origins, io.copies);
      trackCopies(origins, direct.copies);
      const result = flattenLowered(
        jsPrinter(direct.byReference, fields),
        direct.module,
        state,
        origins,
      );
      return originalRecords(result, origins);
    },
  };
}

export const jsTarget: Target = /* @__PURE__ */ createJsTarget();
