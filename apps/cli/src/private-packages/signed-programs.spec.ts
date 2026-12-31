import { describe, expect, it } from 'vitest';

import type { PackageDocument } from '@rattlebell/contract/package-document';
import type { SpecPlatform } from '@rattlebell/contract/package-document.fixtures';

import { compilerTargetSchema } from '@rattlebell/contract/compilers';
import { programNameSchema } from '@rattlebell/contract/names';
import {
  buildSpecPackageDocumentFromVersions,
  buildSpecPackageVersion,
  buildSpecProgramCheck,
  buildSpecServedProgram,
  buildSpecWithheldProgram,
} from '@rattlebell/contract/package-document.fixtures';
import { integritySchema } from '@rattlebell/contract/versions';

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
  const [listedServe] = listServedPrograms(signedDocument);

  if (listedServe === undefined)
  {
    throw new Error('The document lists no program with a file.');
  }

  it('finds the signed path of the program, whatever path it was read at', () =>
  {
    expect(findSignedPath(signedDocument, listedServe)).toBe(signedServe.path);
  });

  it.each([
    { field: 'name', other: { name: programNameSchema.parse('migrate') } },
    { field: 'target', other: { target: compilerTargetSchema.parse('aarch64-darwin') } },
    { field: 'integrity', other: { integrity: integritySchema.parse(`sha256-${'A'.repeat(43)}=`) } },
  ])('answers null where the document lists no program of the same $field', ({ other }) =>
  {
    expect(findSignedPath(signedDocument, { ...listedServe, ...other })).toBeNull();
  });
});
