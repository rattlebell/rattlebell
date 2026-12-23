import { rattleRevisionSchema } from '@rattlebell/contract/toolchains';
import { versionSchema } from '@rattlebell/contract/versions';
import { describe, expect, it } from 'vitest';

import type { RefusedVersion, VersionRefusalNotAccepted } from './version-refusals.ts';

import { SPEC_OTHER_RATTLE_REVISION, SPEC_RATTLE_REVISION } from '../testing/index-versions.ts';
import { formatRefusedVersion, formatUnprovedVersion } from './version-refusals.ts';

const provedWithOtherRattle: RefusedVersion<VersionRefusalNotAccepted> = {
  version: versionSchema.parse('1.5.0'),
  reason: {
    kind: 'not-accepted',
    state: 'accepted-elsewhere',
    acceptedRattle: rattleRevisionSchema.parse(SPEC_OTHER_RATTLE_REVISION),
    judgedRattle: rattleRevisionSchema.parse(SPEC_RATTLE_REVISION),
  },
};

const pending: RefusedVersion<VersionRefusalNotAccepted> = {
  version: versionSchema.parse('1.5.0'),
  reason: { kind: 'not-accepted', state: 'pending' },
};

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
