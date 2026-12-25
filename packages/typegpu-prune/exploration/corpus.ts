/**
 * Measures how much CPU-side JS each IR can hold, over every function of the ecosystem packages
 * and the examples, and whether functions come back the same.
 *
 *   node packages/typegpu-prune/exploration/corpus.ts [--failures] [--json file]
 */

import * as parser from '@babel/parser';
import _traverse, { type NodePath } from '@babel/traverse';
import * as t from '@babel/types';
import MagicString from 'magic-string';
import { globSync, readFileSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { FuncParameterType } from 'tinyest';
import { transpileBabelFn } from '../../tinyest-for-wgsl/src/index.ts';
import { functionToIR } from '../src/ir/fromJs.ts';
import { type Func, FuncFlag, JsNodeTypeCatalog as J } from '../src/ir/nodes.ts';
import { printFunction } from '../src/ir/print.ts';
import { diffAst, normalizeAst, parseExpression } from '../test/utils/normalizeAst.ts';

const traverse = ((_traverse as unknown as { default?: typeof _traverse }).default ??
  _traverse) as typeof _traverse;

const repo = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const GROUPS: Record<string, string[]> = {
  packages: [
    'algorithm',
    'color',
    'geometry',
    'gl',
    'noise',
    'radiance-cascades',
    'react',
    'sdf',
    'three',
  ].map((name) => `packages/typegpu-${name}/src/**/*.{ts,tsx}`),
  examples: ['apps/typegpu-docs/src/examples/**/*.{ts,tsx}'],
  // Not CPU code of the ecosystem: only here to give the printer unusual code
  'typegpu itself': ['packages/typegpu/src/**/*.ts'],
  'minified libraries': [
    'node_modules/.pnpm/wgpu-matrix@3.4.0/node_modules/wgpu-matrix/dist/3.x/wgpu-matrix.module.min.js',
    'node_modules/.pnpm/three@*/node_modules/three/build/three.core.min.js',
    'node_modules/.pnpm/three@*/node_modules/three/build/three.webgpu.min.js',
  ],
};

type Fn = t.ArrowFunctionExpression | t.FunctionExpression | t.FunctionDeclaration;

const isUseGpu = (fn: t.Function) =>
  t.isBlockStatement(fn.body) && fn.body.directives.some((d) => d.value.value === 'use gpu');
/** `tgpu.fn(...)(impl)`, as `markRuntime.ts` tells GPU functions */
const isShell = ({ parent }: NodePath) =>
  t.isCallExpression(parent) && t.isCallExpression(parent.callee);

const isTypeOnly = (node: t.Node) =>
  t.isTSType(node) ||
  t.isTSTypeAnnotation(node) ||
  t.isTSInterfaceDeclaration(node) ||
  t.isTSTypeAliasDeclaration(node) ||
  t.isTSTypeParameterDeclaration(node) ||
  t.isTSTypeParameterInstantiation(node);

/** What a function has that tinyest has no node for, or that its transpiler refuses or loses */
function constructsOf(fn: Fn): { tinyest: Set<string>; dialect: Set<string> } {
  const tinyest = new Set<string>();
  const dialect = new Set<string>();
  const both = (what: string) => (tinyest.add(what), dialect.add(what));
  const visit = (node: t.Node, parent: t.Node | undefined): void => {
    if (isTypeOnly(node)) {
      return;
    }
    if (node !== fn && t.isFunction(node)) {
      if (isUseGpu(node)) {
        both("'use gpu' function");
        return;
      }
      tinyest.add(
        t.isObjectMethod(node)
          ? 'object method / accessor'
          : t.isFunctionDeclaration(node)
            ? 'nested function declaration'
            : 'closure (arrow or function expression)',
      );
    }
    if (t.isFunction(node)) {
      if (node.generator) both('generator');
      if (node.async) tinyest.add('async function');
      for (const param of node.params) {
        if (t.isArrayPattern(param) || t.isRestElement(param)) {
          tinyest.add('array / rest parameter');
        }
      }
    }
    switch (node.type) {
      case 'AwaitExpression':
        tinyest.add('await');
        break;
      case 'NewExpression':
        tinyest.add('new');
        break;
      case 'ThrowStatement':
        tinyest.add('throw');
        break;
      case 'TryStatement':
        tinyest.add('try');
        break;
      case 'OptionalCallExpression':
      case 'OptionalMemberExpression':
        tinyest.add('optional chain');
        break;
      case 'SpreadElement':
        tinyest.add('spread');
        break;
      case 'ObjectPattern':
      case 'ArrayPattern':
        if (t.isVariableDeclarator(parent)) tinyest.add('destructuring declaration');
        else if (t.isAssignmentExpression(parent)) tinyest.add('destructuring assignment');
        else if (t.isObjectProperty(parent) || t.isAssignmentPattern(parent))
          tinyest.add('nested pattern / default of a pattern');
        break;
      case 'ObjectProperty':
        if (t.isObjectPattern(parent) && t.isAssignmentPattern(node.value)) {
          tinyest.add('nested pattern / default of a pattern');
        }
        break;
      case 'VariableDeclaration':
        if (node.declarations.length > 1) tinyest.add('many variables in a declaration');
        if (node.kind === 'var') tinyest.add('var');
        break;
      case 'UpdateExpression':
        if (node.prefix) tinyest.add('prefix update (has a node, transpiler refuses)');
        break;
      case 'RegExpLiteral':
        tinyest.add('regex');
        break;
      case 'BigIntLiteral':
        tinyest.add('bigint');
        break;
      case 'ForInStatement':
        tinyest.add('for-in');
        break;
      case 'DoWhileStatement':
        tinyest.add('do-while');
        break;
      case 'SequenceExpression':
        tinyest.add('sequence');
        break;
      case 'EmptyStatement':
        tinyest.add('empty statement');
        break;
      case 'ClassBody':
        both('class');
        break;
      case 'LabeledStatement':
        both('label');
        break;
      case 'TaggedTemplateExpression':
        both('tagged template');
        break;
      case 'JSXElement':
      case 'JSXFragment':
        both('JSX');
        break;
      case 'YieldExpression':
        both('yield');
        break;
      case 'MetaProperty':
        both('import.meta / new.target');
        break;
      case 'Import':
        both('dynamic import');
        break;
      case 'TSEnumDeclaration':
      case 'TSModuleDeclaration':
        both('enum / namespace');
        break;
      case 'PrivateName':
        dialect.add('private member');
        break;
      default:
    }
    for (const key of t.VISITOR_KEYS[node.type] ?? []) {
      const child = (node as unknown as Record<string, t.Node | t.Node[] | null>)[key];
      for (const item of Array.isArray(child) ? child : [child]) {
        if (item) visit(item, node);
      }
    }
  };
  visit(fn, undefined);
  return { tinyest, dialect };
}

/** tinyest as the dialect has it, for one printer to print both. Async and the name are not a part of it */
function tinyestToFunc(fn: Fn, warn: () => void): Func {
  const original = console.warn;
  console.warn = warn;
  try {
    const { params, body } = transpileBabelFn(fn);
    return [
      J.func,
      ('id' in fn && fn.id?.name) || null,
      params.map((param) => {
        if (param.type === FuncParameterType.identifier) {
          return param.default === undefined
            ? param.name
            : [J.defaultPattern, param.name, param.default];
        }
        return [
          J.objectPattern,
          param.props.map(({ name, alias }) => [name, false, alias] as const),
          null,
        ];
      }),
      // A body that is an expression became a block with a return
      t.isBlockStatement(fn.body) ? body : ((body as any)[1][0][1] as never), // oxlint-disable-line typescript/no-explicit-any
      t.isArrowFunctionExpression(fn) ? FuncFlag.arrow : 0,
    ];
  } finally {
    console.warn = original;
  }
}

const isFunctionText = (fn: Fn, text: string) => (t.isFunctionDeclaration(fn) ? `(${text})` : text);

/** The other option: the text of the function, with captured names replaced where they are */
function sourceText(path: NodePath<Fn>, code: string): { text: string; back: string } {
  const s = new MagicString(code);
  path.traverse({
    Identifier(id) {
      const binding = path.scope.parent?.getBinding(id.node.name);
      if (!binding || id.scope.getBinding(id.node.name) !== binding) return;
      if (id.node.start === null || id.findParent((p) => p.isTSType())) return;
      const isPattern = id.parentPath.isObjectProperty({ shorthand: true });
      const isReference = id.isReferencedIdentifier() || id.parentPath.isAssignmentExpression();
      if (!isReference && !isPattern && !id.parentPath.isUpdateExpression()) return;
      if (isPattern && id.key === 'key') return;
      s.overwrite(
        id.node.start as number,
        (id.node.start as number) + id.node.name.length,
        isPattern ? `${id.node.name}: ${`__cap_${id.node.name}`}` : `__cap_${id.node.name}`,
      );
    },
  });
  const slice = s.slice(path.node.start as number, path.node.end as number);
  // Blanks types out, leaving everything else as it was written
  const text = stripTypeScriptTypes(`export default (${slice});`);
  return { text, back: text.replaceAll('__cap_', '') };
}

interface Tally {
  functions: number;
  shader: number;
  tinyest: number;
  tinyestSame: number;
  dialect: number;
  dialectSame: number;
  text: number;
  /** The same, over functions that aren't inside of another CPU function */
  outer: number;
  outerTinyest: number;
  outerDialect: number;
}
const empty = (): Tally => ({
  functions: 0,
  shader: 0,
  tinyest: 0,
  tinyestSame: 0,
  dialect: 0,
  dialectSame: 0,
  text: 0,
  outer: 0,
  outerTinyest: 0,
  outerDialect: 0,
});

const tallies: Record<string, Tally> = {};
const missing: Record<string, Map<string, number>> = { tinyest: new Map(), dialect: new Map() };
const onlyReason = new Map<string, number>();
const differences: { where: string; ir: string; diff: string }[] = [];
const sizes = { source: 0, ir: 0, irGzip: 0, printed: 0, printedGzip: 0 };
const allIr: unknown[] = [];
const allPrinted: string[] = [];
const count = (map: Map<string, number>, key: string) => map.set(key, (map.get(key) ?? 0) + 1);

for (const [group, patterns] of Object.entries(GROUPS)) {
  const tally = (tallies[group] = empty());
  const isEcosystem = group === 'packages' || group === 'examples';
  const files = patterns
    .flatMap((pattern) => globSync(pattern, { cwd: repo }))
    .filter((file) => !/\.(test|d)\.tsx?$/.test(file));
  for (const file of files) {
    const code = readFileSync(join(repo, file), 'utf8');
    const ast = parser.parse(code, {
      sourceType: 'module',
      plugins: file.endsWith('js')
        ? []
        : file.endsWith('x')
          ? ['typescript', 'jsx']
          : ['typescript'],
    });
    const found: { path: NodePath<Fn>; outer: boolean }[] = [];
    traverse(ast, {
      Function(path) {
        if (isUseGpu(path.node) || isShell(path)) {
          path.skip();
          return;
        }
        if (
          !path.isArrowFunctionExpression() &&
          !path.isFunctionExpression() &&
          !path.isFunctionDeclaration()
        ) {
          return;
        }
        found.push({ path: path as NodePath<Fn>, outer: !path.findParent((p) => p.isFunction()) });
      },
    });
    for (const { path, outer } of found) {
      const fn = path.node;
      const constructs = constructsOf(fn);
      const where = `${relative(repo, join(repo, file))}:${fn.loc?.start.line}:${fn.loc?.start.column}`;
      // Shaders and what builds them stay at build time, whatever the IR
      if (constructs.dialect.has("'use gpu' function")) {
        tally.shader++;
        continue;
      }
      tally.functions++;
      if (outer) tally.outer++;
      const wanted = normalizeAst(
        t.isFunctionDeclaration(fn) ? { ...fn, type: 'FunctionExpression' } : fn,
      );
      const attempt = (ir: 'tinyest' | 'dialect', make: () => Func): string | undefined => {
        let func: Func;
        try {
          func = make();
        } catch (error) {
          if (constructs[ir].size === 0) {
            constructs[ir].add(`? ${(error as Error).message}`);
          }
          return undefined;
        }
        if (outer) tally[ir === 'tinyest' ? 'outerTinyest' : 'outerDialect']++;
        tally[ir]++;
        let diff: string | undefined;
        let printed = '';
        try {
          printed = printFunction(func, (name) => name);
          diff = diffAst(wanted, normalizeAst(parseExpression(isFunctionText(fn, printed))));
        } catch (error) {
          diff = `printed code doesn't parse: ${(error as Error).message}`;
        }
        if (diff === undefined) {
          tally[`${ir}Same`]++;
        } else {
          differences.push({ where, ir, diff });
        }
        if (ir === 'dialect' && isEcosystem) {
          const json = JSON.stringify(func);
          sizes.source += code.slice(fn.start as number, fn.end as number).length;
          sizes.ir += json.length;
          sizes.printed += printed.length;
          allIr.push(func);
          allPrinted.push(printed);
        }
        return printed;
      };
      let lossy = false;
      attempt('tinyest', () => tinyestToFunc(fn, () => (lossy = true)));
      if (lossy) constructs.tinyest.add('bigint');
      attempt('dialect', () =>
        functionToIR(fn, {
          captured: () => undefined,
          capturedMember: () => undefined,
          fold: () => undefined,
          unwrapCall: () => undefined,
        }),
      );
      if (isEcosystem) {
        for (const ir of ['tinyest', 'dialect'] as const) {
          constructs[ir].forEach((item) => count(missing[ir] as Map<string, number>, item));
        }
        if (constructs.tinyest.size === 1) {
          count(onlyReason, [...constructs.tinyest][0] as string);
        }
        try {
          const { back } = sourceText(path, code);
          const parsed = parser.parse(back, { sourceType: 'module', plugins: ['jsx'] }).program
            .body;
          const exported = parsed.find((item) => t.isExportDefaultDeclaration(item)) as
            | t.ExportDefaultDeclaration
            | undefined;
          const statement = exported?.declaration;
          const diff = diffAst(
            wanted,
            normalizeAst(
              t.isFunctionDeclaration(statement)
                ? { ...statement, type: 'FunctionExpression' }
                : statement,
            ),
          );
          if (diff === undefined) tally.text++;
          else differences.push({ where, ir: 'text', diff });
        } catch (error) {
          differences.push({
            where,
            ir: 'text',
            diff: (error as Error).message.split('\n')[0] as string,
          });
        }
      }
    }
  }
}
sizes.irGzip = gzipSync(JSON.stringify(allIr)).length;
sizes.printedGzip = gzipSync(allPrinted.join('\n')).length;

const percent = (part: number, whole: number) => `${((100 * part) / whole).toFixed(1)}%`;
console.table(
  Object.fromEntries(
    Object.entries(tallies).map(([group, tally]) => [
      group,
      {
        functions: tally.functions,
        'with shaders (left out)': tally.shader,
        'tinyest converts': percent(tally.tinyest, tally.functions),
        'and comes back': percent(tally.tinyestSame, tally.functions),
        'dialect converts': percent(tally.dialect, tally.functions),
        'and comes back ': percent(tally.dialectSame, tally.functions),
        text: tally.text ? percent(tally.text, tally.functions) : '-',
        outermost: tally.outer,
        'outermost: tinyest': percent(tally.outerTinyest, tally.outer),
        'outermost: dialect': percent(tally.outerDialect, tally.outer),
      },
    ]),
  ),
);
const ranked = (map: Map<string, number>) => [...map].toSorted(([, a], [, b]) => b - a);
console.log('Functions (packages and examples) with something tinyest lacks:');
console.table(
  ranked(missing.tinyest as Map<string, number>).map(([what, n]) => ({
    what,
    functions: n,
    'only reason': onlyReason.get(what) ?? 0,
  })),
);
console.log('... and the dialect:');
console.table(ranked(missing.dialect as Map<string, number>));
console.log('Sizes, of the functions the dialect converts:', sizes);
const byIr = Object.groupBy(differences, ({ ir }) => ir);
for (const [ir, items = []] of Object.entries(byIr)) {
  console.log(`\n${items.length} come back different through ${ir}`);
  const shown = process.argv.includes('--failures') ? items : items.slice(0, 12);
  for (const { where, diff } of shown) console.log(`  ${where}\n    ${diff}`);
}
const jsonAt = process.argv.indexOf('--json');
if (jsonAt > 0) {
  writeFileSync(
    process.argv[jsonAt + 1] as string,
    JSON.stringify({ tallies, sizes, differences }, null, 2),
  );
}
