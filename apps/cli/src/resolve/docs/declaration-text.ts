import type { OfferedType, TypeUse } from '@rattlebell/contract/contracts-document';
import type { PrintableClause } from '@rattlebell/contracts-comparison/contract-text';

import {
  formatClauseName,
  formatFieldType,
  formatGenerics,
  formatVariant,
  isTuple,
} from '@rattlebell/contracts-comparison/contract-text';

import { getLastSegment } from '../rattle-paths.ts';

// What the document holds in parts, written as Rattle writes it.

const INDENT_WIDTH = 4;
const indent = ' '.repeat(INDENT_WIDTH);

const countLeadingBlanks = (line: string): number =>
{
  return line.length - line.trimStart().length;
};

// The first line of a text between braces lost its indent and the later ones kept theirs, so they lose what they share,
// and never more than the first line had where that is known.
const alignLines = (text: string, firstLineBlanks: number | null): string[] =>
{
  const [firstLine = '', ...laterLines] = text.split('\n');
  const sharedBlanks = laterLines.filter((line) => line.trim() !== '').reduce(
    (fewest, line) => Math.min(fewest, countLeadingBlanks(line)),
    firstLineBlanks ?? Infinity,
  );

  return [firstLine, ...laterLines.map((line) => line.slice(Math.min(sharedBlanks, countLeadingBlanks(line))))];
};

const indentLines = (lines: string[]): string[] =>
{
  return lines.map((line) => line === '' ? line : `${indent}${line}`);
};

// Logic in its braces, on one line where it has one.
const listBracedLines = (params: {
  // What stands before the brace, such as `ensures positive`.
  start: string;
  text: string;
  firstLineBlanks: number | null;
  // What stands behind the closing brace.
  end: string;
}): string[] =>
{
  const lines = alignLines(params.text, params.firstLineBlanks);

  return lines.length === 1
    ? [`${params.start} { ${params.text} }${params.end}`]
    : [`${params.start} {`, ...indentLines(lines), `}${params.end}`];
};

// Such as `ensures positive { result ≥ 1 }`, or `ensures* { … }` for one on raw memory.
export const formatClause = (clause: PrintableClause): string =>
{
  const place = clause.place ?? null;

  return listBracedLines({
    start: formatClauseName(clause),
    text: clause.text,
    // Logic of several lines stands one step deeper than its clause.
    firstLineBlanks: place === null ? null : place.column - 1 + INDENT_WIDTH,
    end: '',
  }).join('\n');
};

const formatDeclaredName = (type: OfferedType): string =>
{
  return `${getLastSegment(type.path)}${formatGenerics(type.generics)}`;
};

const listGhostFieldLines = (type: OfferedType): string[] =>
{
  return type.ghostFields.flatMap((ghostField) =>
  {
    return listBracedLines({
      start: `ghost ${ghostField.name}:`,
      text: ghostField.text,
      firstLineBlanks: null,
      end: ',',
    });
  });
};

const listStructLines = (type: Extract<OfferedType, { kind: 'struct'; }>): string[] =>
{
  const start = `pub struct ${formatDeclaredName(type)}`;
  const hasFieldsAlone = !type.hasPrivateFields && type.ghostFields.length === 0;

  if (hasFieldsAlone && type.fields.length === 0)
  {
    return [`${start};`];
  }

  // A tuple with a private value keeps its positions as names, since one it does not show would move the others.
  if (hasFieldsAlone && isTuple(type.fields))
  {
    return [`${start}(${type.fields.map((field) => `pub ${formatFieldType(field)}`).join(', ')});`];
  }

  const fieldLines = [
    ...type.fields.map((field) => `pub ${field.name}: ${formatFieldType(field)},`),
    ...(type.hasPrivateFields ? ['// private fields'] : []),
    ...listGhostFieldLines(type),
  ];

  return [`${start} {`, ...indentLines(fieldLines), '}'];
};

const listEnumLines = (type: Extract<OfferedType, { kind: 'enum'; }>): string[] =>
{
  const start = `pub enum ${formatDeclaredName(type)}`;
  const lines = [
    ...type.variants.map((variant) => `${formatVariant(variant, formatFieldType)},`),
    ...listGhostFieldLines(type),
  ];

  return lines.length === 0 ? [`${start} {}`] : [`${start} {`, ...indentLines(lines), '}'];
};

const listDeclarationLines = (type: OfferedType): string[] =>
{
  switch (type.kind)
  {
    case 'struct':
      return listStructLines(type);
    case 'enum':
      return listEnumLines(type);
  }
};

const listModelLines = (type: OfferedType): string[] =>
{
  if (type.model === null)
  {
    return [];
  }

  const genericNames = type.generics.map((generic) => generic.name);
  const typeArguments = genericNames.length === 0 ? '' : `<${genericNames.join(', ')}>`;
  const valueLines = listBracedLines({ start: 'ghost Value =', text: type.model, firstLineBlanks: null, end: ';' });

  return [
    '',
    `impl${formatGenerics(type.generics)} Model for ${getLastSegment(type.path)}${typeArguments} {`,
    ...indentLines(valueLines),
    '}',
  ];
};

// With its public fields or its variants, what holds of each value, and the model a clause sees in its place.
export const formatTypeDeclaration = (type: OfferedType): string =>
{
  return [...listDeclarationLines(type), ...listModelLines(type)].join('\n');
};

export const listDeclaredTypeUses = (type: OfferedType): TypeUse[] =>
{
  switch (type.kind)
  {
    case 'struct':
      return type.fields.map((field) => field.type);
    case 'enum':
      return type.variants.flatMap((variant) => variant.fields.map((field) => field.type));
  }
};
