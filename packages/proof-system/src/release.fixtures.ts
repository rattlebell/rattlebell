import type { RecordedVersion } from './cargo-rattle/recorded-runs.fixtures.ts';
import type { InstalledProofToolchain } from './proof-system.ts';

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { computeIntegrity } from '@rattlebell/archive/integrity';

import { recordedCompilerIntegrities, recordedVersions } from './cargo-rattle/recorded-runs.fixtures.ts';
import { buildSampleToolchain } from './cargo-rattle/sample-runs.fixtures.ts';

// Of an unpacked release, which takes 3.5 GB, so a spec that needs one runs only where the variable names it;
// CONTRIBUTING.md says how.
export const releaseFolderPath = process.env['RATTLE_RELEASE_PATH'];
export const releasePythonPath = process.env['RATTLE_PYTHON_PATH'] ?? '/usr/bin/python3';

// By its compiler, so no recording lands in the folder of another release.
const loadReleaseVersion = async (folderPath: string): Promise<RecordedVersion> =>
{
  const compilerIntegrity = computeIntegrity(await readFile(join(folderPath, 'rattle')));
  const version = recordedVersions.find((name) => recordedCompilerIntegrities[name] === compilerIntegrity);

  if (version === undefined)
  {
    throw new Error(
      `No recorded release has the compiler ${compilerIntegrity}. Add it to recordedCompilerIntegrities in recorded-runs.fixtures.ts first.`,
    );
  }

  return version;
};

export type ReleaseToolchain = {
  version: RecordedVersion;
  toolchain: InstalledProofToolchain;
};

export const loadReleaseToolchain = async (): Promise<ReleaseToolchain> =>
{
  if (releaseFolderPath === undefined)
  {
    throw new Error('RATTLE_RELEASE_PATH names no release.');
  }

  const version = await loadReleaseVersion(releaseFolderPath);

  return { version: version, toolchain: buildSampleToolchain(releaseFolderPath, version) };
};
