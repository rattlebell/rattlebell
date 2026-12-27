import { describe, expect, it } from 'vitest';

import type { LockfileFormat2 } from '@rattlebell/contract/lockfile';
import type { ProjectManifest } from '@rattlebell/contract/manifest';

import type { JsonFileOutcome } from '../lib/json-file.ts';

import { lockfileFormat2Schema } from '@rattlebell/contract/lockfile';
import { projectManifestSchema } from '@rattlebell/contract/manifest';

import { parseJsonValue } from './json-text.ts';
import { hasOldProjectFile, planProjectMove } from './project-move.ts';

const OLD_PIN = '0123456789abcdef0123456789abcdef01234567';

const manifestJson = { name: 'app', version: '1.0.0', description: 'An app.', license: 'MIT' };

const buildSpecManifestOutcome = (fields: Record<string, unknown>): JsonFileOutcome<ProjectManifest> =>
{
  return parseJsonValue({ ...manifestJson, ...fields }, projectManifestSchema);
};

const buildSpecLockfileOutcome = (formatVersion: number): JsonFileOutcome<LockfileFormat2> =>
{
  return parseJsonValue({ formatVersion: formatVersion, packages: {} }, lockfileFormat2Schema);
};

const unpinnedManifest = buildSpecManifestOutcome({});
const currentLockfile = buildSpecLockfileOutcome(2);

describe('planProjectMove', () =>
{
  it('takes a commit alone as no pin and a lockfile of the old format as none, and names both', () =>
  {
    const plan = planProjectMove({
      manifest: buildSpecManifestOutcome({ rattle: OLD_PIN }),
      lockfile: buildSpecLockfileOutcome(1),
    });

    expect(plan).toEqual({
      manifest: unpinnedManifest,
      lockfile: { kind: 'absent' },
      move: { oldPin: OLD_PIN, hasOldLockfile: true },
    });
    expect(plan.manifest.kind).toBe('parsed');
  });

  it('keeps every other fault of a manifest with an old pin, without one of the pin', () =>
  {
    const plan = planProjectMove({
      manifest: buildSpecManifestOutcome({ rattle: OLD_PIN, extra: true }),
      lockfile: currentLockfile,
    });

    expect(plan).toEqual({
      manifest: {
        kind: 'invalid',
        issueList: 'extra: unknown key',
        json: { ...manifestJson, rattle: null, extra: true },
      },
      lockfile: currentLockfile,
      move: { oldPin: OLD_PIN, hasOldLockfile: false },
    });
  });

  it.each<{
    title: string;
    manifest: JsonFileOutcome<ProjectManifest>;
    lockfile: JsonFileOutcome<LockfileFormat2>;
  }>([
    {
      title: 'files of today',
      manifest: buildSpecManifestOutcome({ rattle: 'rattle-foundation@0.1.0-preview.3' }),
      lockfile: currentLockfile,
    },
    { title: 'a project without a pin and a lockfile', manifest: unpinnedManifest, lockfile: { kind: 'absent' } },
    {
      title: 'a pin with another fault',
      manifest: buildSpecManifestOutcome({ rattle: `anthropic@${OLD_PIN}` }),
      lockfile: currentLockfile,
    },
    { title: 'a short commit', manifest: buildSpecManifestOutcome({ rattle: '0123456' }), lockfile: currentLockfile },
    {
      title: 'a lockfile of a newer format',
      manifest: unpinnedManifest,
      lockfile: buildSpecLockfileOutcome(4),
    },
    {
      title: 'a manifest and a lockfile that are no object',
      manifest: parseJsonValue(null, projectManifestSchema),
      lockfile: parseJsonValue([], lockfileFormat2Schema),
    },
    {
      title: 'files it cannot read',
      manifest: { kind: 'unreadable', systemCode: 'EACCES' },
      lockfile: { kind: 'not-json', syntaxError: 'Unexpected end of JSON input' },
    },
  ])('leaves $title as they are', (testCase) =>
  {
    const files = { manifest: testCase.manifest, lockfile: testCase.lockfile };

    expect(planProjectMove(files)).toEqual({ ...files, move: { oldPin: null, hasOldLockfile: false } });
  });
});

describe('hasOldProjectFile', () =>
{
  it.each([
    { oldPin: OLD_PIN, hasOldLockfile: false, expected: true },
    { oldPin: null, hasOldLockfile: true, expected: true },
    { oldPin: null, hasOldLockfile: false, expected: false },
  ])('answers $expected for the pin $oldPin and an old lockfile $hasOldLockfile', ({ expected, ...move }) =>
  {
    expect(hasOldProjectFile(move)).toBe(expected);
  });
});
