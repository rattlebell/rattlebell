import { writeFolderFiles } from '@rattlebell/archive/folder-files';
import { buildSpecInternalCrate } from '@rattlebell/proof-system/proof-crate.fixtures';

import { buildCrateLinkFolderPath } from '../resolve/crate-links.ts';
import { specAppManifest, specGeometryManifest } from './project-crates.ts';

const buildSpecFiles = (packageName: string): Record<string, string> =>
{
  return {
    // No root file, so the sources fit a library and a program.
    'src/net.rt': `use ${packageName}___codec::decode;\n`,
    'crates/codec/src/lib.rt': 'pub fn decode() {}\n',
  };
};

// Gives the spec project app and geometry, on which it depends, an internal crate codec each, which their main crates
// use.
export const writeSpecInternalCrates = async (projectFolderPath: string): Promise<void> =>
{
  await writeFolderFiles(projectFolderPath, buildSpecFiles(specAppManifest.name));
  await writeFolderFiles(
    buildCrateLinkFolderPath(projectFolderPath, specGeometryManifest.name),
    buildSpecFiles(specGeometryManifest.name),
  );
};

// What the proof system is handed of them: one entry per package, each with its internal crates.
export const specInternalCratesProject = {
  crates: [specGeometryManifest.name, specAppManifest.name].map((packageName) =>
  {
    const crateName = `${packageName}___codec`;

    return {
      name: packageName,
      usedCrateNames: [crateName],
      internalCrates: { found: [buildSpecInternalCrate(crateName)], faults: [] },
    };
  }),
};
