import type { OfferedType } from '@rattlebell/contract/contracts-document';

import type { JudgedChange, TypeChangeDetail, TypePartKind } from './contract-change.ts';
import type { GenericPositions } from './generic-names.ts';
import type { ComparedPart, PartTiers } from './part-changes.ts';

import { buildClaimsKey, toWholeConjunct } from './conjuncts.ts';
import { formatGenerics, listRenameChanges, matchGenerics, toPositionalText } from './generic-names.ts';
import { compareParts } from './part-changes.ts';
import { formatSignatureTokens } from './signature-layout.ts';

type OfferedVariant = Extract<OfferedType, { kind: 'enum'; }>['variants'][number];

type OfferedField = OfferedVariant['fields'][number];

type TypeText = ComparedPart<TypePartKind>['written'];

const unknownTiers: PartTiers = { added: 'unknown', removed: 'unknown', changed: 'unknown' };

// Of a type whose values a caller gets from the package alone.
const closedTypeTiers: Record<TypePartKind, PartTiers> = {
  'form': { ...unknownTiers, changed: 'breaking' },
  'generics': unknownTiers,
  'model': unknownTiers,
  'private-fields': { ...unknownTiers, removed: 'note' },
  'field': { added: 'added', removed: 'breaking', changed: 'unknown' },
  'variant': { ...unknownTiers, removed: 'breaking' },
  'invariant': { added: 'added', removed: 'weaker', changed: 'unknown' },
};

// Whoever builds a value has to give the new field and to hold the new invariant, and nothing in the documents tells
// whether a caller builds one.
const buildableTypeTiers: Record<TypePartKind, PartTiers> = {
  ...closedTypeTiers,
  field: { ...closedTypeTiers.field, added: 'unknown' },
  invariant: { ...closedTypeTiers.invariant, added: 'unknown' },
};

const isBuildableByCaller = (type: OfferedType): boolean =>
{
  switch (type.kind)
  {
    case 'struct':
      return !type.hasPrivateFields;
    case 'enum':
      return true;
  }
};

const buildPart = (
  part: Pick<ComparedPart<TypePartKind>, 'kind' | 'name'> & Partial<ComparedPart<TypePartKind>>,
): ComparedPart<TypePartKind> =>
{
  return { written: null, resolved: null, ...part };
};

const buildFieldPart = (field: OfferedField, positions: GenericPositions): ComparedPart<TypePartKind> =>
{
  const { written, resolved } = field.type;

  return buildPart({
    kind: 'field',
    name: field.name,
    written: written === null
      ? null
      : { text: written, key: formatSignatureTokens(toPositionalText(written, positions)) },
    resolved: { text: resolved, key: toPositionalText(resolved, positions) },
  });
};

// Of a variant that names its fields their order says nothing; of a tuple the names are the places.
const buildVariantText = (params: {
  variant: OfferedVariant;
  positions: GenericPositions;
  getTypeText: (field: OfferedField) => string;
}): TypeText =>
{
  const { name, fields } = params.variant;
  const isTuple = fields.every((field) => /^\d+$/u.test(field.name));
  const fieldTexts = fields.map((field) =>
  {
    return isTuple ? params.getTypeText(field) : `${field.name}: ${params.getTypeText(field)}`;
  }).join(', ');
  const contentText = isTuple ? `(${fieldTexts})` : ` { ${fieldTexts} }`;
  const fieldKeys = fields.map((field) =>
  {
    const typeText = toPositionalText(params.getTypeText(field), params.positions);

    return JSON.stringify([field.name, formatSignatureTokens(typeText)]);
  });

  return {
    text: fields.length === 0 ? name : `${name}${contentText}`,
    key: JSON.stringify(fieldKeys.toSorted()),
  };
};

const buildVariantPart = (variant: OfferedVariant, positions: GenericPositions): ComparedPart<TypePartKind> =>
{
  return buildPart({
    kind: 'variant',
    name: variant.name,
    written: buildVariantText({
      variant: variant,
      positions: positions,
      getTypeText: (field) => field.type.written ?? field.type.resolved,
    }),
    resolved: buildVariantText({
      variant: variant,
      positions: positions,
      getTypeText: (field) => field.type.resolved,
    }),
  });
};

const listMemberParts = (type: OfferedType, positions: GenericPositions): ComparedPart<TypePartKind>[] =>
{
  switch (type.kind)
  {
    case 'struct':
      return [
        ...type.hasPrivateFields ? [buildPart({ kind: 'private-fields', name: null })] : [],
        ...type.fields.map((field) => buildFieldPart(field, positions)),
      ];
    case 'enum':
      return type.variants.map((variant) => buildVariantPart(variant, positions));
  }
};

// What a struct and an enum both have.
const listSharedParts = (type: OfferedType, positions: GenericPositions): ComparedPart<TypePartKind>[] =>
{
  const parts = [buildPart({ kind: 'form', name: null, written: { text: type.kind, key: type.kind } })];
  const genericsText = formatGenerics(type.generics);

  if (genericsText !== '')
  {
    parts.push(buildPart({
      kind: 'generics',
      name: null,
      written: { text: genericsText, key: toPositionalText(genericsText, positions) },
    }));
  }

  if (type.model !== null)
  {
    // Not by its claims, since a model is a type, whose parts have an order.
    const modelKey = toWholeConjunct(type.model, positions).conclusion;

    parts.push(buildPart({ kind: 'model', name: null, written: { text: type.model, key: modelKey } }));
  }

  return [
    ...parts,
    ...type.ghostFields.map((ghostField) =>
    {
      return buildPart({
        kind: 'invariant',
        name: ghostField.name,
        written: { text: ghostField.text, key: buildClaimsKey(ghostField.text, positions) },
      });
    }),
  ];
};

export const compareTypes = (params: {
  before: OfferedType;
  after: OfferedType;
  haveCompilersChanged: boolean;
}): JudgedChange<TypeChangeDetail>[] =>
{
  const generics = matchGenerics(params.before.generics, params.after.generics);
  // Where the form changed, each field and each variant changed with it, which the change of the form says.
  const listParts = params.before.kind === params.after.kind
    ? (type: OfferedType, positions: GenericPositions): ComparedPart<TypePartKind>[] =>
    {
      return [...listSharedParts(type, positions), ...listMemberParts(type, positions)];
    }
    : listSharedParts;
  const tiers = isBuildableByCaller(params.before) ? buildableTypeTiers : closedTypeTiers;

  return [
    ...listRenameChanges(params.before.path, generics.renames),
    ...compareParts({
      before: listParts(params.before, generics.before),
      after: listParts(params.after, generics.after),
      pairKeys: [(part) => JSON.stringify([part.kind, part.name])],
      tiers: tiers,
      getChangedTier: (_, after) => tiers[after.kind].changed,
      haveCompilersChanged: params.haveCompilersChanged,
    }),
  ];
};
