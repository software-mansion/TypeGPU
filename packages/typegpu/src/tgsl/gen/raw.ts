import * as ir from '../../wgsir/index.ts';
import { defaultAccess, typesEqual } from '../../wgsir/typing.ts';
import { composite, simple, textures } from '../../wgsir/typeNames.ts';
import { attributesOf } from '../../data/wgsirNode.ts';
import { pointerTypeFromOrigin } from '../../data/ptr.ts';
import type { RawCodeSnippetOrigin } from '../../core/rawCodeSnippet/tgpuRawCodeSnippet.ts';
import type { BaseData } from '../../data/wgslTypes.ts';
import type { ResolutionCtx, ShaderStage } from '../../types.ts';
import type { SeparatedEntryArgs } from '../../core/function/fnTypes.ts';
import { rawScopeProbe, targetLanguageSlot } from '../../core/resolve/effects.ts';
import { resolveRaw, type ExternalMap } from '../../core/resolve/externals.ts';
import { checkAlias, rawSource } from '../../core/resolve/rawSource.ts';
import { bannedTokens, validateIdentifier } from '../../nameUtils.ts';
import { typeName } from './typeName.ts';
import { isBox } from './value.ts';

type Part = string | ir.Node;

/** The signature reader already tokenized these parts. Only the type grammar
 * is needed here, with JS type holes and literal counts supplied by the shell. */
function headerType(parts: ir.RawParts): ir.TypeNode | undefined {
  let i = 0;
  let closer = false;
  function take(text: string) {
    if (closer) {
      if (text !== '>') return false;
      closer = false;
    } else if (text === '>' && parts[i] === '>>') {
      closer = true;
      i++;
    } else if (parts[i] === text) i++;
    else return false;
    return true;
  }
  function count() {
    const n = parts[i++];
    if (typeof n === 'object' && n[0] === ir.literalKind && typeof n[2] === 'number') return n[2];
    return typeof n === 'string' && /^(?:0x[\da-f]+|\d+)[iu]?$/i.test(n)
      ? Number(n.replace(/[iu]$/, ''))
      : NaN;
  }
  function type(): ir.TypeNode | undefined {
    const name = parts[i++];
    if (name === undefined) return;
    if (typeof name !== 'string') return ir.isType(name) ? name : undefined;
    if (!take('<')) {
      if (Object.hasOwn(simple, name)) return simple[name];
      if (name === 'buffer') return [ir.bufferKind, 0];
      return composite(name, ir.voidType) ?? [ir.externalNameKind, name];
    }
    let result: ir.TypeNode | undefined;
    const texture = Object.hasOwn(textures, name) ? textures[name] : undefined;
    if (name === 'ptr') {
      const space = parts[i++] as ir.AddressSpace;
      if (!take(',')) return;
      const inner = type();
      if (!inner) return;
      const access = take(',') ? (parts[i++] as ir.AccessMode) : defaultAccess(space);
      result = [ir.ptrKind, space, inner, access];
    } else if (name === 'buffer') {
      result = [ir.bufferKind, count()];
    } else if (texture && texture >= ir.textureStorage1dKind) {
      const format = parts[i++];
      if (!take(',')) return;
      result = [texture, format, parts[i++]] as ir.StorageTextureTypeNode;
    } else {
      const inner = type();
      if (!inner) return;
      if (name === 'array') result = [ir.arrayKind, inner, take(',') ? count() : 0];
      else if (name === 'atomic') result = [ir.atomicKind, inner as ir.AtomicTypeNode[1]];
      else if (texture) result = [texture, inner] as ir.SampledTextureTypeNode;
      else if (/^(vec[234]|mat[234]x[234])$/.test(name)) result = composite(name, inner);
    }
    take(',');
    return take('>') ? result : undefined;
  }
  const result = type();
  return i === parts.length && !closer ? result : undefined;
}

