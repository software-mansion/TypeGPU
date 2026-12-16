import * as wgsir from '../wgsir/index.ts';
import { WgslTypeError } from '../errors.ts';
import { validateProp } from '../nameUtils.ts';
import { getName, setName } from '../shared/meta.ts';
import { $gpuCallable, $gpuCallableStrictSignature, $internal } from '../shared/symbols.ts';
import { tryConvertSnippet } from '../tgsl/conversion.ts';
import { isWgslBuffer } from './buffer.ts';
import { undecorate } from './dataTypes.ts';
import { schemaCallWrapper } from './schemaCallWrapper.ts';
import { isRuntimeSized } from './sizeOf.ts';
import { fallthroughCopyOrigin, rsnip } from './snippet.ts';
import type { AnyWgslData, BaseData, WgslStruct } from './wgslTypes.ts';
import { isWgslStruct } from './wgslTypes.ts';
import { structNodeOf, defineLazyWgsirNode } from './wgsirNode.ts';

// ----------
// Public API
// ----------

/**
 * Creates a struct schema that can be used to construct GPU buffers.
 * Ensures proper alignment and padding of properties (as opposed to a `d.unstruct` schema).
 * The order of members matches the passed in properties object.
 *
 * @example
 * const CircleStruct = d.struct({ radius: d.f32, pos: d.vec3f });
 *
 * @param props Record with `string` keys and `TgpuData` values,
 * each entry describing one struct member.
 */
/*#__NO_SIDE_EFFECTS__*/
export function struct<TProps extends Record<string, AnyWgslData>>(
  props: TProps,
): WgslStruct<TProps> {
  if (Object.keys(props).length === 0) {
    throw new Error('Cannot create struct schema with no properties.');
  }
  for (const [key, prop] of Object.entries(props)) {
    const inner = undecorate(prop);
    if (isWgslBuffer(inner)) {
      throw new Error(
        `Cannot use d.${inner} as struct property '${key}', buffers can only be whole variables.`,
      );
    }
  }

  return INTERNAL_createStruct(props, false);
}

/**
 * Creates a schema for one of WGSL's predeclared result structs (e.g. of `frexp`), which can't
 * be spelled out in WGSL. In the IR, it's a struct wrapped in an intrinsic type node, with
 * `intrinsicName` (its name in the WGSL spec, e.g. `'__frexp_result_f32'`) as the name hint.
 */
/*#__NO_SIDE_EFFECTS__*/
export function abstruct<TProps extends Record<string, AnyWgslData>>(
  intrinsicName: string,
  props: TProps,
): WgslStruct<TProps> {
  const schema = INTERNAL_createStruct(props, true);
  // Shadows the lazy struct node getter on the prototype, and caches the node just like it
  defineLazyWgsirNode(schema, (abstruct): wgsir.IntrinsicTypeNode | undefined => {
    const structNode = structNodeOf(intrinsicName, abstruct.propTypes);
    return structNode === undefined ? undefined : [wgsir.intrinsicTypeKind, structNode];
  });
  return schema;
}

// --------------
// Implementation
// --------------

export function INTERNAL_createStruct<TProps extends Record<string, BaseData>>(
  props: TProps,
  isAbstruct: boolean,
): WgslStruct<TProps> {
  const length = Object.entries(props).length;
  Object.entries(props).forEach(([key, schema], index) => {
    const result = validateProp(key);
    if (!result.success) {
      throw new Error(`Invalid property key '${key}'${result.error ? `: ${result.error}` : ''}`);
    }

    if (isRuntimeSized(schema)) {
      if (isWgslStruct(undecorate(schema))) {
        throw new Error(`Cannot nest runtime sized structs (property '${key}').`);
      }
      if (index !== length - 1) {
        throw new Error(
          `Runtime sized property can only be the last property (property '${key}').`,
        );
      }
    }
  });

  // In the schema call, create and return a deep copy
  // by wrapping all the values in corresponding schema calls.
  const structSchema = (instanceProps?: TProps) =>
    Object.fromEntries(
      Object.entries(props).map(([key, schema]) => [
        key,
        schemaCallWrapper(schema, instanceProps?.[key]),
      ]),
    );

  Object.setPrototypeOf(structSchema, WgslStructImpl);
  structSchema.propTypes = props;
  Object.defineProperty(structSchema, $internal, {
    value: {
      isAbstruct,
    },
  });

  return structSchema as WgslStruct<TProps>;
}

const WgslStructImpl = {
  type: 'struct',

  $name(label: string) {
    setName(this, label);
    return this as WgslStruct;
  },

  toString(): string {
    return `struct:${getName(this) ?? '<unnamed>'}`;
  },

  get [$gpuCallableStrictSignature]() {
    return { argTypes: [this as WgslStruct], returnType: this as WgslStruct };
  },

  [$gpuCallable](ctx, args) {
    if (args.length > 1) {
      throw new WgslTypeError('Struct schemas should always be called with at most 1 argument');
    }

    // No arguments `Struct()`, resolve struct name and return.
    if (!args[0]) {
      // The schema becomes the data type.
      return ctx.gen.typeInstantiation(this as WgslStruct, []);
    }

    const arg = tryConvertSnippet(ctx, args[0], this as WgslStruct);

    // Either `Struct({ x: 1, y: 2 })`, or `Struct(otherStruct)`.
    // In both cases, we just let the argument resolve everything.
    return rsnip(
      ctx.resolveSnippet(arg).value,
      this as WgslStruct,
      // A new struct, so not a reference.
      /* origin */ fallthroughCopyOrigin(arg.origin),
      arg.possibleSideEffects,
    );
  },
} satisfies Partial<WgslStruct>;

// Schemas are still functions, so they should keep `call`, `apply`, `bind`, etc.
Object.setPrototypeOf(WgslStructImpl, Function.prototype);

defineLazyWgsirNode(WgslStructImpl as unknown as WgslStruct, (struct) =>
  // Abstructs define their own intrinsic type node getter, so this is just a safeguard against
  // treating them as regular structs.
  struct[$internal].isAbstruct ? undefined : structNodeOf(getName(struct), struct.propTypes),
);
