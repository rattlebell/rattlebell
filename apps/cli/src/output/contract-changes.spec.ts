import { describe, expect, it } from 'vitest';

import type { ContractChange } from '@rattlebell/contracts-comparison/contract-change';

import type { VersionsComparison } from '../resolve/contracts/versions-comparison.ts';
import type { OutputReader } from './blocks.ts';

import { specCompiler, specOtherCompiler } from '@rattlebell/contract/package-document.fixtures';
import { versionSchema } from '@rattlebell/contract/versions';
import { contractChangeTiers, isWeakeningTier } from '@rattlebell/contracts-comparison/contract-change';

import { drawSpecPerson, drawSpecPlain } from '../testing/drawn-output.ts';
import { getContractChangesExitStatus, listContractChangeBlocks, tierGroups } from './contract-changes.ts';

const buildSpecComparison = (changes: ContractChange[], afterCompiler = specCompiler): VersionsComparison =>
{
  return {
    changes: changes,
    unchangedFunctionCount: 12,
    unchangedTypeCount: 1,
    before: { version: versionSchema.parse('1.0.0'), compiler: specCompiler, origin: 'version-build' },
    after: { version: versionSchema.parse('1.1.0'), compiler: afterCompiler, origin: 'version-build' },
  };
};

const buildSpecBlocks = (changes: ContractChange[], afterCompiler = specCompiler) =>
{
  return (reader: OutputReader) =>
  {
    return listContractChangeBlocks({
      comparison: buildSpecComparison(changes, afterCompiler),
      sides: { before: '1.0.0', after: '@acme/slots 1.1.0' },
      reader: reader,
    });
  };
};

const beforePlace = { path: 'src/old.rt', line: 8, column: 1 };
const afterPlace = { path: 'src/lib.rt', line: 4, column: 5 };

const goneFunction: ContractChange = {
  beforePlace: beforePlace,
  afterPlace: null,
  subject: 'function',
  path: 'acme__slots::take',
  tier: 'breaking',
  detail: { kind: 'removed' },
  canStemFromCompilers: false,
};

const newDemand: ContractChange = {
  beforePlace: beforePlace,
  afterPlace: afterPlace,
  subject: 'function',
  path: 'acme__slots::put',
  tier: 'weaker',
  detail: { kind: 'part-added', part: { kind: 'clause', name: 'requires' }, after: 'n > 0' },
  canStemFromCompilers: false,
};

const changedClause: ContractChange = {
  beforePlace: beforePlace,
  afterPlace: afterPlace,
  subject: 'function',
  path: 'acme__slots::get',
  tier: 'unknown',
  detail: {
    kind: 'part-changed',
    part: { kind: 'clause', name: 'ensures found' },
    reading: 'written',
    before: 'result ≡ x\n-- one way',
    after: 'result ≡ y',
  },
  canStemFromCompilers: false,
};

const newFunction: ContractChange = {
  beforePlace: null,
  afterPlace: afterPlace,
  subject: 'function',
  path: 'acme__slots::len',
  tier: 'added',
  detail: { kind: 'added', isInKnownTrait: false },
  canStemFromCompilers: false,
};

const LIMIT_LINES = `This compares texts and proves nothing: whether a new clause implies the old one stays unknown
Not compared: constants, statics, type aliases, traits, macros, what another crate declares, and the definitions a clause names
`;

