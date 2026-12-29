import type {
  Capability,
  CapabilityFinding,
  CapabilityFunction,
  ReadableFunction,
  UnknownCapabilityReason,
} from './capabilities.ts';

import { describe, expect, it } from 'vitest';

import {
  buildCapabilityReading,
  capabilityReadingSchema,
  capabilitySchema,
  computeInheritedCapabilities,
  computePackageCapabilities,
  listCapabilityGains,
} from './capabilities.ts';
import { packageNameSchema } from './names.ts';

const buildFunction = (name: string, fields: Partial<ReadableFunction> = {}): ReadableFunction =>
{
  return {
    path: `acme__shout::${name}`,
    place: { path: 'src/lib.rt', line: 3, column: 1 },
    io: 'none',
    isForeignCode: false,
    isComplete: true,
    ...fields,
  };
};

const pureFunction = buildFunction('volume');
const anyIoFunction = buildFunction('print', { io: 'any' });
const contractIoFunction = buildFunction('log', { io: 'contract' });
const foreignFunction = buildFunction('getpid', { isForeignCode: true });
const incompleteFunction = buildFunction('inherited', { isComplete: false });

const toListed = (readableFunction: ReadableFunction): Record<string, unknown> =>
{
  return { path: readableFunction.path, place: readableFunction.place };
};

// The findings of a package with these functions; null for one nobody read.
const findCapabilities = (functions: ReadableFunction[] | null, isProved: boolean): CapabilityFinding[] =>
{
  return computePackageCapabilities({
    reading: functions === null ? null : buildCapabilityReading(functions),
    isProved: isProved,
  });
};

const summarizeFindings = (findings: CapabilityFinding[]): string[] =>
{
  return findings.map((finding) => finding.state === 'unknown' ? finding.reason : finding.state);
};

describe('buildCapabilityReading', () =>
{
  it('lists each capability with its functions, in one order, and none without a function', () =>
  {
    const secondAnyIo = buildFunction('shout', { io: 'any' });

    const reading = buildCapabilityReading([
      foreignFunction,
      pureFunction,
      contractIoFunction,
      anyIoFunction,
      secondAnyIo,
    ]);

    expect(reading).toEqual({
      uses: [
        { capability: 'any-io', functions: [toListed(anyIoFunction), toListed(secondAnyIo)] },
        { capability: 'contract-io', functions: [toListed(contractIoFunction)] },
        { capability: 'foreign-code', functions: [toListed(foreignFunction)] },
      ],
      isComplete: true,
    });
    expect(buildCapabilityReading([pureFunction])).toEqual({ uses: [], isComplete: true });
  });

  it('lists a function with IO and foreign code under both', () =>
  {
    const reading = buildCapabilityReading([buildFunction('system', { io: 'any', isForeignCode: true })]);

    expect(reading.uses.map((use) => use.capability)).toEqual(['any-io', 'foreign-code']);
  });

  it('is incomplete where the contract of one function is', () =>
  {
    expect(buildCapabilityReading([pureFunction, incompleteFunction])).toEqual({ uses: [], isComplete: false });
  });

  it('goes through JSON and its schema unchanged', () =>
  {
    const reading = buildCapabilityReading([anyIoFunction, contractIoFunction, foreignFunction, incompleteFunction]);

    expect(capabilityReadingSchema.parse(JSON.parse(JSON.stringify(reading)))).toEqual(reading);
  });

  it('cleans the control characters of a path once, so the schema leaves the reading as it is', () =>
  {
    const reading = buildCapabilityReading([
      buildFunction('red\u001B[31m\nforged', { io: 'any', place: { path: 'src/a\u202Eb.rt', line: 1, column: 1 } }),
    ]);

    expect(reading.uses).toEqual([{
      capability: 'any-io',
      functions: [{
        path: 'acme__shout::red\uFFFD[31m forged',
        place: { path: 'src/a\uFFFDb.rt', line: 1, column: 1 },
      }],
    }]);
    expect(capabilityReadingSchema.parse(JSON.parse(JSON.stringify(reading)))).toEqual(reading);
  });
});

