import type * as babel from '@babel/types';
import type * as acorn from 'acorn';
import * as tinyest from 'tinyest';

export function parseObjectPattern(
  node: babel.ObjectPattern | acorn.ObjectPattern,
  parseIdentifier: (id: babel.Identifier | acorn.Identifier) => tinyest.Identifier = (id) =>
    id.name,
): tinyest.ObjectPattern {
  return [
    tinyest.NodeTypeCatalog.objectPattern,
    node.properties.map((prop): [name: string, binding: tinyest.Identifier] => {
      if (
        (prop.type !== 'Property' && prop.type !== 'ObjectProperty') ||
        prop.computed ||
        prop.key.type !== 'Identifier' ||
        prop.value.type !== 'Identifier'
      ) {
        throw new Error('Only basic object destructuring is supported.');
      }

      return [prop.key.name, parseIdentifier(prop.value)];
    }),
  ];
}

export function extractBindingNames(binding: tinyest.Pattern): string[] {
  if (tinyest.isObjectPattern(binding)) {
    return binding[1].map(([, identifier]) => tinyest.unwrapId(identifier));
  }

  if (tinyest.isAssignmentPattern(binding)) {
    return [tinyest.unwrapId(binding[1])];
  }

  return [tinyest.unwrapId(binding)];
}
