import type {
  OfferedClause,
  OfferedField,
  OfferedGeneric,
  OfferedVariant,
} from '@rattlebell/contract/contracts-document';

// How the parts of a contracts document are written, for every command that shows one.

// As the source writes them, such as `<T, const WIDTH: usize>`; empty for none.
export const formatGenerics = (generics: OfferedGeneric[]): string =>
{
  const texts = generics.map((generic) =>
  {
    return generic.kind === 'const' ? `const ${generic.name}: ${generic.type}` : generic.name;
  });

  return texts.length === 0 ? '' : `<${texts.join(', ')}>`;
};

// What a clause needs to be written as text. One of the function search lacks its place and whether it is about raw
// memory.
export type PrintableClause =
  & Pick<OfferedClause, 'keyword' | 'name' | 'text'>
  & Partial<Pick<OfferedClause, 'place' | 'isAboutRawMemory'>>;

// Such as `ensures`, or `ensures*` for one on raw memory.
export const formatClauseKeyword = (clause: PrintableClause): string =>
{
  return clause.isAboutRawMemory === true ? `${clause.keyword}*` : clause.keyword;
};

// The keyword with the name behind it, such as `ensures positive`.
export const formatClauseName = (clause: PrintableClause): string =>
{
  return clause.name === null ? formatClauseKeyword(clause) : `${formatClauseKeyword(clause)} ${clause.name}`;
};

const positionExpression = /^\d+$/u;

// Whether the fields are the values of a tuple, which have positions for names.
export const isTuple = (fields: OfferedField[]): boolean =>
{
  return fields.length > 0 && fields.every((field) => positionExpression.test(field.name));
};

export const formatFieldType = (field: OfferedField): string =>
{
  return field.type.written ?? field.type.resolved;
};

// Such as `Plain`, `Striped(Side)`, or `Mixed { first: Side, second: Side }`.
export const formatVariant = (variant: OfferedVariant, getTypeText: (field: OfferedField) => string): string =>
{
  if (variant.fields.length === 0)
  {
    return variant.name;
  }

  return isTuple(variant.fields)
    ? `${variant.name}(${variant.fields.map((field) => getTypeText(field)).join(', ')})`
    : `${variant.name} { ${variant.fields.map((field) => `${field.name}: ${getTypeText(field)}`).join(', ')} }`;
};
