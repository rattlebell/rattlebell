import type { DependencyListName } from '@rattlebell/contract/manifest';

import { packageNameSchema } from '@rattlebell/contract/names';
import { rangeSchema } from '@rattlebell/contract/versions';
import { describe, expect, it } from 'vitest';

import { formatAddCommand, formatWaivingListNote, isUnsafeList } from './dependency-lists.ts';

describe('formatAddCommand', () =>
{
  it.each<{ name: string; range: string | null; list: DependencyListName; command: string; }>([
    { name: 'json', range: null, list: 'dependencies', command: 'bell add json' },
    { name: 'json', range: '^1.3.0', list: 'unsafeDependencies', command: 'bell add json@^1.3.0 --unsafe' },
    {
      name: 'acme__file_path',
      range: '1.4.0',
      list: 'failedProofDependencies',
      command: 'bell add @acme/file_path@1.4.0 --allow-failed-proof',
    },
    {
      name: 'acme__file_path',
      range: null,
      list: 'unsafeDependencies',
      command: 'bell add @acme/file_path --unsafe',
    },
    { name: 'json', range: '>=1.0.0', list: 'unsafeDependencies', command: `bell add 'json@>=1.0.0' --unsafe` },
  ])('writes $command', (example) =>
  {
    expect(formatAddCommand({
      name: packageNameSchema.parse(example.name),
      range: example.range === null ? null : rangeSchema.parse(example.range),
      list: example.list,
    })).toBe(example.command);
  });
});

describe('isUnsafeList and formatWaivingListNote', () =>
{
  it.each<{ list: DependencyListName | null; isUnsafe: boolean; note: string; }>([
    { list: null, isUnsafe: false, note: '' },
    { list: 'dependencies', isUnsafe: false, note: '' },
    { list: 'unsafeDependencies', isUnsafe: true, note: ' (in unsafeDependencies)' },
    { list: 'failedProofDependencies', isUnsafe: false, note: ' (in failedProofDependencies)' },
  ])('answer for $list whether it is unsafe, $isUnsafe, and the note "$note"', (example) =>
  {
    expect(isUnsafeList(example.list)).toBe(example.isUnsafe);
    expect(formatWaivingListNote(example.list)).toBe(example.note);
  });
});
