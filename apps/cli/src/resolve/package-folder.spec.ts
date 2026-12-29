import { describe, expect, it } from 'vitest';

import { PACKAGE_PROGRAM_MAX_COUNT } from '@rattlebell/contract/limits';
import { noPackagePrograms } from '@rattlebell/proof-system/package-programs';
import {
  buildSpecCrate,
  buildSpecInternalCrate,
  buildSpecProgram,
} from '@rattlebell/proof-system/proof-crate.fixtures';

import { findCrateFaultsRefusal, findMissingRootFilesRefusal } from './package-folder.ts';

const crate = buildSpecCrate('acme__http', {
  internalCrates: { found: [buildSpecInternalCrate('acme__http___codec')], faults: [] },
});
const programs = { found: [buildSpecProgram('serve')], faults: [] };
const rootFilePaths = ['bins/serve/src/main.rt', 'crates/codec/src/lib.rt', 'src/lib.rt'];

describe('findCrateFaultsRefusal', () =>
{
  it('refuses nothing in a package without a fault', () =>
  {
    expect(findCrateFaultsRefusal({ crate: crate, programs: programs })).toBeNull();
  });

  it('names every fault of crates/ and of bins/ in a line of its own', () =>
  {
    expect(findCrateFaultsRefusal({
      crate: buildSpecCrate('acme__http', { internalCrates: { found: [], faults: ['one', 'two'] } }),
      programs: { found: [], faults: ['three'] },
    })).toMatchObject({
      code: 'invalid-package-folder',
      message: `@acme/http is not packed, since its folder breaks the rules of a published package:
  one
  two
  three`,
    });
  });

  it('counts the program of the root file into the programs a package may have', () =>
  {
    const found = Array.from({ length: PACKAGE_PROGRAM_MAX_COUNT }, (_, i) => buildSpecProgram(`tool${i}`));
    const fullPrograms = { found: found, faults: [] };
    const programCrate = buildSpecCrate('acme__http', { kind: 'program', rootFilePath: 'src/main.rt' });

    expect(findCrateFaultsRefusal({ crate: crate, programs: fullPrograms })).toBeNull();
    expect(findCrateFaultsRefusal({ crate: programCrate, programs: fullPrograms })?.message).toContain(
      `the package has ${PACKAGE_PROGRAM_MAX_COUNT + 1} programs`,
    );
  });

  it('refuses a program that bears the name of the root program', () =>
  {
    const programCrate = buildSpecCrate('acme__http', { kind: 'program', rootFilePath: 'src/main.rt' });

    expect(
      findCrateFaultsRefusal({ crate: programCrate, programs: { found: [buildSpecProgram('http')], faults: [] } })
        ?.message,
    ).toContain('src/main.rt and bins/http are both the program http');
  });
});

describe('findMissingRootFilesRefusal', () =>
{
  it('refuses nothing in an archive with the root file of every crate, whatever it leaves out', () =>
  {
    expect(findMissingRootFilesRefusal({
      crate: crate,
      programs: programs,
      archive: { entryPaths: rootFilePaths, nestedPackagePaths: ['samples/demo'] },
    })).toBeNull();
  });

  it('names each missing root file, and the package of its own that holds it', () =>
  {
    expect(findMissingRootFilesRefusal({
      crate: crate,
      programs: programs,
      archive: { entryPaths: ['rattlebell.json'], nestedPackagePaths: ['bins/serve/src', 'crates/codec/src'] },
    })).toMatchObject({
      code: 'invalid-package-folder',
      message: `@acme/http is not packed, since its folder breaks the rules of a published package:
  the package would lack "src/lib.rt", the root file of the package
  the package would lack "crates/codec/src/lib.rt", the root file of the internal crate acme__http___codec, since the folder "crates/codec/src" holds a rattlebell.json of its own and is left out as another package
  the package would lack "bins/serve/src/main.rt", the root file of the program serve, since the folder "bins/serve/src" holds a rattlebell.json of its own and is left out as another package`,
    });
  });

  it('blames no package whose path only starts like that of the root file', () =>
  {
    expect(
      findMissingRootFilesRefusal({
        crate: buildSpecCrate('acme__http'),
        programs: noPackagePrograms,
        archive: { entryPaths: [], nestedPackagePaths: ['sr'] },
      })?.message,
    ).not.toContain('left out');
  });
});