function checkType(label: string, parts: ir.RawParts, expected: ir.TypeNode) {
  if (!parts.length) return;
  const actual = headerType(parts);
  if (actual !== undefined && typesEqual(expected, actual)) return;
  const spelling = parts
    .map((p) =>
      typeof p === 'string'
        ? p
        : ir.isType(p)
          ? typeName(p)
          : typeof p === 'object' && p[0] === ir.literalKind
            ? String(p[2])
            : '...',
    )
    .join('');
  const jsType = typeName(expected).replaceAll(' ', '');
  // Only the struct's own name refers to it, so two structs can be spelled the same
  const same = jsType === spelling ? ' They are different types with the same name.' : '';
  throw new Error(
    `Type mismatch between TGPU shell and WGSL code string: ${label}, JS type "${jsType}", WGSL type "${spelling}".${same}`,
  );
}

interface RawFunctionOptions {
  name: string | undefined;
  functionType: 'normal' | ShaderStage;
  workgroupSize: number[] | undefined;
  argTypes: readonly BaseData[];
  returnType: BaseData;
  entryInput: SeparatedEntryArgs | undefined;
  externalMap: ExternalMap;
}

function finish(
  ctx: ResolutionCtx,
  name: string | undefined,
  raw: ReturnType<typeof resolveRaw>,
  parts: Part[],
  result: ir.TypeNode,
): ir.RawDecl {
  if (result !== ir.voidType) parts.push(result);
  parts.push(' ');
  for (const part of raw.body) parts.push(part);
  const node: ir.RawDecl = [ir.rawDeclKind, result, name, 'wgsl', parts];
  const { visible: _, ...scope } = raw.scope;
  ctx.report(rawScopeProbe, { node, ...scope });
  return node;
}

/** A normal function supplies its own parameter list. Only the flattener assigns names. */
export function rawFunction(
  ctx: ResolutionCtx,
  source: string,
  options: RawFunctionOptions,
): ir.RawDecl {
  const { name, argTypes, returnType, externalMap } = options;
  const raw = resolveRaw(ctx, rawSource(source, externalMap, options));
  const { signature, dependencies } = raw;
  const parts: Part[] = [...dependencies, 'fn ', ir.rawSelf, '('];
  if (signature) {
    if (signature.args.length !== argTypes.length) {
      throw new Error(
        `WGSL implementation has ${signature.args.length} arguments, while the shell has ${argTypes.length} arguments.`,
      );
    }
    signature.args.forEach(({ identifier, type }, i) => {
      if (i) parts.push(', ');
      const expected = ctx.resolveType(argTypes[i] as BaseData);
      checkType(`parameter ${identifier}`, type, expected);
      parts.push(identifier, ': ', expected);
    });
  }
  parts.push(')');
  const result = ctx.resolveType(returnType);
  if (signature?.ret) checkType('return type', signature.ret, result);
  if (result !== ir.voidType) parts.push(' -> ');
  return finish(ctx, name, raw, parts, result);
}

/** Entry points supply just the body. The shell selects inputs and attributes. */
export function rawEntry(
  ctx: ResolutionCtx,
  source: string,
  options: RawFunctionOptions,
): ir.RawDecl {
  const { name, functionType, workgroupSize, returnType, externalMap } = options;
  const { positionalArgs, dataSchema } = options.entryInput as SeparatedEntryArgs;
  const positional = new Set<string>();
  for (const { schemaKey } of positionalArgs) {
    const result = validateIdentifier(schemaKey);
    if (!result.success) throw new Error(`Invalid argument name "${schemaKey}": ${result.error}`);
    if (bannedTokens.has(schemaKey))
      throw new Error(
        `Invalid argument name "${schemaKey}", the identifier is a reserved keyword.`,
      );
    positional.add(schemaKey);
  }
  checkAlias(externalMap, 'in', positional);
  const externals = Object.defineProperties(
    { in: positional },
    Object.getOwnPropertyDescriptors(externalMap),
  );
  const fragment = rawSource(source, externals);
  const raw = resolveRaw(ctx, fragment, ({ path, text, ends }, out) => {
    const field = path[1];
    if (field && positional.has(field)) {
      fragment.used.add(field);
      out.push(field, text.slice(ends[1]));
    } else {
      fragment.used.add('in');
      out.push(text);
    }
  });
  const parts: Part[] = [];
  if (functionType === 'compute') {
    const [x = 1, y = 1, z = 1] = workgroupSize ?? [];
    parts.push(ir.compute, ' ', [ir.workgroupSizeKind, x, y, z], ' ');
  } else {
    parts.push(functionType === 'vertex' ? ir.vertex : ir.fragment, ' ');
  }
  parts.push('fn ', ir.rawSelf, '(');
  let first = true;
  function parameter(id: string, schema: BaseData) {
    if (!raw.used.has(id)) return;
    if (!first) parts.push(', ');
    first = false;
    const type = ctx.resolveType(schema);
    for (const attr of attributesOf(schema)) parts.push(attr, ' ');
    parts.push(id, ': ', type);
  }
  if (dataSchema) parameter('in', dataSchema);
  for (const { schemaKey, type } of positionalArgs) parameter(schemaKey, type);
  parts.push(')');
  const result = ctx.resolveType(returnType);
  if (result !== ir.voidType) {
    parts.push(' -> ');
    if (ir.kindOf(result) !== ir.structKind) {
      const attributes = attributesOf(returnType);
      if (!attributes.length) parts.push([ir.locationKind, 0], ' ');
      for (const attr of attributes) parts.push(attr, ' ');
    }
  }
  return finish(ctx, name, raw, parts, result);
}