describe('computePackageCapabilities', () =>
{
  // The states of any-io, contract-io, and foreign-code, an unknown one by its reason.
  it.each<{ title: string; functions: ReadableFunction[] | null; isProved: boolean; states: string[]; }>([
    {
      title: 'a package nobody read, proved or not',
      functions: null,
      isProved: true,
      states: ['not-read', 'not-read', 'not-read'],
    },
    {
      title: 'foreign code before an incomplete contract and a missing proof',
      functions: [foreignFunction, incompleteFunction],
      isProved: false,
      states: ['foreign-code', 'foreign-code', 'present'],
    },
    {
      title: 'foreign code in a proved package',
      functions: [foreignFunction],
      isProved: true,
      states: ['foreign-code', 'foreign-code', 'present'],
    },
    {
      title: 'an incomplete contract before a missing proof',
      functions: [incompleteFunction],
      isProved: false,
      states: ['incomplete-contract', 'incomplete-contract', 'absent'],
    },
    {
      title: 'an incomplete contract in a proved package',
      functions: [incompleteFunction],
      isProved: true,
      states: ['incomplete-contract', 'incomplete-contract', 'absent'],
    },
    {
      title: 'a missing proof',
      functions: [pureFunction],
      isProved: false,
      states: ['not-proved', 'not-proved', 'absent'],
    },
    {
      title: 'a proved package that does nothing',
      functions: [pureFunction],
      isProved: true,
      states: ['absent', 'absent', 'absent'],
    },
    {
      title: 'IO that is found, whatever else is unknown',
      functions: [anyIoFunction, foreignFunction, incompleteFunction],
      isProved: false,
      states: ['present', 'foreign-code', 'present'],
    },
  ])('judges $title', (testCase) =>
  {
    const findings = findCapabilities(testCase.functions, testCase.isProved);

    expect(findings.map((finding) => finding.capability)).toEqual(['any-io', 'contract-io', 'foreign-code']);
    expect(summarizeFindings(findings)).toEqual(testCase.states);
  });

  it('names the functions of a capability that is present', () =>
  {
    expect(findCapabilities([pureFunction, anyIoFunction], true)[0]).toEqual({
      capability: 'any-io',
      state: 'present',
      functions: [toListed(anyIoFunction)],
    });
  });
});

describe('computeInheritedCapabilities', () =>
{
  const loudName = packageNameSchema.parse('acme__loud');
  const quietName = packageNameSchema.parse('acme__quiet');
  const unreadName = packageNameSchema.parse('acme__unread');
  const printingName = packageNameSchema.parse('acme__printing');

  it('is absent for everything where nothing stands below', () =>
  {
    expect(computeInheritedCapabilities([])).toEqual([
      { capability: 'any-io', state: 'absent' },
      { capability: 'contract-io', state: 'absent' },
      { capability: 'foreign-code', state: 'absent' },
    ]);
  });

  it('takes a present one over an unknown one, and names the packages the state comes from alone', () =>
  {
    const inherited = computeInheritedCapabilities([
      { name: unreadName, capabilities: findCapabilities(null, false) },
      { name: loudName, capabilities: findCapabilities([anyIoFunction], true) },
      { name: quietName, capabilities: findCapabilities([pureFunction], true) },
      { name: printingName, capabilities: findCapabilities([anyIoFunction], false) },
    ]);

    expect(inherited).toEqual([
      { capability: 'any-io', state: 'present', packages: [loudName, printingName] },
      { capability: 'contract-io', state: 'unknown', packages: [unreadName, printingName] },
      { capability: 'foreign-code', state: 'unknown', packages: [unreadName] },
    ]);
  });
});