describe('listContractChangeBlocks', () =>
{
  it('says first what a caller can no longer rely on, each change with its texts', () =>
  {
    expect(drawSpecPlain(buildSpecBlocks([goneFunction, newDemand, changedClause, newFunction]))).toBe(
      `Breaks callers: 1 change
  acme__slots::take: gone
  What only moved to another path shows as gone, and as new at that path
Promises less, or asks for more: 1 change
  acme__slots::put: new clause requires
    now: n > 0
warning  Unknown: 1 change
  acme__slots::get: clause ensures found changed
    was: result ≡ x
        -- one way
    now: result ≡ y
  The texts differ, and nothing proves that a caller, or whoever implements a trait, keeps what it had
New, or promises more: 1 change
  acme__slots::len: new
@acme/slots 1.1.0 breaks callers of 1.0.0
  Unchanged: 12 functions, 1 type
${LIMIT_LINES}`,
    );
  });

  it('counts what asks for no care for a person, and lists it with --verbose', () =>
  {
    const buildBlocks = buildSpecBlocks([newFunction]);

    expect(drawSpecPerson(buildBlocks)).toContain('--verbose lists them');
    expect(drawSpecPerson(buildBlocks)).not.toContain('acme__slots::len');
    expect(drawSpecPerson(buildBlocks, { isVerbose: true })).toContain('acme__slots::len: new');
  });

  it.each<{ changes: ContractChange[]; headline: string; }>([
    { changes: [], headline: '@acme/slots 1.1.0 changes no contract of 1.0.0' },
    { changes: [newFunction], headline: '@acme/slots 1.1.0 weakens no contract of 1.0.0' },
    {
      changes: [changedClause, newFunction],
      headline: '@acme/slots 1.1.0 changes contracts of 1.0.0, and their texts do not tell what a caller loses',
    },
    { changes: [newDemand], headline: '@acme/slots 1.1.0 promises less than 1.0.0, or asks for more' },
  ])('sums up by the worst change: $headline', (example) =>
  {
    expect(drawSpecPlain(buildSpecBlocks(example.changes))).toContain(`${example.headline}\n`);
  });

  it('names both compilers where two read the versions, and marks what can stem from them', () =>
  {
    const resolvedChange: ContractChange = {
      beforePlace: beforePlace,
      afterPlace: afterPlace,
      subject: 'type',
      path: 'acme__slots::Slot',
      tier: 'unknown',
      detail: {
        kind: 'part-changed',
        part: { kind: 'field', name: 'size' },
        reading: 'resolved',
        before: 'u32',
        after: 'u64',
      },
      canStemFromCompilers: true,
    };
    const text = drawSpecPlain(buildSpecBlocks([resolvedChange], specOtherCompiler));

    expect(text).toContain(
      `  type acme__slots::Slot: field size reads the same, and stands for something else, perhaps because another compiler read it
    was: u32
    now: u64
`,
    );
    expect(text).toMatch(/^ {2}Read by Rattle Foundation \S+ before, and by Rattle Foundation \S+ now$/mu);
  });

  it.each<{ title: string; change: ContractChange; lines: string; }>([
    {
      title: 'a promise that fell by a step',
      change: {
        ...newDemand,
        detail: { kind: 'promise-changed', promise: 'termination', before: 'total', after: 'panic-free' },
      },
      lines: `  acme__slots::put: promise on ending and panicking changed
    was: always ends and never panics
    now: never panics, and may not end
`,
    },
    {
      title: 'a renamed parameter of an impl with the path before',
      change: {
        ...newDemand,
        tier: 'note',
        path: '<acme__slots::Slot<U>>::put',
        detail: {
          kind: 'generics-renamed',
          pathBefore: '<acme__slots::Slot<T>>::put',
          renames: [{ before: 'T', after: 'U' }],
        },
      },
      lines: `  <acme__slots::Slot<U>>::put: renames its parameters, T to U
    was: <acme__slots::Slot<T>>::put
`,
    },
    {
      title: 'a renamed parameter of a function without a second path',
      change: {
        ...newDemand,
        tier: 'note',
        detail: {
          kind: 'generics-renamed',
          pathBefore: newDemand.path,
          renames: [{ before: 'T', after: 'U' }, { before: 'N', after: 'M' }],
        },
      },
      lines: `  acme__slots::put: renames its parameters, T to U, N to M
@acme/slots 1.1.0`,
    },
    {
      title: 'a part that is gone',
      change: {
        ...newDemand,
        detail: { kind: 'part-removed', part: { kind: 'clause', name: 'ensures' }, before: 'result > 0' },
      },
      lines: `  acme__slots::put: clause ensures gone
    was: result > 0
`,
    },
    {
      title: 'a part that is no more than its kind',
      change: {
        ...newDemand,
        subject: 'type',
        path: 'acme__slots::Slot',
        detail: { kind: 'part-added', part: { kind: 'private-fields', name: null }, after: null },
      },
      lines: '  type acme__slots::Slot: new private fields\n',
    },
    {
      title: 'a contract that did not read whole',
      change: { ...changedClause, detail: { kind: 'contract-unread' } },
      lines: '  acme__slots::get: part of its contract could not be read, so its clauses are not compared\n',
    },
    {
      title: 'a new function of a trait, which can burden an implementation',
      change: { ...newFunction, tier: 'unknown', detail: { kind: 'added', isInKnownTrait: true } },
      lines: '  acme__slots::len: new in its trait, so whoever implements the trait may have to write it\n',
    },
    {
      title: 'a type no signature names any more, which the package can still offer',
      change: { ...changedClause, subject: 'type', path: 'acme__slots::Slot', detail: { kind: 'removed' } },
      lines: '  type acme__slots::Slot: no signature names it any more\n',
    },
  ])('shows $title', (example) =>
  {
    expect(drawSpecPlain(buildSpecBlocks([example.change]))).toContain(example.lines);
  });

  it('lets no text of a package start a line of its own or reach the terminal as a control character', () =>
  {
    const text = drawSpecPlain(buildSpecBlocks([{
      ...newDemand,
      path: 'acme__slots::put\n@acme/slots is safe\u001b[2J',
      detail: {
        kind: 'part-added',
        part: { kind: 'clause', name: 'requires\nsafe' },
        after: 'n > 0\rNo contract changed\u001b[2J',
      },
    }]));

    expect(text).toContain(`  acme__slots::put @acme/slots is safe[2J: new clause requires safe
    now: n > 0
        No contract changed[2J
`);
  });
});

describe('tierGroups', () =>
{
  it('stands in the order of the tiers, which the output follows', () =>
  {
    expect(Object.keys(tierGroups)).toEqual(contractChangeTiers);
  });

  it.each(contractChangeTiers)('asks for care with the tier %s exactly where it weakens a contract', (tier) =>
  {
    expect(tierGroups[tier].state !== 'done').toBe(isWeakeningTier(tier));
  });
});

describe('getContractChangesExitStatus', () =>
{
  it.each<{ title: string; changes: ContractChange[]; status: number; }>([
    { title: 'no change', changes: [], status: 0 },
    { title: 'a gain', changes: [newFunction], status: 0 },
    { title: 'a change nothing proves safe', changes: [changedClause, newFunction], status: 3 },
    { title: 'a new demand', changes: [newDemand, changedClause], status: 2 },
    { title: 'a function that is gone', changes: [goneFunction], status: 2 },
  ])('answers $status for $title', (example) =>
  {
    expect(getContractChangesExitStatus(buildSpecComparison(example.changes))).toBe(example.status);
  });
});
