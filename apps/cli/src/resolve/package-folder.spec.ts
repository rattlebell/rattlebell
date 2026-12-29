import { describe, expect, it } from 'vitest';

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

  it.each(['./src/lib.rt', 'src//lib.rt'])('names the spelling of the archive for the root %s', (rootFilePath) =>
  {
    const error = findMissingRootFilesRefusal({
      crate: buildSpecCrate('acme__http', { rootFilePath: rootFilePath }),
      programs: noPackagePrograms,
      archive: { entryPaths: ['rattlebell.json', 'src/lib.rt'], nestedPackagePaths: [] },
    });

    expect(error).toEqual({
      code: 'invalid-package-folder',
      message: `@acme/http is not packed, since its folder breaks the rules of a published package:
  the root "${rootFilePath}" is not the path as the archive spells it`,
      fix: 'Write "root": "src/lib.rt" in rattlebell.json. Then run the command again.',
    });
  });

  it('names the spelling of the root and the files that are missing in one refusal', () =>
  {
    const error = findMissingRootFilesRefusal({
      crate: buildSpecCrate('acme__http', { rootFilePath: './src/lib.rt' }),
      programs: programs,
      archive: { entryPaths: ['src/lib.rt'], nestedPackagePaths: [] },
    });

    expect(error?.message).toContain(`
  the root "./src/lib.rt" is not the path as the archive spells it
  the package would lack "bins/serve/src/main.rt", the root file of the program serve`);
    expect(error?.fix).toMatch(/^Write "root": "src\/lib\.rt" in rattlebell\.json\. Put each file .* Then run/u);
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
