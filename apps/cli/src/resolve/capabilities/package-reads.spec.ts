import { describe, expect, it } from 'vitest';

import type { CapabilityReading } from '@rattlebell/contract/capabilities';
import type { BellError } from '@rattlebell/contract/errors';
import type { PackageName } from '@rattlebell/contract/names';

import type { PackageReads } from './package-reads.ts';

import { packageNameSchema } from '@rattlebell/contract/names';

import {
  findNextRoot,
  listOpenNames,
  settleEveryOpen,
  settleFaulty,
  settleRead,
  startPackageReads,
} from './package-reads.ts';

const emptyReading: CapabilityReading = { uses: [], isComplete: true };
const incompleteReading: CapabilityReading = { uses: [], isComplete: false };

const firstError: BellError = { code: 'build-failed', message: 'The first fault.', fix: 'Mend it.' };
const secondError: BellError = { code: 'build-failed', message: 'The second fault.', fix: 'Mend it.' };

const toNames = (names: string[]): PackageName[] =>
{
  return names.map((name) => packageNameSchema.parse(name));
};

const startSpecReads = (names: string[], dependencyNames: Record<string, string[]>): PackageReads =>
{
  return startPackageReads({
    names: toNames(names),
    dependencyNames: new Map(
      Object.entries(dependencyNames).map(([name, dependencies]) =>
      {
        return [packageNameSchema.parse(name), toNames(dependencies)];
      }),
    ),
  });
};

const toReadings = (names: string[], reading: CapabilityReading): Map<PackageName, CapabilityReading> =>
{
  return new Map(toNames(names).map((name) => [name, reading]));
};

const chain = { http: ['json'], json: ['text'], text: [], sqlite: [] };

describe('findNextRoot', () =>
{
  it('takes the open package with the most below it, also through one nobody asked for', () =>
  {
    const reads = startSpecReads(['text', 'sqlite', 'http'], chain);

    expect(findNextRoot(reads)).toBe('http');
    expect(findNextRoot(settleRead(reads, toReadings(['http', 'text'], emptyReading)))).toBe('sqlite');
  });

  it('finds none once each is settled, and none where nothing is asked for', () =>
  {
    expect(findNextRoot(settleEveryOpen(startSpecReads(['json', 'text'], chain), firstError))).toBeNull();
    expect(findNextRoot(startSpecReads([], chain))).toBeNull();
  });
});

describe('settleRead', () =>
{
  it('settles the open packages with a reading alone, and leaves out one nobody asked for', () =>
  {
    const reads = settleRead(startSpecReads(['http', 'text'], chain), toReadings(['json', 'text'], emptyReading));

    expect([...reads.settled]).toEqual([['text', { success: true, value: emptyReading }]]);
    expect(listOpenNames(reads)).toEqual(['http']);
  });
});

describe('settleFaulty', () =>
{
  it('settles the named package and each open one above it, also below one nobody asked for', () =>
  {
    const reads = settleFaulty(startSpecReads(['http', 'text', 'sqlite'], chain), toNames(['json']), firstError);

    expect([...reads.settled]).toEqual([['http', { success: false, error: firstError }]]);
    expect(listOpenNames(reads)).toEqual(['text', 'sqlite']);
  });
});

describe('a settled package', () =>
{
  it('keeps its first outcome whatever comes later', () =>
  {
    const read = settleRead(startSpecReads(['json', 'text'], chain), toReadings(['json'], emptyReading));
    const faulty = settleFaulty(read, toNames(['text']), firstError);
    const settledAgain = settleEveryOpen(
      settleRead(faulty, toReadings(['json', 'text'], incompleteReading)),
      secondError,
    );

    expect([...settledAgain.settled]).toEqual([
      ['json', { success: true, value: emptyReading }],
      ['text', { success: false, error: firstError }],
    ]);
  });
});

describe('a cycle among the packages', () =>
{
  it('leaves a package out of what stands below itself, and ends with the fault of its first root', () =>
  {
    const reads = startSpecReads(['text', 'json', 'http', 'sqlite'], {
      ...chain,
      json: ['text', 'sqlite'],
      text: ['json'],
    });

    expect(reads.namesBelow.get(packageNameSchema.parse('json'))).toEqual(new Set(['text', 'sqlite']));

    const roots: PackageName[] = [];
    let openReads = reads;

    for (let root = findNextRoot(openReads); root !== null; root = findNextRoot(openReads))
    {
      roots.push(root);
      openReads = settleFaulty(openReads, [root], firstError);
    }

    expect(roots).toEqual(['http', 'text', 'sqlite']);
  });
});
