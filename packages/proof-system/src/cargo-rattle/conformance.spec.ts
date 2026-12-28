import type { BellResult } from '@rattlebell/contract/errors';
import type { Integrity } from '@rattlebell/contract/versions';

import type { InstalledProofToolchain, ProvedProgram } from '../proof-system.ts';
import type { RecordedVersion } from './recorded-runs.fixtures.ts';
import type { SampleOutcome } from './sample-runs.fixtures.ts';

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { computeIntegrity } from '@rattlebell/archive/integrity';
import { beforeAll, describe, expect, it } from 'vitest';

import {
  createRunRecorder,
  recordedCompilerIntegrities,
  recordedVersions,
  replayRecordedRun,
} from './recorded-runs.fixtures.ts';
import { buildSampleToolchain, runSample, sampleRuns } from './sample-runs.fixtures.ts';

// Holds the adapter, and each recorded output, against a release the recordings were made with. It takes minutes and
// 3.5 GB of toolchain, so it runs only where RATTLE_RELEASE_PATH names an unpacked release; CONTRIBUTING.md says how.
const releaseFolderPath = process.env['RATTLE_RELEASE_PATH'];
const pythonPath = process.env['RATTLE_PYTHON_PATH'] ?? '/usr/bin/python3';
const shouldRecord = process.env['RATTLE_RECORD_OUTPUT'] === '1';

const SAMPLE_RUN_TIMEOUT_MS = 10 * 60 * 1000;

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

const listProvedPrograms = (result: BellResult<SampleOutcome>): ProvedProgram[] =>
{
  return result.success && 'crates' in result.value ? result.value.programs : [];
};

const loadIntegrities = (programs: ProvedProgram[]): Promise<Integrity[]> =>
{
  return Promise.all(programs.map(async (program) => computeIntegrity(await readFile(program.filePath))));
};

describe.runIf(releaseFolderPath !== undefined)('createCargoRattle with a release', () =>
{
  let version: RecordedVersion;
  let toolchain: InstalledProofToolchain;

  beforeAll(async () =>
  {
    const folderPath = releaseFolderPath ?? '';

    version = await loadReleaseVersion(folderPath);
    toolchain = buildSampleToolchain(folderPath, version);
  });

  for (const sampleRun of sampleRuns)
  {
    it(sampleRun.title, { timeout: SAMPLE_RUN_TIMEOUT_MS }, async () =>
    {
      const recorder = createRunRecorder();
      const { result, expected } = await runSample({
        sampleRun: sampleRun,
        toolchain: toolchain,
        pythonPath: pythonPath,
        tool: recorder,
      });

      const programs = listProvedPrograms(result);

      expect(result).toEqual(expected);
      // The answer names the hash the tool recorded, which no replay can hold against a file.
      expect(await loadIntegrities(programs)).toEqual(programs.map((program) => program.integrity));

      if (shouldRecord)
      {
        await recorder.saveRun(sampleRun.recordingName, version);
      }

      // Every run of one release over the same sources makes the same programs.
      const recorded = await replayRecordedRun(sampleRun.recordingName, version);

      expect(recorder.getProgramIntegrities()).toEqual(recorded.getProgramIntegrities());
    });
  }
});