function language(ctx: ResolutionCtx): ir.Language {
  return ctx.readSlot(targetLanguageSlot) === 'glsl' ? 'glsl' : 'wgsl';
}

/** Anonymous fragments have no self hole. References to them are zero-width uses. */
export function rawTemplate(
  ctx: ResolutionCtx,
  template: string,
  externals: ExternalMap,
): ir.RawDecl {
  const raw = rawSource(template, externals, undefined, language(ctx), true);
  const { body, scope } = resolveRaw(ctx, raw);
  for (const [part, name] of scope.free) if (raw.locals.has(name)) scope.free.delete(part);
  const node: ir.RawDecl = [ir.rawDeclKind, ir.voidType, undefined, raw.language, body];
  ctx.report(rawScopeProbe, { node, ...scope });
  return node;
}

export function rawExpression(
  ctx: ResolutionCtx,
  code: string,
  externals: ExternalMap,
  schema: BaseData,
  origin: RawCodeSnippetOrigin,
): ir.RawExprNode {
  const raw = rawSource(code, externals, undefined, language(ctx), true);
  const { body, scope } = resolveRaw(ctx, raw);
  // The fragment may be pasted into another raw node. Terminate its comment
  // before the caller adds punctuation, without scanning the printed text.
  if (raw.trailingLineComment) body.push('\n');
  const type = ctx.resolveType(schema);
  const ptr = pointerTypeFromOrigin(origin, type);
  const node: ir.RawExprNode = [ir.rawExprKind, type, raw.language, body, ptr?.[1], ptr?.[3]];
  ctx.report(rawScopeProbe, { node, ...scope });
  return node;
}

/** Bind only at a TGSL use site. The same memoized fragment can also be pasted into raw WGSL. */
export function bindRawLocals(ctx: ResolutionCtx, node: ir.RawExprNode): ir.RawExprNode {
  const fn = ctx.fn;
  if (!fn) return node;
  for (const scope of ctx.rootEffects.get(rawScopeProbe)) {
    if (scope.node !== node) continue;
    let parts: Part[] | undefined;
    let fixed: Set<string> | undefined;
    for (const [index, name] of scope.free) {
      const binding = fn.lookup(name);
      if (binding === undefined || isBox(binding)) continue;
      (parts ??= [...node[3]])[index] = binding;
      (fixed ??= new Set(scope.fixed)).delete(name);
      // A raw statement may be the only write to a JavaScript let.
      if (node[1] === ir.voidType) fn.markWritten(binding);
    }
    if (!parts || !fixed) break;
    const bound: [...ir.RawExprNode] = [...node];
    bound[3] = parts;
    const free = new Map([...scope.free].filter(([i]) => typeof parts[i] === 'string'));
    ctx.report(rawScopeProbe, { ...scope, node: bound, free, fixed });
    return bound;
  }
  return node;
}