describe('listCapabilityGains', () =>
{
  // A capability by its state or the reason it is unknown; one that is left out is absent.
  type SpecStates = Partial<Record<Capability, 'present' | UnknownCapabilityReason>>;

  const listed: CapabilityFunction[] = buildCapabilityReading([anyIoFunction]).uses.flatMap((use) => use.functions);

  const buildFindings = (states: SpecStates): CapabilityFinding[] =>
  {
    return capabilitySchema.options.map((capability): CapabilityFinding =>
    {
      const state = states[capability] ?? 'absent';

      switch (state)
      {
        case 'absent':
          return { capability: capability, state: 'absent' };
        case 'present':
          return { capability: capability, state: 'present', functions: listed };
        case 'not-read':
        case 'foreign-code':
        case 'incomplete-contract':
        case 'not-proved':
          return { capability: capability, state: 'unknown', reason: state };
      }
    });
  };

  it.each<{ title: string; before: SpecStates | null; after: SpecStates; gains: unknown[]; }>([
    {
      title: 'what a new package may do, as absent before',
      before: null,
      after: { 'any-io': 'present', 'foreign-code': 'present' },
      gains: [
        { capability: 'any-io', state: 'present', before: 'absent', functions: listed },
        { capability: 'foreign-code', state: 'present', before: 'absent', functions: listed },
      ],
    },
    {
      title: 'what nobody can tell of a new package',
      before: null,
      after: { 'any-io': 'not-proved', 'contract-io': 'not-proved' },
      gains: [
        { capability: 'any-io', state: 'unknown', before: 'absent', reason: 'not-proved' },
        { capability: 'contract-io', state: 'unknown', before: 'absent', reason: 'not-proved' },
      ],
    },
    { title: 'nothing of a new package that does nothing', before: null, after: {}, gains: [] },
    {
      title: 'one that was absent and is present',
      before: {},
      after: { 'contract-io': 'present' },
      gains: [{ capability: 'contract-io', state: 'present', before: 'absent', functions: listed }],
    },
    {
      title: 'one that was absent and is unknown',
      before: {},
      after: { 'any-io': 'incomplete-contract' },
      gains: [{ capability: 'any-io', state: 'unknown', before: 'absent', reason: 'incomplete-contract' }],
    },
    {
      title: 'one that was unknown and is present',
      before: { 'any-io': 'not-proved' },
      after: { 'any-io': 'present' },
      gains: [{ capability: 'any-io', state: 'present', before: 'unknown', functions: listed }],
    },
    {
      title: 'no clause on IO beside any IO before',
      before: { 'any-io': 'present' },
      after: { 'contract-io': 'present' },
      gains: [],
    },
    {
      title: 'any IO alone where a clause on IO comes with it',
      before: {},
      after: { 'any-io': 'present', 'contract-io': 'present' },
      gains: [{ capability: 'any-io', state: 'present', before: 'absent', functions: listed }],
    },
    {
      title: 'no clause on IO that is unknown beside any IO',
      before: { 'any-io': 'present' },
      after: { 'any-io': 'present', 'contract-io': 'not-proved' },
      gains: [],
    },
    {
      title: 'the foreign code, and not what it makes unknown',
      before: {},
      after: { 'any-io': 'foreign-code', 'contract-io': 'foreign-code', 'foreign-code': 'present' },
      gains: [{ capability: 'foreign-code', state: 'present', before: 'absent', functions: listed }],
    },
    {
      title: 'nothing of a package that stayed unread',
      before: {},
      after: { 'any-io': 'not-read', 'contract-io': 'not-read', 'foreign-code': 'not-read' },
      gains: [],
    },
    {
      title: 'nothing where all stays as it was',
      before: { 'any-io': 'present', 'contract-io': 'not-proved', 'foreign-code': 'present' },
      after: { 'any-io': 'present', 'contract-io': 'not-proved', 'foreign-code': 'present' },
      gains: [],
    },
    {
      title: 'nothing that stays unknown for another reason',
      before: { 'any-io': 'not-proved', 'contract-io': 'not-proved' },
      after: { 'any-io': 'incomplete-contract', 'contract-io': 'incomplete-contract' },
      gains: [],
    },
    {
      title: 'nothing that is lost',
      before: { 'any-io': 'present', 'contract-io': 'not-proved', 'foreign-code': 'present' },
      after: {},
      gains: [],
    },
  ])('lists $title', (testCase) =>
  {
    const before = testCase.before === null ? null : buildFindings(testCase.before);

    expect(listCapabilityGains(before, buildFindings(testCase.after))).toEqual(testCase.gains);
  });
});
