import type { BuiltContractsDocument, OfferedFunction } from '@rattlebell/contract/contracts-document';
import type { SpecFunctionFields } from '@rattlebell/contract/contracts-document.fixtures';

import { contractsDocumentSchema } from '@rattlebell/contract/contracts-document';
import {
  buildSpecClause,
  buildSpecContracts,
  buildSpecFunction,
  buildSpecStruct,
} from '@rattlebell/contract/contracts-document.fixtures';
import { foreignTextSchema } from '@rattlebell/contract/foreign-text';
import { specOtherCompiler } from '@rattlebell/contract/package-document.fixtures';
import { loadRecordedContracts, loadRecordedDocument } from '@rattlebell/proof-system/recorded-contracts.fixtures';
import { describe, expect, it } from 'vitest';

import type { ContractsComparison } from './contract-change.ts';

import { compareContracts } from './compare-contracts.ts';

const recordedContracts = await loadRecordedContracts();

// Each as `tier subject path kind`.
const listChanges = ({ changes }: ContractsComparison): string[] =>
{
  return changes.map((change) => `${change.tier} ${change.subject} ${change.path} ${change.detail.kind}`);
};

const compareFunctionLists = (before: OfferedFunction[], after: OfferedFunction[]): ContractsComparison =>
{
  return compareContracts(buildSpecContracts({ functions: before }), buildSpecContracts({ functions: after }));
};

// Of an impl of Grid<…>, whose path and whose compiler path hold the name of its parameter.
const buildGridFunction = (
  parameter: string,
  fields: SpecFunctionFields = {},
): OfferedFunction =>
{
  return buildSpecFunction(`acme__shapes::Grid<${parameter}>::width`, {
    compilerPath: `acme__shapes::impl-Grid-${parameter}::width`,
    owner: { kind: 'impl', type: `acme__shapes::Grid<${parameter}>`, trait: null },
    generics: [{ kind: 'type', name: parameter }],
    ...fields,
  });
};

