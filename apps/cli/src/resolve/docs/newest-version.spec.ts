import { describe, expect, it } from 'vitest';

import type { PackageDocument } from '@rattlebell/contract/package-document';

import {
  buildSpecAcceptedCheck,
  specCompiler,
  specOtherCompiler,
} from '@rattlebell/contract/package-document.fixtures';

import type { SpecAgedVersion } from '../../testing/package-documents.ts';

import { getSpecError, getSpecValue } from '../../testing/bell-result.ts';
import { buildSpecAgedPackageDocument } from '../../testing/package-documents.ts';
import { SPEC_YANK } from '../../testing/published-programs.ts';
import { findNewestReadableVersion } from './newest-version.ts';

const buildSpecDocument = (versions: SpecAgedVersion[]): PackageDocument =>
{
  return buildSpecAgedPackageDocument({
    name: 'acme__http',
    now: new Date('2026-01-03T00:00:00.000Z'),
    versions: versions,
  });
};

describe('findNewestReadableVersion', () =>
{
  it.each<{ title: string; versions: SpecAgedVersion[]; newest: string; }>([
    {
      title: 'the newest accepted one, below a newer one that is refused or still waits for its check',
      versions: [
        { version: '1.0.0' },
        { version: '1.1.0' },
        { version: '1.2.0', platform: 'refused' },
        { version: '1.3.0', platform: 'pending' },
      ],
      newest: '1.1.0',
    },
    {
      title: 'one an older compiler accepted and the newest refused',
      versions: [
        { version: '1.0.0' },
        {
          version: '1.1.0',
          platform: [
            { compiler: specCompiler, state: 'refused' },
            buildSpecAcceptedCheck([{}], specOtherCompiler),
          ],
        },
      ],
      newest: '1.1.0',
    },
    {
      title: 'none that is yanked or unpublished',
      versions: [
        { version: '1.0.0' },
        { version: '1.1.0', yank: SPEC_YANK },
        { version: '1.2.0', state: 'unpublished' },
      ],
      newest: '1.0.0',
    },
    {
      title: 'the newest of the rest while the platform accepted none it can take',
      versions: [
        { version: '1.0.0', platform: 'refused' },
        { version: '1.1.0', platform: 'not-checked' },
        { version: '1.2.0', yank: SPEC_YANK },
      ],
      newest: '1.1.0',
    },
  ])('takes $title', ({ versions, newest }) =>
  {
    expect(getSpecValue(findNewestReadableVersion(buildSpecDocument(versions))).version).toBe(newest);
  });

  it('names a yanked version where nothing else is left to read', () =>
  {
    const document = buildSpecDocument([
      { version: '1.0.0', yank: SPEC_YANK },
      { version: '1.1.0', yank: SPEC_YANK },
      { version: '1.2.0', state: 'unpublished' },
    ]);

    expect(getSpecError(findNewestReadableVersion(document))).toEqual({
      code: 'version-unsatisfied',
      message: '@acme/http has no version that is neither yanked nor unpublished, so none counts as its newest one.',
      fix: 'Name the version to read, such as @acme/http@1.1.0, which is yanked.',
    });
  });

  it('sends nobody to a version of a package that has none left', () =>
  {
    const document = buildSpecDocument([{ version: '1.0.0', state: 'unpublished' }]);

    expect(getSpecError(findNewestReadableVersion(document))).toMatchObject({
      code: 'version-unsatisfied',
      fix: 'Name another package; `bell info @acme/http` shows what became of the versions of this one.',
    });
  });
});
