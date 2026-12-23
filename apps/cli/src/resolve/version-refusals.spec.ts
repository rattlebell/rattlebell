import type { VersionPlatformState } from '@rattlebell/contract/index-document';
import type { PlatformWaiver } from '@rattlebell/contract/manifest';

import { versionSchema } from '@rattlebell/contract/versions';
import { describe, expect, it } from 'vitest';

import type { RefusedVersion, VersionRefusalNotAccepted } from './version-refusals.ts';

import { specAcceptedElsewhereRefusal } from '../testing/index-versions.ts';
import { formatRefusedVersion, formatUnprovedVersion, isPlatformRuleWaived } from './version-refusals.ts';

const provedWithOtherRattle: RefusedVersion<VersionRefusalNotAccepted> = {
  version: versionSchema.parse('1.5.0'),
  reason: specAcceptedElsewhereRefusal,
};

const pending: RefusedVersion<VersionRefusalNotAccepted> = {
  version: versionSchema.parse('1.5.0'),
  reason: { kind: 'not-accepted', state: 'pending' },
};

const platformStates: VersionPlatformState[] = [
  'accepted',
  'accepted-elsewhere',
  'pending',
  'undecided',
  'not-checked',
  'refused',
];

describe('isPlatformRuleWaived', () =>
{
  it.each<{ title: string; waiver: PlatformWaiver; waivedStates: VersionPlatformState[]; }>([
    { title: 'no state without an entry', waiver: { kind: 'none' }, waivedStates: [] },
    {
      title: 'every state but refused for an entry of unsafeDependencies',
      waiver: { kind: 'unsafe' },
      waivedStates: ['accepted', 'accepted-elsewhere', 'pending', 'undecided', 'not-checked'],
    },
    {
      title: 'every state of the version an entry of failedProofDependencies names',
      waiver: { kind: 'failed-proof', version: versionSchema.parse('1.5.0') },
      waivedStates: platformStates,
    },
    {
      title: 'no state of another version than the one an entry of failedProofDependencies names',
      waiver: { kind: 'failed-proof', version: versionSchema.parse('1.4.0') },
      waivedStates: [],
    },
  ])('lifts $title', (example) =>
  {
    const waivedStates = platformStates.filter((state) =>
    {
      return isPlatformRuleWaived({ waiver: example.waiver, version: versionSchema.parse('1.5.0'), state: state });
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
