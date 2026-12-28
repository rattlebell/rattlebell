import type { BellResult } from '@rattlebell/contract/errors';

import { RATTLE_MANIFEST_FILE_NAME } from '@rattlebell/contract/rattle-manifest';

import type { ForeignFiles, ForeignPackage } from './foreign-package.ts';

import { readBazelPackage } from './bazel.ts';
import { readCargoRattlePackage } from './cargo-rattle.ts';
import { readMaracaPackage } from './maraca.ts';

export type ForeignFormat = {
  // The name of the file decides its format, so no content is guessed at.
  fileName: string;
  // Read too where they stand in the folder of the file.
  companionFileNames: string[];
  // Read too where one stands in the folder of the file or in one above it, the nearest one.
  nearestFileName: string | null;
  readPackage: (files: ForeignFiles) => BellResult<ForeignPackage>;
};

const RATTLE_TOML_FILE_NAME = 'rattle.toml';
const RATTLERY_CONFIG_FILE_NAME = 'rtly.toml';
const MODULE_FILE_NAME = 'MODULE.bazel';

// In the order in which bell looks for a file where the call names none. A package of Rattlery is one of Bazel with
// metadata beside it, so both have one reader.
export const foreignFormats: ForeignFormat[] = [
  { fileName: 'maraca.toml', companionFileNames: [], nearestFileName: null, readPackage: readMaracaPackage },
  { fileName: 'Seed.toml', companionFileNames: [], nearestFileName: null, readPackage: readMaracaPackage },
  {
    fileName: 'rattlery.json',
    companionFileNames: ['BUILD.bazel', 'BUILD', RATTLERY_CONFIG_FILE_NAME, RATTLE_TOML_FILE_NAME],
    nearestFileName: MODULE_FILE_NAME,
    readPackage: readBazelPackage,
  },
  {
    fileName: RATTLE_MANIFEST_FILE_NAME,
    companionFileNames: [RATTLE_TOML_FILE_NAME],
    nearestFileName: null,
    readPackage: readCargoRattlePackage,
  },
  {
    fileName: 'BUILD.bazel',
    companionFileNames: ['rattlery.json', RATTLERY_CONFIG_FILE_NAME, RATTLE_TOML_FILE_NAME],
    nearestFileName: MODULE_FILE_NAME,
    readPackage: readBazelPackage,
  },
  {
    fileName: 'BUILD',
    companionFileNames: ['rattlery.json', RATTLERY_CONFIG_FILE_NAME, RATTLE_TOML_FILE_NAME],
    nearestFileName: MODULE_FILE_NAME,
    readPackage: readBazelPackage,
  },
];

// null for a name bell reads nothing from.
export const findForeignFormat = (fileName: string): ForeignFormat | null =>
{
  return foreignFormats.find((format) => format.fileName === fileName) ?? null;
};
