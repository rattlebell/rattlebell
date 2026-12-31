import { describe, expect, it } from 'vitest';

import type { PackageDocument } from '@rattlebell/contract/package-document';
import type { SpecPlatform } from '@rattlebell/contract/package-document.fixtures';

import {
  buildSpecPackageDocumentFromVersions,
  buildSpecPackageVersion,
  buildSpecProgramCheck,
  buildSpecServedProgram,
  buildSpecWithheldProgram,
} from '@rattlebell/contract/package-document.fixtures';

import { findSpecSecrets, signSpecProgram } from '../testing/private-packages.ts';
import { findSignedPath, listServedPrograms, removeProgramSignatures } from './signed-programs.ts';

const buildDocument = (platforms: SpecPlatform[]): PackageDocument =>
{
  return buildSpecPackageDocumentFromVersions({
    name: 'acme__http',
    versions: platforms.map((platform, i) =>
    {
      return buildSpecPackageVersion({ name: 'acme__http', version: `1.${i}.0`, platform: platform });
    }),
  });
};

const serve = buildSpecServedProgram({ name: 'serve' });
const signedServe = signSpecProgram(serve);
const withheld = buildSpecWithheldProgram({ name: 'migrate', cause: { kind: 'file-missing' } });

const signedDocument = buildDocument([
  [buildSpecProgramCheck([{ dependencies: {}, programs: [signedServe, withheld] }])],
  'refused',
  'accepted',
]);

describe('removeProgramSignatures', () =>
{
  it('leaves the document of a public package, with the signature of each program taken out', () =>
  {
    const unsigned = removeProgramSignatures(signedDocument);

    expect(unsigned).toEqual(buildDocument([
      [buildSpecProgramCheck([{ dependencies: {}, programs: [serve, withheld] }])],
      'refused',
      'accepted',
    ]));
    expect(findSpecSecrets(JSON.stringify(unsigned))).toEqual([]);
  });
});

describe('listServedPrograms', () =>
{
  it('answers the programs with a file alone', () =>
  {
    expect(listServedPrograms(signedDocument).map((program) => program.name)).toEqual(['serve']);
  });
});

describe('findSignedPath', () =>
{
  it('finds the signed path by the one without a signature', () =>
  {
    expect(findSignedPath(signedDocument, serve.path)).toBe(signedServe.path);
  });

  it('answers null for a program the document lists no more', () =>
  {
    expect(findSignedPath(signedDocument, `${serve.path}/other`)).toBeNull();
  });
});