describe('compareContracts', () =>
{
  describe.each(recordedContracts)('of $recordingName', ({ contracts }) =>
  {
    it.each([contracts.compiler, specOtherCompiler])('finds no change against itself, read by %j', (compiler) =>
    {
      expect(compareContracts(contracts, { ...contracts, compiler: compiler })).toEqual({
        changes: [],
        unchangedFunctionCount: contracts.functions.length,
        unchangedTypeCount: contracts.types.length,
      });
    });

    it('compares one the registry serves as one bell built', () =>
    {
      const served = contractsDocumentSchema.parse(contracts);

      expect(compareContracts(served, contracts).changes).toEqual([]);
    });

    it('shows each function and each type once where the other version offers none', () =>
    {
      const empty: BuiltContractsDocument = { ...contracts, functions: [], types: [] };
      const count = contracts.functions.length + contracts.types.length;
      const gone = compareContracts(contracts, empty);

      expect(gone.changes).toHaveLength(count);
      expect(gone.changes.every((change) => change.tier === (change.subject === 'type' ? 'unknown' : 'breaking'))).toBe(
        true,
      );
      expect(listChanges(compareContracts(empty, contracts))).toEqual([
        ...contracts.functions.map((offered) => `added function ${offered.path} added`),
        ...contracts.types.map((offered) => `added type ${offered.path} added`),
      ]);
    });
  });

  it('finds the one clause that a published package would lose', async () =>
  {
    const contracts = await loadRecordedDocument('contracts-of-base64');
    const functions = contracts.functions.map((offered) =>
    {
      return { ...offered, clauses: offered.clauses.filter((clause) => clause.name !== 'sized') };
    });
    const text = foreignTextSchema.parse('length result ≡ specs.encoded_length true (length bytes.now)');
    const comparison = compareContracts(contracts, { ...contracts, functions: functions });

    const place = contracts.functions.find((offered) => offered.path === 'rattlebell__base64::config::encode')?.place;

    expect(comparison.changes).toHaveLength(2);
    expect(comparison.changes[0]).toEqual({
      subject: 'function',
      path: 'rattlebell__base64::config::encode',
      beforePlace: place,
      afterPlace: place,
      tier: 'weaker',
      detail: { kind: 'part-removed', part: { kind: 'clause', name: 'ensures sized' }, before: text },
      canStemFromCompilers: false,
    });
    expect(comparison.unchangedFunctionCount).toBe(contracts.functions.length - 2);
  });

  it('sorts by tier, then by the later version, and gives what is gone last', () =>
  {
    const before = buildSpecContracts({
      functions: [
        buildSpecFunction('acme::gone_b'),
        buildSpecFunction('acme::gone_a'),
        buildSpecFunction('acme::kept_a', { isTotal: true, isPanicFree: true }),
        buildSpecFunction('acme::kept_b', { isTotal: true, isPanicFree: true }),
      ],
      types: [buildSpecStruct({ path: 'acme::Gone' }), buildSpecStruct({ path: 'acme::Kept' })],
    });
    const after = buildSpecContracts({
      functions: [
        buildSpecFunction('acme::new_b'),
        buildSpecFunction('acme::kept_b'),
        buildSpecFunction('acme::kept_a'),
        buildSpecFunction('acme::new_a'),
      ],
      types: [buildSpecStruct({ path: 'acme::Kept', model: 'ℕ' }), buildSpecStruct({ path: 'acme::New' })],
    });

    expect(listChanges(compareContracts(before, after))).toEqual([
      'breaking function acme::gone_b removed',
      'breaking function acme::gone_a removed',
      'weaker function acme::kept_b promise-changed',
      'weaker function acme::kept_a promise-changed',
      'unknown type acme::Kept part-added',
      'unknown type acme::Gone removed',
      'added function acme::new_b added',
      'added function acme::new_a added',
      'added type acme::New added',
    ]);
  });

  it('pairs a function whose impl names its parameter otherwise, and shows the renaming alone', () =>
  {
    expect(compareFunctionLists([buildGridFunction('T')], [buildGridFunction('U')])).toEqual({
      changes: [{
        subject: 'function',
        path: 'acme__shapes::Grid<U>::width',
        beforePlace: buildGridFunction('T').place,
        afterPlace: buildGridFunction('U').place,
        tier: 'note',
        detail: {
          kind: 'generics-renamed',
          pathBefore: 'acme__shapes::Grid<T>::width',
          renames: [{ before: 'T', after: 'U' }],
        },
        canStemFromCompilers: false,
      }],
      unchangedFunctionCount: 0,
      unchangedTypeCount: 0,
    });
  });

  it('pairs no function with one whose parameters are of another kind', () =>
  {
    const after = buildGridFunction('N', { generics: [{ kind: 'const', name: 'N', type: 'usize' }] });

    expect(listChanges(compareFunctionLists([buildGridFunction('T')], [after]))).toEqual([
      'breaking function acme__shapes::Grid<T>::width removed',
      'added function acme__shapes::Grid<N>::width added',
    ]);
  });

  it('loses no function where two share a path, and pairs each with its own', () =>
  {
    const buildTwin = (compilerPath: string, text: string): OfferedFunction =>
    {
      return buildGridFunction('T', { compilerPath: compilerPath, clauses: [buildSpecClause('ensures', text)] });
    };
    const first = buildTwin('acme::impl-1::width', 'A');
    const second = buildTwin('acme::impl-2::width', 'B');

    expect(compareFunctionLists([first, second], [second, first])).toEqual({
      changes: [],
      unchangedFunctionCount: 2,
      unchangedTypeCount: 0,
    });
    expect(compareFunctionLists([first, second], [second])).toMatchObject({
      changes: [{ tier: 'breaking', detail: { kind: 'removed' } }],
      unchangedFunctionCount: 1,
    });
    expect(compareFunctionLists([second], [first, second])).toMatchObject({
      changes: [{ tier: 'added', detail: { kind: 'added' } }],
      unchangedFunctionCount: 1,
    });
  });

  it('keeps the places of the pair when two declarations share a path and change order', () =>
  {
    const first = buildGridFunction('T', {
      compilerPath: 'impl-1::width',
      place: { path: 'src/first.rt', line: 12, column: 8 },
    });
    const second = buildGridFunction('T', {
      compilerPath: 'impl-2::width',
      place: { path: 'src/second.rt', line: 9, column: 2 },
    });
    const moved = buildGridFunction('T', {
      compilerPath: 'impl-2::width',
      place: { path: 'src/moved.rt', line: 24, column: 4 },
      clauses: [buildSpecClause('requires', 'n < 128')],
    });

    expect(compareFunctionLists([first, second], [moved, first]).changes).toMatchObject([{
      tier: 'weaker',
      beforePlace: second.place,
      afterPlace: moved.place,
    }]);
  });

  it('has a place only on the side where a type is declared', () =>
  {
    const gone = buildSpecStruct({ path: 'acme::Old', place: { path: 'src/old.rt', line: 1, column: 2 } });
    const added = buildSpecStruct({ path: 'acme::New', place: { path: 'src/new.rt', line: 2, column: 3 } });
    const before = buildSpecContracts({ types: [gone] });
    const after = buildSpecContracts({ types: [added] });

    expect(compareContracts(before, after).changes).toMatchObject([
      { path: gone.path, beforePlace: gone.place, afterPlace: null },
      { path: added.path, beforePlace: null, afterPlace: added.place },
    ]);
  });

  it('knows nothing of a new function in a trait both versions have', () =>
  {
    const buildTraitFunction = (name: string, trait: string, parameter: string): OfferedFunction =>
    {
      return buildSpecFunction(`${trait}<${parameter}>::${name}`, {
        owner: { kind: 'trait', trait: `${trait}<${parameter}>` },
        generics: [{ kind: 'type', name: 'Self' }, { kind: 'type', name: parameter }],
      });
    };

    const comparison = compareFunctionLists(
      [buildTraitFunction('width', 'acme::Shape', 'T')],
      [
        buildTraitFunction('width', 'acme::Shape', 'U'),
        buildTraitFunction('depth', 'acme::Shape', 'U'),
        buildTraitFunction('paint', 'acme::Paint', 'U'),
      ],
    );

    expect(listChanges(comparison)).toEqual([
      'unknown function acme::Shape<U>::depth added',
      'note function acme::Shape<U>::width generics-renamed',
      'added function acme::Paint<U>::paint added',
    ]);
    expect(comparison.changes[0]?.detail).toEqual({ kind: 'added', isInKnownTrait: true });
    expect(comparison.changes[2]?.detail).toEqual({ kind: 'added', isInKnownTrait: false });
  });

  it('marks what two compilers can have made of the same source', () =>
  {
    const before = buildSpecContracts({ functions: [buildSpecFunction('acme::f')] });
    const after = buildSpecContracts({ functions: [buildSpecFunction('acme::f', { bounds: ['T: Ord'] })] });

    expect(compareContracts(before, after).changes).toMatchObject([{ tier: 'weaker', canStemFromCompilers: false }]);
    expect(compareContracts(before, { ...after, compiler: specOtherCompiler }).changes).toMatchObject([
      { tier: 'unknown', canStemFromCompilers: true },
    ]);
  });

  it('compares documents of thousands of functions', () =>
  {
    const parameters = Array.from({ length: 5000 }, (_, i) => `T${i}`);
    const listFunctions = (suffix: string): OfferedFunction[] =>
    {
      return parameters.map((parameter, i) =>
      {
        const name = `${parameter}${suffix}`;

        return {
          ...buildGridFunction(name),
          path: buildSpecFunction(`acme::Grid${i}<${name}>::width`).path,
        };
      });
    };

    expect(compareFunctionLists(listFunctions(''), listFunctions('x').toReversed()).changes).toHaveLength(5000);
  });
});
