import type { BellResult } from '@rattlebell/contract/errors';

import { RATTLE_MANIFEST_FILE_NAME } from '@rattlebell/contract/rattle-manifest';

import type { ForeignFiles, ForeignPackage } from './foreign/package.ts';

import { MODULE_FILE_NAME } from './bazel/module.ts';
import { buildFileNames, readBazelPackage } from './bazel/package.ts';
import { readCargoRattlePackage } from './cargo-rattle.ts';
import { readMaracaPackage } from './maraca.ts';
import { RATTLE_TOML_FILE_NAME } from './rattle-toml.ts';
import { RATTLERY_CONFIG_FILE_NAME, RATTLERY_MANIFEST_FILE_NAME } from './rattlery.ts';

export type ForeignFormat = {
  // The name of the file decides its format, so no content is guessed at.
  fileName: string;
  // Read too where they stand in the folder of the file. Each is given by the names it goes by, and the first one that
  // stands is read alone.
  companionFileNames: string[][];
  // Read too where one stands in the folder of the file or in one above it, the nearest one.
  nearestFileName: string | null;
  readPackage: (files: ForeignFiles) => BellResult<ForeignPackage>;
};

// In the order in which bell looks for a file where the call names none. A package of Rattlery is one of Bazel with
// metadata beside it, so both have one reader.
export const foreignFormats: ForeignFormat[] = [
  { fileName: 'maraca.toml', companionFileNames: [], nearestFileName: null, readPackage: readMaracaPackage },
  { fileName: 'Seed.toml', companionFileNames: [], nearestFileName: null, readPackage: readMaracaPackage },
  {
    fileName: RATTLERY_MANIFEST_FILE_NAME,
    companionFileNames: [[...buildFileNames], [RATTLERY_CONFIG_FILE_NAME], [RATTLE_TOML_FILE_NAME]],
    nearestFileName: MODULE_FILE_NAME,
    readPackage: readBazelPackage,
  },
  {
    fileName: RATTLE_MANIFEST_FILE_NAME,
    companionFileNames: [[RATTLE_TOML_FILE_NAME]],
    nearestFileName: null,
    readPackage: readCargoRattlePackage,
  },
  ...buildFileNames.map((fileName): ForeignFormat =>
  {
    return {
      fileName: fileName,
      companionFileNames: [[RATTLERY_MANIFEST_FILE_NAME], [RATTLERY_CONFIG_FILE_NAME], [RATTLE_TOML_FILE_NAME]],
      nearestFileName: MODULE_FILE_NAME,
      readPackage: readBazelPackage,
    };
  }),
];

// null for a name bell reads nothing from.
export const findForeignFormat = (fileName: string): ForeignFormat | null =>
{
  return foreignFormats.find((format) => format.fileName === fileName) ?? null;
};
