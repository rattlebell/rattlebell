import type { VersionPlatformState } from '@rattlebell/contract/index-document';

import { manifestSchema } from '@rattlebell/contract/manifest';
import { versionSchema } from '@rattlebell/contract/versions';
import { describe, expect, it } from 'vitest';

import type { SpecPlatform } from '../testing/index-versions.ts';
import type { RefusedVersion, VersionRefusalNotAccepted } from './version-refusals.ts';

import {
  buildSpecIndexDocumentFromVersions,
  buildSpecIndexVersion,
  SPEC_RATTLE_REVISION,
  specAcceptedElsewhere,
  specAcceptedElsewhereRefusal,
} from '../testing/index-versions.ts';
import { formatRefusedVersion, formatUnprovedVersion, isIndexVersionWaived } from './version-refusals.ts';

const provedWithOtherRattle: RefusedVersion<VersionRefusalNotAccepted> = {
  version: versionSchema.parse('1.5.0'),
  reason: specAcceptedElsewhereRefusal,
};

const pending: RefusedVersion<VersionRefusalNotAccepted> = {
  version: versionSchema.parse('1.5.0'),
  reason: { kind: 'not-accepted', state: 'pending' },
};

type SpecPlatformAnswer = {
  platform: SpecPlatform;
  isCheckedByPlatform: boolean;
};

// What the index holds for version 1.5.0 of file_path to read as each state in a project of SPEC_RATTLE_REVISION.
const platformAnswers: Record<VersionPlatformState, SpecPlatformAnswer> = {
  'accepted': { platform: 'accepted', isCheckedByPlatform: true },
  'accepted-elsewhere': { platform: specAcceptedElsewhere, isCheckedByPlatform: true },
  'pending': { platform: 'pending', isCheckedByPlatform: true },
  'undecided': { platform: 'undecided', isCheckedByPlatform: true },
  'not-checked': { platform: null, isCheckedByPlatform: false },
  'refused': { platform: 'refused', isCheckedByPlatform: true },
};

const platformStates = Object.keys(platformAnswers);

describe('isIndexVersionWaived', () =>
{
  it.each<{ title: string; lists: object; waivedStates: string[]; }>([
    { title: 'no state without an entry', lists: {}, waivedStates: [] },
    {
      title: 'no state for an entry of dependencies',
      lists: { dependencies: { file_path: '^1.0.0' } },
      waivedStates: [],
    },
    {
      title: 'every state but refused for an entry of unsafeDependencies',
      lists: { unsafeDependencies: { file_path: '^1.0.0' } },
      waivedStates: ['accepted', 'accepted-elsewhere', 'pending', 'undecided', 'not-checked'],
    },
    {
      title: 'every state of the version an entry of failedProofDependencies names',
      lists: { failedProofDependencies: { file_path: '1.5.0' } },
      waivedStates: platformStates,
    },
    {
      title: 'no state of another version than the one an entry of failedProofDependencies names',
      lists: { failedProofDependencies: { file_path: '1.4.0' } },
      waivedStates: [],
    },
  ])('lifts $title', (example) =>
  {
    const root = manifestSchema.parse({
      name: 'app',
      version: '1.0.0',
      description: 'An app.',
      license: 'MIT',
      rattle: SPEC_RATTLE_REVISION,
      ...example.lists,
    });
    const waivedStates = Object.entries(platformAnswers).flatMap(([state, answer]) =>
    {
      const version = buildSpecIndexVersion({
        name: 'file_path',
        version: '1.5.0',
        integrity: `sha256-${'A'.repeat(43)}=`,
        publishedAt: '2026-01-01T00:00:00.000Z',
        platform: answer.platform,
      });
      const document = buildSpecIndexDocumentFromVersions({
        name: 'file_path',
        versions: [version],
        isCheckedByPlatform: answer.isCheckedByPlatform,
      });

      return isIndexVersionWaived({ root: root, name: document.name, document: document, version: version })
        ? [state]
        : [];
    });

    expect(waivedStates).toEqual(example.waivedStates);
  });
});

describe('formatRefusedVersion', () =>
{
  it('names the Rattle a version is proved with beside the one of the project', () =>
  {
    expect(formatRefusedVersion(provedWithOtherRattle)).toBe(
      '1.5.0 (proved with Rattle fedcba9, this project uses Rattle 0123456)',
    );
  });
});

describe('formatUnprovedVersion', () =>
{
  it('does not say that the project uses the Rattle it was judged for', () =>
  {
    expect(formatUnprovedVersion(provedWithOtherRattle)).toBe(
      '1.5.0 (proved with Rattle fedcba9, not with Rattle 0123456)',
    );
  });

  it('words every other refusal as formatRefusedVersion does', () =>
  {
    expect(formatUnprovedVersion(pending)).toBe(formatRefusedVersion(pending));
  });
});
